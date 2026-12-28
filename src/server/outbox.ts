import { addMinutes } from "./clock";
import {
  REPLY_BACKLOG_MAX_PER_COMPANY,
  REPLY_BACKLOG_MAX_PER_PERSON,
  REPLY_HOURLY_MAX_PER_PERSON,
  SEND_PRIORITY_ALERT,
  SEND_PRIORITY_REPLY,
} from "./config";
import type { Executor } from "./db/client";
import {
  countInboundSince,
  countPendingTexts,
  insertOutbound,
  type OutboundInput,
} from "./db/repo/message-log";
import type { MessageLog } from "./db/schema";
import { needsDeliveryConfirmation } from "./domain/delivery";
import type { Enqueue, PendingJob } from "./jobs/queues";
import type { Logger } from "./log";

/**
 * Replies about a live Incident or missed arrival. Another phone's backlog must
 * not silence them; the sender's own still does.
 */
const SAFETY_REPLIES: Readonly<Record<string, true>> = {
  incident_already_open: true,
  incident_type_question: true,
  incident_type_ack: true,
  monitor_will_call: true,
};

/**
 * The job that sends a row. An alert or a Check-in prompt goes ahead of every
 * other waiting text, so no Company's backlog can delay it.
 */
export function sendJob(
  row: Pick<MessageLog, "id" | "purpose">,
  priority?: number,
): PendingJob {
  const chosen =
    priority ??
    (needsDeliveryConfirmation(row.purpose) ? SEND_PRIORITY_ALERT : undefined);
  return {
    queue: "message.send",
    payload: { messageId: row.id },
    ...(chosen === undefined ? {} : { options: { priority: chosen } }),
  };
}

/**
 * The outbox write, used by the inbound handler and by every job that sends.
 *
 * Safety invariant 2: the row that announces a state change is inserted in the
 * same transaction as the change. The send job is only *collected* here and
 * enqueued by the caller after the commit, because a job that started before the
 * commit would read a row that does not exist yet, and a job enqueued inside a
 * transaction that then rolls back would send a text about something that never
 * happened.
 *
 * A deduped insert adds no job, so a handler that runs twice queues one text.
 */
export async function queueText(
  exec: Executor,
  jobs: PendingJob[],
  input: OutboundInput,
  now: Date,
  priority?: number,
): Promise<void> {
  const row = await insertOutbound(exec, input, now);
  if (row) jobs.push(sendJob(row, priority));
}

/**
 * `queueText` for the answer to an inbound text, which anyone holding the phone
 * can ask for as often as they like. It is dropped while too much is unsent or
 * when the phone sent too many texts in the last hour, and waits behind every other
 * text unless it is a safety reply.
 */
export async function queueReply(
  exec: Executor,
  jobs: PendingJob[],
  input: OutboundInput & { readonly personId: string },
  now: Date,
  log: Logger,
): Promise<void> {
  const isSafetyReply = Object.hasOwn(SAFETY_REPLIES, input.purpose);
  const lastHour = await countInboundSince(
    exec,
    input.personId,
    addMinutes(now, -60),
  );
  if (lastHour > REPLY_HOURLY_MAX_PER_PERSON) {
    log.warn("reply not sent: this phone sent too many texts in an hour", {
      companyId: input.companyId,
      personId: input.personId,
      purpose: input.purpose,
    });
    return;
  }
  const pending = await countPendingTexts(
    exec,
    input.companyId,
    input.personId,
  );
  if (
    pending.person >= REPLY_BACKLOG_MAX_PER_PERSON ||
    (pending.company >= REPLY_BACKLOG_MAX_PER_COMPANY && !isSafetyReply)
  ) {
    log.warn("reply not sent: too many texts are still waiting", {
      companyId: input.companyId,
      personId: input.personId,
      purpose: input.purpose,
    });
    return;
  }
  await queueText(
    exec,
    jobs,
    input,
    now,
    isSafetyReply ? undefined : SEND_PRIORITY_REPLY,
  );
}

/**
 * The other half of the outbox convention: hands the jobs `queueText` collected
 * to the job runner. Call it only after the transaction that collected them has
 * committed.
 */
export async function enqueueAll(
  enqueue: Enqueue,
  jobs: readonly PendingJob[],
): Promise<void> {
  for (const job of jobs) {
    await enqueue(job.queue, job.payload, job.options);
  }
}
