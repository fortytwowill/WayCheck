import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";

import { SIGN_IN_LINK_TTL_SEC, type Config } from "./config";
import { authSecret } from "./crypto/session-token";
import { getDb } from "./db/client";
import { authVerification } from "./db/schema";

/**
 * Ties a sign-in link to the browser that asked for it. A link opened anywhere
 * else could be somebody else's, sent to put the reader into the sender's account,
 * so `/sign-in/confirm` first names the account and asks.
 */

export const VERIFY_PATH = "/api/auth/magic-link/verify";

const COOKIE = "waycheck_sign_in";
const LinkRecord = z.object({ email: z.string() });

/** The account a live link signs in to, or undefined for a used, expired or made-up one. */
export async function emailOfSignInLink(
  config: Config,
  token: string | null,
  now: Date,
): Promise<string | undefined> {
  if (!token || !config.authDatabaseUrl) return undefined;
  // How Better Auth's magic-link plugin stores a token under `storeToken: "hashed"`.
  const hash = createHash("sha256").update(token).digest("base64url");
  const { db } = getDb(config.authDatabaseUrl, { role: "auth" });
  const [row] = await db
    .select({ value: authVerification.value })
    .from(authVerification)
    .where(
      and(
        eq(authVerification.identifier, `magic-link:${hash}`),
        gt(authVerification.expiresAt, now),
      ),
    )
    .limit(1);
  return row && LinkRecord.parse(JSON.parse(row.value)).email;
}

function markOf(config: Config, email: string): string {
  return createHmac("sha256", authSecret(config))
    .update(`sign-in-browser:${email.toLowerCase()}`)
    .digest("base64url");
}

/** The `Set-Cookie` value that lets this browser open links for the address. */
export function signInCookie(config: Config, email: string): string {
  const secure = config.publicBaseUrl?.startsWith("https:") ? "; Secure" : "";
  return `${COOKIE}=${markOf(config, email)}; Path=/api/auth; Max-Age=${String(SIGN_IN_LINK_TTL_SEC)}; HttpOnly; SameSite=Lax${secure}`;
}

/** Whether this browser asked for a link for the address, or confirmed one. */
export function askedForSignIn(
  config: Config,
  request: Request,
  email: string,
): boolean {
  const given = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .find((pair) => pair.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
  const expected = Buffer.from(markOf(config, email));
  const actual = Buffer.from(given ?? "");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
