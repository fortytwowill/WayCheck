import { asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { DECLARATION_PLAN_RATE_LIMIT_MAX } from "@/server/config";
import { sealCredential } from "@/server/crypto/credentials";
import { upsertCredentialFields } from "@/server/db/repo/credential";
import { journey, messageLog, type Journey } from "@/server/db/schema";
import {
  findWebDeclaration,
  planWebDeclaration,
  submitWebDeclaration,
} from "@/server/inbound/declaration-web";
import { handleInbound } from "@/server/inbound/handle-inbound";
import { runDeclarationExpire } from "@/server/jobs/handlers/declaration-expire";

import {
  createHarness,
  seedFixture,
  truncateAll,
  type Fixture,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: declaring a Journey on the web form reached by the temporary link:
 *     one text with the link, no question texts, the same rules as by text, and
 *     a link that works once
 *   fails_when: a question is texted to a Traveller using the form, a forged,
 *     used or expired link changes a Journey, or the form accepts an answer the
 *     text flow would refuse
 *   no_claim: does not drive a browser and does not prove Google answers (the
 *     harness runs the fake maps provider)
 */

/** 10:00 in America/Edmonton. */
const START = new Date("2026-07-15T16:00:00.000Z");

const PLAN = {
  startPoint: "Calgary",
  destination: "Red Deer",
  departure: "14:30",
};
const ANSWERS = {
  route: "2",
  hoursSlept: "7",
  physical: "1",
  mental: "1",
  weather: "1",
  road: "1",
  night: "NO",
  coverage: "YES",
  handsFree: "YES",
};

/** Answers Google's geocoding and Routes calls, the rest of the world is refused. */
function googleStub(routes: unknown, status = 200): typeof fetch {
  return (input) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    if (url.host === "maps.googleapis.com") {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            status: "OK",
            results: [
              {
                formatted_address: `${url.searchParams.get("address") ?? ""}, AB, Canada`,
                geometry: { location: { lat: 51.0447, lng: -114.0719 } },
              },
            ],
          }),
          { status: 200 },
        ),
      );
    }
    if (url.host === "routes.googleapis.com") {
      return Promise.resolve(new Response(JSON.stringify(routes), { status }));
    }
    return Promise.reject(new Error(`unexpected host ${url.host}`));
  };
}

const THREE_ROUTES = {
  routes: [
    { description: "Hwy 2", duration: "9240s", distanceMeters: 255000 },
    { duration: "10800s", distanceMeters: 300000 },
    { duration: "4620s", distanceMeters: 130000 },
  ],
};

let harness: Harness;
let fixture: Fixture;
let sid = 0;

beforeEach(async () => {
  harness = createHarness(START);
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
  sid = 0;
});

async function text(body: string) {
  sid += 1;
  harness.clock.advanceSeconds(1);
  return handleInbound(harness.deps, {
    to: fixture.company.smsNumber,
    from: fixture.traveller.phone,
    body,
    providerSid: `SM${String(sid).padStart(4, "0")}`,
  });
}

async function sentBodies(): Promise<readonly string[]> {
  const rows = await harness.db
    .select()
    .from(messageLog)
    .where(eq(messageLog.direction, "outbound"))
    .orderBy(asc(messageLog.createdAt));
  return rows.map((row) => row.body);
}

async function soleJourney(): Promise<Journey> {
  const [row] = await harness.db.select().from(journey);
  if (!row) throw new Error("expected a Journey");
  return row;
}

/** Texts JOURNEY and returns the token in the link that comes back. */
async function openLink(): Promise<string> {
  await text("JOURNEY");
  const [body] = await sentBodies();
  const token = /\/journey\/([\w.-]+)/.exec(body ?? "")?.[1];
  if (!token) throw new Error(`no link in: ${String(body)}`);
  return token;
}

