import { spawnSync } from "node:child_process";

import { sql } from "drizzle-orm";
import postgres from "postgres";
import { beforeEach, describe, expect, it } from "vitest";

import { sealCredential } from "@/server/crypto/credentials";
import { sealField } from "@/server/crypto/field-seal";
import { assertKeyOpensStoredValues } from "@/server/db/seal-backfill";
import { companyCredential, person } from "@/server/db/schema";

import {
  authTestDbUrl,
  ownerTestDbUrl,
  seedFixture,
  testDb,
  testDbUrl,
  truncateAll,
  workerTestDbUrl,
  type Fixture,
} from "./support/harness";

/**
 * card:
 *   protects: the migrate step refuses, before it changes anything, a key the app
 *     would not accept or cannot open the stored values with, and a remote
 *     database reached without a checked certificate
 *   fails_when: it seals with such a key, or connects over such a URL
 *   no_claim: does not connect to a remote server
 */

const db = testDb();
const RIGHT = "the-key-the-values-were-sealed-with";
const WRONG = "another-key-of-a-sufficient-length";
let fixture: Fixture;

beforeEach(async () => {
  await truncateAll(db);
  fixture = await seedFixture(db);
});

/** `bun run db:migrate` without `.env`, on the test database. */
function migrate(env: Readonly<Record<string, string>>) {
  const run = spawnSync("bun", ["--bun", "scripts/migrate.ts"], {
    encoding: "utf8",
    env: {
      ...process.env,
      ALLOW_TEST_DB: "1",
      NODE_ENV: "test",
      DATABASE_URL: testDbUrl(),
      AUTH_DATABASE_URL: authTestDbUrl(),
      WORKER_DATABASE_URL: workerTestDbUrl(),
      MIGRATION_DATABASE_URL: ownerTestDbUrl(),
      ...env,
    },
  });
  return { status: run.status, output: run.stdout + run.stderr };
}

async function contactName(): Promise<string | null | undefined> {
  const [row] = await db
    .select({ name: person.emergencyContactName })
    .from(person)
    .where(sql`${person.id} = ${fixture.traveller.id}`);
  return row?.name;
}

async function storePlainContact(): Promise<void> {
  await db
    .update(person)
    .set({
      emergencyContactName: "Kim Contact",
      emergencyContactPhone: "+14035550199",
      emergencyContactRelationship: "partner",
    })
    .where(sql`${person.id} = ${fixture.traveller.id}`);
}

async function check(key: string): Promise<void> {
  const owner = postgres(ownerTestDbUrl(), { max: 1 });
  try {
    await assertKeyOpensStoredValues(owner, key);
  } finally {
    await owner.end();
  }
}

describe("db:migrate", () => {
  it("refuses a key shorter than the app accepts, and seals nothing", async () => {
    await storePlainContact();

    const run = migrate({ WAYCHECK_CREDENTIALS_KEY: "short1" });

    expect(run.status).not.toBe(0);
    expect(run.output).toContain("at least 16 characters");
    expect(await contactName()).toBe("Kim Contact");
  });

  it("refuses a key that does not open a sealed value, and seals nothing", async () => {
    await storePlainContact();
    await db
      .update(person)
      .set({
        emergencyContactName: sealField(
          { credentialsKey: RIGHT },
          fixture.company.id,
          "emergency_contact_name",
          "Sam Sealed",
        ),
        emergencyContactPhone: "+14035550198",
        emergencyContactRelationship: "friend",
      })
      .where(sql`${person.id} = ${fixture.monitor.id}`);

    const run = migrate({ WAYCHECK_CREDENTIALS_KEY: WRONG });

    expect(run.status).not.toBe(0);
    expect(run.output).toContain("does not open person");
    expect(await contactName()).toBe("Kim Contact");

    expect(migrate({ WAYCHECK_CREDENTIALS_KEY: RIGHT }).status).toBe(0);
    expect(await contactName()).toMatch(/^enc:v1:/);
  });

  it("refuses a key that opens none of the saved service keys", async () => {
    await db.insert(companyCredential).values({
      companyId: fixture.company.id,
      updatedAt: new Date(),
      googleMapsKeyEncrypted: sealCredential(
        { credentialsKey: RIGHT } as Parameters<typeof sealCredential>[0],
        fixture.company.id,
        "maps-key",
      ),
    });

    await expect(check(WRONG)).rejects.toThrow(/opens none of the service keys/);
    await expect(check(RIGHT)).resolves.toBeUndefined();
  });

  // Port 1 on a name that resolves nowhere: the refusal must come first.
  it("refuses a remote owner URL the driver would not verify", () => {
    const owner = new URL(ownerTestDbUrl());
    owner.hostname = "db.invalid";
    owner.searchParams.set("sslmode", "require");
    const login = (url: string) => {
      const remote = new URL(url);
      remote.hostname = "db.invalid";
      remote.searchParams.set("sslmode", "require");
      return remote.toString();
    };

    const run = migrate({
      NODE_ENV: "production",
      MIGRATION_DATABASE_URL: owner.toString(),
      DATABASE_URL: login(testDbUrl()),
      AUTH_DATABASE_URL: login(authTestDbUrl()),
      WORKER_DATABASE_URL: login(workerTestDbUrl()),
    });

    expect(run.status).not.toBe(0);
    expect(run.output).toContain("MIGRATION_DATABASE_URL reaches another");
  });
});
