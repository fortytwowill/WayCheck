import { and, eq, inArray, lt } from "drizzle-orm";

import { DECLARED_ANSWER_RETENTION_DAYS, type Config } from "../../config";
import { openField, sealField } from "../../crypto/field-seal";
import type { Executor } from "../client";
import { declaredCondition, journey } from "../schema";
import { MS_PER_DAY } from "../../clock";

/** Queries against `declared_condition`: sensitive answers, kept apart with a delete-by date. */

export interface ConditionAnswers {
  readonly minutesSlept?: number | undefined;
  readonly physicalCondition?: number | undefined;
  readonly mentalCondition?: number | undefined;
}

const COLUMNS = {
  minutesSlept: "minutes_slept",
  physicalCondition: "physical_condition",
  mentalCondition: "mental_condition",
} as const;

/** The answers on a Journey's row, readable; null where one is not given. */
export interface StoredAnswers {
  readonly minutesSlept: number | null;
  readonly physicalCondition: number | null;
  readonly mentalCondition: number | null;
}

export async function findDeclaredCondition(
  exec: Executor,
  config: Pick<Config, "credentialsKey">,
  companyId: string,
  journeyId: string,
): Promise<StoredAnswers | undefined> {
  const [row] = await exec
    .select()
    .from(declaredCondition)
    .where(eq(declaredCondition.journeyId, journeyId));
  if (!row) return undefined;
  const open = (field: keyof StoredAnswers): number | null =>
    row[field] === null
      ? null
      : Number(openField(config, companyId, COLUMNS[field], row[field]));
  return {
    minutesSlept: open("minutesSlept"),
    physicalCondition: open("physicalCondition"),
    mentalCondition: open("mentalCondition"),
  };
}

/** Stores the answers given so far. Only defined answers overwrite what is there. */
export async function upsertDeclaredCondition(
  exec: Executor,
  config: Pick<Config, "credentialsKey">,
  companyId: string,
  journeyId: string,
  answers: ConditionAnswers,
  now: Date,
): Promise<void> {
  const defined: Partial<Record<keyof StoredAnswers, string>> = {};
  for (const field of Object.keys(COLUMNS) as (keyof StoredAnswers)[]) {
    const value = answers[field];
    if (value !== undefined) {
      defined[field] = sealField(
        config,
        companyId,
        COLUMNS[field],
        String(value),
      );
    }
  }
  await exec
    .insert(declaredCondition)
    .values({
      journeyId,
      ...defined,
      retainUntil: new Date(
        now.getTime() + DECLARED_ANSWER_RETENTION_DAYS * MS_PER_DAY,
      ),
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: declaredCondition.journeyId,
      set: { ...defined, updatedAt: now },
    });
}

/** Deletes one Company's answers whose delete-by date is before `now`, and returns how many. */
export async function deleteExpiredConditions(
  exec: Executor,
  companyId: string,
  now: Date,
): Promise<number> {
  const rows = await exec
    .delete(declaredCondition)
    .where(
      and(
        lt(declaredCondition.retainUntil, now),
        inArray(
          declaredCondition.journeyId,
          exec
            .select({ id: journey.id })
            .from(journey)
            .where(eq(journey.companyId, companyId)),
        ),
      ),
    )
    .returning({ journeyId: declaredCondition.journeyId });
  return rows.length;
}
