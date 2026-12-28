import { addMinutes } from "./clock";
import {
  findById as findCheckInById,
  StaleCheckInError,
  transitionCheckIn,
} from "./db/repo/check-in";
import { reassignMonitor } from "./db/repo/journey";
import {
  insertOutbound,
  lockMessage,
  markCancelled,
  markUnconfirmed,
  type SendClaim,
} from "./db/repo/message-log";
import {
  advanceAlertStep,
  armAckDeadline,
  findAttemptForStep,
  findFirstMessageByDedupeKey,
  insertAlert,
  isAlertSourceActive,
  listAttemptRecipientIds,
  lockAlert,
  lockAlertsCurrentlyOn,
  lockCompanyAlert,
  markAlertAcknowledged,
  markAlertExhausted,
} from "./db/repo/monitor-alert";
import {
  findCompanyById,
  findCompanyMonitor,
  findList,
  removeFromList,
} from "./db/repo/person";
import type { Executor, Tx } from "./db/client";
import type {
  MessageChannel,
  MessageLog,
  MonitorAlert,
  MonitorAlertPurpose,
  MonitorAlertStage,
} from "./db/schema";
import type { Deps } from "./deps";
import type { DeliveryStatus } from "./domain/delivery";
import { monitorAckInstruction } from "./domain/messages";
import { toMessagePurpose } from "./domain/report";
import type { Enqueue, PendingJob } from "./jobs/queues";
import type { Logger } from "./log";
import { sendJob } from "./outbox";

/**
 * Monitor alert lifecycle decisions (Issue C2a).
 *
 * One alert climbs its ladder in steps. Each step is one linked `message_log`
 * attempt and one state on the `monitor_alert` cursor. There are two triggers
 * that move it, and each only moves on the attempt that armed it:
 *
 * - the transport failed or never confirmed within the delivery wait D:
 *   SMS -> SMS retry -> voice call -> next Fallback;
 * - the attempt was confirmed delivered and no person acknowledged within the
 *   Company's acknowledgement wait: SMS -> voice call -> next Fallback.
 *
 * A voice call that completed is not acknowledgement; only a person's ACK
 * (SMS or Console) is. Every transition is decided under the alert row's lock
 * and re-checked conditionally, and every outbound attempt plus its send job
 * commits with the cursor change.
 */

export type MonitorAckActor =
  | { readonly source: "sms"; readonly personId: string }
  | {
      readonly source: "console";
      readonly userId: string;
      readonly journeyId: string;
    };

export interface MonitorAckInput {
  readonly companyId: string;
  readonly alertId: number;
  readonly now: Date;
  readonly actor: MonitorAckActor;
}

export type MonitorAckOutcome =
  | { readonly kind: "acknowledged"; readonly journeyId: string }
  | { readonly kind: "already_acknowledged" | "not_found" | "not_actionable" };

export interface QueueMonitorAlertInput {
  readonly companyId: string;
  readonly journeyId: string;
  /** Who the first SMS goes to: the Journey's Monitor. */
  readonly personId: string;
  readonly purpose: MonitorAlertPurpose;
  readonly originKey: string;
  readonly subjectId: string;
  readonly arrivalRound: number | null;
  /** The alert text without the ACK instruction, which needs the new alert's id. */
  readonly body: string;
}

/**
 * Opens one alert and its first linked SMS inside the producer's transaction
 * (safety invariant 2). A duplicate origin is a no-op, including a message
 * written before `monitor_alert` existed. A new header whose first message
 * unexpectedly conflicts throws, so a header can never be left without the
 * attempt that announces it.
 */
