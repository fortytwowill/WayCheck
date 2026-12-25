import { MS_PER_DAY } from "../../clock";
import { runWithCompanyContext } from "../../db/client";
import { deleteBugReportsBefore } from "../../db/repo/bug-report";
import { listCompanyIds } from "../../db/repo/company-scope";
import { deleteExpiredConditions } from "../../db/repo/declared-condition";
import type { Deps } from "../../deps";

/**
 * The daily retention job. Deletes the sleep and condition answers past their
 * delete-by date (`SPEC.md` Reports: "The sensitive declared answers are deleted
 * after retention"); the Journey, its Risk Score and its Report row stay. Then
 * deletes the bug reports older than `BUG_REPORT_RETENTION_DAYS`. Safe to run
 * twice: a second run finds nothing.
 */
export async function runConditionsPurge(deps: Deps): Promise<void> {
  const now = deps.clock.now();
  for (const companyId of await listCompanyIds(deps.db)) {
    const count = await runWithCompanyContext(companyId, () =>
      deleteExpiredConditions(deps.db, companyId, now),
    );
    if (count > 0) {
      deps.log.info("declared answers past their date deleted", {
        companyId,
        count,
      });
    }
  }

  const reports = await deleteBugReportsBefore(
    deps.db,
    new Date(now.getTime() - deps.config.bugReportRetentionDays * MS_PER_DAY),
  );
  if (reports > 0) {
    deps.log.info("old bug reports deleted", { count: reports });
  }
}
