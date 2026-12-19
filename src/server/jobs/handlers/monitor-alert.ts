import { listAdminEmails } from "../../db/repo/console-member";
import { findSendTarget, lockMessage } from "../../db/repo/message-log";
import {
  findAttemptForStep,
  isAlertSourceActive,
  lockAlert,
} from "../../db/repo/monitor-alert";
import type { Deps } from "../../deps";
import { monitorAlertExhaustedEmail } from "../../domain/messages";
import { QUEUE_PAYLOADS } from "../queues";
import { sendToAll } from "../../mail/send-to-all";
import { advanceMonitorAlert, readMonitorAlert } from "../../monitor-alerts";

/**
 * The durable acknowledgement deadline (Issue C2a). A delivered attempt armed
 * exactly one of these with `start_after` at its persisted `ack_due_at`; firing
 * early is an error for the job runner to retry, never permission to call
 * early. Nothing scans for unacknowledged alerts.
 */
export async function runMonitorAlertAckTimeout(
  deps: Deps,
  payload: unknown,
): Promise<void> {
  const { alertId, messageId } =
    QUEUE_PAYLOADS["alert.ack-timeout"].parse(payload);
  const log = deps.log.child({ alertId, messageId });
  const now = deps.clock.now();

  await deps.db.transaction(async (tx) => {
    // Attempt first, then alert: every writer takes the two row locks in this order.
    const attempt = await lockMessage(tx, messageId);
    if (!attempt) {
      throw new Error(
        `alert.ack-timeout: message_log ${messageId} does not exist`,
      );
    }
    if (attempt.monitorAlertId !== alertId) {
      throw new Error(
        `alert.ack-timeout: message_log ${messageId} is not an attempt of monitor_alert ${String(alertId)}`,
      );
    }
    const alert = await lockAlert(tx, alertId);
    if (!alert) {
      throw new Error(
        `alert.ack-timeout: monitor_alert ${String(alertId)} does not exist`,
      );
    }

    if (alert.acknowledgedAt !== null) {
      log.debug("alert.ack-timeout: the alert was already acknowledged");
      return;
    }
    if (alert.exhaustedAt !== null) {
      log.debug("alert.ack-timeout: the alert was already exhausted");
      return;
    }
    if (attempt.monitorAlertStep !== alert.currentStep) {
      log.debug("alert.ack-timeout: the alert has moved past this attempt");
      return;
    }
    if (alert.ackDueAt === null) {
      log.debug(
        "alert.ack-timeout: this attempt has no armed acknowledgement window",
      );
      return;
    }
    if (now.getTime() < alert.ackDueAt.getTime()) {
      throw new Error(
        `alert.ack-timeout fired before the persisted deadline ${alert.ackDueAt.toISOString()}`,
      );
    }
    if (!(await isAlertSourceActive(tx, alert))) {
      log.info(
        "alert.ack-timeout: the alert source is resolved; leaving it alone",
        {
          alertId,
          purpose: alert.purpose,
        },
      );
      return;
    }

    await advanceMonitorAlert({
      tx,
      enqueue: deps.enqueue,
      log,
      now,
      alert,
      attempt,
      trigger: "ack_timeout",
    });
  });
}

/**
 * Emails the Company's Admins and the operator when an alert ran out of
 * people and channels (Issue C2a). One logical notification job: a crash after
 * some addresses were emailed can repeat on retry, which is why the promise is
 * "one job", not "exactly once in the inbox".
 */
export async function runMonitorAlertNotifyExhausted(
  deps: Deps,
  payload: unknown,
): Promise<void> {
  const { alertId } = QUEUE_PAYLOADS["alert.notify-exhausted"].parse(payload);
  const log = deps.log.child({ alertId });

  const alert = await readMonitorAlert(deps.db, alertId);
  if (!alert) {
    throw new Error(
      `alert.notify-exhausted: monitor_alert ${String(alertId)} does not exist`,
    );
  }
  if (alert.acknowledgedAt !== null) {
    log.debug(
      "alert.notify-exhausted: the alert was acknowledged late; no email",
    );
    return;
  }
  if (!(await isAlertSourceActive(deps.db, alert))) {
    log.info("alert.notify-exhausted: the alert source is resolved; no email", {
      purpose: alert.purpose,
    });
    return;
  }

  const attempt = await findAttemptForStep(
    deps.db,
    alert.id,
    alert.currentStep,
  );
  if (!attempt) {
    throw new Error(
      `alert.notify-exhausted: monitor_alert ${String(alertId)} has no attempt for step ${String(alert.currentStep)}`,
    );
  }
  const target = await findSendTarget(deps.db, attempt.id);
  const reason =
    alert.exhaustionReason === "unacknowledged"
      ? "unacknowledged"
      : "undelivered";
  const email = monitorAlertExhaustedEmail({
    alertId: alert.id,
    purpose: alert.purpose,
    reason,
    journeyId: alert.journeyId,
    // The operator has to be able to ring this number, so it is not masked here.
    recipientPhone: target?.toPhone ?? "unknown",
    body: attempt.body,
  });

  log.error("MONITOR ALERT EXHAUSTED: nobody acknowledged it", {
    alertId: alert.id,
    purpose: alert.purpose,
    journeyId: alert.journeyId,
    exhaustionReason: reason,
    to: target?.toPhone,
  });

  const admins = await listAdminEmails(deps.db, alert.companyId);
  const operator = deps.config.operatorEmail?.toLowerCase();
  const recipients = [...new Set(operator ? [...admins, operator] : admins)];
  if (recipients.length === 0) {
    log.error(
      "the exhausted alert was not emailed: no Admin and no OPERATOR_EMAIL to send it to",
      {
        alertId: alert.id,
      },
    );
    return;
  }

  await sendToAll(deps, recipients, email, "the Monitor alert exhaustion", {
    alertId: alert.id,
  });
}
