import { systemClock } from "@/server/clock";
import { REPORT_TABLE_MAX_ROWS } from "@/server/config";
import { noStoreJson } from "@/server/web-response";
import {
  readReportBounds,
  readReportJourneys,
  readReportTotals,
} from "@/server/db/repo/report";
import { formatLocalDate } from "@/server/domain/parse-time";
import { OUTCOME_LABELS, reportOutcome } from "@/server/domain/report";
import { withCompanyScope } from "@/server/db/client";
import { readReportRequest } from "./request";

/**
 * The Reports screen's data (`GLOSSARY.md`: Report): finished Journeys of the
 * caller's Company in a period, with totals and the newest rows. Behind the same
 * role gate as the Live Board, because every row carries a Traveller's name.
 */

export const dynamic = "force-dynamic";

async function handleGet(request: Request): Promise<Response> {
  const req = await readReportRequest(request, systemClock.now());
  if (req instanceof Response) return req;
  const { db, companyId, range, period, company } = req;

  const zone = company.timeZone;
  const [journeys, totals, bounds] = await Promise.all([
    readReportJourneys(db, companyId, range, REPORT_TABLE_MAX_ROWS),
    readReportTotals(db, companyId, range),
    readReportBounds(db, companyId),
  ]);

  const rows = journeys.map((j) => {
    const outcome = reportOutcome(j.state, j.closeReason);
    return {
      journeyId: j.journeyId,
      declaredAt: j.declaredAt.toISOString(),
      travellerName: j.travellerName,
      startPoint: j.startPoint,
      destination: j.destination,
      outcome,
      outcomeLabel: outcome ? OUTCOME_LABELS[outcome] : j.state,
      checkInsTotal: j.checkInsTotal,
      checkInsConfirmed: j.checkInsConfirmed,
      checkInsFlagged: j.checkInsFlagged,
      extensionCount: j.extensionCount,
      riskScore: j.riskScore,
      endedAt: j.endedAt?.toISOString() ?? null,
    };
  });

  return noStoreJson({
    zone,
    period,
    bounds: bounds
      ? {
          earliest: formatLocalDate(bounds.earliest, zone),
          latest: formatLocalDate(bounds.latest, zone),
        }
      : { earliest: null, latest: null },
    totals,
    rows,
    totalRows: totals.journeys,
  });
}

export const GET = withCompanyScope(handleGet);
