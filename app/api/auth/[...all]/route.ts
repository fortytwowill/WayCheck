import { z } from "zod";

import { AUTH_CLIENT_IP_HEADER, getAuth } from "@/server/auth";
import { trustedClientIp } from "@/server/client-ip";
import { systemClock } from "@/server/clock";
import { getConfig, SMALL_FORM_MAX_BYTES, type Config } from "@/server/config";
import { BodyTooLargeError, readBoundedBody } from "@/server/http-body";
import { createLogger } from "@/server/log";
import {
  askedForSignIn,
  emailOfSignInLink,
  signInCookie,
} from "@/server/sign-in-link";
import { bodyTooLarge, NO_STORE, noStoreJson } from "@/server/web-response";

/**
 * The Better Auth route: sign-in (magic link), session, sign-out. The magic
 * link email is the credential; nothing here touches a Traveller's phone.
 *
 * The instance is built lazily inside the handler, never at module scope: a
 * production build machine has no database and no signing secret, and page
 * data collection must not need either.
 */

const LinkRequest = z.object({ email: z.string() });

/** Marks the browser that asked for a link, so that the link opens in it at once. */
function rememberBrowser(
  config: Config,
  request: Request,
  body: string,
  response: Response,
): Response {
  const isJson = request.headers.get("content-type")?.includes("json");
  const { pathname } = new URL(request.url);
  if (!response.ok || !isJson || !pathname.endsWith("/sign-in/magic-link"))
    return response;
  const { email } = LinkRequest.parse(JSON.parse(body));
  const headers = new Headers(response.headers);
  headers.append("set-cookie", signInCookie(config, email));
  return new Response(response.body, { status: response.status, headers });
}

/** Where a link goes when this browser did not ask for it: the page that names the account. */
async function confirmFirst(
  config: Config,
  request: Request,
): Promise<string | undefined> {
  const { search, searchParams } = new URL(request.url);
  const tokens = searchParams.getAll("token");
  // Never two: this check and Better Auth could each read a different one.
  if (tokens.length > 1) return "/sign-in?link=failed";
  const email = await emailOfSignInLink(
    config,
    tokens[0] ?? null,
    systemClock.now(),
  );
  return !email || askedForSignIn(config, request, email)
    ? undefined
    : `/sign-in/confirm${search}`;
}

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
    const location = await confirmFirst(config, request);
    if (location) {
      return new Response(null, {
        status: 302,
        headers: { ...NO_STORE, location },
      });
    }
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
    return body ? rememberBrowser(config, request, body, response) : response;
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
