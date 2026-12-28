import { and, eq, gte, lt, sql } from "drizzle-orm";

import type { Executor } from "../client";
import { bugReport } from "../schema";
import { addMinutes } from "../../clock";

/** Queries against `bug_report`. No business rules. */

export interface NewBugReport {
  readonly description: string;
  readonly route: string;
  readonly userAgent: string | null;
  readonly screenshotBase64: string | null;
  readonly reporterUserId: string | null;
  readonly ipAddress: string;
}

export async function createBugReport(
  exec: Executor,
  values: NewBugReport,
  now: Date,
): Promise<{ readonly id: string }> {
  const [row] = await exec
    .insert(bugReport)
    .values({ ...values, createdAt: now })
    // The app's login may read no more than this and the rate limit's columns.
    .returning({ id: bugReport.id });
  if (!row) throw new Error("bug_report: the insert returned no row");
  return row;
}

/** How many reports this IP filed inside the rate window ending at `windowEnd`. */
export async function countRecentByIp(
  exec: Executor,
  ipAddress: string,
  windowEnd: Date,
  windowMin: number,
): Promise<number> {
  const windowStart = addMinutes(windowEnd, -windowMin);
  const [row] = await exec
    .select({ count: sql<number>`count(*)::int` })
    .from(bugReport)
    .where(
      and(
        eq(bugReport.ipAddress, ipAddress),
        gte(bugReport.createdAt, windowStart),
      ),
    );
  return row?.count ?? 0;
}

/** How many reports everybody together filed inside the window ending at `windowEnd`. */
export async function countRecent(
  exec: Executor,
  windowEnd: Date,
  windowMin: number,
): Promise<number> {
  const [row] = await exec
    .select({ count: sql<number>`count(*)::int` })
    .from(bugReport)
    .where(gte(bugReport.createdAt, addMinutes(windowEnd, -windowMin)));
  return row?.count ?? 0;
}

/** Deletes the reports filed before `cutoff`, and says how many there were. */
export async function deleteBugReportsBefore(
  exec: Executor,
  cutoff: Date,
): Promise<number> {
  const rows = await exec
    .delete(bugReport)
    .where(lt(bugReport.createdAt, cutoff))
    .returning({ id: bugReport.id });
  return rows.length;
}
