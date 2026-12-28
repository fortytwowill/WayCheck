import { sql } from "drizzle-orm";

import { addMinutes, type Clock } from "../clock";
import { WATCHDOG_SEND_LANES, type Config } from "../config";
import { runWithCompanyContext, type Database } from "../db/client";
import { listCompanyIds } from "../db/repo/company-scope";
import {
  claimAdminNotice,
  closeOutage,
  countOverdueJobs,
  findOpenOutage,
  findUnderwayJourneys,
  openOutage,
  readBeat,
  recordBeat,
  WATCHDOG_PROCESS,
  WORKER_PROCESS,
  type UnderwayJourney,
} from "../db/repo/watchdog";
import type { Outage } from "../db/schema";
import {
  degradedModeMonitor,
  degradedModeTraveller,
  degradedModeEmail,
  monitoringRestoredEmail,
  monitoringRestored,
} from "../domain/messages";
import {
  assessHealth,
  formatReasons,
  type HealthVerdict,
} from "../domain/health";
import type { MessageGateway } from "../gateway/message-gateway";
import type { EmailBody } from "../domain/messages";
import type { Mailer } from "../mail/mailer";
import { sendToAll } from "../mail/send-to-all";
import { listAdminEmails } from "../db/repo/console-member";
import type { Logger } from "../log";
import { sendDirect } from "./send-direct";

/**
 * One Watchdog cycle: measure, decide, then act.
 *
 * The Watchdog does not use pg-boss and does not use the outbox. Both are what
 * it is watching, so a Watchdog that queued its own alerts would be silent in
 * exactly the failure it exists to catch
 * (`docs/adr/0006-independent-watchdog-and-fail-closed.md`).
 *
 * This runs in `src/watchdog.ts`, a fourth process started independently of the
 * worker. Keeping the cycle here, with its ports injected, means the whole of
 * Degraded Mode is driven from a test without a timer or a second process.
 */

export interface WatchdogDeps {
  readonly db: Database;
  readonly clock: Clock;
  readonly log: Logger;
  /** The Watchdog's own gateway instance, never the worker's. */
  readonly gateway: MessageGateway;
  /** Emails the Admins about Degraded Mode and its recovery. */
  readonly mailer: Mailer;
  readonly config: Config;
  /**
   * Pings the external dead-man URL. Injected so a test makes no network call,
   * and so the process decides what a ping is.
   */
  readonly pingDeadman: (url: string) => Promise<void>;
}

/** Whether a trivial query reaches Postgres. Everything else depends on it. */
async function databaseAnswers(deps: WatchdogDeps): Promise<boolean> {
  try {
    await deps.db.execute(sql`select 1`);
    return true;
  } catch (error: unknown) {
    // Invariant 1: the Watchdog's own failure is never silent.
    deps.log.error("watchdog: the database did not answer", { error });
    return false;
  }
}

/**
 * Texts the Traveller and the Monitor of every Journey underway.
 *
 * The dedupe key carries the outage id, so this is safe to call on every cycle
 * of a long outage: the second call sends nothing. A Journey that starts after
 * the outage opened cannot exist, because START is refused while it is open.
 */
async function announceDegraded(
  deps: WatchdogDeps,
  episode: Outage,
  companies: readonly CompanyJourneys[],
  now: Date,
): Promise<number> {
  return textEveryJourney(companies, async (row) => {
    const traveller = await sendDirect(
      deps,
      {
        companyId: row.companyId,
        personId: row.travellerId,
        journeyId: row.journeyId,
        purpose: "degraded_mode_traveller",
        body: degradedModeTraveller({ monitorPhone: row.monitorPhone }),
        fromPhone: row.companySmsNumber,
        toPhone: row.travellerPhone,
        dedupeKey: `degraded_mode_traveller:${episode.id}:${row.journeyId}`,
      },
      now,
    );

    const monitor = await sendDirect(
      deps,
      {
        companyId: row.companyId,
        personId: row.monitorId,
        journeyId: row.journeyId,
        purpose: "degraded_mode_monitor",
        body: degradedModeMonitor({
          travellerName: row.travellerName,
          travellerPhone: row.travellerPhone,
        }),
        fromPhone: row.companySmsNumber,
        toPhone: row.monitorPhone,
        dedupeKey: `degraded_mode_monitor:${episode.id}:${row.journeyId}`,
      },
      now,
    );
    return traveller + monitor;
  });
}

