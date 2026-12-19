import { sql, type SQL } from "drizzle-orm";

import type { Executor } from "../client";

/**
 * Bootstrap lookups for the one step before a Company context exists: an
 * inbound number, an enrolment token, a provider SID or a job's entity id.
 *
 * Each calls a security-definer function that returns only the Company id, so
 * the application can open that Company's scoped pool and let RLS answer the
 * rest. The functions live in migration 0034.
 */

async function companyId(
  exec: Executor,
  query: SQL,
): Promise<string | undefined> {
  const [row] = await exec.execute<{ id: string | null }>(query);
  return row?.id ?? undefined;
}

export async function companyIdBySmsNumber(
  exec: Executor,
  smsNumber: string,
): Promise<string | undefined> {
  return companyId(
    exec,
    sql`select app.company_id_for_sms_number(${smsNumber}) as id`,
  );
}

export async function companyIdByEnrolmentTokenHash(
  exec: Executor,
  tokenHash: string,
): Promise<string | undefined> {
  return companyId(
    exec,
    sql`select app.company_id_for_enrolment_token_hash(${tokenHash}) as id`,
  );
}

export async function companyIdByMessageId(
  exec: Executor,
  messageId: string,
): Promise<string | undefined> {
  return companyId(
    exec,
    sql`select app.company_id_for_message(${messageId}::uuid) as id`,
  );
}

export async function companyIdByProviderSid(
  exec: Executor,
  providerSid: string,
): Promise<string | undefined> {
  return companyId(
    exec,
    sql`select app.company_id_for_provider_sid(${providerSid}) as id`,
  );
}

export async function companyIdByJourneyId(
  exec: Executor,
  journeyId: string,
): Promise<string | undefined> {
  return companyId(
    exec,
    sql`select app.company_id_for_journey(${journeyId}::uuid) as id`,
  );
}

export async function companyIdByCheckInId(
  exec: Executor,
  checkInId: string,
): Promise<string | undefined> {
  return companyId(
    exec,
    sql`select app.company_id_for_check_in(${checkInId}::uuid) as id`,
  );
}

export async function companyIdByApprovalId(
  exec: Executor,
  approvalId: string,
): Promise<string | undefined> {
  return companyId(
    exec,
    sql`select app.company_id_for_approval(${approvalId}::uuid) as id`,
  );
}

export async function companyIdByMonitorAlertId(
  exec: Executor,
  alertId: number,
): Promise<string | undefined> {
  return companyId(
    exec,
    sql`select app.company_id_for_monitor_alert(${alertId}::integer) as id`,
  );
}

export async function companyIdByPersonId(
  exec: Executor,
  personId: string,
): Promise<string | undefined> {
  return companyId(
    exec,
    sql`select app.company_id_for_person(${personId}::uuid) as id`,
  );
}

export async function listCompanyIds(
  exec: Executor,
): Promise<readonly string[]> {
  const rows = await exec.execute<{ id: string }>(
    sql`select id from app.company_ids()`,
  );
  return rows.map((row) => row.id);
}

export async function consoleMembershipForUser(
  exec: Executor,
  userId: string,
): Promise<
  { readonly organizationId: string; readonly role: string } | undefined
> {
  const [row] = await exec.execute<{ organization_id: string; role: string }>(
    sql`select organization_id, role from app.console_membership_for_user(${userId})`,
  );
  return row
    ? { organizationId: row.organization_id, role: row.role }
    : undefined;
}

export async function allAdminEmails(
  exec: Executor,
): Promise<readonly string[]> {
  const rows = await exec.execute<{ email: string }>(
    sql`select email from app.admin_emails()`,
  );
  return rows.map((row) => row.email);
}
