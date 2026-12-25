import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { MS_PER_DAY } from "@/server/clock";
import { DECLARED_ANSWER_RETENTION_DAYS } from "@/server/config";
import { getDb } from "@/server/db/client";
import { upsertDeclaredCondition } from "@/server/db/repo/declared-condition";
import { selectJourneySummaries } from "@/server/db/repo/report";
import {
  bugReport,
  company,
  declaredCondition,
  journey,
  person,
  type Company,
} from "@/server/db/schema";
import { createRegistry } from "@/server/jobs/registry";

import {
  createHarness,
  seedFixture,
  testDbUrl,
  truncateAll,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: the delete-by date on the sleep and condition answers. The daily
 *     job deletes each Company's answers past `retain_until`, keeps the ones
 *     that are not, and leaves the Journey they belonged to
 *   fails_when: an answer outlives its date, one is deleted early, a Company's
 *     answers are missed, the Journey or its Report row goes with them, or the
 *     job cannot delete as the role the worker connects with
 *   no_claim: does not prove pg-boss fires the daily schedule, and says nothing
 *     about the texts the answers arrived in, which stay in `message_log`
 */

const DECLARED = new Date("2026-07-15T16:00:00.000Z");
const RETAIN_UNTIL = new Date(
  DECLARED.getTime() + DECLARED_ANSWER_RETENTION_DAYS * MS_PER_DAY,
);

let harness: Harness;

beforeEach(async () => {
  harness = createHarness(DECLARED);
  await truncateAll(harness.db);
});

/** A finished Journey whose Traveller gave the three answers at `at`. */
async function finishedJourney(
  owner: Company,
  phone: string,
  at: Date,
): Promise<string> {
  const people = await harness.db
    .insert(person)
    .values([
      {
        companyId: owner.id,
        name: `Traveller ${phone}`,
        phone,
        role: "traveller",
        consent: "granted",
      },
      {
        companyId: owner.id,
        name: `Monitor ${phone}`,
        phone: `${phone.slice(0, -1)}9`,
        role: "monitor",
        consent: "granted",
      },
    ])
    .returning();
  const [row] = await harness.db
    .insert(journey)
    .values({
      companyId: owner.id,
      travellerId: people[0]!.id,
      monitorId: people[1]!.id,
      state: "arrived",
      closeReason: "arrived",
      arrivedAt: at,
      startPoint: "Calgary",
      destination: "Red Deer",
    })
    .returning();
  await upsertDeclaredCondition(
    harness.db,
    harness.config,
    row!.companyId,
    row!.id,
    { minutesSlept: 420, physicalCondition: 1, mentalCondition: 2 },
    at,
  );
  return row!.id;
}

/** The job as the worker runs it: as `waycheck_app`, with row-level security on. */
async function purge(): Promise<void> {
  const app = getDb(testDbUrl());
  await createRegistry({ ...harness.deps, db: app.db })["conditions.purge"]({});
}

async function kept(): Promise<string[]> {
  const rows = await harness.db.select().from(declaredCondition);
  return rows.map((row) => row.journeyId).sort();
}

describe("conditions.purge", () => {
  it("deletes every Company's answers past their date and keeps the rest", async () => {
    const { company: first } = await seedFixture(harness.db);
    const [second] = await harness.db
      .insert(company)
      .values({
        name: "Other Co",
        timeZone: "America/Edmonton",
        smsNumber: "+14035550200",
      })
      .returning();
    const old = await finishedJourney(first, "+14035550110", DECLARED);
    const oldElsewhere = await finishedJourney(
      second!,
      "+14035550120",
      DECLARED,
    );
    const recent = await finishedJourney(
      first,
      "+14035550130",
      new Date(DECLARED.getTime() + MS_PER_DAY),
    );

    harness.clock.set(RETAIN_UNTIL);
    await purge();
    expect(await kept()).toEqual([old, oldElsewhere, recent].sort());

    harness.clock.set(new Date(RETAIN_UNTIL.getTime() + 1));
    await purge();
    expect(await kept()).toEqual([recent]);
    expect(
      harness.logs.filter(
        (entry) => entry.msg === "declared answers past their date deleted",
      ),
    ).toEqual([
      expect.objectContaining({ companyId: first.id, count: 1 }),
      expect.objectContaining({ companyId: second!.id, count: 1 }),
    ]);

    // A second run finds nothing left to do.
    await purge();
    expect(await kept()).toEqual([recent]);

    const reported = await selectJourneySummaries(harness.db, sql`true`);
    expect(reported.map((row) => row.journeyId).sort()).toEqual(
      [old, oldElsewhere, recent].sort(),
    );
  });
});

describe("bug reports", () => {
  // protects: a bug report is kept for the retention period and not longer
  // fails_when: an old one survives, a newer one is deleted, or the job cannot
  //   delete as the role the worker connects with
  it("are deleted once older than BUG_REPORT_RETENTION_DAYS", async () => {
    const report = (description: string, age: number) => ({
      description,
      route: "/console/live-board",
      ipAddress: "203.0.113.7",
      createdAt: new Date(DECLARED.getTime() - age),
    });
    const limit = harness.config.bugReportRetentionDays * MS_PER_DAY;
    await harness.db
      .insert(bugReport)
      .values([report("older", limit + 1), report("at the limit", limit)]);

    await purge();

    const left = await harness.db.select().from(bugReport);
    expect(left.map((row) => row.description)).toEqual(["at the limit"]);
    expect(harness.config.bugReportRetentionDays).toBe(90);
  });
});
