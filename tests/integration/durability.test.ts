import { asc, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  insertOutbound,
  recordDeliveryReceipt,
} from "@/server/db/repo/message-log";
import {
  journey,
  messageLog,
  monitorAlert,
  type Journey,
} from "@/server/db/schema";
import type { Deps } from "@/server/deps";
import type { MessagePurpose } from "@/server/domain/report";
import { handleInbound } from "@/server/inbound/handle-inbound";
import { getDb } from "@/server/db/client";
import {
  startBoss,
  type BossHandle,
  type HandlerRegistry,
} from "@/server/jobs/boss";
import { runMessageSweep } from "@/server/jobs/handlers/message-sweep";
import { QUEUE_NAMES, type PendingJob } from "@/server/jobs/queues";
import { createRegistry } from "@/server/jobs/registry";
import {
  handleAlertDeliveryReceipt,
  queueMonitorAlert,
} from "@/server/monitor-alerts";
import { enqueueAll, queueReply, queueText } from "@/server/outbox";

import {
  createHarness,
  seedFixture,
  truncateAll,
  type Fixture,
  type Harness,
  workerTestDbUrl,
  testDbUrl,
} from "./support/harness";

/**
 * card:
 *   protects: the promise that a timer survives the process. A job queued
 *     through real pg-boss is still there after the worker stops, runs exactly
 *     once when a new worker picks it up, and leaves nothing behind for a second
 *     run to send again
 *   fails_when: a job is lost on shutdown, a restarted worker re-sends a message
 *     that already went out, or a queue declared in queues.ts has no handler
 *   no_claim: does not prove pg-boss's own retry timing or its cron, and does
 *     not prove a text reaches a phone (FakeGateway stands in for Twilio). Only
 *     the backlog test runs the polling loop `boss.work` installs; the others
 *     fetch their jobs directly
 */

/** In the past, so every `start_after` a handler writes is already due here. */
const START = new Date("2026-01-05T17:00:00.000Z");

let harness: Harness;
let fixture: Fixture;
let boss: BossHandle;

/**
 * Empties pg-boss's own queue. `truncateAll` only clears Waycheck's tables, and
 * a job left by an earlier test would be counted by the next one.
 */
async function purgeJobs(): Promise<void> {
  await harness.db.execute(sql`truncate table pgboss.job`);
}

async function insertUnderwayJourney(): Promise<Journey> {
  const [row] = await harness.db
    .insert(journey)
    .values({
      companyId: fixture.company.id,
      travellerId: fixture.traveller.id,
      monitorId: fixture.monitor.id,
      state: "underway",
      startPoint: "Calgary",
      destination: "Red Deer",
      plannedDeparture: new Date(START.getTime() - 30 * 60_000),
      expectedArrival: new Date(START.getTime() + 120 * 60_000),
      handsFree: true,
      startedAt: new Date(START.getTime() - 30 * 60_000),
    })
    .returning();
  if (!row) throw new Error("fixture: the Journey insert returned no row");
  return row;
}

/** The deps a worker has: the harness, with jobs going to real pg-boss. */
function workerDeps(): Deps {
  return { ...harness.deps, enqueue: boss.enqueue };
}

beforeEach(async () => {
  harness = createHarness(START);
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
  boss = await startBoss({
    connectionString: workerTestDbUrl(),
    log: harness.log,
  });
  await purgeJobs();
});

afterEach(async () => {
  await boss.stop();
});

