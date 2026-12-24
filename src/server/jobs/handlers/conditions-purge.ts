import { runWithCompanyContext } from "../../db/client";
import { listCompanyIds } from "../../db/repo/company-scope";
import { deleteExpiredConditions } from "../../db/repo/declared-condition";
import type { Deps } from "../../deps";

/**
 * Deletes the sleep and condition answers past their delete-by date (`SPEC.md`
 * Reports: "The sensitive declared answers are deleted after retention"). The
 * Journey, its Risk Score and its Report row stay. Safe to run twice: the date
 * is on the row, so a second run finds nothing.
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
}
