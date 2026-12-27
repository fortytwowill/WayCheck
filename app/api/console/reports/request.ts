import { consoleGate } from "@/server/console/api";
import type { Database } from "@/server/db/client";
import { findCompanyById } from "@/server/db/repo/person";
import type { ReportRange } from "@/server/db/repo/report";
import {
  parseReportPeriod,
  periodToRange,
  type ReportPeriod,
} from "@/server/domain/report";
import { noStoreJson } from "@/server/web-response";
import { webContext } from "@/server/web-context";

/** The Reports screen and its workbook read the same Journeys, so they share this request setup. */
const REFUSAL = "Reports are for Monitors, Approvers and Admins";
const BAD_PERIOD =
  "Choose dates as YYYY-MM-DD, with the start on or before the end.";

export interface ReportRequest {
  readonly db: Database;
  readonly companyId: string;
  readonly company: { readonly name: string; readonly timeZone: string };
  readonly period: ReportPeriod;
  readonly range: ReportRange;
}

/** The caller's Company, period and date range, or the response that refuses the request. */
export async function readReportRequest(
  request: Request,
  now: Date,
): Promise<ReportRequest | Response> {
  const { db } = webContext();
  const access = await consoleGate(request, db, now, { refusal: REFUSAL });
  if (access instanceof Response) return access;

  const url = new URL(request.url);
  const period = parseReportPeriod(
    url.searchParams.get("from"),
    url.searchParams.get("to"),
  );
  if (!period.ok) return noStoreJson({ error: BAD_PERIOD }, 400);
  const company = await findCompanyById(db, access.companyId);
  if (!company) return noStoreJson({ error: "No such Company" }, 404);

  return {
    db,
    companyId: access.companyId,
    company,
    period: period.value,
    range: periodToRange(period.value, company.timeZone),
  };
}