describe("a send queue many Companies share", () => {
  const text = (purpose: MessagePurpose, key: string) => ({
    companyId: fixture.company.id,
    personId: fixture.traveller.id,
    purpose,
    body: key,
    dedupeKey: key,
  });

  // protects: a Monitor alert is sent before the replies and ordinary texts that were queued ahead of it, whichever Company they belong to
  // fails_when: the alert, or its job when the sweep queues it again, waits its turn behind them
  // no_claim: does not cover the reply caps (inbound.test.ts)
  it("sends an alert first and replies last", async () => {
    const active = await insertUnderwayJourney();
    const jobs: PendingJob[] = [];
    const now = harness.clock.now();
    await queueReply(
      harness.db,
      jobs,
      text("not_recognized", "reply"),
      now,
      harness.log,
    );
    await queueText(harness.db, jobs, text("arrival_extended", "notice"), now);
    await queueMonitorAlert(
      harness.db,
      jobs,
      {
        companyId: fixture.company.id,
        journeyId: active.id,
        personId: fixture.monitor.id,
        purpose: "monitor_alert_extension_denied",
        originKey: "alert",
        subjectId: active.id,
        arrivalRound: null,
        body: "alert",
      },
      now,
    );
    await enqueueAll(boss.enqueue, jobs);

    const order: string[] = [];
    const record = async (payload: unknown) => {
      const [row] = await harness.db
        .select()
        .from(messageLog)
        .where(eq(messageLog.id, (payload as { messageId: string }).messageId));
      order.push(row!.dedupeKey!);
    };
    while ((await boss.runDue("message.send", record, 1)) > 0);
    expect(order).toEqual(["alert", "notice", "reply"]);

    // Every job is lost and the sweep queues the rows again.
    await purgeJobs();
    order.length = 0;
    harness.clock.advanceMinutes(5);
    await runMessageSweep(workerDeps());
    while ((await boss.runDue("message.send", record, 1)) > 0);
    expect(order[0]).toBe("alert");
  });

  // protects: a backlog is worked off as fast as the provider takes it, and one call that hangs does not hold up the texts behind it
  // fails_when: the worker waits for its next poll after every text, or sends strictly one at a time
  // no_claim: FakeGateway answers at once, so this measures the queue and not Twilio
  it("works off a backlog without waiting for the next poll", async () => {
    let release: () => void = () => undefined;
    const hanging = new Promise<void>((resolve) => (release = resolve));
    const done: unknown[] = [];
    const idle = Object.fromEntries(
      QUEUE_NAMES.map((name) => [name, async () => undefined]),
    ) as unknown as HandlerRegistry;
    for (let i = 0; i < 40; i += 1)
      await boss.enqueue("message.send", { messageId: String(i) });

    await boss.work({
      ...idle,
      "message.send": async (payload) => {
        if ((payload as { messageId: string }).messageId === "0") await hanging;
        else done.push(payload);
      },
    });

    // At one text per two-second poll this would take 80 seconds.
    try {
      await vi.waitFor(() => expect(done).toHaveLength(39), { timeout: 8000 });
    } finally {
      release();
    }
  }, 15_000);
});

describe("the sweep and a queue that is behind", () => {
  it("adds no second job for a row whose job is still waiting", async () => {
    const row = await insertOutbound(
      harness.db,
      {
        companyId: fixture.company.id,
        personId: fixture.traveller.id,
        purpose: "idle_help",
        body: "Text START to begin.",
        dedupeKey: "idle_help:backlog",
      },
      harness.clock.now(),
    );
    await boss.enqueue("message.send", { messageId: row!.id });
    harness.clock.advanceMinutes(5);
    const jobs = async () => {
      const rows = await harness.db.execute<{ n: number }>(
        sql`select count(*)::int as n from pgboss.job where name = 'message.send'`,
      );
      return rows[0]?.n;
    };

    await runMessageSweep(workerDeps());
    await runMessageSweep(workerDeps());
    expect(await jobs()).toBe(1);

    // A job that ran and failed waits out a backoff: the sweep does not.
    await harness.db.execute(sql`update pgboss.job set state = 'retry'`);
    await runMessageSweep(workerDeps());
    await runMessageSweep(workerDeps());
    expect(await jobs()).toBe(2);

    // A lost job is what the sweep is for.
    await purgeJobs();
    await runMessageSweep(workerDeps());
    expect(await jobs()).toBe(1);
  });
});

// protects: the web process queues on the app's login, which may only add jobs
// fails_when: queuing needs a privilege that login does not have
describe("a send-only queue on the app's login", () => {
  it("queues inside and outside a transaction with every option", async () => {
    const sender = await startBoss({
      connectionString: testDbUrl(),
      log: harness.log,
      sendOnly: true,
    });
    try {
      const app = getDb(testDbUrl()).db;
      await app.transaction((tx) =>
        sender.enqueue(
          "message.send",
          { messageId: crypto.randomUUID() },
          { startAfter: harness.clock.now() },
          tx,
        ),
      );
      await sender.enqueue(
        "messaging.check",
        {},
        { singletonKey: "k", debounceSeconds: 60 },
      );
      await sender.enqueue(
        "messaging.check",
        {},
        { singletonKey: "k", debounceSeconds: 60 },
      );
    } finally {
      await sender.stop();
    }

    const [queued] = await harness.db.execute<{ n: number }>(
      sql`select count(*)::int as n from pgboss.job where name in ('message.send', 'messaging.check')`,
    );
    expect(queued?.n).toBe(3);
  });
});

describe("repeated settings saves", () => {
  it("leave at most one check now and one queued per Company", async () => {
    const other = crypto.randomUUID();
    const saves = [...Array<string>(20).fill(fixture.company.id), other];

    for (const companyId of saves) {
      await boss.enqueue(
        "messaging.check",
        { companyId },
        { singletonKey: companyId, debounceSeconds: 60 },
      );
    }

    const rows = await harness.db.execute<{
      company: string;
      jobs: number;
      deferred: number;
    }>(
      sql`select data->>'companyId' as company, count(*)::int as jobs,
            count(*) filter (where start_after > now())::int as deferred
          from pgboss.job where name = 'messaging.check' group by 1`,
    );
    const byCompany = new Map([...rows].map((row) => [row.company, row]));
    const flooded = byCompany.get(fixture.company.id)!;
    // One now and one later, so the last save is still checked. A third when
    // the saves straddle the end of a window.
    expect(flooded.jobs).toBeGreaterThanOrEqual(2);
    expect(flooded.jobs).toBeLessThanOrEqual(3);
    expect(flooded.deferred).toBeGreaterThanOrEqual(1);
    expect(byCompany.get(other)?.jobs).toBe(1);
  });
});

