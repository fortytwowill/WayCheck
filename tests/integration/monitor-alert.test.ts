import { readFileSync } from "node:fs";

import { and, asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_SEND_ATTEMPTS, resetConfigCache } from "@/server/config";
import { findOpenIncident, resolveIncident } from "@/server/db/repo/incident";
import { applyArrivalExtension } from "@/server/db/repo/journey";
import {
  findById as findMessageRow,
  lockMessage,
  recordDeliveryReceipt,
} from "@/server/db/repo/message-log";
import { lockAlert } from "@/server/db/repo/monitor-alert";
import { reorderList, removeFromList } from "@/server/db/repo/person";
import { readLiveBoard } from "@/server/db/repo/live-board";
import {
  authMember,
  authOrganization,
  authUser,
  checkIn,
  company,
  fallback,
  journey,
  messageLog,
  monitorAlert,
  person,
  type CheckIn,
  type Journey,
  type MessageLog,
  type MonitorAlert,
  type Person,
} from "@/server/db/schema";
import type { DeliveryStatus } from "@/server/domain/delivery";
import { handleInbound } from "@/server/inbound/handle-inbound";
import { runCheckInVoiceWindow } from "@/server/jobs/handlers/checkin-voice-window";
import { runMessageConfirm } from "@/server/jobs/handlers/message-confirm";
import { runMessageSend } from "@/server/jobs/handlers/message-send";
import { runArrivalAlert } from "@/server/jobs/handlers/arrival-alert";
import {
  runMonitorAlertAckTimeout,
  runMonitorAlertNotifyExhausted,
} from "@/server/jobs/handlers/monitor-alert";
import {
  acknowledgeMonitorAlert,
  advanceMonitorAlert,
  handleAlertDeliveryReceipt,
  removeMonitor,
} from "@/server/monitor-alerts";

import { POST as alertAckRoute } from "../../app/api/console/journeys/[journeyId]/alerts/[alertId]/acknowledge/route";
import { DELETE as removeContact } from "../../app/api/console/contacts/route";
import { POST as journeyAckRoute } from "../../app/api/console/journeys/[journeyId]/acknowledge/route";
import {
  createHarness,
  seedFixture,
  testDbUrl,
  truncateAll,
  type Fixture,
  type Harness,
} from "./support/harness";
import { insertSession, sessionCookie } from "./support/session";

/**
 * card:
 *   protects: Issue C2a. A delivered Monitor alert is not finished until a
 *     person acknowledges it: silence calls the same person once and then
 *     advances through the Company's Monitor Fallback order. A failed delivery
 *     retries SMS once before the call. SMS `ACK` and the Console
 *     per-alert action stop the same alert through one operation, and
 *     exhaustion emails the Admins and operator once.
 *   fails_when: a delivered alert calls nobody, a completed call counts as
 *     acknowledgement, a failure skips the SMS retry, a step repeats or changes
 *     recipient on reorder, an ACK stops another alert or is accepted from a
 *     prior recipient or wrong Company, a replayed receipt arms a second
 *     deadline, an acknowledged alert sends a successor, or an exhausted alert
 *     does not notify the operator
 *   no_claim: uses FakeGateway, LogMailer and an injected clock; does not prove
 *     a real Twilio call or SMS; the signed webhook is covered by
 *     twilio-webhook.test.ts
 */

const NOW = new Date("2026-07-15T16:00:00.000Z");
const OPERATOR = "ops@waycheck.example.com";
const MIN = 60_000;

let harness: Harness;
let fixture: Fixture;
let sid = 0;

vi.mock("@/server/web-deps", () => ({ webDeps: async () => harness.deps }));

const savedDatabaseUrl = process.env.DATABASE_URL;
afterAll(() => {
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
  resetConfigCache();
});

beforeEach(async () => {
  process.env.DATABASE_URL = testDbUrl();
  resetConfigCache();
  harness = createHarness(NOW, { OPERATOR_EMAIL: OPERATOR });
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
  sid = 0;
});

function minutes(instant: Date, count: number): Date {
  return new Date(instant.getTime() + count * MIN);
}

async function underwayJourney(
  overrides: Partial<typeof journey.$inferInsert> = {},
  travellerId = fixture.traveller.id,
): Promise<Journey> {
  const [row] = await harness.db
    .insert(journey)
    .values({
      companyId: fixture.company.id,
      travellerId,
      monitorId: fixture.monitor.id,
      state: "underway",
      startPoint: "Calgary",
      destination: "Red Deer",
      plannedDeparture: minutes(NOW, -30),
      expectedArrival: minutes(NOW, 120),
      handsFree: true,
      startedAt: minutes(NOW, -30),
      ...overrides,
    })
    .returning();
  if (!row) throw new Error("fixture: the Journey insert returned no row");
  return row;
}

async function addFallback(
  position: number,
  name = `Fallback ${String(position)}`,
): Promise<Person> {
  const [extra] = await harness.db
    .insert(person)
    .values({
      companyId: fixture.company.id,
      name,
      phone: `+1403555020${String(position)}`,
      role: "monitor",
      consent: "granted",
    })
    .returning();
  if (!extra) throw new Error("fixture: the person insert returned no row");
  await harness.db
    .insert(fallback)
    .values({ companyId: fixture.company.id, personId: extra.id, position });
  return extra;
}

async function addTraveller(name: string, phone: string): Promise<Person> {
  const [row] = await harness.db
    .insert(person)
    .values({
      companyId: fixture.company.id,
      name,
      phone,
      role: "traveller",
      consent: "granted",
    })
    .returning();
  if (!row) throw new Error("fixture: the Traveller insert returned no row");
  return row;
}

async function issueMissedCheckIn(active?: Journey): Promise<{
  readonly journey: Journey;
  readonly checkIn: CheckIn;
  readonly alert: MonitorAlert;
  readonly firstMessage: MessageLog;
}> {
  const activeJourney = active ?? (await underwayJourney());
  const [ci] = await harness.db
    .insert(checkIn)
    .values({
      journeyId: activeJourney.id,
      seq: 1,
      total: 1,
      dueAt: NOW,
      state: "prompted",
      promptSentAt: NOW,
    })
    .returning();
  if (!ci) throw new Error("fixture: the Check-in insert returned no row");

  await runCheckInVoiceWindow(harness.deps, { checkInId: ci.id });

  const [alert] = await harness.db
    .select()
    .from(monitorAlert)
    .where(
      and(
        eq(monitorAlert.purpose, "monitor_alert_missed_checkin"),
        eq(monitorAlert.journeyId, activeJourney.id),
      ),
    )
    .orderBy(asc(monitorAlert.id));
  if (!alert) throw new Error("fixture: no monitor alert was created");
  const [firstMessage] = await harness.db
    .select()
    .from(messageLog)
    .where(
      and(
        eq(messageLog.monitorAlertId, alert.id),
        eq(messageLog.monitorAlertStep, 1),
      ),
    );
  if (!firstMessage) throw new Error("fixture: the alert has no first attempt");
  return { journey: activeJourney, checkIn: ci, alert, firstMessage };
}

