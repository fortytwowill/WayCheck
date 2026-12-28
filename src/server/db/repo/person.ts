import { and, asc, eq, getTableColumns, sql } from "drizzle-orm";

import type { Executor, Tx } from "../client";
import type { Config } from "../../config";
import { openContact } from "../../crypto/field-seal";
import {
  company,
  journey,
  fallback,
  person,
  type Company,
  type FallbackLadder,
  type Person,
} from "../schema";

/** Queries against `company` and `person`. No business rules. */

/** One person on a Company's Monitor or Approver list. Position 1 is the Monitor or Approver. */
export interface ListEntry {
  /** 1-based, as stored. */
  readonly position: number;
  readonly personId: string;
  readonly name: string;
  readonly phone: string;
  readonly email: string | null;
}

/** A Company by id, or `undefined` when none matches. */
export async function findCompanyById(
  exec: Executor,
  companyId: string,
): Promise<Company | undefined> {
  const [row] = await exec
    .select()
    .from(company)
    .where(eq(company.id, companyId));
  return row;
}

/** Sets the number a Company's texts and calls are sent from, and routed by. */
export async function setCompanySmsNumber(
  exec: Executor,
  companyId: string,
  smsNumber: string,
): Promise<void> {
  await exec
    .update(company)
    .set({ smsNumber })
    .where(eq(company.id, companyId));
}

/** Sets how long a Monitor has to acknowledge a delivered alert. False when no such Company. */
export async function setCompanyMonitorAckTimeout(
  exec: Executor,
  companyId: string,
  timeoutMin: number,
): Promise<boolean> {
  const rows = await exec
    .update(company)
    .set({ monitorAckTimeoutMin: timeoutMin })
    .where(eq(company.id, companyId))
    .returning({ id: company.id });
  return rows.length > 0;
}

/** The enrolled person at this number, whatever their role or consent. */
export async function findPersonByPhone(
  exec: Executor,
  companyId: string,
  phone: string,
): Promise<Person | undefined> {
  const [row] = await exec
    .select()
    .from(person)
    .where(and(eq(person.companyId, companyId), eq(person.phone, phone)));
  return row;
}

/**
 * A Company with no Monitor set cannot be served: there would be nobody to
 * alert. A configuration fault, so this throws rather than guessing.
 *
 * The Monitor is position 1 on the Company's `monitor` list. Choosing a Monitor
 * per Traveller is a later issue; every new Journey gets this one.
 */
export class MonitorNotSetError extends Error {
  override readonly name = "MonitorNotSetError";

  constructor(readonly companyId: string) {
    super(`Company ${companyId} has no Monitor set`);
  }
}

/**
 * The person at the top of the Monitor list. The row stays locked until the
 * caller's transaction ends: a removal running now finishes first, and a later
 * one waits and then sees the Journey this Monitor is stored on.
 */
export async function findCompanyMonitor(
  exec: Executor,
  companyId: string,
): Promise<Person> {
  const [monitor] = await exec
    .select(getTableColumns(person))
    .from(fallback)
    .innerJoin(person, eq(person.id, fallback.personId))
    .where(
      and(eq(fallback.companyId, companyId), eq(fallback.ladder, "monitor")),
    )
    .orderBy(asc(fallback.position))
    .limit(1)
    .for("share", { of: fallback });
  if (monitor) return monitor;
  throw new MonitorNotSetError(companyId);
}

/** A Company's Monitor or Approver list, in order. Empty when none is configured. */
export async function findList(
  exec: Executor,
  companyId: string,
  ladder: FallbackLadder,
): Promise<readonly ListEntry[]> {
  return exec
    .select({
      position: fallback.position,
      personId: person.id,
      name: person.name,
      phone: person.phone,
      email: person.email,
    })
    .from(fallback)
    .innerJoin(person, eq(person.id, fallback.personId))
    .where(and(eq(fallback.companyId, companyId), eq(fallback.ladder, ladder)))
    .orderBy(asc(fallback.position));
}

/**
 * The Fallbacks for one alert, in order: the list without the Journey's own Monitor.
 * With no Journey to ask (`journeyMonitorId` null), everyone after the person at the top.
 * Both are positions 2 and up unless the list was reordered after the Journey was
 * declared; then the Journey's Monitor is not tried twice and the new top person is.
 */
export async function findFallbacksAfter(
  exec: Executor,
  companyId: string,
  ladder: FallbackLadder,
  journeyMonitorId: string | null,
): Promise<readonly ListEntry[]> {
  const list = await findList(exec, companyId, ladder);
  return journeyMonitorId === null
    ? list.slice(1)
    : list.filter((entry) => entry.personId !== journeyMonitorId);
}

const onLadder = (companyId: string, ladder: FallbackLadder) =>
  and(eq(fallback.companyId, companyId), eq(fallback.ladder, ladder));

/**
 * Appends a person to a list at the first free position.
 * The fallback row and its position are one write (invariant 2 logic applied
 * to configuration: the list never shows a gap mid-write).
 */
export async function appendToList(
  exec: Executor,
  companyId: string,
  ladder: FallbackLadder,
  personId: string,
): Promise<void> {
  await lockList(exec, companyId, ladder);
  const [row] = await exec
    .select({ max: sql<number>`coalesce(max(${fallback.position}), 0)::int` })
    .from(fallback)
    .where(onLadder(companyId, ladder));
  const next = (row?.max ?? 0) + 1;
  await exec
    .insert(fallback)
    .values({ companyId, ladder, personId, position: next });
}

