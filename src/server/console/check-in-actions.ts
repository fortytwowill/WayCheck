import {
  findByJourney,
  StaleCheckInError,
  transitionCheckIn,
} from "../db/repo/check-in";
import { findById } from "../db/repo/journey";
import { listOpenAlertsForJourney } from "../db/repo/monitor-alert";
import type { Deps } from "../deps";
import { acknowledgeMonitorAlert } from "../monitor-alerts";

/**
 * A Monitor says they are calling about a flagged Check-in (`docs/BUILD-PLAN-CONSOLE.md`
 * C2). Acknowledging every flagged Check-in on the Journey in one transaction
 * means the board shows the Journey as being handled, and a second press is a
 * harmless no-op. The Journey stays underway and the Traveller is not texted.
 */

export type AcknowledgeDeps = Pick<Deps, "db" | "clock" | "log">;

export type AcknowledgeOutcome =
  | { kind: "acknowledged"; count: number }
  | { kind: "already_acknowledged" }
  | { kind: "nothing_flagged" }
  | { kind: "changed" }
  | { kind: "not_found" }
  | { kind: "not_underway" };

export async function acknowledgeFlaggedCheckIns(
  deps: AcknowledgeDeps,
  input: { companyId: string; journeyId: string; userId: string },
): Promise<AcknowledgeOutcome> {
  const now = deps.clock.now();

  let outcome: AcknowledgeOutcome;
  try {
    outcome = await deps.db.transaction(
      async (tx): Promise<AcknowledgeOutcome> => {
        const current = await findById(tx, input.journeyId);
        if (!current || current.companyId !== input.companyId)
          return { kind: "not_found" };
        if (current.state !== "underway") return { kind: "not_underway" };

        const checkIns = await findByJourney(tx, current.id);
        const flagged = checkIns.filter((row) => row.state === "flagged");
        if (flagged.length === 0) {
          return checkIns.some((row) => row.state === "acknowledged")
            ? { kind: "already_acknowledged" }
            : { kind: "nothing_flagged" };
        }

        // Issue C2a: a flagged Check-in's linked alert is stopped through the same
        // operation the per-alert and SMS acknowledgements use, ascending by id.
        // Only missed-Check-in alerts are acknowledged in bulk.
        const covered = new Set(flagged.map((row) => row.id));
        let count = 0;
        const alerts = await listOpenAlertsForJourney(
          tx,
          input.companyId,
          current.id,
          "monitor_alert_missed_checkin",
        );
        for (const alert of alerts) {
          if (!covered.has(alert.subjectId)) continue;
          const outcome = await acknowledgeMonitorAlert(tx, {
            companyId: input.companyId,
            alertId: alert.id,
            now,
            actor: {
              source: "console",
              userId: input.userId,
              journeyId: current.id,
            },
          });
          if (outcome.kind === "acknowledged") count += 1;
        }

        // Legacy or unlinked flags still move through the transition table.
        const after = await findByJourney(tx, current.id);
        for (const row of after) {
          if (row.state !== "flagged") continue;
          await transitionCheckIn(
            tx,
            row,
            "acknowledged",
            { acknowledgedAt: now },
            now,
          );
          count += 1;
        }
        if (count === 0) {
          return after.some((row) => row.state === "acknowledged")
            ? { kind: "already_acknowledged" }
            : { kind: "nothing_flagged" };
        }
        return { kind: "acknowledged", count };
      },
    );
  } catch (error) {
    // A late OK confirmed one of them between our read and our write. The throw
    // rolls the whole transaction back, so a Journey is never left with some of
    // its Check-ins acknowledged and the caller told the press failed.
    if (error instanceof StaleCheckInError) return { kind: "changed" };
    throw error;
  }

  if (outcome.kind === "acknowledged") {
    deps.log.info("flagged check-ins acknowledged by a Monitor", {
      journeyId: input.journeyId,
      userId: input.userId,
      count: outcome.count,
    });
  }
  return outcome;
}