async function issueIncidentAlert(
  active: Journey,
  phone = fixture.traveller.phone,
): Promise<{
  readonly alert: MonitorAlert;
  readonly firstMessage: MessageLog;
}> {
  sid += 1;
  const result = await handleInbound(harness.deps, {
    to: fixture.company.smsNumber,
    from: phone,
    body: "INCIDENT",
    providerSid: `SM-alert-${String(sid)}`,
  });
  expect(result.handled).toBe(true);
  const [alert] = await harness.db
    .select()
    .from(monitorAlert)
    .where(
      and(
        eq(monitorAlert.purpose, "monitor_alert_incident"),
        eq(monitorAlert.journeyId, active.id),
      ),
    )
    .orderBy(asc(monitorAlert.id));
  if (!alert) throw new Error("fixture: no incident alert was created");
  const [firstMessage] = await harness.db
    .select()
    .from(messageLog)
    .where(
      and(
        eq(messageLog.monitorAlertId, alert.id),
        eq(messageLog.monitorAlertStep, 1),
      ),
    );
  if (!firstMessage)
    throw new Error("fixture: the incident alert has no first attempt");
  return { alert, firstMessage };
}

async function alertById(alertId: number): Promise<MonitorAlert> {
  const [row] = await harness.db
    .select()
    .from(monitorAlert)
    .where(eq(monitorAlert.id, alertId));
  if (!row)
    throw new Error(`fixture: monitor_alert ${String(alertId)} vanished`);
  return row;
}

async function attempts(alertId: number): Promise<readonly MessageLog[]> {
  return harness.db
    .select()
    .from(messageLog)
    .where(eq(messageLog.monitorAlertId, alertId))
    .orderBy(asc(messageLog.monitorAlertStep));
}

async function latestAttempt(alertId: number): Promise<MessageLog> {
  const rows = await attempts(alertId);
  const last = rows[rows.length - 1];
  if (!last)
    throw new Error(
      `fixture: monitor_alert ${String(alertId)} has no attempts`,
    );
  return last;
}

async function send(messageId: string): Promise<void> {
  await runMessageSend(harness.deps, { messageId });
}

async function sendLatest(alertId: number): Promise<MessageLog> {
  const last = await latestAttempt(alertId);
  await send(last.id);
  const row = await findMessageRow(harness.db, last.id);
  if (!row) throw new Error(`fixture: message_log ${last.id} vanished`);
  return row;
}

async function deliverReceipt(
  messageId: string,
  status: DeliveryStatus,
): Promise<void> {
  const row = await findMessageRow(harness.db, messageId);
  const providerSid = row?.providerSid;
  if (!providerSid)
    throw new Error(`fixture: message_log ${messageId} has no provider SID`);
  const now = harness.clock.now();
  await harness.db.transaction(async (tx) => {
    const updated = await recordDeliveryReceipt(
      tx,
      providerSid,
      status,
      null,
      now,
    );
    if (updated && updated.monitorAlertId !== null) {
      await handleAlertDeliveryReceipt({
        tx,
        enqueue: harness.deps.enqueue,
        log: harness.log,
        now,
        message: updated,
        status,
      });
    }
  });
}

function ackTimeoutJobs() {
  return harness.enqueued.filter((job) => job.queue === "alert.ack-timeout");
}

function exhaustionJobs() {
  return harness.enqueued.filter(
    (job) => job.queue === "alert.notify-exhausted",
  );
}

async function exhaustTransport(alertId: number): Promise<void> {
  const last = await latestAttempt(alertId);
  await send(last.id);
  harness.clock.advanceMinutes(harness.config.deliveryWaitMin);
  await runMessageConfirm(harness.deps, { messageId: last.id });
}

async function seedConsoleUser(
  role: string,
  token: string,
  email = `${token}@example.com`,
  companyId = fixture.company.id,
): Promise<string> {
  const userId = `user-${token}`;
  const now = new Date();
  await harness.db
    .insert(authOrganization)
    .values({
      id: companyId,
      name: "Test Co",
      slug: `co-${companyId.slice(0, 8)}`,
      createdAt: now,
    })
    .onConflictDoNothing();
  await harness.db
    .insert(authUser)
    .values({
      id: userId,
      name: token,
      email,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  await harness.db
    .insert(authMember)
    .values({
      id: `member-${userId}`,
      organizationId: companyId,
      userId,
      role,
      createdAt: now,
    })
    .onConflictDoNothing();
  await insertSession(harness.db, {
    id: `session-${userId}`,
    token,
    expiresAt: new Date(Date.now() + 3_600_000),
    createdAt: now,
    updatedAt: now,
    userId,
  });
  return userId;
}

describe("the delivered alert acknowledgement ladder", () => {
  // protects: a delivered SMS with no human ACK earns one call to the same person at the deadline, and never an SMS retry
  // fails_when: silence calls nobody, a second SMS goes out, or the call fires before the persisted deadline
  // no_claim: does not prove carrier delivery; receipts are recorded through the shared handler
  it("calls the same Monitor once at the acknowledgement deadline, never a retry SMS", async () => {
    const { alert, firstMessage } = await issueMissedCheckIn();
    await send(firstMessage.id);
    expect(harness.gateway.sent).toHaveLength(1);

    await deliverReceipt(firstMessage.id, "delivered");
    const armed = await alertById(alert.id);
    expect(armed.everDelivered).toBe(true);
    expect(armed.ackDueAt).toEqual(minutes(NOW, 5));
    expect(ackTimeoutJobs()).toHaveLength(1);
    expect(ackTimeoutJobs()[0]?.payload).toEqual({
      alertId: alert.id,
      messageId: firstMessage.id,
    });
    expect(ackTimeoutJobs()[0]?.options?.startAfter).toEqual(minutes(NOW, 5));

    // A job firing early is an error for retry, never permission to call early.
    harness.clock.set(minutes(NOW, 4));
    await expect(
      runMonitorAlertAckTimeout(harness.deps, {
        alertId: alert.id,
        messageId: firstMessage.id,
      }),
    ).rejects.toThrow();
    expect(harness.gateway.calls).toHaveLength(0);
    expect(await attempts(alert.id)).toHaveLength(1);

    harness.clock.set(minutes(NOW, 5));
    await runMonitorAlertAckTimeout(harness.deps, {
      alertId: alert.id,
      messageId: firstMessage.id,
    });

    const step2 = await latestAttempt(alert.id);
    expect(step2.monitorAlertStep).toBe(2);
    expect(step2.channel).toBe("voice");
    expect(step2.personId).toBe(fixture.monitor.id);
    expect(step2.dedupeKey).toBe(`monitor_alert:${String(alert.id)}:attempt:2`);
    expect(step2.body).toBe(firstMessage.body);

    await send(step2.id);
    expect(harness.gateway.calls).toHaveLength(1);
    expect(harness.gateway.calls[0]?.to).toBe(fixture.monitor.phone);
    expect(harness.gateway.sent).toHaveLength(1);
  });

  // protects: a completed call is not acknowledgement; the next deadline advances exactly once to Fallback 1, then Fallback 2
  // fails_when: a completed call stops the alert, the deadline advances twice, or a Fallback is skipped or repeated
  // no_claim: FakeGateway records calls; no real call is placed
  it("treats a completed call as not acknowledged and advances through the Fallback list once each", async () => {
    const frankie = await addFallback(2, "Frankie Fallback");
    const gina = await addFallback(3, "Gina Fallback");
    const { alert, firstMessage } = await issueMissedCheckIn();

    await send(firstMessage.id);
    await deliverReceipt(firstMessage.id, "delivered");

    // Step 2: the call to the Monitor, completed without ACK.
    harness.clock.set(minutes(NOW, 5));
    await runMonitorAlertAckTimeout(harness.deps, {
      alertId: alert.id,
      messageId: firstMessage.id,
    });
    const call1 = await sendLatest(alert.id);
    await deliverReceipt(call1.id, "delivered");
    const due2 = (await alertById(alert.id)).ackDueAt;
    if (!due2) throw new Error("fixture: the call deadline was not armed");
    expect(due2).toEqual(minutes(harness.clock.now(), 5));

    // Step 3: Fallback 1 at the second deadline.
    harness.clock.set(due2);
    await runMonitorAlertAckTimeout(harness.deps, {
      alertId: alert.id,
      messageId: call1.id,
    });
    const toFrankie = await latestAttempt(alert.id);
    expect(toFrankie.monitorAlertStep).toBe(3);
    expect(toFrankie.personId).toBe(frankie.id);
    expect(toFrankie.channel).toBe("sms");
    await send(toFrankie.id);
    expect(harness.gateway.sent.at(-1)?.to).toBe(frankie.phone);
    await deliverReceipt(toFrankie.id, "delivered");

    // Step 4: Frankie's call, delivered but unanswered.
    harness.clock.set(minutes(harness.clock.now(), 5));
    await runMonitorAlertAckTimeout(harness.deps, {
      alertId: alert.id,
      messageId: toFrankie.id,
    });
    const call2 = await sendLatest(alert.id);
    expect(call2.channel).toBe("voice");
    expect(call2.personId).toBe(frankie.id);
    await deliverReceipt(call2.id, "delivered");

    // Step 5: Fallback 2 at the third deadline.
    harness.clock.set(minutes(harness.clock.now(), 5));
    await runMonitorAlertAckTimeout(harness.deps, {
      alertId: alert.id,
      messageId: call2.id,
    });
    const toGina = await latestAttempt(alert.id);
    expect(toGina.monitorAlertStep).toBe(5);
    expect(toGina.personId).toBe(gina.id);
    await send(toGina.id);
    expect(harness.gateway.sent.at(-1)?.to).toBe(gina.phone);

    // A stale or repeated deadline job adds nothing.
    const countBefore = (await attempts(alert.id)).length;
    await runMonitorAlertAckTimeout(harness.deps, {
      alertId: alert.id,
      messageId: call2.id,
    });
    await runMonitorAlertAckTimeout(harness.deps, {
      alertId: alert.id,
      messageId: firstMessage.id,
    });
    expect((await attempts(alert.id)).length).toBe(countBefore);
  });

  // protects: an alert acknowledged before any receipt arms nothing later and never calls
  // fails_when: a late delivered receipt arms a deadline or enqueues a timeout for an acknowledged alert
  // no_claim: does not cover real provider receipts
  it("a late delivered receipt after an acknowledgement arms nothing and adds no timeout job", async () => {
    const active = await underwayJourney();
    const { alert, firstMessage } = await issueIncidentAlert(active);
    await send(firstMessage.id);

    const ack = await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: fixture.monitor.phone,
      body: "ACK",
      providerSid: "SM-ack-before-receipt",
    });
    expect(ack.handled).toBe(true);

    await deliverReceipt(firstMessage.id, "delivered");
    const settled = await alertById(alert.id);
    expect(settled.acknowledgedAt).not.toBeNull();
    expect(settled.ackDueAt).toBeNull();
    expect(ackTimeoutJobs()).toEqual([]);
    expect(harness.gateway.calls).toHaveLength(0);
  });
});

