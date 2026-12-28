import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { messageLog, person } from "@/server/db/schema";
import { handleInbound } from "@/server/inbound/handle-inbound";

import { monitorHelp } from "@/server/domain/messages";

import {
  createHarness,
  seedFixture,
  truncateAll,
  type Fixture,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: the gate every inbound text passes. Only an enrolled, consenting
 *     Traveller gets an answer, and a text is acted on exactly once however many
 *     times the provider delivers it
 *   fails_when: an unknown number gets a reply, an unmasked number reaches a log
 *     line, a replayed provider SID is processed twice, or a Monitor's text is
 *     treated as a Traveller's answer
 *   no_claim: does not prove Twilio's signature check (a later child issue) and
 *     does not prove the declaration flow itself; that is declaration.test.ts
 */

const START = new Date("2026-07-15T16:00:00.000Z");

let harness: Harness;
let fixture: Fixture;
let sid = 0;

beforeEach(async () => {
  harness = createHarness(START);
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
  sid = 0;
});

function nextSid(): string {
  sid += 1;
  return `SM${String(sid).padStart(4, "0")}`;
}

async function inbound(from: string, body: string, providerSid = nextSid()) {
  return handleInbound(harness.deps, {
    to: fixture.company.smsNumber,
    from,
    body,
    providerSid,
  });
}

async function outboundRows() {
  return harness.db
    .select()
    .from(messageLog)
    .where(eq(messageLog.direction, "outbound"));
}

describe("texts that are still waiting to be sent", () => {
  async function backlog(personId: string, count: number) {
    await harness.db.insert(messageLog).values(
      Array.from({ length: count }, (_, i) => ({
        companyId: fixture.company.id,
        personId,
        direction: "outbound" as const,
        purpose: "idle_help",
        body: "waiting",
        status: "pending" as const,
        dedupeKey: `backlog:${personId}:${String(i)}`,
        createdAt: START,
      })),
    );
  }

  it("stops answering one phone once thirty replies to it are unsent", async () => {
    for (let i = 0; i < 35; i += 1) {
      await inbound(fixture.traveller.phone, "hello");
    }

    expect(harness.enqueued).toHaveLength(30);
  });

  // protects: a Monitor's ACK with no alert waiting is answered under the same limit as any other text
  // fails_when: the thirty-first unsent answer is queued
  // no_claim: an ACK that stops an alert is always answered (monitor-alert.test.ts)
  it("stops answering a Monitor's needless ACKs once thirty are unsent", async () => {
    for (let i = 0; i < 35; i += 1) {
      await inbound(fixture.monitor.phone, "ACK");
    }

    expect(harness.enqueued).toHaveLength(30);
  });

  it("stops answering every phone of a Company with sixty unsent texts", async () => {
    await backlog(fixture.monitor.id, 60);

    await inbound(fixture.traveller.phone, "hello");

    expect(harness.enqueued).toHaveLength(0);
  });
});

describe("one phone that never stops texting", () => {
  // protects: each reply is a text the Company pays for, so one phone earns a fixed number in an hour
  // fails_when: replies go on without end because each one is sent before the next text comes
  // no_claim: alerts to the Monitor are not replies and are not counted
  it("is answered sixty times in an hour, and again in the next", async () => {
    for (let i = 0; i < 65; i += 1) {
      await inbound(fixture.traveller.phone, "hello");
      await harness.db
        .update(messageLog)
        .set({ status: "sent" })
        .where(eq(messageLog.status, "pending"));
    }
    expect(await outboundRows()).toHaveLength(60);
    expect(
      harness.logs.filter((line) => line.msg.startsWith("reply not sent")),
    ).toHaveLength(5);

    harness.clock.advanceMinutes(61);
    await inbound(fixture.traveller.phone, "hello");
    expect(await outboundRows()).toHaveLength(61);
  });
});

describe("a sender Waycheck does not know", () => {
  it("gets no reply, and the number never reaches a log line in full", async () => {
    const stranger = "+14035550999";

    const result = await inbound(stranger, "JOURNEY");

    expect(result).toEqual({ handled: false, reason: "unknown_sender" });
    expect(await outboundRows()).toHaveLength(0);
    expect(harness.gateway.sent).toHaveLength(0);
    expect(harness.enqueued).toHaveLength(0);

    const printed = JSON.stringify(harness.logs);
    expect(printed).not.toContain(stranger);
    expect(printed).toContain("***0999");
  });

  // protects: a stranger's text leaves a record without its words, and the record still stops a redelivery
  // fails_when: the words are stored, no row is written, or the same provider SID makes a second row
  // no_claim: does not cover rows written before this rule, or the provider's own records
  it("is recorded without the words, once per provider SID", async () => {
    const stranger = "+14035550999";
    await inbound(stranger, "a private message", "SMSTRANGER");
    const again = await inbound(stranger, "a private message", "SMSTRANGER");

    expect(again).toEqual({ handled: false, reason: "duplicate" });
    const rows = await harness.db.select().from(messageLog);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      companyId: fixture.company.id,
      personId: null,
      direction: "inbound",
      status: "received",
      providerSid: "SMSTRANGER",
      body: "",
    });
    expect(rows[0]?.createdAt.toISOString()).toBe(START.toISOString());
    expect(JSON.stringify(harness.logs)).not.toContain("a private message");
    expect(harness.enqueued).toHaveLength(0);
  });

  it("is logged, so a wrong number is visible rather than silent", async () => {
    await inbound("+14035550999", "JOURNEY");
    expect(harness.logs.some((record) => record.level === "info")).toBe(true);
  });

  it("gets no reply when the text arrives at a number no Company owns", async () => {
    const result = await handleInbound(harness.deps, {
      to: "+14035559999",
      from: fixture.traveller.phone,
      body: "JOURNEY",
      providerSid: nextSid(),
    });

    expect(result).toEqual({ handled: false, reason: "unknown_sender" });
    expect(await outboundRows()).toHaveLength(0);
  });
});

