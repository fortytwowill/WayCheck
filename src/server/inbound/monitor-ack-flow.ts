import type { Tx } from "../db/client";
import { linkInboundToJourney } from "../db/repo/message-log";
import { findAlertsWaitingFor } from "../db/repo/monitor-alert";
import type { Company, Person } from "../db/schema";
import type { Deps } from "../deps";
import {
  monitorAckConfirmation,
  monitorNothingWaiting,
} from "../domain/messages";
import type { PendingJob } from "../jobs/queues";
import { acknowledgeMonitorAlert } from "../monitor-alerts";
import { queueReply, queueText } from "../outbox";
import type { InboundResult } from "./handle-inbound";

/**
 * A Monitor's `ACK` text. One `ACK` stops one alert, the longest waiting of
 * those currently on the sender, and the reply names it and lists the rest.
 * `OK`, `YES`, `NO` and `STOP` do nothing. The sender and Company come from the
 * verified webhook's `From` and `To`.
 */

const ACK_PATTERN = /^ACK[.!]?$/i;

export function isMonitorAck(body: string): boolean {
  return ACK_PATTERN.test(body.trim());
}

export interface MonitorAckContext {
  readonly deps: Deps;
  readonly exec: Tx;
  readonly company: Company;
  readonly monitor: Person;
  readonly inboundId: string;
  readonly now: Date;
  readonly jobs: PendingJob[];
}

/** Acknowledges one alert by SMS and queues the confirmation text, in the inbound transaction. */
export async function handleMonitorAck(
  ctx: MonitorAckContext,
): Promise<InboundResult> {
  const waiting = await findAlertsWaitingFor(
    ctx.exec,
    ctx.company.id,
    ctx.monitor.id,
  );
  for (const [index, alert] of waiting.entries()) {
    const outcome = await acknowledgeMonitorAlert(ctx.exec, {
      companyId: ctx.company.id,
      alertId: alert.id,
      now: ctx.now,
      actor: { source: "sms", personId: ctx.monitor.id },
    });
    // Another ACK, or the Traveller, settled it a moment ago: take the next one.
    if (outcome.kind !== "acknowledged") continue;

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
        body: monitorAckConfirmation({
          acknowledged: alert,
          waiting: waiting.slice(index + 1),
        }),
        dedupeKey: `monitor_alert_acknowledged:${String(alert.id)}`,
      },
      ctx.now,
    );
    ctx.deps.log.info("monitor alert acknowledged by SMS", {
      alertId: alert.id,
      personId: ctx.monitor.id,
      journeyId: outcome.journeyId,
    });
    return { handled: true };
  }

  // Invariant 1: an ACK that stopped nothing is answered and logged.
  ctx.deps.log.info("monitor ACK text did not acknowledge an alert", {
    personId: ctx.monitor.id,
  });
  await queueReply(
    ctx.exec,
    ctx.jobs,
    {
      companyId: ctx.company.id,
      personId: ctx.monitor.id,
      purpose: "not_recognized",
      body: monitorNothingWaiting(),
      dedupeKey: `not_recognized:${ctx.inboundId}`,
    },
    ctx.now,
    ctx.deps.log,
  );
  return { handled: false, reason: "no_pending_monitor_alert" };
}
