import { and, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import {
  findApprovalById,
  insertPendingApproval,
} from "@/server/db/repo/approval";
import { insertArrivalExtension } from "@/server/db/repo/arrival-extension";
import {
  approval,
  authUser,
  fallback,
  journey,
  messageLog,
  person,
  type Approval,
  type Journey,
  type MessageLog,
  type Person,
} from "@/server/db/schema";
import {
  approvalAnswerAck,
  approvalReprompt,
  notRecognized,
} from "@/server/domain/messages";
import { askApprover, removeApprover } from "@/server/approval-flow";
import { appendToList, findList } from "@/server/db/repo/person";
import { handleInbound } from "@/server/inbound/handle-inbound";
import { runApprovalTimeout } from "@/server/jobs/handlers/approval-timeout";
import type { PendingJob } from "@/server/jobs/queues";
import { enqueueAll } from "@/server/outbox";

import {
  createHarness,
  seedFixture,
  truncateAll,
  type Fixture,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: Approval by text. An Approver asked about an Arrival Extension
 *     answers YES or NO; silence moves on to the next Approver and, past the
 *     last, denies it; the Monitor is told either way. The decision is
 *     recorded once, however an answer and a timeout interleave
 *   fails_when: a late or repeated text flips a decided Approval, an Approver
 *     who was never asked can decide, a timeout asks the wrong person, or an
 *     Approval stays pending after the Journey closes, or someone taken off the
 *     Approver list can still decide
 *   no_claim: does not prove a text reaches a phone (FakeGateway), the Console
 *     route that opens the Approval, or real pg-boss scheduling
 */

const START = new Date("2026-07-15T16:00:00.000Z");
const FIRST = "+14035550104";
const SECOND = "+14035550105";

let harness: Harness;
let fixture: Fixture;
let alex: Person;
let pat: Person;
let underway: Journey;
let sid = 0;

beforeEach(async () => {
  harness = createHarness(START);
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
  sid = 0;

  const approvers = await harness.db
    .insert(person)
    .values([
      {
        companyId: fixture.company.id,
        name: "Alex Approver",
        phone: FIRST,
        role: "approver",
        consent: "granted",
      },
      {
        companyId: fixture.company.id,
        name: "Pat Approver",
        phone: SECOND,
        role: "approver",
        consent: "granted",
      },
    ])
    .returning();
  alex = approvers.find((p) => p.phone === FIRST)!;
  pat = approvers.find((p) => p.phone === SECOND)!;
  await harness.db.insert(fallback).values([
    {
      companyId: fixture.company.id,
      ladder: "approver",
      personId: alex.id,
      position: 1,
    },
    {
      companyId: fixture.company.id,
      ladder: "approver",
      personId: pat.id,
      position: 2,
    },
  ]);

  await harness.db.insert(authUser).values({
    id: "auth-monitor",
    name: "Morgan Monitor",
    email: "monitor@example.com",
    emailVerified: true,
    createdAt: START,
    updatedAt: START,
  });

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
      expectedArrival: new Date(START.getTime() + 180 * 60_000),
      handsFree: true,
      startedAt: START,
      lastInboundAt: START,
      createdAt: START,
      updatedAt: START,
      riskScore: 5,
    })
    .returning();
  underway = row!;
});

/** An extension to 5 h with an Approval open and the first Approver asked, as the Console route leaves it. */
async function openApproval(of: Journey = underway): Promise<Approval> {
  const extension = await insertArrivalExtension(
    harness.db,
    {
      journeyId: of.id,
      seq: 1,
      requestedByUserId: "auth-monitor",
      previousArrival: new Date(START.getTime() + 180 * 60_000),
      newArrival: new Date(START.getTime() + 300 * 60_000),
      reason: "Traffic at Airdrie",
      riskScoreBefore: 5,
      riskScoreAfter: 6,
    },
    START,
  );
  const pending = await insertPendingApproval(
    harness.db,
    {
      companyId: fixture.company.id,
      journeyId: of.id,
      arrivalExtensionId: extension.id,
    },
    START,
  );
  const jobs: PendingJob[] = [];
  const list = await findList(harness.db, fixture.company.id, "approver");
  await askApprover(
    {
      exec: harness.db,
      jobs,
      now: START,
      config: harness.config,
      log: harness.log,
    },
    pending,
    list[0]!,
  );
  return (await findApprovalById(harness.db, pending.id))!;
}

