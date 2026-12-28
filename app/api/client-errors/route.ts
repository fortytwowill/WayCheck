import { z } from "zod";

import { callerKey, trustedClientIp } from "@/server/client-ip";
import {
  CLIENT_ERROR_BODY_MAX_BYTES,
  CLIENT_ERROR_MESSAGE_MAX,
  CLIENT_ERROR_PROCESS_LIMIT_MAX,
  CLIENT_ERROR_RATE_LIMIT_MAX,
  CLIENT_ERROR_RATE_WINDOW_SEC,
  CLIENT_ERROR_STACK_MAX,
} from "@/server/config";
import { originAllowed, readJson } from "@/server/console/api";
import { createRateLimiter } from "@/server/rate-limit";
import { redactText } from "@/server/redact";
import { webContext } from "@/server/web-context";
import { NO_STORE, noStoreJson } from "@/server/web-response";
import { withCompanyScope } from "@/server/db/client";

export const dynamic = "force-dynamic";

/**
 * A crash that happened in the browser, written to the server log (and so to
 * Sentry). Crashes that start on the server are reported by
 * `instrumentation.ts`. No session is needed: the sign-in page can crash too.
 *
 * The page's address is never accepted or logged: a path can hold an enrolment
 * or sign-in token.
 */
const ClientErrorBody = z.object({
  message: z.string().trim().min(1).max(CLIENT_ERROR_MESSAGE_MAX),
  stack: z.string().max(CLIENT_ERROR_STACK_MAX).optional(),
  scope: z.enum(["page", "app"]),
});

const windowMs = CLIENT_ERROR_RATE_WINDOW_SEC * 1000;

// Each address the trusted proxy names has its own window, so one caller cannot
// use up everybody's. Requests without such an address share one.
const perCaller = createRateLimiter({
  max: CLIENT_ERROR_RATE_LIMIT_MAX,
  windowMs,
});
/** The ceiling on what all callers together write to the log. */
const wholeProcess = createRateLimiter({
  max: CLIENT_ERROR_PROCESS_LIMIT_MAX,
  windowMs,
});
/** A dropped report leaves a record, once per window. */
const dropNotice = createRateLimiter({ max: 1, windowMs });

async function handlePost(request: Request): Promise<Response> {
  const { config, clock, log } = webContext();
  if (!originAllowed(request, config.publicBaseUrl)) {
    return noStoreJson(
      { error: "This request did not come from Waycheck" },
      403,
    );
  }
  const body = await readJson(
    request,
    ClientErrorBody,
    CLIENT_ERROR_BODY_MAX_BYTES,
  );
  if (body instanceof Response) return body;

  const now = clock.now();
  const caller = callerKey(
    trustedClientIp(request, config.bugReportProxySecret) ?? "unknown",
  );
  if (!perCaller.take(caller, now) || !wholeProcess.take("all", now)) {
    if (dropNotice.take("all", now)) {
      log.warn(
        "web: browser crash reports are over the limit; the rest of this minute is dropped",
      );
    }
    return noStoreJson({ error: "too many reports" }, 429);
  }

  log.error("web: a page crashed in the browser", {
    clientMessage: redactText(body.message),
    ...(body.stack ? { clientStack: redactText(body.stack) } : {}),
    scope: body.scope,
    userAgent: request.headers.get("user-agent"),
  });
  return new Response(null, { status: 204, headers: NO_STORE });
}

export const POST = withCompanyScope(handlePost);
