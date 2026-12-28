import { systemClock } from "@/server/clock";
import {
  REPORT_WORKBOOK_MAX_ROWS,
  REPORT_WORKBOOK_MAX_TEXT_BYTES,
  REPORT_WORKBOOK_RATE_LIMIT_MAX,
  REPORT_WORKBOOK_RATE_WINDOW_MIN,
} from "@/server/config";
import { createRateLimiter } from "@/server/rate-limit";
import { NO_STORE, noStoreJson } from "@/server/web-response";
import {
  readOutagesInRange,
  readReportCheckIns,
  readReportExtensions,
  readReportJourneys,
  readReportMessages,
  readReportSize,
} from "@/server/db/repo/report";
import { buildReportWorkbook } from "@/server/domain/report-workbook";
import { workbookToXlsx, XLSX_CONTENT_TYPE } from "@/server/xlsx";
import { withCompanyScope } from "@/server/db/client";
import { readReportRequest, type ReportRequest } from "../request";

/**
 * The Report as an Excel workbook: every finished Journey of the caller's
 * Company in the period, with its Check-ins, texts and calls, Arrival
 * Extensions and the platform outages that overlapped. Full phone numbers are
 * included, as on the Live Board; the sensitive health answers never are.
 */

export const dynamic = "force-dynamic";

/** Companies with a workbook being built in this process. */
const building = new Set<string>();
const perCompany = createRateLimiter({
  max: REPORT_WORKBOOK_RATE_LIMIT_MAX,
  windowMs: REPORT_WORKBOOK_RATE_WINDOW_MIN * 60_000,
});

async function handleGet(request: Request): Promise<Response> {
  const now = systemClock.now();
  const req = await readReportRequest(request, now);
  if (req instanceof Response) return req;
  const { companyId } = req;
  if (building.has(companyId) || !perCompany.take(companyId, now)) {
    return noStoreJson(
      {
        error:
          "Your Company is already making a workbook, or made several in the last few minutes. Try again in a few minutes.",
      },
      429,
    );
  }
  building.add(companyId);
  try {
    return await workbookResponse(req, now);
  } finally {
    building.delete(companyId);
  }
}

async function workbookResponse(
  { db, companyId, range, period, company }: ReportRequest,
  now: Date,
): Promise<Response> {
  const size = await readReportSize(db, companyId, range);
  if (
    size.rows > REPORT_WORKBOOK_MAX_ROWS ||
    size.textBytes > REPORT_WORKBOOK_MAX_TEXT_BYTES
  ) {
    return noStoreJson(
      {
        error:
          "This period holds too much for one workbook. Choose a shorter period.",
      },
      413,
    );
  }

  const [journeys, checkIns, messages, extensions, outages] = await Promise.all(
    [
      readReportJourneys(db, companyId, range),
      readReportCheckIns(db, companyId, range),
      readReportMessages(db, companyId, range),
      readReportExtensions(db, companyId, range),
      readOutagesInRange(db, range),
    ],
  );

  const buffer = await workbookToXlsx(
    buildReportWorkbook({
      companyName: company.name,
      zone: company.timeZone,
      period,
      generatedAt: now,
      journeys,
      checkIns,
      messages,
      extensions,
      outages,
    }),
  );

  const name = `waycheck-report-${period.from ?? "all"}_${period.to ?? "all"}.xlsx`;
  return new Response(new Uint8Array(buffer), {
    headers: {
      ...NO_STORE,
      "Content-Type": XLSX_CONTENT_TYPE,
      "Content-Disposition": `attachment; filename="${name}"`,
    },
  });
}

export const GET = withCompanyScope(handleGet);