export async function queueMonitorAlert(
  tx: Executor,
  jobs: PendingJob[],
  input: QueueMonitorAlertInput,
  now: Date,
): Promise<void> {
  const existing = await findFirstMessageByDedupeKey(tx, input.originKey);
  if (existing) return;

  const alert = await insertAlert(
    tx,
    {
      companyId: input.companyId,
      journeyId: input.journeyId,
      purpose: input.purpose,
      originKey: input.originKey,
      subjectId: input.subjectId,
      arrivalRound: input.arrivalRound,
    },
    now,
  );
  if (!alert) return;

  const first = await insertOutbound(
    tx,
    {
      companyId: input.companyId,
      personId: input.personId,
      journeyId: input.journeyId,
      purpose: input.purpose,
      body: `${input.body}${monitorAckInstruction()}`,
      dedupeKey: input.originKey,
      monitorAlert: { id: alert.id, step: 1 },
    },
    now,
  );
  if (!first) {
    throw new Error(
      `monitor_alert ${alert.id} could not insert its first message at ${input.originKey}`,
    );
  }

  jobs.push(sendJob(first));
}

/**
 * One acknowledgement operation for both channels. The SMS actor must be the
 * current attempt's recipient before any outcome is exposed; the Console actor
 * is an authenticated user scoped by Company and route Journey. A repeat by an
 * authorised actor is `already_acknowledged` with no write. A missed Check-in
 * is moved `flagged -> acknowledged` in the same transaction.
 */
export async function acknowledgeMonitorAlert(
  tx: Tx,
  input: MonitorAckInput,
): Promise<MonitorAckOutcome> {
  const alert = await lockCompanyAlert(tx, input.alertId, input.companyId);
  if (!alert) return { kind: "not_found" };

  if (
    input.actor.source === "console" &&
    alert.journeyId !== input.actor.journeyId
  ) {
    return { kind: "not_found" };
  }
  if (input.actor.source === "sms") {
    const attempt = await findAttemptForStep(tx, alert.id, alert.currentStep);
    if (!attempt) {
      throw new Error(
        `monitor_alert ${alert.id} has no attempt for its current step`,
      );
    }
    // Only the person the alert is current on may stop the chain by SMS.
    if (attempt.personId !== input.actor.personId) return { kind: "not_found" };
  }

  if (alert.acknowledgedAt !== null) return { kind: "already_acknowledged" };
  if (!(await isAlertSourceActive(tx, alert)))
    return { kind: "not_actionable" };

  if (alert.purpose === "monitor_alert_missed_checkin") {
    const checkIn = await findCheckInById(tx, alert.subjectId);
    if (!checkIn || checkIn.journeyId !== alert.journeyId)
      return { kind: "not_actionable" };
    if (checkIn.state === "flagged") {
      try {
        await transitionCheckIn(
          tx,
          checkIn,
          "acknowledged",
          { acknowledgedAt: input.now },
          input.now,
        );
      } catch (error: unknown) {
        // A late OK confirmed it at the same moment: the source is resolved.
        if (error instanceof StaleCheckInError)
          return { kind: "not_actionable" };
        throw error;
      }
    } else if (checkIn.state !== "acknowledged") {
      return { kind: "not_actionable" };
    }
  }

  const actor =
    input.actor.source === "sms"
      ? { personId: input.actor.personId }
      : { userId: input.actor.userId };
  const wrote = await markAlertAcknowledged(tx, alert.id, actor, input.now);
  if (!wrote)
    throw new Error(`monitor_alert ${alert.id} could not be acknowledged`);

  return { kind: "acknowledged", journeyId: alert.journeyId };
}

export interface AlertWriter {
  readonly tx: Tx;
  readonly enqueue: Enqueue;
  readonly log: Logger;
  readonly now: Date;
}

/**
 * The receipt half of an alert attempt, run inside the signed receipt's
 * transaction. A `delivered` receipt on the current attempt arms exactly one
 * ACK window and its durable `alert.ack-timeout` job; an `undelivered` or
 * `failed` receipt advances immediately. Everything else is a silent no-op.
 */
