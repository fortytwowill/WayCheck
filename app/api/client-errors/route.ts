import { z } from "zod";

import {
  CLIENT_ERROR_BODY_MAX_BYTES,
  CLIENT_ERROR_MESSAGE_MAX,
  CLIENT_ERROR_RATE_LIMIT_MAX,
  CLIENT_ERROR_RATE_WINDOW_SEC,
  CLIENT_ERROR_STACK_MAX,
} from "@/server/config";
import { originAllowed, readJson } from "@/server/console/api";
import { maskPhoneRuns } from "@/server/error-reporting";
import { webContext } from "@/server/web-context";
import { NO_STORE, noStoreJson } from "@/server/web-response";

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

// One rate window for the whole process, not per caller.
let windowStartMs = 0;
let reportsInWindow = 0;

export async function POST(request: Request): Promise<Response> {
  const { config, clock, log } = webContext();
  if (!originAllowed(request, config.publicBaseUrl)) {
    return noStoreJson(
      { error: "This request did not come from Waycheck" },
      403,
    );
  }
  // shortcut: trusts Content-Length, so a chunked body is still parsed before
  // zod refuses it, as on every other JSON route; cap the stream here if this
  // route is ever abused.
  if (
    Number(request.headers.get("content-length") ?? "0") >
    CLIENT_ERROR_BODY_MAX_BYTES
  ) {
    return noStoreJson({ error: "the report is too large" }, 413);
  }
  const body = await readJson(request, ClientErrorBody);
  if (body instanceof Response) return body;

  const nowMs = clock.now().getTime();
  if (nowMs - windowStartMs >= CLIENT_ERROR_RATE_WINDOW_SEC * 1000) {
    windowStartMs = nowMs;
    reportsInWindow = 0;
  }
  reportsInWindow += 1;
  if (reportsInWindow > CLIENT_ERROR_RATE_LIMIT_MAX) {
    // A dropped report leaves a record, once per window.
    if (reportsInWindow === CLIENT_ERROR_RATE_LIMIT_MAX + 1) {
      log.warn(
        "web: browser crash reports are over the limit; the rest of this minute is dropped",
      );
    }
    return noStoreJson({ error: "too many reports" }, 429);
  }

  log.error("web: a page crashed in the browser", {
    clientMessage: maskPhoneRuns(body.message),
    ...(body.stack ? { clientStack: maskPhoneRuns(body.stack) } : {}),
    scope: body.scope,
    userAgent: request.headers.get("user-agent"),
  });
  return new Response(null, { status: 204, headers: NO_STORE });
}