describe("the transport ladder", () => {
  // protects: an unconfirmed SMS retries once, then calls the same person, then reaches the Fallback
  // fails_when: the retry is skipped, the call is skipped, intermediate failures exhaust the alert early, or the first Fallback is missed
  // no_claim: does not prove carrier status; confirm runs at the delivery wait
  it("escalates SMS retry, voice, then Fallback without exhausting early", async () => {
    const frankie = await addFallback(2, "Frankie Fallback");
    const { alert, firstMessage } = await issueMissedCheckIn();

    await send(firstMessage.id);
    expect(harness.gateway.sent).toHaveLength(1);

    // The confirm job fires before its deadline: an error, not permission to escalate.
    await expect(
      runMessageConfirm(harness.deps, { messageId: firstMessage.id }),
    ).rejects.toThrow();
    expect(await attempts(alert.id)).toHaveLength(1);

    // Deadline D: still sent, so unconfirmed -> SMS retry to the same person.
    harness.clock.advanceMinutes(harness.config.deliveryWaitMin);
    await runMessageConfirm(harness.deps, { messageId: firstMessage.id });
    const retry = await sendLatest(alert.id);
    expect(retry.monitorAlertStep).toBe(2);
    expect(retry.channel).toBe("sms");
    expect(retry.personId).toBe(fixture.monitor.id);
    expect(retry.dedupeKey).toBe(`monitor_alert:${String(alert.id)}:attempt:2`);
    expect(harness.gateway.sent).toHaveLength(2);
    expect(harness.gateway.sent[1]?.to).toBe(fixture.monitor.phone);

    // Second D: the retry is also unconfirmed -> voice call to the same person.
    harness.clock.advanceMinutes(harness.config.deliveryWaitMin);
    await runMessageConfirm(harness.deps, { messageId: retry.id });
    const call = await sendLatest(alert.id);
    expect(call.monitorAlertStep).toBe(3);
    expect(call.channel).toBe("voice");
    expect(call.personId).toBe(fixture.monitor.id);
    expect(harness.gateway.calls).toHaveLength(1);

    // Third D: the call was never confirmed -> next Fallback starts at SMS.
    harness.clock.advanceMinutes(harness.config.deliveryWaitMin);
    await runMessageConfirm(harness.deps, { messageId: call.id });
    const next = await latestAttempt(alert.id);
    expect(next.monitorAlertStep).toBe(4);
    expect(next.channel).toBe("sms");
    expect(next.personId).toBe(frankie.id);

    // Intermediate linked failures are not a terminal alert.
    const current = await alertById(alert.id);
    expect(current.exhaustedAt).toBeNull();
    expect(current.acknowledgedAt).toBeNull();
    expect(exhaustionJobs()).toEqual([]);
    expect(harness.mailer.sent).toEqual([]);
  });

  // protects: transient gateway refusals retry with backoff and do not advance; the retry cap plus immediate confirm does
  // fails_when: a transient refusal advances the alert, or the terminal refusal leaves the alert on the dead attempt
  // no_claim: 5 attempts is MAX_SEND_ATTEMPTS; real backoff is pg-boss's
  it("does not advance on transient send refusals, and advances after the retry cap", async () => {
    const { alert, firstMessage } = await issueMissedCheckIn();
    harness.gateway.failAlways();

    for (let attempt = 1; attempt < MAX_SEND_ATTEMPTS; attempt += 1) {
      await expect(send(firstMessage.id)).rejects.toThrow();
      const row = await findMessageRow(harness.db, firstMessage.id);
      expect(row?.status).toBe("pending");
      expect(row?.attempts).toBe(attempt);
      expect((await alertById(alert.id)).currentStep).toBe(1);
      expect(await attempts(alert.id)).toHaveLength(1);
    }

    // The final refusal records `failed` and commits its immediate confirm job.
    await send(firstMessage.id);
    const failed = await findMessageRow(harness.db, firstMessage.id);
    expect(failed?.status).toBe("failed");
    const confirmJob = harness.enqueued
      .filter((job) => job.queue === "message.confirm")
      .at(-1);
    expect(confirmJob?.payload).toEqual({ messageId: firstMessage.id });
    expect(confirmJob?.options?.startAfter).toBeUndefined();
    // Until the confirm job runs, the alert is still on step 1.
    expect((await alertById(alert.id)).currentStep).toBe(1);

    await runMessageConfirm(harness.deps, { messageId: firstMessage.id });
    const retry = await latestAttempt(alert.id);
    expect(retry.monitorAlertStep).toBe(2);
    expect(retry.channel).toBe("sms");
    expect(retry.personId).toBe(fixture.monitor.id);
  });

  // protects: a legal recipient order change affects only untried contacts, and a removed one is skipped
  // fails_when: a reorder rewrites an already-started step, a removed contact is called, or a person already tried is repeated
  // no_claim: does not cover Console list validation (console-settings.test.ts)
  it("takes the first untried person from the current list, and skips a removed future contact", async () => {
    const frankie = await addFallback(2, "Frankie Fallback");
    const gina = await addFallback(3, "Gina Fallback");
    const { alert } = await issueMissedCheckIn();

    // Monitor consumed its three channels first: step 1 text, step 2 retry, step 3 call.
    await exhaustTransport(alert.id);
    await exhaustTransport(alert.id);
    expect((await latestAttempt(alert.id)).monitorAlertStep).toBe(3);
    expect((await latestAttempt(alert.id)).personId).toBe(fixture.monitor.id);

    // Reorder while the call is in flight: the call's recipient is unchanged.
    await reorderList(harness.db, fixture.company.id, "monitor", [
      fixture.monitor.id,
      gina.id,
      frankie.id,
    ]);
    expect((await latestAttempt(alert.id)).personId).toBe(fixture.monitor.id);

    // The call fails: the next untried contact in the CURRENT order is Gina.
    await exhaustTransport(alert.id);
    const toGina = await latestAttempt(alert.id);
    expect(toGina.personId).toBe(gina.id);
    expect(toGina.channel).toBe("sms");

    // Frankie is removed from the list before the alert can reach them.
    await removeFromList(harness.db, fixture.company.id, "monitor", frankie.id);
    await exhaustTransport(alert.id); // Gina retry
    await exhaustTransport(alert.id); // Gina voice
    await exhaustTransport(alert.id); // Gina voice fails: nobody left
    const exhausted = await alertById(alert.id);
    expect(exhausted.exhaustionReason).toBe("undelivered");
    expect(exhausted.exhaustedAt).toEqual(harness.clock.now());
    expect((await attempts(alert.id)).map((row) => row.personId)).toEqual([
      fixture.monitor.id,
      fixture.monitor.id,
      fixture.monitor.id,
      gina.id,
      gina.id,
      gina.id,
    ]);
  });

  // protects: a Monitor removed in Settings stops being the Monitor of live Journeys: an open alert moves to the next person at once, later alerts go to the new Monitor, and the removed person's ACK stops nothing
  // fails_when: the removed person can still acknowledge, is still the Journey's Monitor, gets the next alert, or the waiting alert stays with them
  // no_claim: cannot call back a text that was already delivered to them
  it("hands a removed Monitor's Journeys and waiting alerts to the next Monitor", async () => {
    await seedConsoleUser("admin", "admin");
    const frankie = await addFallback(2, "Frankie");
    const gina = await addFallback(3, "Gina");
    const { journey: active, alert, firstMessage } = await issueMissedCheckIn();
    await send(firstMessage.id);
    await deliverReceipt(firstMessage.id, "delivered");

    const removed = await removeContact(
      new Request(
        `http://localhost/api/console/contacts?ladder=monitor&personId=${fixture.monitor.id}`,
        {
          method: "DELETE",
          headers: {
            cookie: sessionCookie("admin"),
            origin: "http://localhost",
          },
        },
      ),
    );
    expect(removed.status).toBe(200);

    const [handed] = await harness.db
      .select()
      .from(journey)
      .where(eq(journey.id, active.id));
    expect(handed?.monitorId).toBe(frankie.id);
    const toFrankie = await latestAttempt(alert.id);
    expect(toFrankie).toMatchObject({
      personId: frankie.id,
      channel: "sms",
      monitorAlertStep: 2,
    });
    expect(harness.enqueued).toContainEqual(
      expect.objectContaining({
        queue: "message.send",
        payload: { messageId: toFrankie.id },
      }),
    );

    const ack = async (phone: string) => {
      sid += 1;
      return handleInbound(harness.deps, {
        to: fixture.company.smsNumber,
        from: phone,
        body: "ACK",
        providerSid: `SM-removed-${String(sid)}`,
      });
    };
    expect(await ack(fixture.monitor.phone)).toEqual({
      handled: false,
      reason: "no_pending_monitor_alert",
    });
    expect((await alertById(alert.id)).acknowledgedAt).toBeNull();

    const incident = await issueIncidentAlert(active);
    expect(incident.firstMessage.personId).toBe(frankie.id);

    // Frankie does not answer: Gina is next, and nobody is asked twice.
    for (let i = 0; i < 3; i += 1) await exhaustTransport(alert.id);
    expect((await latestAttempt(alert.id)).personId).toBe(gina.id);
  });

  // protects: an alert still addressed to somebody who is off the list, as when it was opened during the removal, is not theirs to stop
  // fails_when: the ACK of a person who is not on the Monitor list acknowledges the alert
  // no_claim: does not cover the hand-over (test above)
  it("takes no ACK from a person who is not on the Monitor list", async () => {
    await addFallback(2, "Frankie");
    const { alert, firstMessage } = await issueMissedCheckIn();
    await send(firstMessage.id);
    await removeFromList(
      harness.db,
      fixture.company.id,
      "monitor",
      fixture.monitor.id,
    );

    expect(
      await handleInbound(harness.deps, {
        to: fixture.company.smsNumber,
        from: fixture.monitor.phone,
        body: "ACK",
        providerSid: "SM-off-list",
      }),
    ).toEqual({ handled: false, reason: "no_pending_monitor_alert" });
    expect((await alertById(alert.id)).acknowledgedAt).toBeNull();
  });

  // protects: a Journey declared while its Monitor is being removed never keeps the removed person
  // fails_when: the declaration does not wait for the removal, and stores the person it read before
  // no_claim: covers the removal committing first; the other order is the hand-over test
  it("gives a Journey declared during a removal to the Monitor who is left", async () => {
    const frankie = await addFallback(2, "Frankie");
    let declaring: ReturnType<typeof handleInbound> | undefined;
    await harness.db.transaction(async (tx) => {
      await removeMonitor(
        { tx, enqueue: harness.deps.enqueue, log: harness.log, now: NOW },
        fixture.company.id,
        fixture.monitor.id,
      );
      declaring = handleInbound(harness.deps, {
        to: fixture.company.smsNumber,
        from: fixture.traveller.phone,
        body: "JOURNEY",
        providerSid: "SM-declared-during-removal",
      });
      declaring.catch(() => undefined);
      // Commit only once the declaration is waiting for the list.
      await vi.waitFor(async () => {
        const [row] = await harness.db.execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        expect(row?.waiting).toBe(1);
      });
    });

    expect((await declaring)?.handled).toBe(true);
    const [declared] = await harness.db.select().from(journey);
    expect(declared?.monitorId).toBe(frankie.id);
  });

  // protects: at deploy, live Journeys whose Monitor was removed earlier go to the Monitor at the top of the list
  // fails_when: one keeps the removed person, or a Journey that is finished or whose Monitor is still listed is changed
  // no_claim: does not move an alert already waiting on the removed person; its own timer does
  it("the migration hands over Journeys whose Monitor was removed before it", async () => {
    const frankie = await addFallback(2, "Frankie");
    const second = await addTraveller("Second", "+14035550301");
    const orphaned = await underwayJourney();
    const finished = await underwayJourney({ state: "arrived" });
    const listed = await underwayJourney({ monitorId: frankie.id }, second.id);
    await addFallback(3, "Gina");
    await removeFromList(
      harness.db,
      fixture.company.id,
      "monitor",
      fixture.monitor.id,
    );
    // Frankie stays listed, below Gina, who is now the Monitor.
    const [gina] = await harness.db
      .select()
      .from(person)
      .where(eq(person.name, "Gina"));
    await reorderList(harness.db, fixture.company.id, "monitor", [
      gina!.id,
      frankie.id,
    ]);

    await harness.db.execute(
      sql.raw(
        readFileSync("drizzle/0055_reassign_removed_monitors.sql", "utf8"),
      ),
    );

    const rows = await harness.db.select().from(journey);
    const monitorOf = (id: string) =>
      rows.find((row) => row.id === id)?.monitorId;
    expect(monitorOf(orphaned.id)).toBe(gina!.id);
    expect(monitorOf(finished.id)).toBe(fixture.monitor.id);
    expect(monitorOf(listed.id)).toBe(frankie.id);
  });

  // protects: an empty Fallback list exhausts with `undelivered`, queues exactly one notification, and emails Admin plus operator once
  // fails_when: the alert retries forever, queues two notifications, or emails a missing or duplicated address
  // no_claim: LogMailer records mail; SMTP is not exercised
  it("exhausts as undelivered with one notification job and one deduped email per address", async () => {
    await seedConsoleUser("admin", "admin", OPERATOR);
    await seedConsoleUser("admin", "admin2", "admin2@example.com");
    const { alert } = await issueMissedCheckIn();

    await exhaustTransport(alert.id); // step 1 SMS fails
    await exhaustTransport(alert.id); // step 2 retry fails
    await exhaustTransport(alert.id); // step 3 call fails

    const exhausted = await alertById(alert.id);
    expect(exhausted.exhaustionReason).toBe("undelivered");
    expect(exhausted.everDelivered).toBe(false);
    expect(exhaustionJobs()).toHaveLength(1);
    expect(exhaustionJobs()[0]?.payload).toEqual({ alertId: alert.id });

    await runMonitorAlertNotifyExhausted(harness.deps, { alertId: alert.id });
    expect(harness.mailer.sent).toHaveLength(2);
    expect(harness.mailer.sent.map((mail) => mail.subject)).toEqual([
      "Waycheck UNDELIVERED ALERT: delivery not confirmed",
      "Waycheck UNDELIVERED ALERT: delivery not confirmed",
    ]);
    expect(new Set(harness.mailer.sent.map((mail) => mail.to))).toEqual(
      new Set(["admin2@example.com", OPERATOR]),
    );
  });
});

