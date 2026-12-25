import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { MS_PER_DAY } from "@/server/clock";
import { BUG_REPORT_RETENTION_DAYS_MIN } from "@/server/config";
import { getDb, runWithCompanyContext } from "@/server/db/client";
import {
  authMember,
  authOrganization,
  authUser,
  bugReport,
  company,
  journey,
  person,
} from "@/server/db/schema";

import {
  seedFixture,
  testDb,
  testDbUrl,
  truncateAll,
} from "./support/harness";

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

async function may(
  table: string,
  privilege: "SELECT" | "INSERT" | "UPDATE" | "DELETE",
) {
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

  it("can queue a job but not run, change or remove one", async () => {
    expect(await may("pgboss.job", "INSERT")).toBe(true);
    expect(await may("pgboss.job", "UPDATE")).toBe(false);
    expect(await may("pgboss.job", "DELETE")).toBe(false);
    expect(await may("pgboss.job_common", "UPDATE")).toBe(false);
  });

  it("cannot read or forge a session, a sign-in link or an account", async () => {
    for (const table of [
      "auth_session",
      "auth_verification",
      "auth_account",
    ]) {
      for (const privilege of ["SELECT", "INSERT"] as const) {
        expect(await may(table, privilege), `${privilege} ${table}`).toBe(false);
      }
    }
    expect(await may("auth_user", "INSERT")).toBe(false);
    expect(await may("auth_user", "UPDATE")).toBe(false);
    expect(await may("auth_member", "INSERT")).toBe(false);
    expect(await may("auth_member", "UPDATE")).toBe(false);
  });

  it("cannot remove an Admin's membership, and grants no Admin", async () => {
    const owner = testDb();
    await truncateAll(owner);
    const { company: seeded } = await seedFixture(owner);
    const now = new Date();
    await owner.insert(authOrganization).values({
      id: seeded.id,
      name: seeded.name,
      slug: "test-co",
      createdAt: now,
    });
    await owner.insert(authUser).values({
      id: "user-admin",
      name: "Admin",
      email: "admin@example.com",
      createdAt: now,
      updatedAt: now,
    });
    await owner.insert(authMember).values({
      id: "member-admin",
      organizationId: seeded.id,
      userId: "user-admin",
      role: "admin",
      createdAt: now,
    });

    await runWithCompanyContext(seeded.id, async () => {
      const app = getDb(testDbUrl()).db;
      await app.delete(authMember);
      // Deleting the organization would cascade to every membership.
      await expect(app.delete(authOrganization)).rejects.toMatchObject({
        cause: { code: "42501" },
      });
      await expect(
        app.execute(
          sql`select app.grant_console_access('x@example.com', 'X', 'admin', now())`,
        ),
      ).rejects.toMatchObject({ cause: { code: "42501" } });
    });

    expect(await owner.select().from(authMember)).toHaveLength(1);
  });

  it("files bug reports without reading them back", async () => {
    for (const column of ["description", "screenshot_base64", "user_agent"]) {
      const [row] = await db.execute<{ allowed: boolean }>(
        sql`select has_column_privilege('waycheck_app', 'bug_report', ${column}, 'SELECT') as allowed`,
      );
      expect(row?.allowed, column).toBe(false);
    }
    expect(await may("bug_report", "UPDATE")).toBe(false);
  });

  // protects: SQL run as the app cannot list the Console users of other Companies
  // fails_when: an address outside the Company is readable, or a person the
  //   Company's own records name is not, after their membership is gone
  it("reads only its Company's users and the ones its records name", async () => {
    const owner = testDb();
    await truncateAll(owner);
    const { company: ours, traveller, monitor } = await seedFixture(owner);
    const [other] = await owner
      .insert(company)
      .values({
        name: "Other Co",
        timeZone: "America/Edmonton",
        smsNumber: "+14035550900",
      })
      .returning();
    const now = new Date();
    for (const [id, name] of [
      ["ours", ours.id],
      ["theirs", other!.id],
    ] as const) {
      await owner.insert(authOrganization).values({
        id: name,
        name: id,
        slug: id,
        createdAt: now,
      });
    }
    await owner.insert(authUser).values(
      ["member", "removed", "stranger", "nobody"].map((id) => ({
        id,
        name: id,
        email: `${id}@example.com`,
        createdAt: now,
        updatedAt: now,
      })),
    );
    await owner.insert(authMember).values([
      {
        id: "m1",
        organizationId: ours.id,
        userId: "member",
        role: "admin",
        createdAt: now,
      },
      {
        id: "m2",
        organizationId: other!.id,
        userId: "stranger",
        role: "admin",
        createdAt: now,
      },
    ]);
    await owner.insert(journey).values({
      companyId: ours.id,
      travellerId: traveller.id,
      monitorId: monitor.id,
      state: "arrived",
      closeReason: "monitor_closed",
      closedByUserId: "removed",
      closeNote: "Called",
    });

    const app = getDb(testDbUrl()).db;
    const readable = async () =>
      (await app.select({ id: authUser.id }).from(authUser))
        .map((row) => row.id)
        .sort();

    expect(await runWithCompanyContext(ours.id, readable)).toEqual([
      "member",
      "removed",
    ]);
    expect(await runWithCompanyContext(other!.id, readable)).toEqual([
      "stranger",
    ]);
    expect(await readable()).toEqual([]);
  });

  // protects: the purge's DELETE grant cannot be used to erase recent reports
  it("cannot delete a bug report younger than the retention floor", async () => {
    const owner = testDb();
    await truncateAll(owner);
    const aged = (description: string, days: number) => ({
      description,
      route: "/console/live-board",
      ipAddress: "203.0.113.7",
      createdAt: new Date(Date.now() - days * MS_PER_DAY),
    });
    await owner
      .insert(bugReport)
      .values([
        aged("new", 0),
        aged("young", BUG_REPORT_RETENTION_DAYS_MIN - 1),
        aged("old", BUG_REPORT_RETENTION_DAYS_MIN + 1),
      ]);

    await getDb(testDbUrl()).db.delete(bugReport);

    const left = await owner.select().from(bugReport);
    expect(left.map((row) => row.description).sort()).toEqual(["new", "young"]);
  });

  // A foreign key check ignores the policies, so the Company is part of the key.
  it("refuses a Journey that points at another Company's person", async () => {
    const owner = testDb();
    await truncateAll(owner);
    const { company: ours, monitor } = await seedFixture(owner);
    const [other] = await owner
      .insert(company)
      .values({
        name: "Other Co",
        timeZone: "America/Edmonton",
        smsNumber: "+14035550900",
      })
      .returning();
    const [theirs] = await owner
      .insert(person)
      .values({
        companyId: other!.id,
        name: "Other Traveller",
        phone: "+14035550901",
        role: "traveller",
        consent: "granted",
      })
      .returning();

    await expect(
      owner.insert(journey).values({
        companyId: ours.id,
        travellerId: theirs!.id,
        monitorId: monitor.id,
        declarationStep: "start_point",
      }),
    ).rejects.toMatchObject({ cause: { code: "23503" } });
  });

  it("keeps the functions of schema app from other database users", async () => {
    const open = await db.execute(
      sql`select proname from pg_proc where pronamespace = 'app'::regnamespace and has_function_privilege('public', oid, 'execute')`,
    );
    expect([...open]).toEqual([]);
  });
});
