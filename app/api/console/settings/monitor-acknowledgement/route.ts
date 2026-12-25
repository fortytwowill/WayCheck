import { z } from "zod";

import { systemClock } from "@/server/clock";
import {
  MONITOR_ACK_WAIT_MINUTES_MAX,
  MONITOR_ACK_WAIT_MINUTES_MIN,
} from "@/server/config";
import { ADMIN_ONLY, consoleGate, readJson } from "@/server/console/api";
import { setCompanyMonitorAckTimeout } from "@/server/db/repo/person";
import { noStoreJson } from "@/server/web-response";
import { webContext } from "@/server/web-context";
import { withCompanyScope } from "@/server/db/client";

/**
 * How long a Monitor has to acknowledge a delivered alert before Waycheck
 * escalates (Issue C2a). A Company setting editable by Admins; saving changes
 * future acknowledgement windows only, never a deadline already armed.
 */

export const dynamic = "force-dynamic";

const MonitorAckBody = z.object({
  timeoutMin: z
    .number()
    .int()
    .min(MONITOR_ACK_WAIT_MINUTES_MIN)
    .max(MONITOR_ACK_WAIT_MINUTES_MAX),
});

async function handlePut(request: Request): Promise<Response> {
  const { db } = webContext();
  const access = await consoleGate(request, db, systemClock.now(), ADMIN_ONLY);
  if (access instanceof Response) return access;

  const body = await readJson(request, MonitorAckBody);
  if (body instanceof Response) return body;

  const saved = await setCompanyMonitorAckTimeout(
    db,
    access.companyId,
    body.timeoutMin,
  );
  if (!saved) return noStoreJson({ error: "No such Company" }, 404);
  return noStoreJson({ timeoutMin: body.timeoutMin });
}

export const PUT = withCompanyScope(handlePut);