describe("a job outlives the worker that queued it", () => {
  it("runs exactly once after a stop and a restart", async () => {
    // One inbound text, so a real `message.send` job is waiting in the database.
    await handleInbound(workerDeps(), {
      to: fixture.company.smsNumber,
      from: fixture.traveller.phone,
      body: "JOURNEY",
      providerSid: "SM-durability-1",
    });

    const [queuedRow] = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.direction, "outbound"));
    expect(queuedRow?.status).toBe("pending");

    // The worker stops with the job due and nothing sent.
    await boss.stop();
    expect(harness.gateway.sent).toHaveLength(0);

    // A new worker starts against the same database.
    boss = await startBoss({
      connectionString: workerTestDbUrl(),
      log: harness.log,
    });
    const registry = createRegistry(workerDeps());

    expect(await boss.runDue("message.send", registry["message.send"])).toBe(1);
    expect(harness.gateway.sent).toHaveLength(1);
    expect(harness.gateway.sent[0]?.body).toContain("/journey/");

    // Nothing is left for a third run to send.
    expect(await boss.runDue("message.send", registry["message.send"])).toBe(0);
    expect(harness.gateway.sent).toHaveLength(1);

    const [sentRow] = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.id, queuedRow?.id ?? ""));
    expect(sentRow?.status).toBe("sent");
    expect(sentRow?.attempts).toBe(1);
  });

  it("keeps the message queued when the gateway is down, and the sweep gets it out", async () => {
    await handleInbound(workerDeps(), {
      to: fixture.company.smsNumber,
      from: fixture.traveller.phone,
      body: "JOURNEY",
      providerSid: "SM-durability-2",
    });

    const registry = createRegistry(workerDeps());
    harness.gateway.failTimes(1);

    // Invariant 1: the failed attempt is not swallowed. It reaches the test the
    // way it reaches pg-boss, which is what schedules the retry.
    await expect(
      boss.runDue("message.send", registry["message.send"]),
    ).rejects.toThrow();
    expect(harness.gateway.sent).toHaveLength(0);

    const [afterFailure] = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.direction, "outbound"));
    expect(afterFailure?.status).toBe("pending");
    expect(afterFailure?.attempts).toBe(1);
    expect(afterFailure?.error).toBeTruthy();

    // pg-boss holds the retry for JOB_RETRY_DELAY_SECONDS, so nothing is due yet.
    expect(await boss.runDue("message.send", registry["message.send"])).toBe(0);

    // The sweep is the safety net that does not depend on that retry surviving:
    // a pending row older than a minute is queued again, and goes out once.
    harness.clock.advanceMinutes(2);
    await boss.enqueue("message.sweep", {});
    expect(await boss.runDue("message.sweep", registry["message.sweep"])).toBe(
      1,
    );
    expect(await boss.runDue("message.send", registry["message.send"])).toBe(1);
    expect(harness.gateway.sent).toHaveLength(1);

    const [afterSweep] = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.direction, "outbound"));
    expect(afterSweep?.status).toBe("sent");
  });
});

