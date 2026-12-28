import { and, asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { withdrawPendingApproval } from "@/server/approval-flow";
import {
  closeJourneyByMonitor,
  extendArrival,
} from "@/server/console/journey-actions";
import {
  findApprovalById,
  findPendingApprovalForJourney,
  insertPendingApproval,
  transitionApproval,
} from "@/server/db/repo/approval";
import { insertArrivalExtension } from "@/server/db/repo/arrival-extension";
import { upsertDeclaredCondition } from "@/server/db/repo/declared-condition";
import {
  approval,
  authUser,
  checkIn,
  fallback,
  journey,
  messageLog,
  person,
  type Journey,
} from "@/server/db/schema";
import { saveSourceCheck } from "@/server/db/repo/source-check";
import { arrivalExtended, journeyClosed } from "@/server/domain/messages";
import type { SourceCheckResult } from "@/server/domain/source-check";

import {
  createHarness,
  seedFixture,
  truncateAll,
  type Fixture,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: what a Monitor can do from the Console once they have phoned the
 *     Traveller: close the Journey, or add time. Close records who and why and
 *     tells the Traveller; extend moves the due time, adds the Check-ins the
 *     longer Journey needs, re-arms the arrival prompt, and asks an Approver
 *     only when the Risk Score crosses the threshold
 *   fails_when: a close without a note or user is written, another Company's
 *     Journey is touched, an extension reuses an old arrival round key, loses
 *     or duplicates a Check-in, or two extensions race to both win
 *   no_claim: does not cover the HTTP routes (console-journeys.test.ts), real
 *     pg-boss scheduling, or delivery of the texts
 */

/** 10:00 in America/Edmonton. */
const START = new Date("2026-07-15T16:00:00.000Z");
const MS_PER_MINUTE = 60_000;

let harness: Harness;
let fixture: Fixture;

beforeEach(async () => {
  harness = createHarness(START);
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
  await harness.db.insert(authUser).values({
    id: "auth-monitor",
    name: "Morgan Monitor",
    email: "monitor@example.com",
    emailVerified: true,
    createdAt: START,
    updatedAt: START,
  });
});

const at = (minutes: number): Date =>
  new Date(START.getTime() + minutes * MS_PER_MINUTE);

/** 22:00 in America/Edmonton, 12 h after START. */
const SUNSET = at(720);

/** A stored source check that knows only the sun times, or not even those. */
function sunTimes(sunset: Date | null): SourceCheckResult {
  const failed = { ok: false, detail: "not looked up", query: "" };
  const window = sunset
    ? {
        ok: true,
        detail: "",
        sunrise: at(-240).toISOString(),
        sunset: sunset.toISOString(),
      }
    : failed;
  return {
    places: { start: failed, destination: failed },
    weather: { start: failed, destination: failed },
    daylight: { start: window, destination: window },
    route: failed,
    roads: { feeds: [], events: [] },
  };
}

/** An underway 3 h Journey started at 10:00 with its two Check-ins, scoring `risk` (snow, snowy roads, unsure coverage = 5 before length). */
async function underwayJourney(risk = 5, calm = false): Promise<Journey> {
  const [row] = await harness.db
    .insert(journey)
    .values({
      companyId: fixture.company.id,
      travellerId: fixture.traveller.id,
      monitorId: fixture.monitor.id,
      state: "underway",
      startPoint: "Calgary",
      destination: "Red Deer",
      plannedDeparture: START,
      expectedArrival: at(180),
      handsFree: true,
      declaredWeather: calm ? "clear" : "snow",
      declaredRoad: calm ? "dry" : "snow",
      nightTravel: "no",
      phoneCoverage: calm ? "yes" : "unsure",
      riskScore: risk,
      startedAt: START,
      lastInboundAt: START,
      createdAt: START,
      updatedAt: START,
    })
    .returning();
  if (!row) throw new Error("fixture: the Journey insert returned no row");
  await saveSourceCheck(harness.db, row.id, sunTimes(SUNSET), START);
  await upsertDeclaredCondition(
    harness.db,
    harness.config,
    row.companyId,
    row.id,
    { minutesSlept: 480, physicalCondition: 1, mentalCondition: 1 },
    START,
  );
  await harness.db.insert(checkIn).values(
    [60, 120].map((m, i) => ({
      journeyId: row.id,
      seq: i + 1,
      total: 2,
      dueAt: at(m),
      createdAt: START,
      updatedAt: START,
    })),
  );
  return row;
}

async function reread(id: string): Promise<Journey> {
  const [row] = await harness.db
    .select()
    .from(journey)
    .where(eq(journey.id, id));
  return row!;
}

async function outbound(purpose: string) {
  return harness.db
    .select()
    .from(messageLog)
    .where(
      and(
        eq(messageLog.direction, "outbound"),
        eq(messageLog.purpose, purpose),
      ),
    );
}

const close = (journeyId: string, companyId = fixture.company.id) =>
  closeJourneyByMonitor(harness.deps, {
    companyId,
    journeyId,
    userId: "auth-monitor",
    note: "Called Taylor, arrived at the Red Deer office",
  });

const extend = (
  journeyId: string,
  arrivalText: string,
  reason = "Traffic at Airdrie",
) =>
  extendArrival(harness.deps, {
    companyId: fixture.company.id,
    journeyId,
    userId: "auth-monitor",
    arrivalText,
    reason,
  });

describe("closeJourneyByMonitor", () => {
  // protects: the audit trail of a Monitor close, and that the Traveller is told nobody is watching now
  // fails_when: reason, user, note or the Traveller text is missing, or a pending Approval stays open
  // no_claim: does not cover later jobs, which re-check underway themselves
  it("closes the Journey, records who and why, texts the Traveller, withdraws an open Approval", async () => {
    const underway = await underwayJourney();
    const extension = await insertArrivalExtension(
      harness.db,
      {
        journeyId: underway.id,
        seq: 1,
        requestedByUserId: "auth-monitor",
        previousArrival: at(180),
        newArrival: at(300),
        reason: "x",
        riskScoreBefore: 5,
        riskScoreAfter: 6,
      },
      START,
    );
    const pending = await insertPendingApproval(
      harness.db,
      {
        companyId: fixture.company.id,
        journeyId: underway.id,
        arrivalExtensionId: extension.id,
      },
      START,
    );
    harness.clock.set(at(170));

    expect(await close(underway.id)).toEqual({ kind: "closed" });

    expect(await reread(underway.id)).toMatchObject({
      state: "arrived",
      closeReason: "monitor_closed",
      closedByUserId: "auth-monitor",
      closeNote: "Called Taylor, arrived at the Red Deer office",
      arrivedAt: at(170),
    });
    const [text, ...extra] = await outbound("journey_closed_by_monitor");
    expect(extra).toHaveLength(0);
    expect(text).toMatchObject({
      personId: fixture.traveller.id,
      body: journeyClosed("monitor_closed"),
      dedupeKey: `journey_closed_by_monitor:${underway.id}`,
    });
    expect((await findApprovalById(harness.db, pending.id))?.state).toBe(
      "withdrawn",
    );
    expect(
      harness.enqueued.filter((j) => j.queue === "message.send"),
    ).toHaveLength(1);
  });

  // protects: another Company's Journey cannot be closed, and a finished one cannot be closed twice
  // fails_when: a foreign Journey is closed, or a second close writes again
  // no_claim: does not cover an unknown id (the route maps that to 404 first)
  it("refuses a Journey of another Company and one no longer underway", async () => {
    const underway = await underwayJourney();
    expect(
      await close(underway.id, "00000000-0000-4000-8000-000000000000"),
    ).toEqual({ kind: "not_found" });
    expect((await reread(underway.id)).state).toBe("underway");

    await close(underway.id);
    expect(await close(underway.id)).toEqual({ kind: "not_underway" });
    expect(await outbound("journey_closed_by_monitor")).toHaveLength(1);
  });
});

describe("extendArrival", () => {
  // protects: the whole shape of an extension: due time, round reset, new Check-ins numbered after the old, one text, and the jobs that make it real
  // fails_when: the arrival timestamps are not reset, Check-ins are duplicated or mis-totalled, or the arrival prompt reuses the round-0 key
  // no_claim: does not cover the Approval path (next test)
  it("moves the due time, adds Check-ins 3 and 4, and re-arms the arrival round", async () => {
    const underway = await underwayJourney(0, true);
    await harness.db
      .update(journey)
      .set({ arrivalPromptSentAt: at(170), arrivalAlertSentAt: at(171) })
      .where(eq(journey.id, underway.id));
    harness.clock.set(at(150));

    const outcome = await extend(underway.id, "15:00"); // 15:00 MDT = START + 5 h

    expect(outcome).toMatchObject({
      kind: "extended",
      newArrival: at(300),
      checkInsAdded: 2,
      approval: null,
    });
    expect(await reread(underway.id)).toMatchObject({
      arrivalExtendedTo: at(300),
      extensionCount: 1,
      arrivalPromptSentAt: null,
      arrivalAlertSentAt: null,
    });

    const rows = await harness.db
      .select()
      .from(checkIn)
      .orderBy(asc(checkIn.seq));
    expect(rows.map((r) => [r.seq, r.dueAt.getTime(), r.total])).toEqual([
      [1, at(60).getTime(), 4],
      [2, at(120).getTime(), 4],
      [3, at(180).getTime(), 4],
      [4, at(240).getTime(), 4],
    ]);

    const [text] = await outbound("arrival_extended");
    expect(text?.body).toBe(
      arrivalExtended({
        newArrival: at(300),
        checkInTimes: [at(180), at(240)],
        zone: fixture.company.timeZone,
      }),
    );
    const queues = harness.enqueued.map((j) => j.queue).sort();
    expect(queues).toEqual([
      "arrival.prompt",
      "checkin.prompt",
      "checkin.prompt",
      "message.send",
    ]);
    expect(
      harness.enqueued.find((j) => j.queue === "arrival.prompt")?.options,
    ).toEqual({
      startAfter: at(300),
    });
  });

  // protects: Approval is asked only when the score crosses the threshold, starting with the top Approver; with nobody set up it is denied loudly
  // fails_when: the score is not re-scored, the Approver is not asked, or an empty list leaves it pending
  // no_claim: does not cover the answers (approval.test.ts)
  it("asks the top Approver when the score crosses 5, and denies when no Approver is set up", async () => {
    const underway = await underwayJourney(5);

    const none = await extend(underway.id, "14:30"); // 4.5 h
    expect(none).toMatchObject({
      kind: "extended",
      riskScoreBefore: 5,
      riskScoreAfter: 6,
      approval: { state: "denied", denialCause: "no_approver" },
    });
    expect(await outbound("monitor_alert_extension_denied")).toHaveLength(1);
    expect(await outbound("approval_request")).toHaveLength(0);
  });

  // protects: an Approver is texted, and a timeout is armed
  // fails_when: the request or the timeout job is missing
  // no_claim: does not cover who answers
  it("texts the first Approver and arms the timeout", async () => {
    const [alex] = await harness.db
      .insert(person)
      .values({
        companyId: fixture.company.id,
        name: "Alex Approver",
        phone: "+14035550104",
        role: "approver",
        consent: "granted",
      })
      .returning();
    await harness.db.insert(fallback).values({
      companyId: fixture.company.id,
      ladder: "approver",
      personId: alex!.id,
      position: 1,
    });
    const underway = await underwayJourney(5);

    const outcome = await extend(underway.id, "14:30");

    expect(outcome).toMatchObject({
      kind: "extended",
      approval: { state: "pending", denialCause: null },
    });
    const [request] = await outbound("approval_request");
    expect(request).toMatchObject({ personId: alex!.id });
    expect(request?.dedupeKey).toMatch(/^approval_request:.+:p1$/);
    expect(
      harness.enqueued.find((j) => j.queue === "approval.timeout")?.options
        ?.startAfter,
    ).toEqual(
      new Date(
        START.getTime() + harness.config.approvalTimeoutMin * MS_PER_MINUTE,
      ),
    );
    const [row] = await harness.db.select().from(approval);
    expect(row).toMatchObject({
      state: "pending",
      askedPersonId: alex!.id,
      askedPosition: 1,
    });
  });

  // protects: a score above the threshold that nobody approved is never taken as accepted, so adding more time asks again; one that was approved is not asked about twice
  // fails_when: the next extension after a denied or unanswered one opens no Approval, two Approvals wait at once, or an approved score is asked about again
  // no_claim: does not cover the Approver's own reply path (approval.test.ts)
  it("asks again after an unapproved extension, and not after an approved one", async () => {
    const [alex] = await harness.db
      .insert(person)
      .values({
        companyId: fixture.company.id,
        name: "Alex Approver",
        phone: "+14035550104",
        role: "approver",
        consent: "granted",
      })
      .returning();
    await harness.db.insert(fallback).values({
      companyId: fixture.company.id,
      ladder: "approver",
      personId: alex!.id,
      position: 1,
    });
    const underway = await underwayJourney(5);
    const states = async () =>
      (
        await harness.db.select().from(approval).orderBy(asc(approval.reference))
      ).map((row) => row.state);
    const decideLatest = async (state: "approved" | "denied") => {
      const pending = await findPendingApprovalForJourney(
        harness.db,
        underway.id,
      );
      await transitionApproval(
        harness.db,
        pending!,
        state,
        {
          decidedByPersonId: alex!.id,
          ...(state === "denied" ? { denialCause: "approver_no" } : {}),
        },
        START,
      );
    };

    await extend(underway.id, "14:30");
    expect(await extend(underway.id, "15:00")).toMatchObject({
      riskScoreBefore: 6,
      riskScoreAfter: 6,
      approval: { state: "pending" },
    });
    expect(await states()).toEqual(["withdrawn", "pending"]);

    await decideLatest("denied");
    expect(await extend(underway.id, "15:30")).toMatchObject({
      approval: { state: "pending" },
    });

    await decideLatest("approved");
    expect(await extend(underway.id, "16:00")).toMatchObject({
      kind: "extended",
      riskScoreAfter: 6,
      approval: null,
    });
    expect(await states()).toEqual(["withdrawn", "denied", "approved"]);
  });

  // protects: adding time past sunset needs an Approver whatever the Risk Score is, and so does adding time when sunset is not known
  // fails_when: an arrival after sunset or with no sun times opens no Approval, one exactly at sunset does, or the Approver is told the Risk Score is the reason
  // no_claim: does not cover how the sun times are looked up (source-check.test.ts)
  it("asks an Approver when the new arrival is past sunset or sunset is unknown", async () => {
    const [alex] = await harness.db
      .insert(person)
      .values({
        companyId: fixture.company.id,
        name: "Alex Approver",
        phone: "+14035550104",
        role: "approver",
        consent: "granted",
      })
      .returning();
    await harness.db.insert(fallback).values({
      companyId: fixture.company.id,
      ladder: "approver",
      personId: alex!.id,
      position: 1,
    });
    const underway = await underwayJourney(0, true);

    expect(await extend(underway.id, "22:00")).toMatchObject({
      kind: "extended",
      approval: null,
    });
    expect(await extend(underway.id, "22:30")).toMatchObject({
      riskScoreAfter: 1,
      approval: { state: "pending" },
    });
    await saveSourceCheck(harness.db, underway.id, sunTimes(null), START);
    expect(await extend(underway.id, "22:45")).toMatchObject({
      approval: { state: "pending" },
    });

    const bodies = (await outbound("approval_request")).map((row) => row.body);
    expect(bodies).toHaveLength(2);
    expect(bodies.some((body) => body?.includes("sunset 22:00"))).toBe(true);
    expect(
      bodies.some((body) =>
        body?.includes("sunrise and sunset could not be confirmed"),
      ),
    ).toBe(true);
    expect(bodies.join(" ")).not.toContain("Risk Score");
  });

  // protects: an Approver's answer that lands while the Monitor adds time again neither fails the Monitor's action nor is overwritten
  // fails_when: withdrawing the Approval throws once the answer has committed, or the answer is replaced by withdrawn
  // no_claim: drives the withdrawal itself, which every caller shares
  it("leaves an answer that commits first as it is", async () => {
    const underway = await underwayJourney(5);
    const extension = await insertArrivalExtension(
      harness.db,
      {
        journeyId: underway.id,
        seq: 1,
        requestedByUserId: "auth-monitor",
        previousArrival: at(180),
        newArrival: at(300),
        reason: "x",
        riskScoreBefore: 5,
        riskScoreAfter: 6,
      },
      START,
    );
    const pending = await insertPendingApproval(
      harness.db,
      {
        companyId: fixture.company.id,
        journeyId: underway.id,
        arrivalExtensionId: extension.id,
      },
      START,
    );
    let withdrawing: Promise<void> | undefined;
    await harness.db.transaction(async (approver) => {
      await transitionApproval(approver, pending, "approved", {}, START);
      withdrawing = harness.db.transaction((monitor) =>
        withdrawPendingApproval(monitor, underway.id, START),
      );
      withdrawing.catch(() => undefined);
      // Commit only once the withdrawal has read `pending` and waits for this row.
      await vi.waitFor(async () => {
        const [row] = await harness.db.execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        expect(row?.waiting).toBe(1);
      });
    });

    await expect(withdrawing).resolves.toBeUndefined();
    expect((await findApprovalById(harness.db, pending.id))?.state).toBe(
      "approved",
    );
  });

  // protects: bad times are refused with a reason a Monitor can act on, and nothing is written
  // fails_when: an unparseable, earlier or beyond-limit time is accepted
  // no_claim: does not cover the wording of the HTTP error
  it("refuses a time that is not later, not a time, or past the limit", async () => {
    const underway = await underwayJourney(0, true);

    expect(await extend(underway.id, "12:59")).toMatchObject({
      kind: "bad_time",
      code: "not_later",
    });
    expect(await extend(underway.id, "soon")).toMatchObject({
      kind: "bad_time",
      code: "unparseable",
    });
    // Started three hours before the clock with the due time unchanged, so 23:59 is over 14 hours out.
    await harness.db
      .update(journey)
      .set({ startedAt: at(-180), arrivalExtendedTo: at(180) })
      .where(eq(journey.id, underway.id));
    expect(await extend(underway.id, "23:59")).toMatchObject({
      kind: "bad_time",
      code: "too_long",
    });
    expect((await reread(underway.id)).extensionCount).toBe(0);
  });

  // protects: two Monitors extending together cannot both win
  // fails_when: the second write succeeds against a stale extension count
  // no_claim: does not simulate true parallelism; it replays the stale read
  it("refuses an extension written against a stale count", async () => {
    const underway = await underwayJourney(1);
    await harness.db
      .update(journey)
      .set({ extensionCount: 1, arrivalExtendedTo: at(200) })
      .where(eq(journey.id, underway.id));
    const { applyArrivalExtension } = await import("@/server/db/repo/journey");

    // `underway` still says extension_count 0, as a concurrent reader's copy would.
    expect(
      await applyArrivalExtension(
        harness.db,
        underway,
        { arrivalExtendedTo: at(250), riskScore: 1 },
        START,
      ),
    ).toBeUndefined();
  });
});