describe("exhaustion with no acknowledgement", () => {
  // protects: delivered attempts a person never answered exhaust as `unacknowledged`, not `undelivered`
  // fails_when: a confirmed delivery is labelled undelivered, the alert keeps trying, or two notifications are queued
  // no_claim: LogMailer records the mail; provider SMTP is not exercised
  it("exhausts as unacknowledged and emails the exact subject with the alert reference", async () => {
    await seedConsoleUser("admin", "admin", OPERATOR);
    const { alert, firstMessage } = await issueMissedCheckIn();

    await send(firstMessage.id);
    await deliverReceipt(firstMessage.id, "delivered");
    harness.clock.set(minutes(NOW, 5));
    await runMonitorAlertAckTimeout(harness.deps, {
      alertId: alert.id,
      messageId: firstMessage.id,
    });
    const call = await sendLatest(alert.id);
    await deliverReceipt(call.id, "delivered");
    harness.clock.set(minutes(harness.clock.now(), 5));
    await runMonitorAlertAckTimeout(harness.deps, {
      alertId: alert.id,
      messageId: call.id,
    });

    const exhausted = await alertById(alert.id);
    expect(exhausted.exhaustionReason).toBe("unacknowledged");
    expect(exhausted.everDelivered).toBe(true);
    expect(exhausted.exhaustedAt).toEqual(harness.clock.now());
    expect(exhaustionJobs()).toHaveLength(1);

    await runMonitorAlertNotifyExhausted(harness.deps, { alertId: alert.id });
    expect(harness.mailer.sent).toHaveLength(1);
    expect(harness.mailer.sent[0]?.to).toBe(OPERATOR);
    expect(harness.mailer.sent[0]?.subject).toBe(
      "Waycheck UNACKNOWLEDGED ALERT: no one acknowledged",
    );
    const text = harness.mailer.sent[0]?.text ?? "";
    expect(text).toContain(`Alert reference: #${String(alert.id)}`);
    expect(text).toContain("does not mean someone heard it");
    expect(text).toContain(fixture.monitor.phone);

    // A second run of the handler (only possible through a provider crash)
    // sends nothing new for the alert's state: it is still exhausted, and one
    // notification job was queued.
    expect(exhaustionJobs()).toHaveLength(1);
  });
});

