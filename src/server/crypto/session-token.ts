import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

import type { Config } from "../config";

/**
 * What `auth_session.token` holds: the lower-case hex SHA-256 of the token in
 * the browser's cookie, so reading the table does not give anyone a session.
 * The token is long and random, which is why a plain hash is enough.
 *
 * Migration `0039_hash_session_tokens` computes the same value in SQL. Changing
 * it here signs everybody out.
 */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

const globalForSecret = globalThis as typeof globalThis & {
  __waycheckDevSecret?: string;
};

/**
 * The secret that signs the session cookie, for Better Auth and for the Console
 * gate. Invariant 7: production refuses to start without it; development falls
 * back to one random value per process, which signs everybody out on restart.
 */
export function authSecret(
  config: Pick<Config, "betterAuthSecret" | "nodeEnv">,
): string {
  if (config.betterAuthSecret) return config.betterAuthSecret;
  if (config.nodeEnv === "production") {
    throw new Error("BETTER_AUTH_SECRET is required when NODE_ENV=production.");
  }
  // On globalThis so that Next.js re-evaluating a module does not mint a second one.
  return (globalForSecret.__waycheckDevSecret ??= randomUUID());
}

/**
 * The token in a signed cookie value, `<token>.<base64 HMAC-SHA256>` URL-encoded
 * (better-call's format); `undefined` when the signature is not ours.
 */
export function tokenFromSignedCookie(
  value: string,
  secret: string,
): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return undefined;
  }
  const dot = decoded.lastIndexOf(".");
  if (dot < 1) return undefined;
  const token = decoded.slice(0, dot);
  const given = Buffer.from(decoded.slice(dot + 1));
  const expected = Buffer.from(
    createHmac("sha256", secret).update(token).digest("base64"),
  );
  return given.length === expected.length && timingSafeEqual(given, expected)
    ? token
    : undefined;
}
