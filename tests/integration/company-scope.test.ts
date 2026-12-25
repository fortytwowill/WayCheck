import { beforeEach, describe, expect, it } from "vitest";

import {
  getDb,
  runWithCompanyContext,
  setCompanyContext,
  withCompanyScope,
} from "@/server/db/client";
import { company, person } from "@/server/db/schema";

import {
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