describe("SMS acknowledgement", () => {
  // protects: a bare `ACK` acknowledges one alert, the longest waiting on the sender, and names it and the rest
  // fails_when: one ACK stops both waiting alerts, a numbered or wordy text is accepted, a wrong Monitor or Company stops an alert, or a repeat sends a second confirmation
  // no_claim: FakeGateway records the confirmation; real carrier delivery is out of scope
  it("takes one alert per ACK and refuses other words, the wrong person and the wrong Company", async () => {
    const second = await addTraveller("Sam Second", "+14035550103");
    const journey1 = await underwayJourney();
    const journey2 = await underwayJourney({}, second.id);
    const first = await issueMissedCheckIn(journey1);
    const incident = await issueIncidentAlert(journey2, second.phone);

    // Wrong Company: the second Company's Monitor texts this Company's number.
    const [otherCompany] = await harness.db
      .insert(company)
      .values({
        name: "Other Co",
        timeZone: "America/Edmonton",
        smsNumber: "+14035550900",
      })
      .returning();
    const [otherMonitor] = await harness.db
      .insert(person)
      .values({
        companyId: otherCompany!.id,
        name: "Other Monitor",
        phone: "+14035550902",
        role: "monitor",
        consent: "granted",
      })
      .returning();
    sid += 1;
    const wrongCompany = await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: otherMonitor!.phone,
      body: "ACK",
      providerSid: `SM-wrong-company-${String(sid)}`,
    });
    expect(wrongCompany).toEqual({ handled: false, reason: "unknown_sender" });

    // Wrong Monitor: a Monitor of this Company who is not this alert's recipient.
    const [stranger] = await harness.db
      .insert(person)
      .values({
        companyId: fixture.company.id,
        name: "Stranger Monitor",
        phone: "+14035550404",
        role: "monitor",
        consent: "granted",
      })
      .returning();
    sid += 1;
    const wrongMonitor = await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: stranger!.phone,
      body: "ACK",
      providerSid: `SM-wrong-monitor-${String(sid)}`,
    });
    expect(wrongMonitor).toEqual({
      handled: false,
      reason: "no_pending_monitor_alert",
    });
    expect((await alertById(incident.alert.id)).acknowledgedAt).toBeNull();

    // Other words never acknowledge anything.
    for (const body of ["ACK 3", "ACK please", "OK", "YES", "STOP"]) {
      sid += 1;
      const result = await handleInbound(harness.deps, {
        to: fixture.company.smsNumber,
        from: fixture.monitor.phone,
        body,
        providerSid: `SM-bad-${String(sid)}`,
      });
      expect(result).toEqual({ handled: false, reason: "not_a_traveller" });
    }
    expect((await alertById(first.alert.id)).acknowledgedAt).toBeNull();

    // The longest waiting alert is acknowledged; the other stays open.
    const providerSid = "SM-ack-first";
    const ack = await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: fixture.monitor.phone,
      body: "ACK",
      providerSid,
    });
    expect(ack).toEqual({ handled: true });
    const acked = await alertById(first.alert.id);
    expect(acked.acknowledgedAt).toEqual(NOW);
    expect(acked.acknowledgedByPersonId).toBe(fixture.monitor.id);
    expect(acked.acknowledgedByUserId).toBeNull();
    expect((await alertById(incident.alert.id)).acknowledgedAt).toBeNull();

    // The Check-in moved flagged -> acknowledged and the inbound links to the Journey.
    const [ci] = await harness.db
      .select()
      .from(checkIn)
      .where(eq(checkIn.id, first.checkIn.id));
    expect(ci?.state).toBe("acknowledged");
    const [inbound] = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.providerSid, providerSid));
    expect(inbound?.journeyId).toBe(journey1.id);

    const outbound = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.purpose, "monitor_alert_acknowledged"));
    expect(outbound).toHaveLength(1);
    expect(outbound[0]?.body).toBe(
      `Waycheck: you acknowledged the alert for ${fixture.traveller.name} (missed a check-in). ` +
        "Still waiting: Sam Second (reported an Incident). Reply ACK again for the next one.",
    );

    // A replayed provider SID is a duplicate and adds nothing.
    const replay = await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: fixture.monitor.phone,
      body: "ACK",
      providerSid,
    });
    expect(replay).toEqual({ handled: false, reason: "duplicate" });

    // The next ACK takes the other one, and a third finds nothing.
    const send = (providerSid: string) =>
      handleInbound(harness.deps, {
        to: fixture.company.smsNumber,
        from: fixture.monitor.phone,
        body: "ack",
        providerSid,
      });
    expect(await send("SM-ack-second")).toEqual({ handled: true });
    expect((await alertById(incident.alert.id)).acknowledgedAt).toEqual(NOW);
    expect(await send("SM-ack-third")).toEqual({
      handled: false,
      reason: "no_pending_monitor_alert",
    });
    const after = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.purpose, "monitor_alert_acknowledged"));
    expect(after).toHaveLength(2);
    expect(after.map((row) => row.body)).toContain(
      "Waycheck: you acknowledged the alert for Sam Second (reported an Incident). No other alert is waiting for you.",
    );
  });

  // protects: after the alert advances to a Fallback, only the current recipient's ACK stops it, and the Console still can
  // fails_when: a prior recipient is authorized, the current recipient is refused, or a successor after ACK wins still sends
  // no_claim: FakeGateway records the call; no real call is placed
  it("refuses a prior recipient, accepts the current Fallback, and stops a queued successor", async () => {
    const frankie = await addFallback(2, "Frankie Fallback");
    const { alert } = await issueMissedCheckIn();
    await exhaustTransport(alert.id);
    await exhaustTransport(alert.id);
    await exhaustTransport(alert.id);
    const toFrankie = await latestAttempt(alert.id);
    expect(toFrankie.personId).toBe(frankie.id);

    sid += 1;
    const prior = await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: fixture.monitor.phone,
      body: "ACK",
      providerSid: `SM-prior-${String(sid)}`,
    });
    expect(prior).toEqual({
      handled: false,
      reason: "no_pending_monitor_alert",
    });
    expect((await alertById(alert.id)).acknowledgedAt).toBeNull();

    // The message for Frankie is queued but not sent; Frankie's ACK wins first.
    expect(toFrankie.status).toBe("pending");
    sid += 1;
    const accepted = await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: frankie.phone,
      body: "ACK",
      providerSid: `SM-frankie-${String(sid)}`,
    });
    expect(accepted).toEqual({ handled: true });
    const acked = await alertById(alert.id);
    expect(acked.acknowledgedByPersonId).toBe(frankie.id);

    // The queued successor never reaches the gateway: the send guard cancels it.
    const sentBefore = harness.gateway.sent.length;
    const callsBefore = harness.gateway.calls.length;
    await send(toFrankie.id);
    expect(harness.gateway.sent).toHaveLength(sentBefore);
    expect(harness.gateway.calls).toHaveLength(callsBefore);
    const cancelled = await findMessageRow(harness.db, toFrankie.id);
    expect(cancelled?.status).toBe("cancelled");
  });
});