/**
 * One approval at a time in a Company, until the transaction ends. Two at once
 * could take the same list position, or reuse the same past contact's row.
 */
export async function lockApprovals(tx: Tx, companyId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`enrolment-approval:${companyId}`}, 0))`,
  );
}

/**
 * Locks a list's rows until the transaction ends, so a reorder and a removal
 * of the same list run one after the other. Outside a transaction it is a
 * plain read.
 */
export async function lockList(
  exec: Executor,
  companyId: string,
  ladder: FallbackLadder,
): Promise<void> {
  await exec
    .select({ id: fallback.id })
    .from(fallback)
    .where(onLadder(companyId, ladder))
    .for("update");
}

/** Removes a person from a list and closes the gap left behind. */
export async function removeFromList(
  exec: Executor,
  companyId: string,
  ladder: FallbackLadder,
  personId: string,
): Promise<void> {
  await lockList(exec, companyId, ladder);
  const deleted = await exec
    .delete(fallback)
    .where(and(onLadder(companyId, ladder), eq(fallback.personId, personId)))
    .returning({ id: fallback.id });
  if (deleted.length === 0) return;

  const remaining = await exec
    .select({ id: fallback.id, position: fallback.position })
    .from(fallback)
    .where(onLadder(companyId, ladder))
    .orderBy(asc(fallback.position));
  let next = 1;
  for (const row of remaining) {
    if (row.position !== next) {
      await exec
        .update(fallback)
        .set({ position: next })
        .where(eq(fallback.id, row.id));
    }
    next += 1;
  }
}

/**
 * Rewrites a whole list's order (the Settings page's up/down buttons).
 * Two-phase: rows move to a high band first, so the unique
 * (companyId, ladder, position) index never rejects a swap mid-write.
 */
export async function reorderList(
  exec: Executor,
  companyId: string,
  ladder: FallbackLadder,
  orderedPersonIds: readonly string[],
): Promise<void> {
  // The table checks position > 0, so negatives are illegal.
  const OFFSET = 1_000_000;
  let scratch = OFFSET;
  for (const personId of orderedPersonIds) {
    await exec
      .update(fallback)
      .set({ position: scratch })
      .where(and(onLadder(companyId, ladder), eq(fallback.personId, personId)));
    scratch += 1;
  }
  let position = 1;
  for (const personId of orderedPersonIds) {
    await exec
      .update(fallback)
      .set({ position })
      .where(and(onLadder(companyId, ladder), eq(fallback.personId, personId)));
    position += 1;
  }
}

/** A person of this Company by id, or `undefined` when none matches. */
export async function findPersonById(
  exec: Executor,
  companyId: string,
  personId: string | null,
): Promise<Person | undefined> {
  if (!personId) return undefined;
  const [row] = await exec
    .select()
    .from(person)
    .where(and(eq(person.companyId, companyId), eq(person.id, personId)));
  return row;
}

/**
 * Whether a person left over from an earlier Settings edit can be given a new
 * role: not a Traveller and on no list. Removing someone from a list keeps their
 * row (Journeys point at it), so without this their number would stay unusable.
 */
export async function isReusableContact(
  exec: Executor,
  who: Person,
): Promise<boolean> {
  if (who.role === "traveller") return false;
  const [onList] = await exec
    .select({ id: fallback.id })
    .from(fallback)
    .where(eq(fallback.personId, who.id))
    .limit(1);
  return onList === undefined;
}

/** Whether a number held by this person can be enrolled again: a Traveller whose consent is not granted. */
export function isReenrollableTraveller(who: Person): boolean {
  return who.role === "traveller" && who.consent !== "granted";
}

/** Travellers of the Company that Waycheck serves: enrolled and not removed. */
export async function listTravellers(
  exec: Executor,
  companyId: string,
): Promise<readonly Person[]> {
  return exec
    .select()
    .from(person)
    .where(
      and(
        eq(person.companyId, companyId),
        eq(person.role, "traveller"),
        eq(person.consent, "granted"),
      ),
    )
    .orderBy(asc(person.name));
}

/** A granted Traveller by email, compared in lower case. */
export async function findTravellerByEmail(
  exec: Executor,
  companyId: string,
  email: string,
): Promise<Person | undefined> {
  const [row] = await exec
    .select()
    .from(person)
    .where(
      and(
        eq(person.companyId, companyId),
        eq(person.role, "traveller"),
        eq(person.consent, "granted"),
        sql`lower(${person.email}) = ${email}`,
      ),
    )
    .limit(1);
  return row;
}

/** The emergency contact of a Journey's Traveller. Null when they have none or the Journey is another Company's. */
export async function findEmergencyContactForJourney(
  exec: Executor,
  config: Pick<Config, "credentialsKey">,
  journeyId: string,
  companyId: string,
): Promise<{ name: string; phone: string; relationship: string } | null> {
  const [row] = await exec
    .select({
      companyId: person.companyId,
      emergencyContactName: person.emergencyContactName,
      emergencyContactPhone: person.emergencyContactPhone,
      emergencyContactRelationship: person.emergencyContactRelationship,
    })
    .from(journey)
    .innerJoin(person, eq(person.id, journey.travellerId))
    .where(and(eq(journey.id, journeyId), eq(journey.companyId, companyId)));
  if (!row) return null;
  const {
    emergencyContactName: name,
    emergencyContactPhone: phone,
    emergencyContactRelationship: relationship,
  } = openContact(config, row);
  if (name === null || phone === null || relationship === null) return null;
  return { name, phone, relationship };
}
