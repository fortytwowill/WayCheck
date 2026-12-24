/**
 * `bun run db:migrate`: as the database owner (MIGRATION_DATABASE_URL), applies the
 * migrations, installs pg-boss's schema and gives `waycheck_app`, the login in
 * DATABASE_URL, its password and its access to the job queue.
 *
 * `--roles-only` creates the role alone, for before a dump is restored into a new
 * cluster: a dump carries the grants but not the roles. Not for an empty database,
 * where migration 0033 creates the role itself.
 */
import { createHash, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { type Sql } from "postgres";

import {
  assertLocalDatabaseTarget,
  sameDatabase,
} from "../src/server/db/target";
import { installBoss } from "../src/server/jobs/boss";

/** The name the policies and grants in ./drizzle are written for. */
const APP_ROLE = "waycheck_app";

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

/** Sets the password of the app's login and proves it can sign in. */
async function setLogin(owner: Sql, loginUrl: string): Promise<void> {
  const password = decodeURIComponent(new URL(loginUrl).password);
  if (!password) throw new Error("DATABASE_URL needs a password");
  await owner.unsafe(
    `ALTER ROLE "${APP_ROLE}" LOGIN PASSWORD '${scramVerifier(password)}'`,
  );
  const login = postgres(loginUrl, { max: 1 });
  try {
    await login`select 1`;
  } finally {
    await login.end({ timeout: 5 });
  }
}

assertLocalDatabaseTarget("db:migrate");
const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const loginUrl = process.env.DATABASE_URL;
if (!ownerUrl || !loginUrl) {
  throw new Error(
    "Set MIGRATION_DATABASE_URL (the database owner) and DATABASE_URL (waycheck_app). See .env.example.",
  );
}
if (!sameDatabase(ownerUrl, loginUrl)) {
  throw new Error(
    "MIGRATION_DATABASE_URL and DATABASE_URL name different databases.",
  );
}
if (decodeURIComponent(new URL(loginUrl).username) !== APP_ROLE) {
  throw new Error(`The user in DATABASE_URL must be ${APP_ROLE}.`);
}

const owner = postgres(ownerUrl, { max: 1, onnotice: () => {} });
try {
  if (process.argv.includes("--roles-only")) {
    const [found] =
      await owner`select 1 from pg_roles where rolname = ${APP_ROLE}`;
    if (!found) await owner`create role "waycheck_app" with noinherit`;
  } else {
    await migrate(drizzle(owner), { migrationsFolder: "./drizzle" });
    await installBoss(ownerUrl);
  }
  await setLogin(owner, loginUrl);
  console.log("Database is up to date.");
} finally {
  await owner.end({ timeout: 5 });
}