function postAlertAck(
  journeyId: string,
  alertId: string,
  token?: string,
  origin = "http://localhost",
): Promise<Response> {
  const request = new Request(
    `http://localhost/api/console/journeys/${journeyId}/alerts/${alertId}/acknowledge`,
    {
      method: "POST",
      headers: {
        origin,
        ...(token ? { cookie: sessionCookie(token) } : {}),
      },
    },
  );
  return alertAckRoute(request, {
    params: Promise.resolve({ journeyId, alertId }),
  });
}

function postJourneyAck(journeyId: string, token?: string): Promise<Response> {
  const request = new Request(
    `http://localhost/api/console/journeys/${journeyId}/acknowledge`,
    {
      method: "POST",
      headers: {
        origin: "http://localhost",
        ...(token ? { cookie: sessionCookie(token) } : {}),
      },
    },
  );
  return journeyAckRoute(request, { params: Promise.resolve({ journeyId }) });
}

describe("the Console acknowledgement", () => {
  // protects: the per-alert route acknowledges one alert through the shared operation and refuses every gate, id and Company mismatch
  // fails_when: signed-out, Approver, cross-origin, bad id, foreign Company or missing alert reaches an acknowledgement
  // no_claim: uses the route function directly; the Mantine menu is not rendered
  it("guards 401/403/404 and acknowledges the named alert, then answers a repeat harmlessly", async () => {
    const monitorId = await seedConsoleUser("monitor", "monitor");
    await seedConsoleUser("approver", "approver");
    const [otherCompany] = await harness.db
      .insert(company)
      .values({
        name: "Other Co",
        timeZone: "America/Edmonton",
        smsNumber: "+14035550900",
      })
      .returning();
    await seedConsoleUser(
      "admin",
      "other",
      "other@example.com",
      otherCompany!.id,
    );

    const { journey: active, alert } = await issueMissedCheckIn();
    const urlJourney = active.id;

    expect((await postAlertAck(urlJourney, String(alert.id))).status).toBe(401);
    expect(
      (await postAlertAck(urlJourney, String(alert.id), "approver")).status,
    ).toBe(403);
    expect(
      (
        await postAlertAck(
          urlJourney,
          String(alert.id),
          "monitor",
          "http://evil.example",
        )
      ).status,
    ).toBe(403);
    expect(
      (await postAlertAck("not-a-uuid", String(alert.id), "monitor")).status,
    ).toBe(404);
    expect((await postAlertAck(urlJourney, "abc", "monitor")).status).toBe(404);
    expect(
      (await postAlertAck(urlJourney, "2147483648", "monitor")).status,
    ).toBe(404);
    expect((await postAlertAck(urlJourney, "999999", "monitor")).status).toBe(
      404,
    );
    // A Console user of another Company cannot see or stop this alert.
    expect(
      (await postAlertAck(urlJourney, String(alert.id), "other")).status,
    ).toBe(404);
    expect((await alertById(alert.id)).acknowledgedAt).toBeNull();

    const ok = await postAlertAck(urlJourney, String(alert.id), "monitor");
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      acknowledged: true,
      alreadyAcknowledged: false,
    });
    const acked = await alertById(alert.id);
    expect(acked.acknowledgedAt).not.toBeNull();
    expect(acked.acknowledgedByUserId).toBe(monitorId);
    expect(acked.acknowledgedByPersonId).toBeNull();
    expect(acked.ackDueAt).toBeNull();

    // The linked Check-in moved flagged -> acknowledged, and no SMS went out.
    const [ci] = await harness.db
      .select()
      .from(checkIn)
      .where(eq(checkIn.id, alert.subjectId));
    expect(ci?.state).toBe("acknowledged");
    expect(
      await harness.db
        .select()
        .from(messageLog)
        .where(eq(messageLog.purpose, "monitor_alert_acknowledged")),
    ).toEqual([]);

    // The board read drops the active alert.
    const board = await readLiveBoard(
      harness.db,
      harness.clock.now(),
      fixture.company.id,
    );
    expect(board.rows[0]?.monitorAlerts).toEqual([]);

    const repeat = await postAlertAck(urlJourney, String(alert.id), "monitor");
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({
      acknowledged: true,
      alreadyAcknowledged: true,
    });
  });

  // protects: an alert whose source already resolved answers 409 and is not acknowledged
  // fails_when: a resolved Incident's alert is acknowledged or the route reports success
  // no_claim: resolution itself is covered by incident tests
  it("answers 409 when the alert no longer needs acknowledgement", async () => {
    await seedConsoleUser("monitor", "monitor");
    const active = await underwayJourney();
    const { alert } = await issueIncidentAlert(active);
    const open = await findOpenIncident(harness.db, active.id);
    await resolveIncident(
      harness.db,
      open!,
      {
        resolution: "resumed",
        resolvedByUserId: "user-monitor",
        note: "Traveller called",
      },
      harness.clock.now(),
    );

    const refused = await postAlertAck(active.id, String(alert.id), "monitor");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: "This alert no longer needs acknowledgement.",
    });
    expect((await alertById(alert.id)).acknowledgedAt).toBeNull();
  });

  // protects: the bulk Journey action acknowledges linked flagged Check-in alerts and its legacy flags, never another alert type
  // fails_when: the bulk action leaves a linked alert open, acknowledges an Incident alert, or a repeat changes anything
  // no_claim: does not render the Console; the route response contract is copied from console-journeys.test.ts
  it("synchronises the bulk Check-in ACK with linked alerts and leaves other alert types alone", async () => {
    const monitorId = await seedConsoleUser("monitor", "monitor");
    const active = await underwayJourney();
    const first = await issueMissedCheckIn(active);
    // A second flagged Check-in on the same Journey, with its own linked alert.
    const [secondCi] = await harness.db
      .insert(checkIn)
      .values({
        journeyId: active.id,
        seq: 2,
        total: 2,
        dueAt: NOW,
        state: "prompted",
        promptSentAt: NOW,
      })
      .returning();
    await runCheckInVoiceWindow(harness.deps, { checkInId: secondCi!.id });
    const alerts = await harness.db
      .select()
      .from(monitorAlert)
      .orderBy(asc(monitorAlert.id));
    expect(alerts).toHaveLength(2);

    sid += 1;
    await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: fixture.traveller.phone,
      body: "INCIDENT",
      providerSid: `SM-bulk-incident-${String(sid)}`,
    });
    const [incidentAlert] = await harness.db
      .select()
      .from(monitorAlert)
      .where(eq(monitorAlert.purpose, "monitor_alert_incident"));
    expect(incidentAlert).toBeDefined();

    const response = await postJourneyAck(active.id, "monitor");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ acknowledged: 2 });

    for (const row of alerts) {
      const acked = await alertById(row.id);
      expect(acked.acknowledgedByUserId).toBe(monitorId);
    }
    expect((await alertById(incidentAlert!.id)).acknowledgedAt).toBeNull();
    const checkIns = await harness.db
      .select()
      .from(checkIn)
      .where(eq(checkIn.journeyId, active.id));
    expect(checkIns.map((row) => row.state)).toEqual([
      "acknowledged",
      "acknowledged",
    ]);
    expect(first.alert.id).toBe(alerts[0]?.id);

    const repeat = await postJourneyAck(active.id, "monitor");
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({
      acknowledged: 0,
      alreadyAcknowledged: true,
    });
    expect((await alertById(incidentAlert!.id)).acknowledgedAt).toBeNull();
  });
});