async function textFrom(phone: string, body: string) {
  sid += 1;
  return handleInbound(harness.deps, {
    to: fixture.company.smsNumber,
    from: phone,
    body,
    providerSid: `SMA${String(sid).padStart(4, "0")}`,
  });
}

async function outbound(purpose: string): Promise<readonly MessageLog[]> {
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

async function reread(id: string): Promise<Approval> {
  return (await findApprovalById(harness.db, id))!;
}

describe("an Approver answers", () => {
  // protects: YES approves, tells the Monitor, thanks the Approver, and ties the reply to the Journey
  // fails_when: the state, the decider, either text or the inbound link is missing
  // no_claim: does not cover the Console route that opened the Approval
  it("approves on YES", async () => {
    const pending = await openApproval();
    expect(await outbound("approval_request")).toHaveLength(1);

    const result = await textFrom(FIRST, "yes");
    expect(result).toEqual({ handled: true });

    const after = await reread(pending.id);
    expect(after).toMatchObject({
      state: "approved",
      decidedByPersonId: alex.id,
    });
    expect(after.decidedAt).not.toBeNull();

    const [notice] = await outbound("monitor_extension_approved");
    expect(notice).toMatchObject({
      personId: fixture.monitor.id,
      journeyId: underway.id,
    });
    expect(notice?.body).toContain("Alex Approver approved Taylor Traveller");
    const [ack] = await outbound("approval_answer_ack");
    expect(ack?.personId).toBe(alex.id);
    expect(ack?.body).toBe(
      approvalAnswerAck({
        approved: true,
        travellerName: "Taylor Traveller",
        newArrival: new Date(START.getTime() + 300 * 60_000),
        zone: fixture.company.timeZone,
        monitorName: fixture.monitor.name,
      }),
    );
    const [inbound] = await harness.db
      .select()
      .from(messageLog)
      .where(
        and(
          eq(messageLog.direction, "inbound"),
          eq(messageLog.personId, alex.id),
        ),
      );
    expect(inbound?.journeyId).toBe(underway.id);
  });

  // protects: NO denies, records why, and alerts the Monitor to call
  // fails_when: a NO leaves the Approval pending or sends no alert
  // no_claim: does not say the extension is undone; it is not
  it("denies on NO and alerts the Monitor", async () => {
    const pending = await openApproval();
    await textFrom(FIRST, "NO");

    expect(await reread(pending.id)).toMatchObject({
      state: "denied",
      denialCause: "approver_no",
    });
    const [alert] = await outbound("monitor_alert_extension_denied");
    expect(alert).toMatchObject({ personId: fixture.monitor.id });
    expect(alert?.body).toContain("Alex Approver did not approve");
    expect(alert?.body).toContain(fixture.traveller.phone);
  });

  // protects: an unclear reply gets one reminder and leaves the Approval open
  // fails_when: it decides, or sends nothing
  // no_claim: does not cover repeated unclear replies
  it("reminds once on an unclear reply and stays pending", async () => {
    const pending = await openApproval();
    await textFrom(FIRST, "maybe?");

    expect((await reread(pending.id)).state).toBe("pending");
    const [reprompt, ...extra] = await outbound("approval_reprompt");
    expect(extra).toHaveLength(0);
    expect(reprompt?.body).toBe(
      notRecognized(
        approvalReprompt({
          travellerName: "Taylor Traveller",
          newArrival: new Date(START.getTime() + 300 * 60_000),
          zone: fixture.company.timeZone,
          reference: pending.reference,
        }),
      ),
    );
  });

  // protects: an Approver with nothing waiting is not mistaken for a Traveller and gets no reply
  // fails_when: the text is handled, or a reply is queued
  // no_claim: does not cover Monitors, who keep not_a_traveller
  it("ignores an Approver text when nothing is pending", async () => {
    const result = await textFrom(FIRST, "YES");
    expect(result).toEqual({ handled: false, reason: "no_pending_approval" });
    expect(await outbound("approval_answer_ack")).toHaveLength(0);
  });

  // protects: an Approver who was never asked cannot decide
  // fails_when: Pat's YES approves while only Alex was asked
  // no_claim: does not cover an Approver asked earlier (see the late YES test)
  it("ignores a YES from an Approver who was never asked", async () => {
    const pending = await openApproval();
    const result = await textFrom(SECOND, "YES");

    expect(result).toEqual({ handled: false, reason: "no_pending_approval" });
    expect((await reread(pending.id)).state).toBe("pending");
  });
});

describe("an Approver asked about two Approvals", () => {
  let mine: Approval;
  let other: Approval;

  beforeEach(async () => {
    const [kim] = await harness.db
      .insert(person)
      .values({
        companyId: fixture.company.id,
        name: "Kim Traveller",
        phone: "+14035550107",
        role: "traveller",
        consent: "granted",
      })
      .returning();
    const [second] = await harness.db
      .insert(journey)
      .values({
        companyId: fixture.company.id,
        travellerId: kim!.id,
        monitorId: fixture.monitor.id,
        state: "underway",
        startPoint: "Calgary",
        destination: "Banff",
        plannedDeparture: START,
        expectedArrival: new Date(START.getTime() + 180 * 60_000),
        startedAt: START,
        riskScore: 5,
      })
      .returning();
    mine = await openApproval();
    other = await openApproval(second!);
  });

  // protects: a bare answer is never applied to one of several Approvals by guess
  // fails_when: either Approval changes, or the Approver is not told how to name one
  // no_claim: does not cover an Approver who names the wrong number
  it.each(["YES", "no"])("decides neither on a bare %s", async (answer) => {
    expect(await textFrom(FIRST, answer)).toEqual({ handled: true });

    expect((await reread(mine.id)).state).toBe("pending");
    expect((await reread(other.id)).state).toBe("pending");
    expect(await outbound("approval_answer_ack")).toHaveLength(0);
    const [ask, ...extra] = await outbound("approval_reprompt");
    expect(extra).toHaveLength(0);
    for (const waiting of [mine, other]) {
      expect(ask?.body).toContain(`YES ${String(waiting.reference)}`);
      expect(ask?.body).toContain(`NO ${String(waiting.reference)}`);
    }
    expect(ask?.body).toContain("Taylor Traveller");
    expect(ask?.body).toContain("Kim Traveller");
  });

  // protects: the number in the request picks the Approval, older or newer
  // fails_when: the other one is decided, or the request does not carry the number
  // no_claim: does not cover numbers of another Company (see the next test)
  it("decides the one that is named", async () => {
    const requests = await outbound("approval_request");
    expect(requests.map((row) => row.body)).toEqual([
      expect.stringContaining(`YES ${String(mine.reference)} to approve`),
      expect.stringContaining(`YES ${String(other.reference)} to approve`),
    ]);

    await textFrom(FIRST, `no ${String(mine.reference)}.`);
    expect((await reread(mine.id)).state).toBe("denied");
    expect((await reread(other.id)).state).toBe("pending");

    // One is left, so a bare answer is clear again.
    await textFrom(FIRST, "YES");
    expect((await reread(other.id)).state).toBe("approved");
  });

  // protects: a number that is not one of this Approver's waiting Approvals decides nothing
  // fails_when: it falls back to another Approval
  // no_claim: does not tell the Approver whether the number exists
  it("decides nothing on a number that is not waiting", async () => {
    await textFrom(FIRST, `YES ${String(other.reference + 1000)}`);

    expect((await reread(mine.id)).state).toBe("pending");
    expect((await reread(other.id)).state).toBe("pending");
    expect(await outbound("approval_reprompt")).toHaveLength(1);

    await textFrom(FIRST, `YES ${String(mine.reference)}`);
    await textFrom(FIRST, `NO ${String(mine.reference)}`);
    expect((await reread(mine.id)).state).toBe("approved");
    expect((await reread(other.id)).state).toBe("pending");
  });
});

describe("approval.timeout", () => {
  // protects: silence moves on to the next Approver, once, and arms the next timeout
  // fails_when: the wrong person is asked, the key is wrong, or no further timeout is armed
  // no_claim: does not cover real scheduling
  it("asks position 2 after the first timeout", async () => {
    const pending = await openApproval();
    harness.clock.advanceMinutes(harness.config.approvalTimeoutMin);
    await runApprovalTimeout(harness.deps, {
      approvalId: pending.id,
      position: 1,
    });

    const after = await reread(pending.id);
    expect(after).toMatchObject({
      state: "pending",
      askedPosition: 2,
      askedPersonId: pat.id,
    });
    const requests = await outbound("approval_request");
    expect(requests.map((r) => r.dedupeKey).sort()).toEqual([
      `approval_request:${pending.id}:p1`,
      `approval_request:${pending.id}:p2`,
    ]);
    expect(
      harness.enqueued
        .filter((j) => j.queue === "approval.timeout")
        .map((j) => j.payload),
    ).toEqual([{ approvalId: pending.id, position: 2 }]);
  });

  // protects: with nobody left, the extension is recorded as denied by timeout and the Monitor is alerted
  // fails_when: the Approval stays pending forever, or the cause is wrong
  // no_claim: does not undo the extension
  it("denies after the last Approver stays silent", async () => {
    const pending = await openApproval();
    await runApprovalTimeout(harness.deps, {
      approvalId: pending.id,
      position: 1,
    });
    await runApprovalTimeout(harness.deps, {
      approvalId: pending.id,
      position: 2,
    });

    expect(await reread(pending.id)).toMatchObject({
      state: "denied",
      denialCause: "timeout",
      decidedByPersonId: null,
    });
    const [alert, ...extra] = await outbound("monitor_alert_extension_denied");
    expect(extra).toHaveLength(0);
    expect(alert?.body).toContain("no Approver answered");
  });

  // protects: a timer that fires after the answer, or for an earlier Approver, does nothing
  // fails_when: a stale job asks again or flips a decision
  // no_claim: does not cover two jobs running at the same instant
  it("does nothing when stale", async () => {
    const pending = await openApproval();
    await runApprovalTimeout(harness.deps, {
      approvalId: pending.id,
      position: 2,
    });
    expect((await reread(pending.id)).askedPosition).toBe(1);

    await textFrom(FIRST, "YES");
    await runApprovalTimeout(harness.deps, {
      approvalId: pending.id,
      position: 1,
    });
    expect((await reread(pending.id)).state).toBe("approved");
    expect(await outbound("monitor_alert_extension_denied")).toHaveLength(0);
  });

  // protects: an Approver asked earlier still counts if they answer late
  // fails_when: the YES from position 1 is ignored after position 2 was asked
  // no_claim: does not say which answer wins when both Approvers answer
  it("accepts a late YES from the first Approver", async () => {
    const pending = await openApproval();
    await runApprovalTimeout(harness.deps, {
      approvalId: pending.id,
      position: 1,
    });
    await textFrom(FIRST, "YES");

    expect(await reread(pending.id)).toMatchObject({
      state: "approved",
      decidedByPersonId: alex.id,
    });
  });
});

describe("a Journey that closes", () => {
  // protects: ARRIVED while an Approval is open leaves nothing to approve
  // fails_when: the Approval stays pending, so an Approver is asked about a finished Journey
  // no_claim: does not cover a Monitor close from the Console (journey-actions.test.ts)
  it("withdraws a pending Approval on ARRIVED", async () => {
    const pending = await openApproval();
    harness.clock.advanceMinutes(120);
    await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: fixture.traveller.phone,
      body: "ARRIVED",
      providerSid: "SMT0001",
    });

    expect((await reread(pending.id)).state).toBe("withdrawn");
    const rows = await harness.db
      .select()
      .from(approval)
      .where(eq(approval.id, pending.id));
    expect(rows[0]?.decidedAt).not.toBeNull();
  });
});

