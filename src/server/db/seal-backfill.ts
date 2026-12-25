import type { Sql } from "postgres";

import { openCredential } from "../crypto/credentials";
import {
  isSealed,
  openField,
  sealField,
  type SealedColumn,
} from "../crypto/field-seal";

const CONTACT: readonly SealedColumn[] = [
  "emergency_contact_name",
  "emergency_contact_phone",
  "emergency_contact_relationship",
];

const TABLES = [
  {
    table: "person",
    id: "id",
    company: "t.company_id from person t",
    columns: CONTACT,
  },
  {
    table: "enrolment",
    id: "id",
    company: "t.company_id from enrolment t",
    columns: CONTACT,
  },
  {
    table: "declared_condition",
    id: "journey_id",
    company:
      "j.company_id from declared_condition t join journey j on j.id = t.journey_id",
    columns: ["minutes_slept", "physical_condition", "mental_condition"],
  },
] as const;

/**
 * Refuses, before the migrate step changes anything, a key that cannot open what
 * the database already holds sealed: sealing the rest with it would mix two
 * keys, and the values under one of them would be lost.
 */
export async function assertKeyOpensStoredValues(
  owner: Sql,
  credentialsKey: string,
): Promise<void> {
  const config = { credentialsKey };
  let checked = false;
  for (const { table, company, columns } of TABLES) {
    for (const column of columns) {
      // A database from before the column existed has nothing to check.
      const [present] = await owner`
        select 1 from information_schema.columns
        where table_schema = 'public' and table_name = ${table} and column_name = ${column}`;
      if (!present) continue;
      const [row] = await owner.unsafe<
        { value: string; company_id: string }[]
      >(
        `select t.${column} as value, ${company}
         where t.${column}::text like 'enc:v1:%' limit 1`,
      );
      if (!row) continue;
      try {
        openField(config, row.company_id, column, row.value);
      } catch {
        throw new Error(
          `WAYCHECK_CREDENTIALS_KEY does not open ${table}.${column}: set the key it was sealed with. Nothing was changed.`,
        );
      }
      checked = true;
    }
  }
  if (checked) return;

  // Nothing sealed by this step yet: the Companies' saved service keys are what
  // the key must open. One is enough, as an older one may be from an older key.
  const [found] = await owner<{ present: boolean }[]>`
    select to_regclass('public.company_credential') is not null as present`;
  if (!found?.present) return;
  const saved = await owner<{ company_id: string; value: string }[]>`
    select c.company_id, f.value
    from company_credential c, jsonb_each_text(to_jsonb(c)) f
    where f.key like '%encrypted' and f.value is not null`;
  const opens = saved.some(({ company_id, value }) => {
    try {
      openCredential(config, company_id, value);
      return true;
    } catch {
      return false;
    }
  });
  if (saved.length > 0 && !opens) {
    throw new Error(
      "WAYCHECK_CREDENTIALS_KEY opens none of the service keys the Companies saved: set the key they were saved with. Nothing was changed.",
    );
  }
}

/**
 * Seals the sensitive values stored before the key was set, as the database
 * owner (`bun run db:migrate`). Returns how many rows changed; a second run
 * finds none.
 */
export async function sealSensitiveColumns(
  owner: Sql,
  credentialsKey: string,
): Promise<number> {
  const config = { credentialsKey };
  return owner.begin(async (tx) => {
    let changed = 0;
    for (const { table, id, company, columns } of TABLES) {
      const rows = await tx.unsafe<Record<string, string | null>[]>(
        `select t.${id} as row_id, ${columns.map((c) => `t.${c}`).join(", ")}, ${company}
         where ${columns.map((c) => `t.${c} not like 'enc:v1:%'`).join(" or ")}
         for update of t`,
      );
      for (const row of rows) {
        const values: Record<string, string> = {};
        for (const column of columns) {
          const stored = row[column];
          if (stored && !isSealed(stored)) {
            values[column] = sealField(
              config,
              row.company_id!,
              column,
              stored,
            );
          }
        }
        await tx`update ${tx(table)} set ${tx(values)} where ${tx(id)} = ${row.row_id!}`;
        changed++;
      }
    }
    return changed;
  });
}