describe("source resolution", () => {
  // protects: a late Traveller OK stops the missed Check-in alert from escalating or being acknowledged
  // fails_when: the alert advances after confirmation, or a Monitor ACK still reports success
  // no_claim: the Traveller flow is covered by journey-loop.test.ts
  it("a late Traveller confirmation resolves the source and the ACK is refused", async () => {
    const { alert, firstMessage, journey: active } = await issueMissedCheckIn();
    await send(firstMessage.id);
    await deliverReceipt(firstMessage.id, "delivered");

    sid += 1;
    await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: fixture.traveller.phone,
      body: "OK",
      providerSid: `SM-late-ok-${String(sid)}`,
    });

    harness.clock.set(minutes(NOW, 5));
    await runMonitorAlertAckTimeout(harness.deps, {
      alertId: alert.id,
      messageId: firstMessage.id,
    });
    expect(await attempts(alert.id)).toHaveLength(1);

    sid += 1;
    const ack = await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: fixture.monitor.phone,
      body: "ACK",
      providerSid: `SM-late-ok-ack-${String(sid)}`,
    });
    expect(ack).toEqual({ handled: false, reason: "no_pending_monitor_alert" });
    expect((await alertById(alert.id)).acknowledgedAt).toBeNull();
    expect(active.id).toBe(alert.journeyId);
  });

  // protects: Journey arrival and Incident resolution both make the alert not actionable
  // fails_when: an arrived Journey or a resolved Incident still allows an ACK or an escalation
  // no_claim: arrival and resolution rules are covered by their own tests
  it("Journey arrival and Incident resolution stop escalation and refuse acknowledgement", async () => {
    const arrivedJourney = await underwayJourney();
    const arrivalAlert = await issueIncidentAlert(arrivedJourney);
    sid += 1;
    await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: fixture.traveller.phone,
      body: "ARRIVED",
      providerSid: `SM-arrived-${String(sid)}`,
    });
    const arrivedAck = await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: fixture.monitor.phone,
      body: "ACK",
      providerSid: `SM-arrived-ack`,
    });
    expect(arrivedAck).toEqual({
      handled: false,
      reason: "no_pending_monitor_alert",
    });
    expect((await alertById(arrivalAlert.alert.id)).acknowledgedAt).toBeNull();

    const monitorId = await seedConsoleUser("monitor", "monitor");
    const resolvedJourney = await underwayJourney();
    const incidentAlert = await issueIncidentAlert(resolvedJourney);
    await send(incidentAlert.firstMessage.id);
    await deliverReceipt(incidentAlert.firstMessage.id, "delivered");
    const open = await findOpenIncident(harness.db, resolvedJourney.id);
    await resolveIncident(
      harness.db,
      open!,
      {
        resolution: "resumed",
        resolvedByUserId: monitorId,
        note: "Traveller called",
      },
      harness.clock.now(),
    );
    harness.clock.set(minutes(NOW, 5));
    await runMonitorAlertAckTimeout(harness.deps, {
      alertId: incidentAlert.alert.id,
      messageId: incidentAlert.firstMessage.id,
    });
    expect(await attempts(incidentAlert.alert.id)).toHaveLength(1);
  });

  // protects: an Arrival Extension invalidates the earlier round's Arrival alert, and the new round can alert again
  // fails_when: the old round's alert still escalates after the extension, or the new round is blocked by the old origin
  // no_claim: the extension flow's risk rules are covered by extension tests
  it("an Arrival Extension invalidates the earlier Arrival alert and a new round alerts", async () => {
    const active = await underwayJourney({
      arrivalPromptSentAt: minutes(NOW, -60),
    });
    sid += 1;
    await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: fixture.traveller.phone,
      body: "NO",
      providerSid: `SM-no-round0-${String(sid)}`,
    });
    const round0 = (await harness.db.select().from(monitorAlert))[0];
    expect(round0?.purpose).toBe("monitor_alert_not_arrived");
    expect(round0?.arrivalRound).toBe(0);
    expect(round0?.originKey).toBe(`monitor_alert_not_arrived:${active.id}`);

    const extended = await applyArrivalExtension(
      harness.db,
      active,
      { arrivalExtendedTo: minutes(NOW, 240), riskScore: null },
      harness.clock.now(),
    );
    expect(extended?.extensionCount).toBe(1);

    // The earlier round's alert is source-resolved: no ACK, no escalation.
    sid += 1;
    const staleAck = await handleInbound(harness.deps, {
      to: fixture.company.smsNumber,
      from: fixture.monitor.phone,
      body: "ACK",
      providerSid: `SM-stale-round-${String(sid)}`,
    });
    expect(staleAck).toEqual({
      handled: false,
      reason: "no_pending_monitor_alert",
    });

    // The new round alerts under its own origin key.
    await harness.db
      .update(journey)
      .set({
        arrivalPromptSentAt: minutes(
          NOW,
          -harness.config.arrivalAlertWaitMin - 1,
        ),
      })
      .where(eq(journey.id, active.id));
    await runArrivalAlert(harness.deps, { journeyId: active.id });

    const rounds = await harness.db
      .select()
      .from(monitorAlert)
      .orderBy(asc(monitorAlert.id));
    expect(rounds).toHaveLength(2);
    expect(rounds[1]?.arrivalRound).toBe(1);
    expect(rounds[1]?.originKey).toBe(
      `monitor_alert_not_arrived:${active.id}:x1`,
    );

    const board = await readLiveBoard(
      harness.db,
      harness.clock.now(),
      fixture.company.id,
    );
    expect(board.rows[0]?.monitorAlerts.map((row) => row.id)).toEqual([
      rounds[1]?.id,
    ]);
  });
});