describe("the durable acknowledgement deadline", () => {
  async function linkedSentAttempt(): Promise<{
    readonly alertId: number;
    readonly messageId: string;
    readonly providerSid: string;
  }> {
    const active = await insertUnderwayJourney();
    const [alert] = await harness.db
      .insert(monitorAlert)
      .values({
        companyId: fixture.company.id,
        journeyId: active.id,
        purpose: "monitor_alert_extension_denied",
        originKey: "monitor_alert_extension_denied:durability",
        subjectId: active.id,
        arrivalRound: null,
      })
      .returning();
    const row = await insertOutbound(
      harness.db,
      {
        companyId: fixture.company.id,
        personId: fixture.monitor.id,
        journeyId: active.id,
        purpose: "monitor_alert_extension_denied",
        body: "Waycheck ALERT: a linked durability alert.",
        dedupeKey: "monitor_alert_extension_denied:durability",
        monitorAlert: { id: alert!.id, step: 1 },
      },
      START,
    );
    if (!alert || !row)
      throw new Error("fixture: the linked alert insert returned no row");
    const providerSid = "SM-durability-linked";
    await harness.db
      .update(messageLog)
      .set({ status: "sent", providerSid })
      .where(eq(messageLog.id, row.id));
    return { alertId: alert.id, messageId: row.id, providerSid };
  }

  // protects: the delivery marker and the ACK deadline job commit or roll back together, through pg-boss's Drizzle transaction adapter
  // fails_when: a failed transaction leaves the row delivered, a deadline armed, or a durable job behind
  // no_claim: uses a deliberate throw after enqueue; real network failure is not exercised
  it("rolls the marker and the deadline job back together when the transaction fails", async () => {
    const { alertId, messageId, providerSid } = await linkedSentAttempt();
    const now = harness.clock.now();

    await expect(
      harness.db.transaction(async (tx) => {
        const updated = await recordDeliveryReceipt(
          tx,
          providerSid,
          "delivered",
          null,
          now,
        );
        await handleAlertDeliveryReceipt({
          tx,
          enqueue: boss.enqueue,
          log: harness.log,
          now,
          message: updated!,
          status: "delivered",
        });
        throw new Error("crash after enqueue");
      }),
    ).rejects.toThrow("crash after enqueue");

    const [row] = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.id, messageId));
    expect(row?.status).toBe("sent");
    const [alert] = await harness.db
      .select()
      .from(monitorAlert)
      .where(eq(monitorAlert.id, alertId));
    expect(alert?.everDelivered).toBe(false);
    expect(alert?.ackDueAt).toBeNull();
    const jobs = await harness.db.execute<{ id: string }>(
      sql`select id from pgboss.job where name = 'alert.ack-timeout'`,
    );
    expect(jobs).toHaveLength(0);
  });

  // protects: one durable deadline job survives a worker restart and running it twice advances the alert exactly once
  // fails_when: the saved start_after differs from the persisted ACK due time, a restart loses the job, or draining it twice places two calls
  // no_claim: the historical FixedClock is what makes start_after already due in database time, as in full-journey.test.ts
  it("keeps one durable deadline across a restart and drains it twice without a second voice attempt", async () => {
    const { alertId, messageId, providerSid } = await linkedSentAttempt();
    const now = harness.clock.now();

    await harness.db.transaction(async (tx) => {
      const updated = await recordDeliveryReceipt(
        tx,
        providerSid,
        "delivered",
        null,
        now,
      );
      await handleAlertDeliveryReceipt({
        tx,
        enqueue: boss.enqueue,
        log: harness.log,
        now,
        message: updated!,
        status: "delivered",
      });
    });

    const [armed] = await harness.db
      .select()
      .from(monitorAlert)
      .where(eq(monitorAlert.id, alertId));
    const due = armed?.ackDueAt;
    if (!due) throw new Error("the ACK deadline was not armed");
    const jobs = await harness.db.execute<{ data: unknown; start_after: Date }>(
      sql`select data, start_after from pgboss.job where name = 'alert.ack-timeout'`,
    );
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.data).toEqual({ alertId, messageId });
    expect(new Date(jobs[0]!.start_after).getTime()).toBe(due.getTime());

    // The worker stops before the deadline runs; the job waits in the database.
    await boss.stop();
    boss = await startBoss({
      connectionString: workerTestDbUrl(),
      log: harness.log,
    });
    const registry = createRegistry(workerDeps());
    harness.clock.set(due);

    expect(
      await boss.runDue("alert.ack-timeout", registry["alert.ack-timeout"], 1),
    ).toBe(1);
    expect(
      await boss.runDue("alert.ack-timeout", registry["alert.ack-timeout"], 1),
    ).toBe(0);

    const attempts = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.monitorAlertId, alertId))
      .orderBy(asc(messageLog.monitorAlertStep));
    expect(attempts).toHaveLength(2);
    expect(attempts[1]?.monitorAlertStep).toBe(2);
    expect(attempts[1]?.channel).toBe("voice");
    expect(attempts[1]?.status).toBe("pending");

    // The queued voice attempt goes out once; draining again places no second call.
    expect(await boss.runDue("message.send", registry["message.send"], 1)).toBe(
      1,
    );
    expect(await boss.runDue("message.send", registry["message.send"], 1)).toBe(
      0,
    );
    expect(harness.gateway.calls).toHaveLength(1);
    const after = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.monitorAlertId, alertId));
    expect(after).toHaveLength(2);
  });

  // protects: a job whose start_after is in the future is not fetched early
  // fails_when: pg-boss hands out a job before its start_after
  // no_claim: does not test the polling loop, only fetch timing against database now
  it("does not fetch a job scheduled in the future", async () => {
    const future = new Date(Date.now() + 60 * 60_000);
    await boss.enqueue(
      "alert.notify-exhausted",
      { alertId: 1 },
      { startAfter: future },
    );
    const registry = createRegistry(workerDeps());
    expect(
      await boss.runDue(
        "alert.notify-exhausted",
        registry["alert.notify-exhausted"],
        1,
      ),
    ).toBe(0);
  });
});
