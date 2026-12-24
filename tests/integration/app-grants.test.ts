import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { testDb } from "./support/harness";

/**
 * card:
 *   protects: what the app's login may do to records and lookup functions: the
 *     record tables cannot be erased, and only waycheck_app runs the functions
 *     that read across Companies
 *   fails_when: a migration or a re-grant gives DELETE back, or a new function in
 *     schema app is left executable by every database user
 *   no_claim: does not prove the Row-Level Security policies (see the isolation
 *     tests)
 */

const db = testDb();

async function may(table: string, privilege: "UPDATE" | "DELETE") {
  const [row] = await db.execute<{ allowed: boolean }>(
    sql`select has_table_privilege('waycheck_app', ${table}, ${privilege}) as allowed`,
  );
  return row?.allowed;
}

describe("the app role's grants", () => {
  it("cannot delete records", async () => {
    for (const table of [
      "arrival_extension",
      "message_log",
      "source_check",
      "outage",
      "incident",
    ]) {
      expect(await may(table, "DELETE"), table).toBe(false);
    }
    expect(await may("arrival_extension", "UPDATE")).toBe(false);
  });

  it("keeps the functions of schema app from other database users", async () => {
    const open = await db.execute(
      sql`select proname from pg_proc where pronamespace = 'app'::regnamespace and has_function_privilege('public', oid, 'execute')`,
    );
    expect([...open]).toEqual([]);
  });
});
