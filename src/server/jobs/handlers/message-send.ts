import { MAX_SEND_ATTEMPTS } from "../../config";
import { needsDeliveryConfirmation } from "../../domain/delivery";
import { voiceScriptUrl } from "../../domain/voice";
import {
  claimForSending,
  findSendTarget,
  markFailed,
  markSent,
  releaseForRetry,
} from "../../db/repo/message-log";
import type { MessageLog } from "../../db/schema";
import type { Deps } from "../../deps";
import type { Logger } from "../../log";
import { guardLinkedSend } from "../../monitor-alerts";
import { redactReason } from "../../redact";
import { QUEUE_PAYLOADS } from "../queues";
import { addMinutes } from "../../clock";

/**
 * Sends one queued message. The outbox half that talks to the gateway.
 *
 * Safety invariant 3: the row is claimed with a conditional update, so running
 * this twice sends one text. Invariant 1: a send that can never succeed leaves a
 * `failed` row and an error log rather than disappearing.
 *
 * A Monitor alert attempt (Issue C2a) is first checked against its alert after
 * the claim, before any provider call: a stale, acknowledged, exhausted or
 * source-resolved alert cancels the row and nothing is sent. Claiming,
 * recording the send and queuing the confirmation all stay outside the
 * provider-error catch, so an accepted send is never reported as a refusal.
 */
export async function runMessageSend(
  deps: Deps,
  payload: unknown,
): Promise<void> {
  const { messageId } = QUEUE_PAYLOADS["message.send"].parse(payload);
  const log = deps.log.child({ messageId });

  const claimed = await claimForSending(deps.db, messageId, deps.clock.now());
  if (!claimed) {
    // Not pending: already sent, already failed, or claimed by another worker.
    log.debug("message.send: no pending row to claim");
    return;
  }

  if (claimed.monitorAlertId !== null) {
    const guard = await deps.db.transaction((tx) =>
      guardLinkedSend({
        tx,
        claim: { id: claimed.id, attempts: claimed.attempts },
        now: deps.clock.now(),
        log,
      }),
    );
    if (guard !== "send") {
      log.debug("message.send: linked alert attempt suppressed", { guard });
      return;
    }
  }

  const target = await findSendTarget(deps.db, messageId);
  if (!target) {
    // Invariant 1: never swallow. A queued message with no recipient is a bug,
    // and the row stays in `sending` for the sweep to retry after the throw.
    throw new Error(`message_log ${messageId} has no recipient to send to`);
  }

  let providerSid: string;
  try {
    ({ providerSid } =
      claimed.channel === "voice"
        ? await deps.gateway.placeCall({
            from: target.fromPhone,
            companyId: claimed.companyId,
            to: target.toPhone,
            // The provider fetches the words from this URL when the call
            // connects, so the row's id travels in it rather than the body.
            twimlUrl: voiceScriptUrl(deps.config, messageId),
          })
        : await deps.gateway.sendSms({
            from: target.fromPhone,
            companyId: claimed.companyId,
            to: target.toPhone,
            body: target.body,
          }));
  } catch (error: unknown) {
    await recordFailedAttempt(deps, log, claimed, target.toPhone, error);
    return;
  }

  const sentAt = deps.clock.now();
  const recorded = await recordSent(deps, log, claimed, providerSid, sentAt);
  if (!recorded) {
    // The text went out twice: the sweep handed this slow call's row to
    // another worker, which has already recorded its own send.
    log.warn("message sent, but another worker had already recorded this row", {
      purpose: claimed.purpose,
      attempts: claimed.attempts,
      providerSid,
    });
    return;
  }
  log.info("message sent", {
    purpose: claimed.purpose,
    to: target.toPhone,
    attempts: claimed.attempts,
    providerSid,
  });
}

/**
 * Records the accepted send and arms the delivery confirmation one delivery
 * wait later. For a linked attempt the marker and the confirm job commit in one
 * transaction, so a crash cannot leave a sent alert with no confirmation timer.
 */
async function recordSent(
  deps: Deps,
  log: Logger,
  claimed: MessageLog,
  providerSid: string,
  sentAt: Date,
): Promise<boolean> {
  const confirmOptions = {
    startAfter: addMinutes(sentAt, deps.config.deliveryWaitMin),
  };

  if (claimed.monitorAlertId !== null) {
    return deps.db.transaction(async (tx) => {
      if (!(await markSent(tx, claimed.id, providerSid, sentAt))) return false;
      if (needsDeliveryConfirmation(claimed.purpose)) {
        await deps.enqueue(
          "message.confirm",
          { messageId: claimed.id },
          confirmOptions,
          tx,
        );
      }
      return true;
    });
  }

  const ok = await markSent(deps.db, claimed.id, providerSid, sentAt);
  if (!ok) return false;

  // SPEC.md Reliability 1: an alert counts as delivered only on a `delivered`
  // receipt. This is the timer that makes silence mean something, and it is
  // armed only for the alerts, not for every text.
  if (needsDeliveryConfirmation(claimed.purpose)) {
    await deps.enqueue(
      "message.confirm",
      { messageId: claimed.id },
      { ...confirmOptions, singletonKey: `message.confirm:${claimed.id}` },
    );
  }
  log.debug("message send recorded", { purpose: claimed.purpose });
  return true;
}

/**
 * The failed half of a send: retry or give up, but only while this worker still
 * holds the claim. Rethrows on a retry so the job runner tries again. A linked
 * attempt that gives up records `failed` and its immediate confirm job in one
 * transaction, and that confirm advances the alert.
 */
async function recordFailedAttempt(
  deps: Deps,
  log: Logger,
  claimed: MessageLog,
  to: string,
  error: unknown,
): Promise<void> {
  // Stored in `message_log.error` as well as logged.
  const reason = redactReason(error);
  const giveUp = claimed.attempts >= MAX_SEND_ATTEMPTS;
  const now = deps.clock.now();

  if (giveUp) {
    const held =
      claimed.monitorAlertId !== null
        ? await giveUpLinkedAttempt(deps, claimed, reason, now)
        : await markFailed(deps.db, claimed, reason, now);

    if (!held) {
      // The sweep gave this slow call's row to another worker, whose result
      // stands. Nothing here to retry or record.
      log.warn(
        "message send failed after another worker took over the row; leaving it to them",
        {
          purpose: claimed.purpose,
          attempts: claimed.attempts,
          error: reason,
        },
      );
      return;
    }

    log.error("message failed permanently; nobody will receive it", {
      purpose: claimed.purpose,
      to,
      attempts: claimed.attempts,
      error: reason,
    });
    // Terminal: rethrowing would make the job runner retry a message that
    // has already been given up on and recorded.
    return;
  }

  const held = await releaseForRetry(deps.db, claimed, reason, now);
  if (!held) {
    log.warn(
      "message send failed after another worker took over the row; leaving it to them",
      {
        purpose: claimed.purpose,
        attempts: claimed.attempts,
        error: reason,
      },
    );
    return;
  }

  log.warn("message send failed; will retry", {
    purpose: claimed.purpose,
    attempts: claimed.attempts,
    error: reason,
  });
  throw error;
}

/** Terminal provider refusal on a linked attempt: `failed` and its confirm job commit together. */
async function giveUpLinkedAttempt(
  deps: Deps,
  claim: MessageLog,
  reason: string,
  now: Date,
): Promise<boolean> {
  return deps.db.transaction(async (tx) => {
    if (!(await markFailed(tx, claim, reason, now))) return false;
    await deps.enqueue(
      "message.confirm",
      { messageId: claim.id },
      undefined,
      tx,
    );
    return true;
  });
}