describe("an Approver removed from the list", () => {
  /** Settings removes one Approver, as `DELETE /api/console/contacts` does. */
  async function remove(who: Person): Promise<void> {
    const jobs: PendingJob[] = [];
    await harness.db.transaction((tx) =>
      removeApprover(
        {
          exec: tx,
          jobs,
          now: harness.clock.now(),
          config: harness.config,
          log: harness.log,
        },
        fixture.company.id,
        who.id,
      ),
    );
    await enqueueAll(harness.deps.enqueue, jobs);
  }

  // protects: only a person on the Approver list now can decide, whatever they were asked before
  // fails_when: a YES or NO from the removed person changes the Approval, or gets a reply
  // no_claim: does not cover an Approver removed and later invited again, who counts again
  it.each(["YES", "NO"])("cannot decide with %s", async (answer) => {
    const pending = await openApproval();
    await remove(alex);

    expect(await textFrom(FIRST, answer)).toEqual({
      handled: false,
      reason: "no_pending_approval",
    });
    expect((await reread(pending.id)).state).toBe("pending");
    expect(await outbound("approval_answer_ack")).toHaveLength(0);
  });

  // protects: an answer that arrives while the Admin is removing the Approver does not count
  // fails_when: the answer decides the Approval after the removal commits
  // no_claim: the open transaction stands in for the timing of two real requests
  it("cannot decide while the removal is being saved", async () => {
    const pending = await openApproval();
    const jobs: PendingJob[] = [];
    let answering!: ReturnType<typeof textFrom>;
    await harness.db.transaction(async (tx) => {
      await removeApprover(
        {
          exec: tx,
          jobs,
          now: harness.clock.now(),
          config: harness.config,
          log: harness.log,
        },
        fixture.company.id,
        alex.id,
      );
      answering = textFrom(FIRST, "YES");
      for (let tries = 0; ; tries += 1) {
        const [row] = await harness.db.execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if ((row?.waiting ?? 0) > 0) break;
        if (tries === 200) throw new Error("the answer never waited");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    });

    expect(await answering).toEqual({
      handled: false,
      reason: "no_pending_approval",
    });
    expect(await reread(pending.id)).toMatchObject({
      state: "pending",
      askedPersonId: pat.id,
    });
  });

  // protects: the Approval waiting on them goes to the next Approver at once, with a full wait of their own
  // fails_when: nobody is asked until the old timeout, the old timeout cuts the new wait short, or the next answer is refused
  // no_claim: does not cover real scheduling
  it("hands the Approval to the next Approver at once", async () => {
    const pending = await openApproval();
    await remove(alex);

    expect(await reread(pending.id)).toMatchObject({
      state: "pending",
      askedPersonId: pat.id,
      askedPosition: 2,
    });
    expect((await outbound("approval_request")).map((r) => r.personId)).toEqual(
      [alex.id, pat.id],
    );
    expect(
      harness.enqueued.filter((job) => job.queue === "approval.timeout"),
    ).toHaveLength(1);

    await runApprovalTimeout(harness.deps, {
      approvalId: pending.id,
      position: 1,
    });
    expect((await reread(pending.id)).state).toBe("pending");

    await textFrom(SECOND, "YES");
    expect(await reread(pending.id)).toMatchObject({
      state: "approved",
      decidedByPersonId: pat.id,
    });
  });

  // protects: with nobody left to ask, the Monitor is alerted at the removal, not a timeout later
  // fails_when: the Approval stays pending, or no alert is queued
  // no_claim: does not cover the alert's delivery
  it("denies at once and alerts the Monitor when nobody is left", async () => {
    const pending = await openApproval();
    await remove(pat);
    expect((await reread(pending.id)).askedPersonId).toBe(alex.id);
    await remove(alex);

    expect(await reread(pending.id)).toMatchObject({
      state: "denied",
      denialCause: "no_approver",
    });
    expect(await outbound("monitor_alert_extension_denied")).toHaveLength(1);
  });

  // protects: a removal closes the gap in the list without anyone being passed over
  // fails_when: the third Approver is never asked because the positions moved up
  // no_claim: does not cover a reorder
  it("still asks everyone left, in order", async () => {
    const [kim] = await harness.db
      .insert(person)
      .values({
        companyId: fixture.company.id,
        name: "Kim Approver",
        phone: "+14035550106",
        role: "approver",
        consent: "granted",
      })
      .returning();
    await appendToList(harness.db, fixture.company.id, "approver", kim!.id);
    const pending = await openApproval();
    await remove(alex);
    await runApprovalTimeout(harness.deps, {
      approvalId: pending.id,
      position: 2,
    });

    expect((await outbound("approval_request")).map((r) => r.personId)).toEqual(
      [alex.id, pat.id, kim!.id],
    );
    expect(await reread(pending.id)).toMatchObject({
      state: "pending",
      askedPersonId: kim!.id,
      askedPosition: 3,
    });
  });
});