export async function handleAlertDeliveryReceipt(
  writer: AlertWriter & {
    readonly message: MessageLog;
    readonly status: DeliveryStatus;
  },
): Promise<void> {
  const { tx, enqueue, log, now, message, status } = writer;
  if (message.monitorAlertId === null) return;

  const alert = await lockAlert(tx, message.monitorAlertId);
  if (!alert) {
    throw new Error(
      `message_log ${message.id} names monitor_alert ${message.monitorAlertId} which does not exist`,
    );
  }

  if (
    alert.companyId !== message.companyId ||
    alert.journeyId !== message.journeyId ||
    message.monitorAlertStep !== alert.currentStep
  ) {
    log.info(
      "delivery receipt for a stale monitor alert attempt; doing nothing",
      {
        alertId: alert.id,
        messageId: message.id,
        step: message.monitorAlertStep,
        currentStep: alert.currentStep,
      },
    );
    return;
  }

  if (alert.acknowledgedAt !== null || alert.exhaustedAt !== null) {
    log.debug("delivery receipt for an alert that is already settled", {
      alertId: alert.id,
      messageId: message.id,
    });
    return;
  }

  if (!(await isAlertSourceActive(tx, alert))) {
    log.info("monitor alert source is resolved; the receipt re-arms nothing", {
      alertId: alert.id,
      messageId: message.id,
      purpose: alert.purpose,
    });
    return;
  }

  if (status === "delivered") {
    const company = await findCompanyById(tx, alert.companyId);
    if (!company) throw new Error(`monitor_alert ${alert.id} lost its Company`);
    const due = addMinutes(now, company.monitorAckTimeoutMin);
    const armed = await armAckDeadline(
      tx,
      alert.id,
      alert.currentStep,
      due,
      now,
    );
    if (!armed) {
      log.debug("the acknowledgement window was already armed", {
        alertId: alert.id,
        messageId: message.id,
      });
      return;
    }
    await enqueue(
      "alert.ack-timeout",
      { alertId: alert.id, messageId: message.id },
      { startAfter: due },
      tx,
    );
    log.info("monitor alert acknowledgement window armed", {
      alertId: alert.id,
      messageId: message.id,
      step: alert.currentStep,
      ackDueAt: due.toISOString(),
    });
    return;
  }

  if (status === "failed" || status === "undelivered") {
    await advanceMonitorAlert({
      tx,
      enqueue,
      log,
      now,
      alert,
      attempt: message,
      trigger: "transport",
    });
  }
}

export interface AdvanceRequest {
  readonly alert: MonitorAlert;
  readonly attempt: MessageLog;
  /** `removed`: the recipient left the Monitor list, so they are not tried again. */
  readonly trigger: "transport" | "ack_timeout" | "removed";
}

interface NextRung {
  readonly stage: MonitorAlertStage;
  readonly channel: MessageChannel;
  readonly personId: string;
}

/**
 * Moves the alert cursor one rung and commits the next attempt with its send
 * job in the same transaction. The caller holds the alert lock and has already
 * checked eligibility.
 */
export async function advanceMonitorAlert(
  writer: AlertWriter & AdvanceRequest,
): Promise<"advanced" | "exhausted" | "noop"> {
  const { tx, enqueue, log, now, alert, attempt, trigger } = writer;
  if (attempt.personId === null) {
    throw new Error(
      `message_log ${attempt.id} is an alert attempt with no recipient`,
    );
  }

  const next = await nextRungFor(tx, alert, attempt, trigger);
  if (!next) {
    await exhaustMonitorAlert({ tx, enqueue, log, now, alert });
    return "exhausted";
  }

  const nextStep = alert.currentStep + 1;
  const moved = await advanceAlertStep(
    tx,
    alert.id,
    alert.currentStep,
    { step: nextStep, stage: next.stage },
    now,
  );
  if (!moved) return "noop";

  const row = await insertOutbound(
    tx,
    {
      companyId: alert.companyId,
      personId: next.personId,
      journeyId: alert.journeyId,
      purpose: toMessagePurpose(attempt.purpose),
      body: attempt.body,
      channel: next.channel,
      dedupeKey: `monitor_alert:${String(alert.id)}:attempt:${String(nextStep)}`,
      monitorAlert: { id: alert.id, step: nextStep },
    },
    now,
  );
  if (!row) {
    throw new Error(
      `monitor_alert ${alert.id} could not insert attempt ${String(nextStep)}`,
    );
  }
  const job = sendJob(row);
  await enqueue(job.queue, job.payload, job.options, tx);

  log.warn("an unacknowledged Monitor alert moved to its next step", {
    alertId: alert.id,
    messageId: attempt.id,
    step: nextStep,
    stage: next.stage,
    channel: next.channel,
    samePerson: next.personId === attempt.personId,
    trigger,
    purpose: alert.purpose,
    journeyId: alert.journeyId,
  });
  return "advanced";
}