describe("declaring a Journey on the web form", () => {
  it("declares with one link text and one summary text, then START watches", async () => {
    const token = await openLink();

    const planned = await planWebDeclaration(harness.deps, token, PLAN);
    expect(planned.kind).toBe("routes");
    if (planned.kind !== "routes") return;
    expect(planned.routes).toHaveLength(3);
    expect(await sentBodies()).toHaveLength(1);

    harness.clock.advanceSeconds(30);
    expect(await submitWebDeclaration(harness.deps, token, ANSWERS)).toEqual({
      kind: "declared",
    });

    const row = await soleJourney();
    expect(row.state).toBe("ready");
    expect(row.routeChoice).toBe(2);
    expect(row.riskScore).not.toBeNull();
    const bodies = await sentBodies();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain("Reply START");
  });

  it("requires the Ask AI disclosure before completing a Journey", async () => {
    const token = await openLink();
    await planWebDeclaration(harness.deps, token, PLAN);
    await upsertCredentialFields(
      harness.db,
      fixture.company.id,
      { aiEnabled: true, updatedBy: "test" },
      START,
    );

    expect(await submitWebDeclaration(harness.deps, token, ANSWERS)).toEqual({
      kind: "disclosure_required",
    });
    expect(await soleJourney()).toMatchObject({
      state: "declaring",
      routeChoice: null,
    });

    expect(
      await submitWebDeclaration(harness.deps, token, {
        ...ANSWERS,
        aiDisclosureAcknowledged: true,
      }),
    ).toEqual({ kind: "declared" });
    expect((await soleJourney()).state).toBe("ready");
  });

  it("refuses a link that was already used", async () => {
    const token = await openLink();
    await planWebDeclaration(harness.deps, token, PLAN);
    await submitWebDeclaration(harness.deps, token, ANSWERS);

    expect(await submitWebDeclaration(harness.deps, token, ANSWERS)).toEqual({
      kind: "closed",
    });
    expect(await planWebDeclaration(harness.deps, token, PLAN)).toEqual({
      kind: "closed",
    });
    expect((await findWebDeclaration(harness.deps, token)).kind).toBe("closed");
  });

  it("refuses a link whose declaration expired", async () => {
    const token = await openLink();
    harness.clock.advanceMinutes(harness.config.declarationIdleMin + 1);
    await runDeclarationExpire(harness.deps, {
      journeyId: (await soleJourney()).id,
    });

    expect(await planWebDeclaration(harness.deps, token, PLAN)).toEqual({
      kind: "closed",
    });
  });

  it("refuses a forged link", async () => {
    const token = await openLink();
    const forged = `${token.slice(0, -2)}${token.endsWith("aa") ? "bb" : "aa"}`;

    expect(await planWebDeclaration(harness.deps, forged, PLAN)).toEqual({
      kind: "not_found",
    });
    expect((await soleJourney()).declarationStep).toBe("start_point");
  });

  it("writes nothing when an answer is refused", async () => {
    const token = await openLink();
    await planWebDeclaration(harness.deps, token, PLAN);

    const outcome = await submitWebDeclaration(harness.deps, token, {
      ...ANSWERS,
      hoursSlept: "40",
    });

    expect(outcome.kind).toBe("invalid");
    const row = await soleJourney();
    expect(row.state).toBe("declaring");
    expect(row.routeChoice).toBeNull();
  });

  it("refuses a departure time that has gone by", async () => {
    const token = await openLink();

    const outcome = await planWebDeclaration(harness.deps, token, {
      ...PLAN,
      departure: "08:00",
    });

    expect(outcome.kind).toBe("invalid");
  });

  it("blocks the Journey without a hands-free device", async () => {
    const token = await openLink();
    await planWebDeclaration(harness.deps, token, PLAN);

    const outcome = await submitWebDeclaration(harness.deps, token, {
      ...ANSWERS,
      handsFree: "NO",
    });

    expect(outcome.kind).toBe("blocked");
    expect((await soleJourney()).closeReason).toBe("no_hands_free");
  });
});