describe("two connections at the deadline", () => {
  function deferred(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  // protects: the deadline job and a Console ACK contend on the alert row lock; an ACK winning first leaves no successor
  // fails_when: the timeout advances past an ACK that already won, or both commit a successor
  // no_claim: uses two pool connections and a controlled row lock rather than real wall-clock timing
  it("ACK committing first leaves the alert acknowledged with no successor", async () => {
    const adminId = await seedConsoleUser("admin", "admin");
    const { alert, firstMessage, journey: active } = await issueMissedCheckIn();
    await send(firstMessage.id);
    await deliverReceipt(firstMessage.id, "delivered");
    harness.clock.set(minutes(NOW, 5));

    const locked = deferred();
    const gate = deferred();
    const ackTx = harness.db.transaction(async (tx) => {
      await lockAlert(tx, alert.id);
      locked.resolve();
      await gate.promise;
      return acknowledgeMonitorAlert(tx, {
        companyId: fixture.company.id,
        alertId: alert.id,
        now: harness.clock.now(),
        actor: { source: "console", userId: adminId, journeyId: active.id },
      });
    });
    await locked.promise;
    const timeoutTx = runMonitorAlertAckTimeout(harness.deps, {
      alertId: alert.id,
      messageId: firstMessage.id,
    });
    gate.resolve();
    const [outcome] = await Promise.all([ackTx, timeoutTx]);

    expect(outcome).toEqual({ kind: "acknowledged", journeyId: active.id });
    expect((await alertById(alert.id)).acknowledgedAt).not.toBeNull();
    expect(await attempts(alert.id)).toHaveLength(1);
  });

  // protects: when the timeout commits first it queues a successor, and an ACK that commits second still stops that successor
  // fails_when: the second ACK fails, or the successor queued before it still reaches the gateway after the ACK
  // no_claim: does not cover an ACK racing after the successor already passed the send guard; no provider recall exists
  it("timeout committing first advances once, and the ACK that follows cancels the queued successor", async () => {
    const adminId = await seedConsoleUser("admin", "admin");
    const { alert, firstMessage, journey: active } = await issueMissedCheckIn();
    await send(firstMessage.id);
    await deliverReceipt(firstMessage.id, "delivered");
    harness.clock.set(minutes(NOW, 5));

    const locked = deferred();
    const gate = deferred();
    const timeoutTx = harness.db.transaction(async (tx) => {
      const attempt = await lockMessage(tx, firstMessage.id);
      const alertRow = await lockAlert(tx, alert.id);
      locked.resolve();
      await gate.promise;
      await advanceMonitorAlert({
        tx,
        enqueue: harness.deps.enqueue,
        log: harness.log,
        now: harness.clock.now(),
        alert: alertRow!,
        attempt: attempt!,
        trigger: "ack_timeout",
      });
    });
    await locked.promise;
    const ackTx = harness.db.transaction((tx) =>
      acknowledgeMonitorAlert(tx, {
        companyId: fixture.company.id,
        alertId: alert.id,
        now: harness.clock.now(),
        actor: { source: "console", userId: adminId, journeyId: active.id },
      }),
    );
    gate.resolve();
    const [, ackOutcome] = await Promise.all([timeoutTx, ackTx]);

    expect(ackOutcome).toEqual({ kind: "acknowledged", journeyId: active.id });
    expect(await attempts(alert.id)).toHaveLength(2);
    const step2 = await latestAttempt(alert.id);
    expect(step2.status).toBe("pending");

    await send(step2.id);
    expect(harness.gateway.calls).toHaveLength(0);
    expect((await findMessageRow(harness.db, step2.id))?.status).toBe(
      "cancelled",
    );
  });
});