async function nextRungFor(
  tx: Tx,
  alert: MonitorAlert,
  attempt: MessageLog,
  trigger: AdvanceRequest["trigger"],
): Promise<NextRung | undefined> {
  const personId = attempt.personId as string;

  if (trigger !== "removed" && alert.stage === "sms") {
    return trigger === "transport"
      ? { stage: "sms_retry", channel: "sms", personId }
      : { stage: "voice", channel: "voice", personId };
  }
  if (trigger !== "removed" && alert.stage === "sms_retry") {
    return { stage: "voice", channel: "voice", personId };
  }

  // Done with this person: the next one on the list this alert has not addressed yet.
  const candidates = await findList(tx, alert.companyId, "monitor");
  const tried = new Set(await listAttemptRecipientIds(tx, alert.id));
  const next = candidates.find((entry) => !tried.has(entry.personId));
  return next
    ? { stage: "sms", channel: "sms", personId: next.personId }
    : undefined;
}

/**
 * Takes a person off the Monitor list. Their live Journeys go to the person now
 * at the top, and an alert waiting on them moves to the next person at once, so
 * they get no more Traveller details and hold up nobody's alert. The caller has
 * checked that somebody else is on the list.
 */
export async function removeMonitor(
  writer: AlertWriter,
  companyId: string,
  personId: string,
): Promise<void> {
  const { tx, now } = writer;
  await removeFromList(tx, companyId, "monitor", personId);
  const monitor = await findCompanyMonitor(tx, companyId);
  await reassignMonitor(tx, companyId, personId, monitor.id, now);

  for (const alert of await lockAlertsCurrentlyOn(tx, companyId, personId)) {
    if (!(await isAlertSourceActive(tx, alert))) continue;
    const attempt = await findAttemptForStep(tx, alert.id, alert.currentStep);
    if (attempt)
      await advanceMonitorAlert({
        ...writer,
        alert,
        attempt,
        trigger: "removed",
      });
  }
}

async function exhaustMonitorAlert(
  writer: AlertWriter & { readonly alert: MonitorAlert },
): Promise<void> {
  const { tx, enqueue, log, now, alert } = writer;
  const reason = alert.everDelivered ? "unacknowledged" : "undelivered";
  const changed = await markAlertExhausted(tx, alert.id, reason, now);
  if (!changed) return;
  await enqueue("alert.notify-exhausted", { alertId: alert.id }, undefined, tx);
  log.error(
    reason === "undelivered"
      ? "Monitor alert exhausted: no attempt was confirmed delivered"
      : "Monitor alert exhausted: it was delivered and nobody acknowledged",
    {
      alertId: alert.id,
      purpose: alert.purpose,
      journeyId: alert.journeyId,
      exhaustionReason: reason,
    },
  );
}