/** The second text `SPEC.md` Reliability 4 requires, once service returns. */
async function announceRestored(
  deps: WatchdogDeps,
  episode: Outage,
  companies: readonly CompanyJourneys[],
  now: Date,
): Promise<number> {
  const body = monitoringRestored();

  return textEveryJourney(companies, async (row) => {
    const traveller = await sendDirect(
      deps,
      {
        companyId: row.companyId,
        personId: row.travellerId,
        journeyId: row.journeyId,
        purpose: "monitoring_restored_traveller",
        body,
        fromPhone: row.companySmsNumber,
        toPhone: row.travellerPhone,
        dedupeKey: `monitoring_restored_traveller:${episode.id}:${row.journeyId}`,
      },
      now,
    );

    const monitor = await sendDirect(
      deps,
      {
        companyId: row.companyId,
        personId: row.monitorId,
        journeyId: row.journeyId,
        purpose: "monitoring_restored_monitor",
        body,
        fromPhone: row.companySmsNumber,
        toPhone: row.monitorPhone,
        dedupeKey: `monitoring_restored_monitor:${episode.id}:${row.journeyId}`,
      },
      now,
    );
    return traveller + monitor;
  });
}

interface CompanyJourneys {
  readonly companyId: string;
  /** Null when the lookup failed, so nobody was texted. */
  readonly journeys: readonly UnderwayJourney[] | null;
}

async function underwayJourneys(
  deps: WatchdogDeps,
): Promise<readonly CompanyJourneys[]> {
  const companies: CompanyJourneys[] = [];
  for (const companyId of await listCompanyIds(deps.db)) {
    try {
      const journeys = await runWithCompanyContext(companyId, () =>
        findUnderwayJourneys(deps.db, companyId),
      );
      companies.push({ companyId, journeys });
    } catch (error) {
      // One Company's failure must not silence the announcement for every other Company,
      // but the announcement must not claim its Travellers were reached either.
      companies.push({ companyId, journeys: null });
      deps.log.error("watchdog: underway lookup failed for a Company", {
        companyId,
        error,
      });
    }
  }
  return companies;
}

/** Every Company's first Journey, then every Company's second, and so on. */
function inTurn(companies: readonly CompanyJourneys[]): UnderwayJourney[] {
  const lists = companies.map((one) => one.journeys ?? []);
  const longest = Math.max(0, ...lists.map((list) => list.length));
  return Array.from({ length: longest }, (_, turn) =>
    lists.flatMap((list) => list[turn] ?? []),
  ).flat();
}

/**
 * Runs `text` for each Journey, several at once and the Companies in turn, so that
 * neither a Company with many Journeys nor one whose texts hang holds up the
 * others' warnings. Returns how many texts went out.
 */
async function textEveryJourney(
  companies: readonly CompanyJourneys[],
  text: (row: UnderwayJourney) => Promise<number>,
): Promise<number> {
  const waiting = inTurn(companies);
  let sent = 0;
  const lane = async (): Promise<void> => {
    for (let row = waiting.shift(); row; row = waiting.shift()) {
      const next = row;
      const texts = await runWithCompanyContext(next.companyId, () =>
        text(next),
      );
      sent += texts;
    }
  };
  await Promise.all(Array.from({ length: WATCHDOG_SEND_LANES }, lane));
  return sent;
}

const notChecked = (companies: readonly CompanyJourneys[]) =>
  companies.filter((one) => one.journeys === null).length;

/**
 * Emails each Company's Admins about their own Journeys. A Company with no Admin
 * is logged: a Degraded Mode nobody was told about is the silence this process
 * exists to prevent.
 */
