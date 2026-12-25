import type { Sql } from "postgres";

import { isSealed, sealField, type SealedColumn } from "../crypto/field-seal";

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
