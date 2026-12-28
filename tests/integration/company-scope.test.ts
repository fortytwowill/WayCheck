import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  getDb,
  runWithCompanyContext,
  setCompanyContext,
  withCompanyScope,
} from "@/server/db/client";
import { company, person } from "@/server/db/schema";

import {
  appConnectionPids,
  seedFixture,
  testDb,
  testDbUrl,
  truncateAll,
} from "./support/harness";

/**
 * card:
 *   protects: a request's Company context is its own: the gate of one request
 *     never decides what another reads
 *   fails_when: a wrapped handler inherits an enclosing context, or two requests
 *     running at once read each other's rows
 *   no_claim: does not prove every route is wrapped
 */

const owner = testDb();
const app = getDb(testDbUrl()).db;
const names = async () =>
  (await app.select({ name: person.name }).from(person))
    .map((row) => row.name)
    .sort();

let ours: string;
let theirs: string;

beforeEach(async () => {
  await truncateAll(owner);
  ours = (await seedFixture(owner)).company.id;
  const [other] = await owner
    .insert(company)
    .values({
      name: "Other Co",
      timeZone: "America/Edmonton",
      smsNumber: "+14035550900",
    })
    .returning();
  theirs = other!.id;
  await owner.insert(person).values({
    companyId: theirs,
    name: "Other Traveller",
    phone: "+14035550901",
    role: "traveller",
    consent: "granted",
  });
});

describe("a wrapped route handler", () => {
  it("reads only its own Company while another request runs", async () => {
    let bothSet: () => void;
    const gate = new Promise<void>((resolve) => (bothSet = resolve));
    let set = 0;
    const handler = withCompanyScope(async (companyId: string) => {
      await Promise.resolve();
      setCompanyContext(companyId);
      if (++set === 2) bothSet();
      await gate;
      return names();
    });

    const [a, b] = await Promise.all([handler(ours), handler(theirs)]);

    expect(a).toEqual(["Morgan Monitor", "Taylor Traveller"]);
    expect(b).toEqual(["Other Traveller"]);
  });

  it("starts with no Company inside a context that has one", async () => {
    const publicRoute = withCompanyScope(names);

    expect(await runWithCompanyContext(ours, publicRoute)).toEqual([]);
  });
});

describe("the Company pools", () => {
  // protects: serving many Companies one after another keeps few connections open, so one process cannot use up the database for all of them
  // fails_when: a pool that was put aside keeps its connections, or a transaction running on it is cut off
  // no_claim: does not bound how many requests run at the same moment
  it("closes the connections of a pool it puts aside, once its work is done", async () => {
    const before = await appConnectionPids(owner);
    let finish: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (finish = resolve));
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => (started = resolve));
    const slow = runWithCompanyContext(ours, () =>
      app.transaction(async (tx) => {
        await tx.execute(sql`select 1`);
        started();
        await held;
        return (await tx.select({ name: person.name }).from(person)).length;
      }),
    );
    await running;

    for (let i = 0; i < 30; i += 1) {
      await runWithCompanyContext(randomUUID(), () =>
        app.execute(sql`select 1`),
      );
    }

    await vi.waitFor(async () => {
      const opened = [...(await appConnectionPids(owner))].filter(
        (pid) => !before.has(pid),
      );
      // Eight pools in use, and the one still finishing.
      expect(opened.length).toBeLessThanOrEqual(9);
    });
    finish();
    expect(await slow).toBe(2);
  });
});
