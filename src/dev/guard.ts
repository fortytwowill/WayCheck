import { createHmac, timingSafeEqual } from "node:crypto";

import { getConfig, type Config } from "@/server/config";
import { createLogger, type Logger } from "@/server/log";
import { systemClock } from "@/server/clock";

/**
 * Safety invariant 9: development tools never reach production. Every dev page
 * and dev route passes through this module, so there is one place to read when
 * asking whether the tools can be reached.
 *
 * docs/DEVTOOLS.md names three layers of off switch. This is the second and the
 * third: the environment flag plus a token-derived session cookie as a second
 * line of defence. The first layer is the compose profile, and the startup
 * refusal of NODE_ENV=production with the flag on lives in src/server/config.ts,
 * because a misconfigured process must fail before it serves anything at all.
 */

export class DevToolsDisabledError extends Error {
  override readonly name = "DevToolsDisabledError";
}

/** Host-only session cookie set by the unlock page. Rotating the token revokes it. */
export const DEV_TOOLS_SESSION_COOKIE = "__Host-waycheck-dev-tools";

const SESSION_MESSAGE = "waycheck-dev-tools-session-v1";

function constantTimeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The token for the dev surfaces. Disabled tools, a production process and a
 * missing token all throw DevToolsDisabledError.
 */
export function requireDevToolsToken(config: Config = getConfig()): string {
  if (!config.devToolsEnabled) {
    throw new DevToolsDisabledError("DEV_TOOLS_ENABLED is not true.");
  }
  // Unreachable through loadConfig, which refuses this combination at startup.
  // Kept because an unreachable guard costs one comparison and a removed one
  // costs a production console.
  if (config.nodeEnv === "production") {
    throw new DevToolsDisabledError(
      "Development tools are never served in production.",
    );
  }
  if (!config.devToolsToken) {
    throw new DevToolsDisabledError("DEV_TOOLS_TOKEN is required.");
  }
  return config.devToolsToken;
}

function sessionDigest(token: string): string {
  return createHmac("sha256", token).update(SESSION_MESSAGE).digest("hex");
}

/**
 * The session cookie value for the exact configured token, or undefined when
 * the tools are off, the process is production, or the candidate is not the
 * token. Compared in constant time, never logged.
 */
export function devToolsSessionFor(
  candidate: unknown,
  config: Config = getConfig(),
): string | undefined {
  if (!config.devToolsEnabled || config.nodeEnv === "production") {
    return undefined;
  }
  const token = config.devToolsToken;
  if (
    !token ||
    typeof candidate !== "string" ||
    !constantTimeEqual(candidate, token)
  ) {
    return undefined;
  }
  return sessionDigest(token);
}

/** The single dev session cookie from a Cookie header; missing or duplicate yields undefined. */
function sessionCookieValue(cookieHeader: string | null): string | undefined {
  if (!cookieHeader) {
    return undefined;
  }
  let value: string | undefined;
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name !== DEV_TOOLS_SESSION_COOKIE) {
      continue;
    }
    if (value !== undefined) {
      return undefined;
    }
    value = rest.join("=");
  }
  return value;
}

/**
 * Throws unless the dev tools are enabled outside production, the token is
 * configured, and the request's Cookie header carries the single session cookie
 * derived from that token. Missing, duplicate or wrong cookies are refused.
 */
export function assertDevTools(
  cookieHeader: string | null,
  config: Config = getConfig(),
): void {
  const token = requireDevToolsToken(config);
  const supplied = sessionCookieValue(cookieHeader);
  if (
    supplied === undefined ||
    !constantTimeEqual(supplied, sessionDigest(token))
  ) {
    throw new DevToolsDisabledError(
      "The development tools session cookie is missing or invalid.",
    );
  }
}

/** A logger for the dev surfaces. Dev code builds its own so nothing else does. */
export function devLogger(): Logger {
  return createLogger({
    level: getConfig().logLevel,
    now: () => systemClock.now(),
  }).child({
    surface: "dev-tools",
  });
}

/**
 * 404 when a dev route may not answer, `undefined` when it may. 404 and not 403:
 * a switched-off tool should look absent rather than hidden. The refusal runs
 * before any handler touches input or the database and is never cacheable.
 *
 * Invariant 1: the refusal is logged, so a developer wondering why `/dev` is a
 * 404 finds the reason instead of silence.
 */
export function devRouteDenial(request: Request): Response | undefined {
  try {
    assertDevTools(request.headers.get("cookie"));
    return undefined;
  } catch (error: unknown) {
    devLogger().warn("dev route refused", {
      path: new URL(request.url).pathname,
      reason: error instanceof Error ? error.message : String(error),
    });
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
