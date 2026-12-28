import { and, asc, eq } from "drizzle-orm";

import type { Executor } from "../client";
import {
  approval,
  arrivalExtension,
  type ArrivalExtension,
  type Journey,
} from "../schema";

/** Queries against `arrival_extension`. Append-only: rows are never updated. */

export interface NewArrivalExtension {
  readonly journeyId: string;
  readonly seq: number;
  readonly requestedByUserId: string;
  readonly previousArrival: Date;
  readonly newArrival: Date;
  readonly reason: string;
  readonly riskScoreBefore: number | null;
  readonly riskScoreAfter: number | null;
}

export async function insertArrivalExtension(
  exec: Executor,
  input: NewArrivalExtension,
  now: Date,
): Promise<ArrivalExtension> {
  const [row] = await exec
    .insert(arrivalExtension)
    .values({ ...input, createdAt: now })
    .returning();
  if (!row)
    throw new Error("insertArrivalExtension: the insert returned no row");
  return row;
}

export async function findArrivalExtensionById(
  exec: Executor,
  id: string,
): Promise<ArrivalExtension | undefined> {
  const [row] = await exec
    .select()
    .from(arrivalExtension)
    .where(eq(arrivalExtension.id, id));
  return row;
}

/**
 * The highest Risk Score already accepted for this Journey: the score it departed
 * with, or that of an approved Arrival Extension. `journey.riskScore` is not
 * enough, because an extension stores its score before an Approver has answered.
 */
export async function acceptedRiskScore(
  exec: Executor,
  journey: Pick<Journey, "id" | "riskScore">,
): Promise<number | null> {
  const rows = await exec
    .select({
      before: arrivalExtension.riskScoreBefore,
      after: arrivalExtension.riskScoreAfter,
      approvalId: approval.id,
    })
    .from(arrivalExtension)
    .leftJoin(
      approval,
      and(
        eq(approval.arrivalExtensionId, arrivalExtension.id),
        eq(approval.state, "approved"),
      ),
    )
    .where(eq(arrivalExtension.journeyId, journey.id))
    .orderBy(asc(arrivalExtension.seq));
  const [first] = rows;
  if (!first) return journey.riskScore;
  return rows.reduce<number | null>(
    (highest, row) =>
      row.approvalId !== null &&
      row.after !== null &&
      (highest === null || row.after > highest)
        ? row.after
        : highest,
    first.before,
  );
}
