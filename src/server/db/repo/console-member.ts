import { and, eq, inArray, sql } from "drizzle-orm";

import type { Executor, Tx } from "../client";
import { authMember, authUser, type FallbackLadder } from "../schema";
import { allAdminEmails } from "./company-scope";

/** Queries against `auth_user` and `auth_member` for Console memberships. No business rules. */

/** Better Auth looks users up by lower-case email, so every address written here is lower-cased. */
const emailIs = (email: string) =>
  sql`lower(${authUser.email}) = ${email.toLowerCase()}`;

/** Whether a Console user with this email exists, in any Company. */
export async function consoleUserExists(
  exec: Executor,
  email: string,
): Promise<boolean> {
  const [user] = await exec
    .select({ id: authUser.id })
    .from(authUser)
    .where(emailIs(email))
    .limit(1);
  return user !== undefined;
}

/** The Console membership this email already holds in the Company, whatever its role. */
export async function findMembershipByEmail(
  exec: Executor,
  companyId: string,
  email: string,
): Promise<{ readonly userId: string; readonly role: string } | undefined> {
  const [row] = await exec
    .select({ userId: authMember.userId, role: authMember.role })
    .from(authMember)
    .innerJoin(authUser, eq(authUser.id, authMember.userId))
    .where(and(eq(authMember.organizationId, companyId), emailIs(email)))
    .limit(1);
  return row;
}

/**
 * Whether this email's Console login belongs to another Company. The Console
 * serves a person from their first membership only (`access.ts`), so a second
 * one here would never open. Says nothing about which Company it is.
 *
 * Holds a lock on the email until the transaction ends, so two Companies
 * approving the same person at once cannot both see a free address.
 */
export async function hasConsoleAccessElsewhere(
  tx: Tx,
  email: string,
): Promise<boolean> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`console-member:${email.toLowerCase()}`}, 0))`,
  );
  // The app reads nobody outside its Company, so a database function answers.
  const [row] = await tx.execute<{ elsewhere: boolean }>(
    sql`select app.has_console_access_elsewhere(${email}) as elsewhere`,
  );
  return row?.elsewhere === true;
}

/**
 * Gives a Monitor or Approver a Console login in the current Company: the user
 * row if the address is new, and a membership. An existing membership, an
 * Admin's included, is left as it is. The app role cannot write these rows
 * itself, so a database function does it (migrations `0042` and `0054`). A new
 * membership ends the user's sessions, so one from before a removal stays out.
 */
export async function grantConsoleAccess(
  exec: Executor,
  input: {
    readonly email: string;
    readonly name: string;
    readonly role: FallbackLadder;
  },
  now: Date,
): Promise<void> {
  await exec.execute(
    sql`select app.grant_console_access(${input.email}, ${input.name}, ${input.role}, ${now.toISOString()}::timestamptz)`,
  );
}

/**
 * Takes a Monitor's or Approver's Console login away. The `role` filter means
 * an Admin's membership can never be deleted here. Sessions are left alone:
 * `resolveBoardAccess` re-reads membership on every request, and a later grant
 * ends them.
 */
export async function revokeConsoleAccess(
  exec: Executor,
  companyId: string,
  email: string,
  role: FallbackLadder,
): Promise<void> {
  await exec
    .delete(authMember)
    .where(
      and(
        eq(authMember.organizationId, companyId),
        eq(authMember.role, role),
        inArray(
          authMember.userId,
          exec.select({ id: authUser.id }).from(authUser).where(emailIs(email)),
        ),
      ),
    );
}

/**
 * Lower-cased, de-duplicated, sorted emails of the Admins: one Company's, or
 * every Company's when `companyId` is null.
 */
export async function listAdminEmails(
  exec: Executor,
  companyId: string | null,
): Promise<readonly string[]> {
  if (companyId === null) {
    return [...new Set(await allAdminEmails(exec))].sort();
  }
  const rows = await exec
    .select({ email: sql<string>`lower(${authUser.email})` })
    .from(authMember)
    .innerJoin(authUser, eq(authUser.id, authMember.userId))
    .where(
      and(
        eq(authMember.role, "admin"),
        eq(authMember.organizationId, companyId),
      ),
    );
  return [...new Set(rows.map((row) => row.email))].sort();
}
