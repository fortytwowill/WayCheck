import { createHash } from "node:crypto";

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
