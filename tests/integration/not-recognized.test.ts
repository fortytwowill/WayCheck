import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { messageLog, person } from "@/server/db/schema";
import {
  approverNothingWaiting,
  idleHelp,
  monitorHelp,
  monitorNothingWaiting,
} from "@/server/domain/messages";
import { handleInbound } from "@/server/inbound/handle-inbound";

import {
  createHarness,
  seedFixture,
  truncateAll,
  type Fixture,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: an enrolled person whose text Waycheck cannot act on is told so
 *   fails_when: such a text gets silence, or a number that is not enrolled is
 *     answered
 *   no_claim: does not cover the unreadable answers inside a declaration, an
 *     open Journey or an Approval question; their own suites do
 */

const APPROVER = "+14035550199";

let harness: Harness;
let fixture: Fixture;
let sid = 0;

beforeEach(async () => {
  harness = createHarness(new Date("2026-07-15T16:00:00.000Z"));
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
});

async function answersTo(from: string, body: string): Promise<string[]> {
  sid += 1;
  await handleInbound(harness.deps, {
    to: fixture.company.smsNumber,
    from,
    body,
    providerSid: `SMNR${String(sid)}`,
  });
  const rows = await harness.db
    .select()
    .from(messageLog)
    .where(eq(messageLog.direction, "outbound"));
  await harness.db
    .delete(messageLog)
    .where(eq(messageLog.direction, "outbound"));
  return rows.map((row) => row.body);
}

describe("a text Waycheck cannot act on", () => {
  it("answers a Traveller with no Journey every time", async () => {
    const from = fixture.traveller.phone;
    expect(await answersTo(from, "hello")).toEqual([idleHelp()]);
    expect(await answersTo(from, "hello")).toEqual([idleHelp()]);
  });

  it("answers a Monitor for other words", async () => {
    const from = fixture.monitor.phone;
    expect(await answersTo(from, "ACK 3")).toEqual([monitorHelp()]);
    expect(await answersTo(from, "thanks")).toEqual([monitorHelp()]);
  });

  it("tells a Monitor when an ACK has no alert to take", async () => {
    expect(await answersTo(fixture.monitor.phone, "ack")).toEqual([
      monitorNothingWaiting(),
    ]);
  });

  it("answers an Approver with nothing waiting", async () => {
    await harness.db.insert(person).values({
      companyId: fixture.company.id,
      name: "Alex Approver",
      phone: APPROVER,
      role: "approver",
      consent: "granted",
    });
    expect(await answersTo(APPROVER, "yes")).toEqual([
      approverNothingWaiting(),
    ]);
  });

  it("never answers a number that is not enrolled", async () => {
    expect(await answersTo("+14035550177", "hello")).toEqual([]);
  });
});
