import { sql } from "drizzle-orm";
import postgres from "postgres";
import { PgBoss, fromDrizzle } from "pg-boss";

import {
  CONDITIONS_PURGE_CRON,
  JOB_RETRY_DELAY_SECONDS,
  JOB_RETRY_LIMIT,
  MESSAGE_SWEEP_CRON,
  MESSAGING_CHECK_CRON,
  SEND_WORKERS,
} from "../config";
import type { Logger } from "../log";
import { QUEUE_NAMES, type Enqueue, type QueueName } from "./queues";

/**
 * The only module that knows pg-boss exists (an eslint rule enforces it).
 *
 * Everything else takes the `Enqueue` port or a plain `run(deps, payload)`
 * handler, so the whole Journey loop is testable by calling handlers directly
 * and reading back what they queued. pg-boss itself is proven by the durability
 * and end-to-end tests, not by every behaviour test.
 *
 * Retries are pg-boss's, with backoff, as docs/BACKEND.md requires. No handler
 * writes its own retry loop.
 */

/**
 * How many due jobs one `runDue` call takes. A Journey's longest burst is its
 * Check-in schedule, which `MAX_JOURNEY_HOURS` caps well below this.
 */
const RUN_DUE_BATCH_SIZE = 50;

/** A handler as the runner sees it: the payload is unvalidated until it parses it. */
export type JobHandler = (payload: unknown) => Promise<void>;

export type HandlerRegistry = Readonly<Record<QueueName, JobHandler>>;

/**
 * Invariant 1: pg-boss records a handler's throw in its own table and
 * retries, but nothing reads that table. The log line is what an operator,
 * and the error reporter, sees.
 */
export function loggingFailures(
  queue: QueueName,
  handler: JobHandler,
  log: Logger,
): JobHandler {
  return async (payload) => {
    try {
      await handler(payload);
    } catch (error: unknown) {
      log.error("job failed", { queue, error });
      throw error;
    }
  };
}

export interface BossHandle {
  /** Queues a job. Passed to handlers as `deps.enqueue`. */
  readonly enqueue: Enqueue;
  /** Registers every handler and starts polling. The worker calls this; the web process does not. */
  work(registry: HandlerRegistry): Promise<void>;
  /**
   * Runs every job currently due on one queue and returns how many ran. The
   * tests' stand-in for `work`: no polling and no sleeping, and one queue at a
   * time so a test fires the Journey's timers in the order real time would.
   *
   * A handler that throws marks its job failed for pg-boss to retry, and the
   * error is rethrown so a test cannot pass over a job that did not finish.
   *
   * `limit` caps how many jobs one call takes. A test driving a Journey with a
   * `FixedClock` passes 1: every job a real worker would still be waiting for is
   * already past its `start_after` in database time, so one at a time, in the
   * order they were created, is what keeps the sequence the Traveller sees.
   */
  runDue(
    queue: QueueName,
    handler: JobHandler,
    limit?: number,
  ): Promise<number>;
  /** Waits for running handlers, then closes the pool. */
  stop(): Promise<void>;
}

export interface StartBossOptions {
  readonly connectionString: string;
  readonly log: Logger;
  /**
   * For a process that only queues jobs, on the app's login: that login may
   * add rows to the queue and nothing else, so no polling, schedules or upkeep.
   */
  readonly sendOnly?: boolean;
}

/**
 * Installs or upgrades pg-boss's schema as the database owner, declares every
 * queue and grants access: `waycheck_app` may add and read jobs,
 * `waycheck_worker` runs them. Run by `bun run db:migrate`.
 */
