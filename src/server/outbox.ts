import {
  REPLY_BACKLOG_MAX_PER_COMPANY,
  REPLY_BACKLOG_MAX_PER_PERSON,
} from "./config";
import type { Executor } from "./db/client";
import {
  countPendingTexts,
  insertOutbound,
  type OutboundInput,
} from "./db/repo/message-log";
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
): Promise<void> {
  const row = await insertOutbound(exec, input, now);
  if (row) {
    jobs.push({ queue: "message.send", payload: { messageId: row.id } });
  }
}

/**
 * `queueText` for the answer to an inbound text, which anyone holding the phone
 * can ask for as often as they like. It is dropped while too much is unsent.
 */
export async function queueReply(
  exec: Executor,
  jobs: PendingJob[],
  input: OutboundInput & { readonly personId: string },
  now: Date,
  log: Logger,
): Promise<void> {
  const pending = await countPendingTexts(exec, input.companyId, input.personId);
  if (
    pending.person >= REPLY_BACKLOG_MAX_PER_PERSON ||
    (pending.company >= REPLY_BACKLOG_MAX_PER_COMPANY &&
      !Object.hasOwn(SAFETY_REPLIES, input.purpose))
  ) {
    log.warn("reply not sent: too many texts are still waiting", {
      companyId: input.companyId,
      personId: input.personId,
      purpose: input.purpose,
    });
    return;
  }
  await queueText(exec, jobs, input, now);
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
