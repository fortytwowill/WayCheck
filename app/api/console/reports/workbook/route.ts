import { systemClock } from "@/server/clock";
import { NO_STORE } from "@/server/web-response";
import {
  readOutagesInRange,
  readReportCheckIns,
  readReportExtensions,
  readReportJourneys,
  readReportMessages,
} from "@/server/db/repo/report";
import { buildReportWorkbook } from "@/server/domain/report-workbook";
import { workbookToXlsx, XLSX_CONTENT_TYPE } from "@/server/xlsx";
import { withCompanyScope } from "@/server/db/client";
import { readReportRequest } from "../request";

/**
 * The Report as an Excel workbook: every finished Journey of the caller's
 * Company in the period, with its Check-ins, texts and calls, Arrival
 * Extensions and the platform outages that overlapped. Full phone numbers are
 * included, as on the Live Board; the sensitive health answers never are.
 */

export const dynamic = "force-dynamic";

async function handleGet(request: Request): Promise<Response> {
  const now = systemClock.now();
  const req = await readReportRequest(request, now);
  if (req instanceof Response) return req;
  const { db, companyId, range, period, company } = req;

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
