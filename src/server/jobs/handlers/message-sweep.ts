import { SWEEP_PENDING_MIN_AGE_MIN } from "../../config";
import { runWithCompanyContext } from "../../db/client";
import { listCompanyIds } from "../../db/repo/company-scope";
import {
  findPendingOlderThan,
  recoverStrandedClaims,
} from "../../db/repo/message-log";
import type { Deps } from "../../deps";
import { addMinutes } from "../../clock";
import { enqueueAll, sendJob } from "../../outbox";

/**
 * The outbox safety net, run on a schedule. Two jobs in one pass:
 *
 * 1. Return claims a dead worker left in `sending` to `pending`.
 * 2. Enqueue a send for every `pending` row older than the minimum age.
 *
 * Without this, a crash between the commit that queued a message and the job
 * that sends it would lose the message silently, which for a Monitor alert means
 * nobody is told while the Traveller believes someone is watching.
 */

export async function runMessageSweep(deps: Deps): Promise<void> {
  const now = deps.clock.now();

  for (const companyId of await listCompanyIds(deps.db)) {
    await runWithCompanyContext(companyId, async () => {
      const recovered = await recoverStrandedClaims(
        deps.db,
        addMinutes(now, -deps.config.sendClaimTimeoutMin),
        now,
        companyId,
      );
      for (const row of recovered) {
        deps.log.warn(
          "recovered a send claim from a worker that stopped mid-send",
          {
            messageId: row.id,
            purpose: row.purpose,
            attempts: row.attempts,
          },
        );
      }

      const due = await findPendingOlderThan(
        deps.db,
        addMinutes(now, -SWEEP_PENDING_MIN_AGE_MIN),
        companyId,
      );
      for (const row of due) {
        await enqueueAll(deps.enqueue, [sendJob(row)]);
      }
    });
  }
}