export async function installBoss(ownerUrl: string): Promise<void> {
  const boss = new PgBoss({
    connectionString: ownerUrl,
    supervise: false,
    schedule: false,
  });
  await boss.start();
  // Declared here so that the web process can queue before the worker first
  // runs. `createQueue` is idempotent.
  for (const queue of QUEUE_NAMES) {
    await boss.createQueue(queue, {
      retryLimit: JOB_RETRY_LIMIT,
      retryDelay: JOB_RETRY_DELAY_SECONDS,
      retryBackoff: true,
    });
  }
  await boss.stop();

  const owner = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    await owner.unsafe(`
      grant usage on schema pgboss to "waycheck_app", "waycheck_worker";
      revoke update, delete on all tables in schema pgboss from "waycheck_app";
      grant select, insert on all tables in schema pgboss to "waycheck_app";
      grant select, insert, update, delete on all tables in schema pgboss to "waycheck_worker";
      grant usage, select on all sequences in schema pgboss to "waycheck_app", "waycheck_worker";
      grant execute on all functions in schema pgboss to "waycheck_app", "waycheck_worker";
      alter default privileges in schema pgboss revoke update, delete on tables from "waycheck_app";
      alter default privileges in schema pgboss grant select, insert on tables to "waycheck_app";
      alter default privileges in schema pgboss grant select, insert, update, delete on tables to "waycheck_worker";
      alter default privileges in schema pgboss grant usage, select on sequences to "waycheck_app", "waycheck_worker";
      alter default privileges in schema pgboss grant execute on functions to "waycheck_app", "waycheck_worker";
    `);
  } finally {
    await owner.end({ timeout: 5 });
  }
}

/**
 * Connects to the queue. `bun run db:migrate` installs pg-boss's schema and
 * declares the queues as the database owner: neither login can.
 */
export async function startBoss(
  options: StartBossOptions,
): Promise<BossHandle> {
  const boss = new PgBoss({
    connectionString: options.connectionString,
    migrate: false,
    createSchema: false,
    ...(options.sendOnly
      ? { supervise: false, schedule: false, registerInstance: false }
      : {}),
  });

  // Invariant 1: a job runner that fails quietly would stop every alert without
  // anyone noticing, so its errors go to the logger rather than nowhere.
  boss.on("error", (error: unknown) => {
    options.log.error("pg-boss error", { error });
  });

  await boss.start();

  if (!options.sendOnly) {
    await boss.schedule("message.sweep", MESSAGE_SWEEP_CRON, {});
    await boss.schedule("messaging.check", MESSAGING_CHECK_CRON, {});
    await boss.schedule("conditions.purge", CONDITIONS_PURGE_CRON, {});
  }

  const enqueue: Enqueue = async (queue, payload, jobOptions, tx) => {
    const id = await boss.send(queue, payload as object, {
      ...(jobOptions?.startAfter ? { startAfter: jobOptions.startAfter } : {}),
      ...(jobOptions?.priority ? { priority: jobOptions.priority } : {}),
      ...(jobOptions?.debounceSeconds && jobOptions.singletonKey
        ? {
            singletonKey: jobOptions.singletonKey,
            singletonSeconds: jobOptions.debounceSeconds,
            singletonNextSlot: true,
          }
        : {}),
      // The transaction-aware send: the job row commits with the state change.
      ...(tx ? { db: fromDrizzle(tx, sql) } : {}),
    });
    // A transactional send is guarded by the state change under lock, never by
    // a singleton key, so a null answer means the insert did not happen and the
    // transaction must roll back rather than believe its job exists.
    if (tx && id === null) {
      throw new Error(
        `pg-boss refused to enqueue ${queue} inside the transaction`,
      );
    }
  };

  return {
    enqueue,
    work: async (registry) => {
      for (const queue of QUEUE_NAMES) {
        const handler = loggingFailures(queue, registry[queue], options.log);
        // One job per fetch: the handlers are short, and a batch would let one
        // unexpected throw abandon the other jobs it was fetched with.
        // While jobs are due the next fetch follows at once, not at the next poll.
        await boss.work<unknown>(
          queue,
          {
            batchSize: 1,
            burstWhenBatchFull: true,
            localConcurrency: queue === "message.send" ? SEND_WORKERS : 1,
          },
          async (jobs) => {
            for (const job of jobs) {
              await handler(job.data);
            }
          },
        );
      }
      options.log.info("worker listening", { queues: QUEUE_NAMES.length });
    },
    runDue: async (queue, handler, limit = RUN_DUE_BATCH_SIZE) => {
      const jobs = await boss.fetch<unknown>(queue, { batchSize: limit });

      for (const job of jobs) {
        try {
          await handler(job.data);
          await boss.complete(queue, job.id);
        } catch (error: unknown) {
          await boss.fail(queue, job.id, {
            message: error instanceof Error ? error.message : String(error),
          });
          throw error;
        }
      }

      return jobs.length;
    },
    stop: async () => {
      await boss.stop();
    },
  };
}
