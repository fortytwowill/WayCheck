import { AUTH_CLIENT_IP_HEADER, getAuth } from "@/server/auth";
import { trustedClientIp } from "@/server/client-ip";
import { systemClock } from "@/server/clock";
import { getConfig, SMALL_FORM_MAX_BYTES } from "@/server/config";
import { BodyTooLargeError, readBoundedBody } from "@/server/http-body";
import { createLogger } from "@/server/log";
import { bodyTooLarge, noStoreJson } from "@/server/web-response";

/**
 * The Better Auth route: sign-in (magic link), session, sign-out. The magic
 * link email is the credential; nothing here touches a Traveller's phone.
 *
 * The instance is built lazily inside the handler, never at module scope: a
 * production build machine has no database and no signing secret, and page
 * data collection must not need either.
 */

async function handle(request: Request, body?: string): Promise<Response> {
  const config = getConfig();
  const headers = new Headers(request.headers);
  // Better Auth believes this header, so only this line may set it.
  headers.delete(AUTH_CLIENT_IP_HEADER);
  const ip = trustedClientIp(request, config.bugReportProxySecret);
  if (ip) headers.set(AUTH_CLIENT_IP_HEADER, ip);
  const log = createLogger(
    { level: config.logLevel, now: () => systemClock.now() },
    { process: "auth" },
  );
  try {
    const response = await getAuth(config, log).handler(
      new Request(request.url, {
        method: request.method,
        headers,
        ...(body ? { body } : {}),
      }),
    );
    if (response.status >= 500) {
      log.error("auth: a request failed", { status: response.status });
    }
    return response;
  } catch (error: unknown) {
    log.error("auth: a request failed", { error });
    return noStoreJson({ message: "Something went wrong. Try again." }, 500);
  }
}

export async function GET(request: Request): Promise<Response> {
  return handle(request);
}

export async function POST(request: Request): Promise<Response> {
  let body: string;
  try {
    // Better Auth reads the whole body itself, so it is given one already bounded.
    body = await readBoundedBody(request, SMALL_FORM_MAX_BYTES);
  } catch (error: unknown) {
    if (error instanceof BodyTooLargeError) return bodyTooLarge();
    return noStoreJson({ error: "the request body could not be read" }, 400);
  }
  return handle(request, body);
}