/** The linked half of `message.confirm`. The caller has established the row is linked. */
export async function confirmMonitorAlertAttempt(
  deps: Pick<Deps, "db" | "clock" | "log" | "enqueue" | "config">,
  messageId: string,
): Promise<void> {
  const now = deps.clock.now();
  const log = deps.log.child({ messageId });

  await deps.db.transaction(async (tx) => {
    const attempt = await lockMessage(tx, messageId);
    if (!attempt)
      throw new Error(
        `message.confirm: message_log ${messageId} does not exist`,
      );
    if (attempt.monitorAlertId === null) {
      throw new Error(
        `message.confirm: message_log ${messageId} is not a Monitor alert attempt`,
      );
    }

    const alert = await lockAlert(tx, attempt.monitorAlertId);
    if (!alert) {
      throw new Error(
        `message_log ${messageId} names monitor_alert ${attempt.monitorAlertId} which does not exist`,
      );
    }

    if (attempt.monitorAlertStep !== alert.currentStep) {
      log.debug("message.confirm: the alert has moved past this attempt");
      return;
    }
    if (alert.acknowledgedAt !== null || alert.exhaustedAt !== null) {
      log.debug("message.confirm: the alert is already settled");
      return;
    }
    if (!(await isAlertSourceActive(tx, alert))) {
      log.info("message.confirm: the monitor alert source is resolved", {
        alertId: alert.id,
      });
      return;
    }
    if (attempt.status === "delivered") {
      log.debug(
        "message.confirm: delivered; the acknowledgement timer owns this attempt",
      );
      return;
    }
    if (
      attempt.status === "pending" ||
      attempt.status === "sending" ||
      attempt.status === "cancelled"
    ) {
      log.debug("message.confirm: no terminal transport state to act on", {
        status: attempt.status,
      });
      return;
    }
    if (attempt.status === "received") {
      throw new Error(
        `message_log ${messageId} is an inbound row linked to a Monitor alert`,
      );
    }

    if (attempt.status === "sent") {
      const deadline = addMinutes(
        attempt.updatedAt,
        deps.config.deliveryWaitMin,
      );
      if (now.getTime() < deadline.getTime()) {
        throw new Error(
          `message.confirm for ${messageId} ran before its delivery wait ended at ${deadline.toISOString()}`,
        );
      }
      const marked = await markUnconfirmed(
        tx,
        messageId,
        `no delivery receipt within ${String(deps.config.deliveryWaitMin)} minutes`,
        now,
      );
      if (!marked) {
        log.debug("message.confirm: a receipt arrived while this job ran");
        return;
      }
      await advanceMonitorAlert({
        tx,
        enqueue: deps.enqueue,
        log,
        now,
        alert,
        attempt: { ...attempt, status: "undelivered" },
        trigger: "transport",
      });
      return;
    }

    // `failed` or `undelivered`: the transport gave up on this attempt.
    await advanceMonitorAlert({
      tx,
      enqueue: deps.enqueue,
      log,
      now,
      alert,
      attempt,
      trigger: "transport",
    });
  });
}

/** What the send job's eligibility guard found after claiming a linked row. */
export type LinkedSendGuard = "send" | "lost_claim" | "cancelled";

/**
 * Re-checked after claiming a linked attempt and before calling the gateway:
 * the claim must still be held and the alert must still want this step sent.
 * A stale, acknowledged, exhausted or resolved-source alert cancels the row
 * with no provider call.
 */
export async function guardLinkedSend(input: {
  readonly tx: Tx;
  readonly claim: SendClaim;
  readonly now: Date;
  readonly log: Logger;
}): Promise<LinkedSendGuard> {
  const { tx, claim, now, log } = input;
  const row = await lockMessage(tx, claim.id);
  if (!row)
    throw new Error(
      `message_log ${claim.id} disappeared while claimed for sending`,
    );
  if (row.status !== "sending" || row.attempts !== claim.attempts) {
    log.debug("message.send: the claim was lost before the gateway call", {
      status: row.status,
      attempts: row.attempts,
    });
    return "lost_claim";
  }
  if (row.monitorAlertId === null) return "send";

  const alert = await lockAlert(tx, row.monitorAlertId);
  if (!alert) {
    throw new Error(
      `message_log ${claim.id} names monitor_alert ${row.monitorAlertId} which does not exist`,
    );
  }

  const reason = await suppressionReason(tx, alert, row);
  if (reason === undefined) return "send";

  const cancelled = await markCancelled(tx, claim, now);
  log.info("monitor alert attempt suppressed before sending", {
    alertId: alert.id,
    messageId: claim.id,
    reason,
    cancelled,
  });
  return "cancelled";
}

async function suppressionReason(
  tx: Tx,
  alert: MonitorAlert,
  attempt: MessageLog,
): Promise<string | undefined> {
  if (attempt.monitorAlertStep !== alert.currentStep) return "stale_step";
  if (alert.acknowledgedAt !== null) return "acknowledged";
  if (alert.exhaustedAt !== null) return "exhausted";
  if (!(await isAlertSourceActive(tx, alert))) return "source_resolved";
  return undefined;
}

