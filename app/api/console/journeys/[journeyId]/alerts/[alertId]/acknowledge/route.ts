import { z } from "zod";

import { systemClock } from "@/server/clock";
import { canActOnJourneys } from "@/server/console/access";
import { consoleGate } from "@/server/console/api";
import { PG_INT_MAX } from "@/server/db/schema";
import { acknowledgeMonitorAlert } from "@/server/monitor-alerts";
import { noStoreJson } from "@/server/web-response";
import { webContext } from "@/server/web-context";
import { withCompanyScope } from "@/server/db/client";

/**
 * A Monitor or Admin says they are calling about one Monitor alert (Issue C2a).
 * Keyed by Journey and alert id; the acknowledgement goes through the same
 * operation the Monitor's `ACK <id>` text does, so both channels stop the same
 * alert. The request carries no actor fields: the session is the actor.
 */

export const dynamic = "force-dynamic";

const NOT_FOUND = { error: "No such alert" };
const NOT_ACTIONABLE = { error: "This alert no longer needs acknowledgement." };
const ID_PATTERN = /^[1-9][0-9]{0,9}$/;

function parseAlertId(raw: string): number | undefined {
  if (!ID_PATTERN.test(raw)) return undefined;
  const id = Number(raw);
  return Number.isInteger(id) && id >= 1 && id <= PG_INT_MAX ? id : undefined;
}

async function handlePost(
  request: Request,
  { params }: { params: Promise<{ journeyId: string; alertId: string }> },
): Promise<Response> {
  const { db } = webContext();
  const refusal = "Acknowledging an alert is for Monitors and Admins";
  const access = await consoleGate(request, db, systemClock.now(), { refusal });
  if (access instanceof Response) return access;
  if (!canActOnJourneys(access.role)) {
    return noStoreJson({ error: refusal }, 403);
  }

  const awaited = await params;
  const journeyId = z.uuid().safeParse(awaited.journeyId);
  const alertId = parseAlertId(awaited.alertId);
  if (!journeyId.success || alertId === undefined)
    return noStoreJson(NOT_FOUND, 404);

  const outcome = await db.transaction((tx) =>
    acknowledgeMonitorAlert(tx, {
      companyId: access.companyId,
      alertId,
      now: systemClock.now(),
      actor: {
        source: "console",
        userId: access.userId,
        journeyId: journeyId.data,
      },
    }),
  );

  switch (outcome.kind) {
    case "acknowledged":
      return noStoreJson({ acknowledged: true, alreadyAcknowledged: false });
    case "already_acknowledged":
      return noStoreJson({ acknowledged: true, alreadyAcknowledged: true });
    case "not_actionable":
      return noStoreJson(NOT_ACTIONABLE, 409);
    case "not_found":
      return noStoreJson(NOT_FOUND, 404);
  }
}

export const POST = withCompanyScope(handlePost);