async function emailAdmins(
  deps: WatchdogDeps,
  outageId: string,
  companies: readonly CompanyJourneys[],
  email: (journeysUnderway: number | null) => EmailBody,
  what: string,
): Promise<void> {
  for (const { companyId, journeys } of companies) {
    const fields = { outageId, companyId };
    try {
      const recipients = await runWithCompanyContext(companyId, () =>
        listAdminEmails(deps.db, companyId),
      );
      if (recipients.length === 0) {
        deps.log.error(`watchdog: ${what} has no Admin to email`, fields);
        continue;
      }
      await sendToAll(
        deps,
        recipients,
        email(journeys?.length ?? null),
        what,
        fields,
      );
    } catch (error: unknown) {
      deps.log.error(`watchdog: ${what} Admin lookup failed for a Company`, {
        ...fields,
        error,
      });
    }
  }
}

/**
 * Runs one cycle and returns what it found, so the caller can log or test it.
 *
 * A cycle never throws for an unhealthy system: being unhealthy is the case it
 * handles. It throws only when the Watchdog itself cannot do its job, which the
 * process turns into a non-zero exit so a supervisor restarts it.
 */
export async function runWatchdogCycle(
  deps: WatchdogDeps,
): Promise<HealthVerdict> {
  const now = deps.clock.now();
  const databaseUp = await databaseAnswers(deps);

  if (!databaseUp) {
    // Nothing can be recorded or sent: both need the database. The dead-man URL
    // is deliberately not pinged, so the outside witness raises the alarm.
    return assessHealth({
      databaseUp: false,
      workerBeatAt: null,
      overdueJobs: 0,
      now,
      staleAfterSec: deps.config.heartbeatStaleSec,
    });
  }

  // Recorded before anything else can fail, so the Live Board can show when the
  // next check is due.
  await recordBeat(deps.db, WATCHDOG_PROCESS, now);

  const cutoff = addMinutes(now, -deps.config.jobOverdueGraceMin);
  const [workerBeatAt, overdueJobs] = await Promise.all([
    readBeat(deps.db, WORKER_PROCESS),
    countOverdueJobs(deps.db, cutoff),
  ]);

  const verdict = assessHealth({
    databaseUp,
    workerBeatAt,
    overdueJobs,
    now,
    staleAfterSec: deps.config.heartbeatStaleSec,
  });

  const open = await findOpenOutage(deps.db);

  if (!verdict.healthy) {
    const episode =
      open ?? (await openOutage(deps.db, formatReasons(verdict.reasons), now));
    const companies = await underwayJourneys(deps);
    const sent = await announceDegraded(deps, episode, companies, now);
    if (await claimAdminNotice(deps.db, episode.id, now)) {
      await emailAdmins(
        deps,
        episode.id,
        companies,
        (journeysUnderway) =>
          degradedModeEmail({
            since: episode.startedAt,
            reasons: episode.reasons,
            journeysUnderway,
          }),
        "Degraded Mode",
      );
    }

    deps.log.warn("watchdog: Waycheck is in Degraded Mode", {
      outageId: episode.id,
      reasons: formatReasons(verdict.reasons),
      beatAgeMs: verdict.beatAgeMs,
      overdueJobs,
      journeysUnderway: inTurn(companies).length,
      companiesNotChecked: notChecked(companies),
      textsSent: sent,
      newEpisode: open === undefined,
    });

    return verdict;
  }

  if (open) {
    const closed = await closeOutage(deps.db, open.id, now);
    if (closed) {
      const companies = await underwayJourneys(deps);
      const sent = await announceRestored(deps, closed, companies, now);
      await emailAdmins(
        deps,
        closed.id,
        companies,
        (journeysUnderway) =>
          monitoringRestoredEmail({
            startedAt: closed.startedAt,
            endedAt: now,
            wasChecked: journeysUnderway !== null,
          }),
        "monitoring restored",
      );
      deps.log.info("watchdog: monitoring is restored", {
        outageId: closed.id,
        startedAt: closed.startedAt.toISOString(),
        endedAt: now.toISOString(),
        companiesNotChecked: notChecked(companies),
        textsSent: sent,
      });
    }
  }

  if (deps.config.deadmanUrl) {
    // A failed ping is not an outage of Waycheck: it means the outside witness
    // may now be blind, which is a warning, not a Degraded Mode.
    try {
      await deps.pingDeadman(deps.config.deadmanUrl);
    } catch (error: unknown) {
      deps.log.warn("watchdog: the dead-man ping failed", { error });
    }
  }

  deps.log.debug("watchdog: healthy", { beatAgeMs: verdict.beatAgeMs });
  return verdict;
}
