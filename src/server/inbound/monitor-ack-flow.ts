import type { Tx } from "../db/client";
import { linkInboundToJourney } from "../db/repo/message-log";
import { PG_INT_MAX, type Company, type Person } from "../db/schema";
import type { Deps } from "../deps";
import { monitorAckConfirmation } from "../domain/messages";
import type { PendingJob } from "../jobs/queues";
import { acknowledgeMonitorAlert } from "../monitor-alerts";
import { queueText } from "../outbox";
import type { InboundResult } from "./handle-inbound";

/**
 * A Monitor's `ACK <id>` text (Issue C2a). Only the exact reference form is
 * accepted: bare `ACK`, `OK`, `YES`, `NO`, `STOP` and a guess at the newest
 * alert do nothing. The sender and Company come from the verified webhook's
 * `From` and `To`, and the shared acknowledgement operation checks the sender
 * is the alert's current recipient before exposing any outcome.
 */

const ACK_PATTERN = /^ACK[ \t]+([1-9][0-9]{0,9})$/i;

/** The alert id in an `ACK <id>` text, or undefined when the text is not one. */
export function parseMonitorAck(body: string): number | undefined {
  const match = ACK_PATTERN.exec(body.trim());
  if (!match) return undefined;
  const id = Number(match[1]);
  return Number.isInteger(id) && id >= 1 && id <= PG_INT_MAX ? id : undefined;
}

export interface MonitorAckContext {
  readonly deps: Deps;
  readonly exec: Tx;
  readonly company: Company;
  readonly monitor: Person;
  readonly alertId: number;
  readonly inboundId: string;
  readonly now: Date;
  readonly jobs: PendingJob[];
}

/** Acknowledges one alert by SMS and queues the confirmation text, in the inbound transaction. */
export async function handleMonitorAck(
  ctx: MonitorAckContext,
): Promise<InboundResult> {
  const outcome = await acknowledgeMonitorAlert(ctx.exec, {
    companyId: ctx.company.id,
    alertId: ctx.alertId,
    now: ctx.now,
    actor: { source: "sms", personId: ctx.monitor.id },
  });

  if (outcome.kind !== "acknowledged") {
    // Invariant 1: a reference that did not take effect is visible without
    // unmasking the sender's phone number.
    ctx.deps.log.info("monitor ACK text did not acknowledge an alert", {
      alertId: ctx.alertId,
      personId: ctx.monitor.id,
      outcome: outcome.kind,
    });
    return { handled: false, reason: "no_pending_monitor_alert" };
  }

  await linkInboundToJourney(
    ctx.exec,
    ctx.inboundId,
    outcome.journeyId,
    ctx.now,
  );
  await queueText(
    ctx.exec,
    ctx.jobs,
    {
      companyId: ctx.company.id,
      personId: ctx.monitor.id,
      journeyId: outcome.journeyId,
      purpose: "monitor_alert_acknowledged",
      body: monitorAckConfirmation({ alertId: ctx.alertId }),
      dedupeKey: `monitor_alert_acknowledged:${String(ctx.alertId)}`,
    },
    ctx.now,
  );
  ctx.deps.log.info("monitor alert acknowledged by SMS", {
    alertId: ctx.alertId,
    personId: ctx.monitor.id,
    journeyId: outcome.journeyId,
  });
  return { handled: true };
}
