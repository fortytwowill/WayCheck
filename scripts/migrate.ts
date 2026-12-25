/**
 * `bun run db:migrate`: as the database owner (MIGRATION_DATABASE_URL), applies the
 * migrations, seals sensitive values that are not sealed yet, installs
 * pg-boss's schema and gives the logins their passwords:
 * `waycheck_app` (DATABASE_URL), `waycheck_auth` (AUTH_DATABASE_URL), Better
 * Auth's, and `waycheck_worker` (WORKER_DATABASE_URL), which runs the job queue.
 *
 * `--roles-only` creates the roles alone, for before a dump is restored into a new
 * cluster: a dump carries the grants but not the roles. Not for an empty database,
 * where migration 0033 creates the app role itself.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { type Sql } from "postgres";

import {
  CREDENTIALS_KEY_MIN_LENGTH,
  REMOTE_DATABASE_ADVICE,
  unsafeRemoteDatabase,
} from "../src/server/config";
import {
  assertKeyOpensStoredValues,
  sealSensitiveColumns,
} from "../src/server/db/seal-backfill";
import {
  assertLocalDatabaseTarget,
  sameDatabase,
} from "../src/server/db/target";
import { installBoss } from "../src/server/jobs/boss";

interface Login {
  readonly variable: string;
  readonly role: string;
  readonly url: string;
}

/** What PostgreSQL stores for a password. Sending it keeps the cleartext out of the statement log. */
function scramVerifier(password: string): string {
  const salt = randomBytes(16);
  const salted = pbkdf2Sync(password, salt, 4096, 32, "sha256");
  const hmac = (text: string) =>
    createHmac("sha256", salted).update(text).digest();
  const storedKey = createHash("sha256")
    .update(hmac("Client Key"))
    .digest("base64");
  return `SCRAM-SHA-256$4096:${salt.toString("base64")}$${storedKey}:${hmac("Server Key").toString("base64")}`;
}

/** Sets the password of one login and proves it can sign in. */
async function setLogin(owner: Sql, login: Login): Promise<void> {
  const password = decodeURIComponent(new URL(login.url).password);
  if (!password) throw new Error(`${login.variable} needs a password`);
  await owner.unsafe(
    `ALTER ROLE "${login.role}" LOGIN PASSWORD '${scramVerifier(password)}'`,
  );
  const connection = postgres(login.url, { max: 1 });
  try {
    await connection`select 1`;
  } finally {
    await connection.end({ timeout: 5 });
  }
}

assertLocalDatabaseTarget("db:migrate");
const ownerUrl = process.env.MIGRATION_DATABASE_URL;
if (!ownerUrl) {
  throw new Error(
    "Set MIGRATION_DATABASE_URL (the database owner). See .env.example.",
  );
}

/** The role names are the ones the policies and grants in ./drizzle are written for. */
const logins: Login[] = (
  [
    ["DATABASE_URL", "waycheck_app"],
    ["AUTH_DATABASE_URL", "waycheck_auth"],
    ["WORKER_DATABASE_URL", "waycheck_worker"],
  ] as const
).map(([variable, role]) => {
  const url = process.env[variable];
  if (!url) {
    throw new Error(`Set ${variable} (${role}). See .env.example.`);
  }
  if (!sameDatabase(ownerUrl, url)) {
    throw new Error(
      `MIGRATION_DATABASE_URL and ${variable} name different databases.`,
    );
  }
  if (decodeURIComponent(new URL(url).username) !== role) {
    throw new Error(`The user in ${variable} must be ${role}.`);
  }
  return { variable, role, url };
});

// The checks below run before anything is changed.

// This step sends passwords and reads contacts over these, before the app, which
// refuses the same in production, ever starts.
if (!["development", "test"].includes(process.env.NODE_ENV ?? "")) {
  for (const { variable, url } of [
    { variable: "MIGRATION_DATABASE_URL", url: ownerUrl },
    ...logins,
  ]) {
    if (unsafeRemoteDatabase(url)) {
      throw new Error(`${variable} ${REMOTE_DATABASE_ADVICE}`);
    }
  }
}

const credentialsKey = process.env.WAYCHECK_CREDENTIALS_KEY;
if (
  credentialsKey !== undefined &&
  credentialsKey.length < CREDENTIALS_KEY_MIN_LENGTH
) {
  throw new Error(
    `WAYCHECK_CREDENTIALS_KEY needs at least ${CREDENTIALS_KEY_MIN_LENGTH} characters, as the app does. Nothing was changed.`,
  );
}

const owner = postgres(ownerUrl, { max: 1, onnotice: () => {} });
try {
  if (process.argv.includes("--roles-only")) {
    for (const { role } of logins) {
      const [found] =
        await owner`select 1 from pg_roles where rolname = ${role}`;
      if (!found) await owner.unsafe(`create role "${role}" with noinherit`);
    }
  } else {
    if (credentialsKey) {
      await assertKeyOpensStoredValues(owner, credentialsKey);
    }
    await migrate(drizzle(owner), { migrationsFolder: "./drizzle" });
    await installBoss(ownerUrl);
    if (credentialsKey) {
      const sealed = await sealSensitiveColumns(owner, credentialsKey);
      console.log(`Sealed the sensitive values of ${sealed} row(s).`);
    } else {
      console.warn(
        "WAYCHECK_CREDENTIALS_KEY is not set: emergency contacts and condition answers stay readable.",
      );
    }
  }
  for (const login of logins) await setLogin(owner, login);
  console.log("Database is up to date.");
} finally {
  await owner.end({ timeout: 5 });
}