describe("a text the provider delivers twice", () => {
  it("is processed once: no second Journey and no second reply", async () => {
    const providerSid = "SMREPLAY";

    const first = await inbound(
      fixture.traveller.phone,
      "JOURNEY",
      providerSid,
    );
    const before = await outboundRows();

    const second = await inbound(
      fixture.traveller.phone,
      "JOURNEY",
      providerSid,
    );

    expect(first.handled).toBe(true);
    expect(second).toEqual({ handled: false, reason: "duplicate" });
    expect(await outboundRows()).toHaveLength(before.length);

    const inboundRows = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.direction, "inbound"));
    expect(inboundRows).toHaveLength(1);
  });
});

describe("a Monitor texting in", () => {
  it("is not acted on, and is told what Waycheck can read", async () => {
    const result = await inbound(fixture.monitor.phone, "OK");

    expect(result).toEqual({ handled: false, reason: "not_a_traveller" });
    expect((await outboundRows()).map((row) => row.body)).toEqual([
      monitorHelp(),
    ]);

    const inboundRows = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.direction, "inbound"));
    expect(inboundRows).toHaveLength(1);
    expect(inboundRows[0]?.personId).toBe(fixture.monitor.id);
  });
});

describe("a Traveller who has not consented", () => {
  it("gets no reply, because Waycheck may not monitor them yet", async () => {
    await harness.db
      .update(person)
      .set({ consent: "pending" })
      .where(eq(person.id, fixture.traveller.id));

    const result = await inbound(fixture.traveller.phone, "JOURNEY");

    expect(result).toEqual({ handled: false, reason: "no_consent" });
    expect(await outboundRows()).toHaveLength(0);
    expect(harness.logs.some((record) => record.level === "warn")).toBe(true);
  });
});

describe("the inbound row itself", () => {
  // protects: a signed request cannot store more words than a text message holds
  // fails_when: a longer body is kept whole
  // no_claim: does not limit how many texts one phone may send
  it("keeps no more of a text than an SMS can hold", async () => {
    await inbound(fixture.traveller.phone, "x".repeat(60_000));

    const [row] = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.direction, "inbound"));
    expect(row?.body).toHaveLength(1600);
  });

  it("records the text against the person, at the clock instant", async () => {
    await inbound(fixture.traveller.phone, "JOURNEY", "SMKEEP");

    const [row] = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.providerSid, "SMKEEP"));

    expect(row?.direction).toBe("inbound");
    expect(row?.status).toBe("received");
    expect(row?.personId).toBe(fixture.traveller.id);
    expect(row?.companyId).toBe(fixture.company.id);
    expect(row?.body).toBe("JOURNEY");
    expect(row?.createdAt.toISOString()).toBe(START.toISOString());
  });
});
