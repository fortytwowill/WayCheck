import {
  and,
  asc,
  eq,
  exists,
  getTableColumns,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm";

import type { Executor } from "../client";
import {
  journey,
  messageLog,
  monitorAlert,
  type MessageLog,
  type MonitorAlert,
  type MonitorAlertPurpose,
  type MonitorAlertStage,
} from "../schema";

/**
 * Queries against `monitor_alert` and its linked `message_log` attempts
 * (Issue C2a). No lifecycle decision lives here: `src/server/monitor-alerts.ts`
 * decides what advances, exhausts or acknowledges; this file only reads and
 * writes rows. Every function takes the instant to record (safety invariant 6).
 */

export interface MonitorAlertInput {
  readonly companyId: string;
  readonly journeyId: string;
  readonly purpose: MonitorAlertPurpose;
  readonly originKey: string;
  readonly subjectId: string;
  readonly arrivalRound: number | null;
}

/**
 * The one source-active predicate shared by every query that asks whether an
 * alert still needs anybody: the escalation paths and the Live Board. It always
 * requires an `underway` Journey of the alert's Company, then the
 * purpose-specific source check. The alert's subject row is looked up against
 * the alert's own Journey, so a subject that moved cannot keep an alert alive.
 */
export function monitorAlertSourceActiveSql(
  alertRef: SQL,
  journeyRef: SQL,
): SQL {
  return sql`(${journeyRef}.state = 'underway'
    and ${journeyRef}.company_id = ${alertRef}.company_id
    and (
      ${alertRef}.purpose = 'monitor_alert_extension_denied'
      or (${alertRef}.purpose = 'monitor_alert_not_arrived'
        and ${journeyRef}.extension_count = ${alertRef}.arrival_round)
      or (${alertRef}.purpose = 'monitor_alert_missed_checkin' and exists (
        select 1 from check_in c
        where c.id = ${alertRef}.subject_id
          and c.journey_id = ${alertRef}.journey_id
          and c.state in ('flagged', 'acknowledged')))
      or (${alertRef}.purpose = 'monitor_alert_incident' and exists (
        select 1 from incident i
        where i.id = ${alertRef}.subject_id
          and i.journey_id = ${alertRef}.journey_id
          and i.state = 'open'))
    ))`;
}

/** Joins the alert to its Journey and answers the shared predicate. */
export async function isAlertSourceActive(
  exec: Executor,
  alert: Pick<MonitorAlert, "id" | "companyId">,
): Promise<boolean> {
  const rows = await exec.execute<{ active: boolean }>(sql`
    select ${monitorAlertSourceActiveSql(sql.raw("a"), sql.raw("j"))} as active
    from monitor_alert a
    join journey j on j.id = a.journey_id
    where a.id = ${alert.id} and a.company_id = ${alert.companyId}
  `);
  return rows[0]?.active === true;
}

export interface WaitingAlertRow extends Record<string, unknown> {
  readonly id: number;
  readonly purpose: MonitorAlertPurpose;
  readonly travellerName: string;
}

/**
 * The alerts an `ACK` from this person can stop: unacknowledged, still needing
 * somebody, and currently on them. Longest waiting first. None for a person who
 * is no longer on the Monitor list.
 */
export async function findAlertsWaitingFor(
  exec: Executor,
  companyId: string,
  personId: string,
): Promise<readonly WaitingAlertRow[]> {
  const rows = await exec.execute<WaitingAlertRow>(sql`
    select a.id, a.purpose, t.name as "travellerName"
    from monitor_alert a
    join journey j on j.id = a.journey_id
    join person t on t.id = j.traveller_id
    where a.company_id = ${companyId}
      and a.acknowledged_at is null
      and ${monitorAlertSourceActiveSql(sql.raw("a"), sql.raw("j"))}
      and exists (
        select 1 from message_log m
        where m.monitor_alert_id = a.id
          and m.monitor_alert_step = a.current_step
          and m.person_id = ${personId})
      and exists (
        select 1 from fallback f
        where f.company_id = ${companyId}
          and f.ladder = 'monitor'
          and f.person_id = ${personId})
    order by a.created_at, a.id
  `);
  return [...rows];
}

/** Inserts one alert header, or `undefined` when its `(company, originKey)` already exists. */
export async function insertAlert(
  exec: Executor,
  input: MonitorAlertInput,
  now: Date,
): Promise<MonitorAlert | undefined> {
  const [row] = await exec
    .insert(monitorAlert)
    .values({
      companyId: input.companyId,
      journeyId: input.journeyId,
      purpose: input.purpose,
      originKey: input.originKey,
      subjectId: input.subjectId,
      arrivalRound: input.arrivalRound,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();
  return row;
}

export async function findAlertById(
  exec: Executor,
  alertId: number,
): Promise<MonitorAlert | undefined> {
  const [row] = await exec
    .select()
    .from(monitorAlert)
    .where(eq(monitorAlert.id, alertId));
  return row;
}

/** Locks one alert row until the transaction ends. */
export async function lockAlert(
  exec: Executor,
  alertId: number,
): Promise<MonitorAlert | undefined> {
  const [row] = await exec
    .select()
    .from(monitorAlert)
    .where(eq(monitorAlert.id, alertId))
    .for("update");
  return row;
}

/** The unsettled alerts whose current attempt went to this person, locked, oldest first. */
export async function lockAlertsCurrentlyOn(
  exec: Executor,
  companyId: string,
  personId: string,
): Promise<readonly MonitorAlert[]> {
  return exec
    .select()
    .from(monitorAlert)
    .where(
      and(
        eq(monitorAlert.companyId, companyId),
        isNull(monitorAlert.acknowledgedAt),
        isNull(monitorAlert.exhaustedAt),
        exists(
          exec
            .select({ id: messageLog.id })
            .from(messageLog)
            .where(
              and(
                eq(messageLog.monitorAlertId, monitorAlert.id),
                eq(messageLog.monitorAlertStep, monitorAlert.currentStep),
                eq(messageLog.personId, personId),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(monitorAlert.id))
    .for("update");
}

/** Locks one alert row only when it belongs to this Company. */
export async function lockCompanyAlert(
  exec: Executor,
  alertId: number,
  companyId: string,
): Promise<MonitorAlert | undefined> {
  const [row] = await exec
    .select()
    .from(monitorAlert)
    .where(
      and(eq(monitorAlert.id, alertId), eq(monitorAlert.companyId, companyId)),
    )
    .for("update");
  return row;
}

/** The message row at `originKey`, linked or written before this table existed. */
export async function findFirstMessageByDedupeKey(
  exec: Executor,
  dedupeKey: string,
): Promise<MessageLog | undefined> {
  const [row] = await exec
    .select()
    .from(messageLog)
    .where(eq(messageLog.dedupeKey, dedupeKey))
    .limit(1);
  return row;
}

/**
 * Arms the ACK deadline on a delivery-confirmed attempt. Conditional on the row
 * still being on `expectedStep`, unacknowledged, not exhausted and not already
 * armed, so one delivered receipt arms one window.
 */
export async function armAckDeadline(
  exec: Executor,
  alertId: number,
  expectedStep: number,
  ackDueAt: Date,
  now: Date,
): Promise<boolean> {
  const rows = await exec
    .update(monitorAlert)
    .set({ everDelivered: true, ackDueAt, updatedAt: now })
    .where(
      and(
        eq(monitorAlert.id, alertId),
        eq(monitorAlert.currentStep, expectedStep),
        isNull(monitorAlert.acknowledgedAt),
        isNull(monitorAlert.exhaustedAt),
        isNull(monitorAlert.ackDueAt),
      ),
    )
    .returning({ id: monitorAlert.id });
  return rows.length > 0;
}

/**
 * Moves the cursor to the next attempt. Conditional on the row still being on
 * the step that triggered it, unacknowledged and not exhausted.
 */
export async function advanceAlertStep(
  exec: Executor,
  alertId: number,
  expectedStep: number,
  next: { readonly step: number; readonly stage: MonitorAlertStage },
  now: Date,
): Promise<boolean> {
  const rows = await exec
    .update(monitorAlert)
    .set({
      currentStep: next.step,
      stage: next.stage,
      ackDueAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(monitorAlert.id, alertId),
        eq(monitorAlert.currentStep, expectedStep),
        isNull(monitorAlert.acknowledgedAt),
        isNull(monitorAlert.exhaustedAt),
      ),
    )
    .returning({ id: monitorAlert.id });
  return rows.length > 0;
}

/** Records exhaustion once. Conditional on unacknowledged and not already exhausted. */
export async function markAlertExhausted(
  exec: Executor,
  alertId: number,
  reason: "undelivered" | "unacknowledged",
  now: Date,
): Promise<boolean> {
  const rows = await exec
    .update(monitorAlert)
    .set({ exhaustedAt: now, exhaustionReason: reason, updatedAt: now })
    .where(
      and(
        eq(monitorAlert.id, alertId),
        isNull(monitorAlert.acknowledgedAt),
        isNull(monitorAlert.exhaustedAt),
      ),
    )
    .returning({ id: monitorAlert.id });
  return rows.length > 0;
}

/**
 * Records the human acknowledgement once and clears the deadline. Conditional
 * on not already acknowledged; a repeat press is answered from the locked row
 * rather than rewriting it.
 */
export async function markAlertAcknowledged(
  exec: Executor,
  alertId: number,
  actor: { readonly personId: string } | { readonly userId: string },
  now: Date,
): Promise<boolean> {
  const rows = await exec
    .update(monitorAlert)
    .set({
      acknowledgedAt: now,
      acknowledgedByPersonId: "personId" in actor ? actor.personId : null,
      acknowledgedByUserId: "userId" in actor ? actor.userId : null,
      ackDueAt: null,
      updatedAt: now,
    })
    .where(
      and(eq(monitorAlert.id, alertId), isNull(monitorAlert.acknowledgedAt)),
    )
    .returning({ id: monitorAlert.id });
  return rows.length > 0;
}

/** The message row for one step of one alert, linked or not yet? Always linked when written by the lifecycle. */
export async function findAttemptForStep(
  exec: Executor,
  alertId: number,
  step: number,
): Promise<MessageLog | undefined> {
  const [row] = await exec
    .select()
    .from(messageLog)
    .where(
      and(
        eq(messageLog.monitorAlertId, alertId),
        eq(messageLog.monitorAlertStep, step),
      ),
    );
  return row;
}

/** Everyone an attempt of this alert has already been addressed to, in step order. */
export async function listAttemptRecipientIds(
  exec: Executor,
  alertId: number,
): Promise<readonly string[]> {
  const rows = await exec
    .select({ personId: messageLog.personId })
    .from(messageLog)
    .where(eq(messageLog.monitorAlertId, alertId))
    .orderBy(asc(messageLog.monitorAlertStep));
  return rows.flatMap((row) => (row.personId === null ? [] : [row.personId]));
}

/**
 * One alert's open (source-active, unacknowledged) alerts for a Journey, for the
 * Console bulk acknowledgement and its own route. Ordered by id.
 */
export async function listOpenAlertsForJourney(
  exec: Executor,
  companyId: string,
  journeyId: string,
  purpose?: MonitorAlertPurpose,
): Promise<readonly MonitorAlert[]> {
  return exec
    .select(getTableColumns(monitorAlert))
    .from(monitorAlert)
    .innerJoin(journey, eq(journey.id, monitorAlert.journeyId))
    .where(
      and(
        eq(monitorAlert.companyId, companyId),
        eq(monitorAlert.journeyId, journeyId),
        isNull(monitorAlert.acknowledgedAt),
        purpose === undefined ? undefined : eq(monitorAlert.purpose, purpose),
        monitorAlertSourceActiveSql(
          sql.raw("monitor_alert"),
          sql.raw("journey"),
        ),
      ),
    )
    .orderBy(asc(monitorAlert.id));
}
