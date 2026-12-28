import { z } from "zod";

import { removeApprover } from "@/server/approval-flow";
import { systemClock } from "@/server/clock";
import { ADMIN_ONLY, consoleGate, readJson } from "@/server/console/api";
import { noStoreJson } from "@/server/web-response";
import { removeMonitor } from "@/server/monitor-alerts";
import { webContext } from "@/server/web-context";
import { webDeps } from "@/server/web-deps";
import { enqueueAll } from "@/server/outbox";
import type { PendingJob } from "@/server/jobs/queues";
import { revokeConsoleAccess } from "@/server/db/repo/console-member";
import {
  findList,
  findPersonById,
  lockList,
  reorderList,
} from "@/server/db/repo/person";
import { withCompanyScope } from "@/server/db/client";

/**
 * The Company's two contact lists (`SPEC.md` Company configuration): the Monitor
 * list and the Approver list. The person at the top of each is the Monitor (or
 * Approver) and everyone below is a Fallback. Reorder (PATCH) and remove
 * (DELETE). People join a list only through an approved invitation
 * (`src/server/console/enrolment.ts`); removing someone also removes their
 * Console access, an Approval waiting on a removed Approver goes to the next
 * one, and a removed Monitor's live Journeys and alerts go to the others. Admin only, behind the same gate as the rest of Settings.
 */

export const dynamic = "force-dynamic";

const Ladder = z.enum(["monitor", "approver"]);

const ReorderBody = z.object({
  ladder: Ladder,
  order: z.array(z.string().uuid()).min(1),
});
const RemoveQuery = z.object({ ladder: Ladder, personId: z.string().uuid() });

async function handlePatch(request: Request): Promise<Response> {
  const { db } = webContext();
  const access = await consoleGate(request, db, systemClock.now(), ADMIN_ONLY);
  if (access instanceof Response) return access;
  const body = await readJson(request, ReorderBody);
  if (body instanceof Response) return body;

  const stale = await db.transaction(async (tx) => {
    await lockList(tx, access.companyId, body.ladder);
    const current = (await findList(tx, access.companyId, body.ladder)).map(
      (row) => row.personId,
    );
    // The order must name the whole list, position 1 included: a partial or
    // outdated order would strand rows at the scratch positions.
    const same =
      current.length === body.order.length &&
      new Set(body.order).size === body.order.length &&
      body.order.every((id) => current.includes(id));
    if (!same) return true;
    await reorderList(tx, access.companyId, body.ladder, body.order);
    return false;
  });

  if (stale) {
    return noStoreJson(
      {
        error: "The list changed while you were editing. Reload and try again.",
      },
      409,
    );
  }
  return noStoreJson({ ok: true });
}

async function handleDelete(request: Request): Promise<Response> {
  const { config, db, log } = webContext();
  const access = await consoleGate(request, db, systemClock.now(), ADMIN_ONLY);
  if (access instanceof Response) return access;

  const url = new URL(request.url);
  const query = RemoveQuery.safeParse({
    ladder: url.searchParams.get("ladder"),
    personId: url.searchParams.get("personId"),
  });
  if (!query.success) {
    return noStoreJson(
      { error: query.error.issues[0]?.message ?? "invalid request" },
      400,
    );
  }

  const { ladder, personId } = query.data;
  const jobs: PendingJob[] = [];
  const lastMonitor = await db.transaction(async (tx) => {
    await lockList(tx, access.companyId, ladder);
    const list = await findList(tx, access.companyId, ladder);
    // Every new Journey needs a Monitor, so the Monitor list is never left empty.
    if (
      ladder === "monitor" &&
      list.length === 1 &&
      list[0]?.personId === personId
    )
      return true;
    const now = systemClock.now();
    if (ladder === "approver")
      await removeApprover(
        { exec: tx, jobs, now, config, log },
        access.companyId,
        personId,
      );
    else
      await removeMonitor(
        {
          tx,
          // Collected like every other job here, and queued after the commit.
          enqueue: async (queue, payload, options) => {
            jobs.push({ queue, payload, options });
          },
          log,
          now,
        },
        access.companyId,
        personId,
      );
    const who = await findPersonById(tx, access.companyId, personId);
    if (who?.email)
      await revokeConsoleAccess(tx, access.companyId, who.email, ladder);
    return false;
  });

  // Only an Approval or an alert that moved on leaves work, so most removals never start pg-boss.
  if (jobs.length > 0) await enqueueAll((await webDeps()).enqueue, jobs);

  if (lastMonitor) {
    return noStoreJson(
      {
        error:
          "The Monitor list needs at least one person. Add someone else before removing the last one.",
      },
      409,
    );
  }
  return noStoreJson({ ok: true });
}

export const PATCH = withCompanyScope(handlePatch);
export const DELETE = withCompanyScope(handleDelete);