// protects: the offered Routes (`docs/adr/0014`): only Routes that fit in one day are offered, the chosen one sets the expected arrival, and a lookup that yields none leaves the declaration open to try again
// fails_when: a Route past midnight or past 14 hours is offered, the arrival ignores the chosen Route, or a failed lookup cancels or advances the Journey
// no_claim: the Google responses are stubs shaped from their public documents
describe("the Routes on the form", () => {
  const CREDENTIALS_KEY = "test-credentials-key-0123456789" + "abcdef";

  async function useGoogle(withKey: boolean): Promise<void> {
    harness = createHarness(START, {
      WAYCHECK_CREDENTIALS_KEY: CREDENTIALS_KEY,
      MAPS_PROVIDER: "google",
    });
    if (!withKey) return;
    await upsertCredentialFields(
      harness.db,
      fixture.company.id,
      {
        googleMapsKeyEncrypted: sealCredential(
          harness.config,
          fixture.company.id,
          "test-google-key",
        ),
        updatedBy: "test",
      },
      START,
    );
  }

  it("sets the arrival from the Route taken: departure plus its Estimated Duration", async () => {
    const token = await openLink();
    await planWebDeclaration(harness.deps, token, PLAN);
    await submitWebDeclaration(harness.deps, token, ANSWERS);

    const row = await soleJourney();
    expect(row.routeChoice).toBe(2);
    expect(row.expectedArrival?.getTime()).toBe(
      (row.plannedDeparture?.getTime() ?? 0) + 12600_000,
    );
  });

  it("refuses a number that names no offered Route", async () => {
    const token = await openLink();
    await planWebDeclaration(harness.deps, token, PLAN);

    const outcome = await submitWebDeclaration(harness.deps, token, {
      ...ANSWERS,
      route: "4",
    });

    expect(outcome.kind).toBe("invalid");
    expect((await soleJourney()).state).toBe("declaring");
  });

  it.each([
    [
      "no Google key is saved",
      false,
      THREE_ROUTES,
      200,
      /could not get Routes/,
    ],
    [
      "Google refuses",
      true,
      { error: { message: "no" } },
      403,
      /could not get Routes/,
    ],
    [
      "every Route runs past 14 hours",
      true,
      { routes: [{ duration: "54000s", distanceMeters: 1200000 }] },
      200,
      /does not fit in one day/,
    ],
    [
      "the only Route arrives after midnight",
      true,
      { routes: [{ duration: "39600s", distanceMeters: 900000 }] },
      200,
      /does not fit in one day/,
    ],
  ])(
    "says so and stays open when %s",
    async (_, withKey, routes, status, says) => {
      await useGoogle(withKey);
      const token = await openLink();

      const planned = await planWebDeclaration(
        harness.deps,
        token,
        PLAN,
        googleStub(routes, status),
      );

      expect(planned.kind).toBe("invalid");
      if (planned.kind === "invalid") expect(planned.message).toMatch(says);
      const row = await soleJourney();
      expect(row.state).toBe("declaring");
      expect(row.routeOffer).toBeNull();
    },
  );
});

describe("the Route lookup limit", () => {
  // protects: each Route lookup is a paid call on the Company's key, so one Traveller gets a fixed number in a window
  // fails_when: ending the declaration and opening another starts the count again
  // no_claim: does not cover a restart of the web process, which forgets the count
  it("counts a Traveller's lookups across declarations", async () => {
    const planned: string[] = [];
    for (let i = 0; i <= DECLARATION_PLAN_RATE_LIMIT_MAX; i += 1) {
      await text("JOURNEY");
      const token = /\/journey\/([\w.-]+)/.exec(
        (await sentBodies()).at(-1) ?? "",
      )?.[1];
      planned.push(
        (await planWebDeclaration(harness.deps, token ?? "", PLAN)).kind,
      );
      await text("ABORT");
    }
    expect(planned).toEqual([
      ...Array<string>(DECLARATION_PLAN_RATE_LIMIT_MAX).fill("routes"),
      "invalid",
    ]);
  });
});

describe("a Route lookup and a submit at once", () => {
  // protects: the places a Journey is declared with are the ones its Route offer is for, which the daylight check uses
  // fails_when: the submit writes the earlier places back over a lookup that committed meanwhile
  // no_claim: does not run the daylight check
  it("declares the places of the stored Route offer", async () => {
    const token = await openLink();
    await planWebDeclaration(harness.deps, token, PLAN);

    let submitting!: ReturnType<typeof submitWebDeclaration>;
    await harness.db.transaction(async (tx) => {
      // The lookup's write, held open until the submit waits for it.
      await tx
        .update(journey)
        .set({ startPoint: "Banff", destination: "Jasper" });
      submitting = submitWebDeclaration(harness.deps, token, ANSWERS);
      for (let tries = 0; ; tries += 1) {
        const [row] = await harness.db.execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if ((row?.waiting ?? 0) > 0) break;
        if (tries === 200) throw new Error("the submit never waited");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    });

    expect(await submitting).toEqual({ kind: "declared" });
    expect(await soleJourney()).toMatchObject({
      state: "ready",
      startPoint: "Banff",
      destination: "Jasper",
    });
  });
});
