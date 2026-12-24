import { askNextApprover } from "../../approval-flow";
import { findApprovalById } from "../../db/repo/approval";
import type { Deps } from "../../deps";
import { enqueueAll } from "../../outbox";
import { QUEUE_PAYLOADS, type PendingJob } from "../queues";

/**
 * The Approver asked `position`th did not answer in `APPROVAL_TIMEOUT_MIN`:
 * ask the next one down the Approver list, or deny when nobody is left.
 *
 * A text from the Approver and this job can land together. Both settle on the
 * Approval row: `markAsked` is conditional on the position, `transitionApproval`
 * on the state, so whichever commits second finds the Approval moved on.
 */
export async function runApprovalTimeout(
  deps: Deps,
  payload: unknown,
): Promise<void> {
  const { approvalId, position } =
    QUEUE_PAYLOADS["approval.timeout"].parse(payload);
  const now = deps.clock.now();
  const log = deps.log.child({ approvalId });

  const approval = await findApprovalById(deps.db, approvalId);
  if (!approval)
    throw new Error(`approval.timeout: approval ${approvalId} does not exist`);
  if (approval.state !== "pending" || approval.askedPosition !== position) {
    log.debug(
      "approval.timeout: already decided, or a later Approver has been asked",
    );
    return;
  }

  const jobs: PendingJob[] = [];
  await deps.db.transaction(async (tx) => {
    await askNextApprover(
      { exec: tx, jobs, now, config: deps.config, log },
      approval,
    );
  });

  await enqueueAll(deps.enqueue, jobs);
}
