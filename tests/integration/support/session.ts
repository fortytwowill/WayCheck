import { hashSessionToken } from "@/server/crypto/session-token";
import type { Database } from "@/server/db/client";
import { authSession } from "@/server/db/schema";

/**
 * A Console session as sign-in stores it: the row holds the hash of the token,
 * and `token` is what the test sends in the cookie.
 */
export async function insertSession(
  db: Database,
  session: typeof authSession.$inferInsert,
): Promise<void> {
  await db
    .insert(authSession)
    .values({ ...session, token: hashSessionToken(session.token) });
}
