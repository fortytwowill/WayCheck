import { claimArrivalMark } from "../../db/repo/journey";
import type { Deps } from "../../deps";
import { monitorAlertNotArrived } from "../../domain/messages";
import { arrivalRoundKey, dueArrival } from "../../domain/schedule";
import { queueMonitorAlert } from "../../monitor-alerts";
import { enqueueAll } from "../../outbox";
import { QUEUE_PAYLOADS, type PendingJob } from "../queues";
import { loadUnderwayJourney } from "../job-guards";
import { MS_PER_MINUTE } from "../../clock";

/**
 * Tells the Monitor to call when an arrival prompt went unanswered for
 * `ARRIVAL_ALERT_WAIT_MIN`.
 *
 * Safety invariant 3: `arrival_alert_sent_at` is claimed with a conditional
 * update on its own null, so this job alerts once however often it runs, and the
 * dedupe key stops a second alert even if the Traveller's `NO` already produced
 * one. Invariant 2: the claim and the alert commit together.
 */

export async function runArrivalAlert(
  deps: Deps,
  payload: unknown,
): Promise<void> {
  const { journeyId } = QUEUE_PAYLOADS["arrival.alert"].parse(payload);
  const log = deps.log.child({ journeyId });
  const now = deps.clock.now();

  const parties = await loadUnderwayJourney(
    deps,
    "arrival.alert",
    log,
    journeyId,
  );
  if (!parties) return;
  const { journey: current, company, traveller } = parties;
  if (current.arrivalAlertSentAt) {
    log.debug("arrival.alert: the Monitor has already been alerted");
    return;
  }
  // An Arrival Extension resets the prompt, so an alert job left over from an
  // earlier round must not fire before the new prompt has had its wait.
  const waitMs = deps.config.arrivalAlertWaitMin * MS_PER_MINUTE;
  if (
    !current.arrivalPromptSentAt ||
    now.getTime() < current.arrivalPromptSentAt.getTime() + waitMs
  ) {
    log.debug("arrival.alert: not due yet; a later round is scheduled");
    return;
  }
  if (!current.destination) {
    throw new Error(`arrival.alert: journey ${journeyId} has no destination`);
  }
  const { destination } = current;
  const expectedAt = dueArrival(current);

  const jobs: PendingJob[] = [];
  const claimed = await deps.db.transaction(async (tx) => {
    if (
      !(await claimArrivalMark(
        tx,
        journeyId,
        "alert",
        current.extensionCount,
        now,
      ))
    )
      return false;

    await queueMonitorAlert(
      tx,
      jobs,
      {
        companyId: current.companyId,
        journeyId,
        personId: current.monitorId,
        purpose: "monitor_alert_not_arrived",
        originKey: arrivalRoundKey(
          "monitor_alert_not_arrived",
          journeyId,
          current.extensionCount,
        ),
        subjectId: journeyId,
        arrivalRound: current.extensionCount,
        body: monitorAlertNotArrived({
          travellerName: traveller.name,
          travellerPhone: traveller.phone,
          destination,
          expectedAt,
          zone: company.timeZone,
        }),
      },
      now,
    );
    return true;
  });

  if (!claimed) {
    log.debug("arrival.alert: another run claimed the alert");
    return;
  }

  await enqueueAll(deps.enqueue, jobs);

  if (jobs.length === 0) {
    // The Traveller's `NO` already queued this alert under the same dedupe key.
    log.warn("arrival.alert: the Monitor alert was already queued");
  }

  log.warn("arrival not confirmed; the Monitor has been alerted", {
    monitorId: current.monitorId,
    destination,
  });
}
