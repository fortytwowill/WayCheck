import { readFileSync } from "node:fs";

import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";

import { createAuth, type WaycheckAuth } from "@/server/auth";
import { withHashedSessionTokens } from "@/server/auth-session-storage";
import {
  resolveBoardAccess,
  sessionTokenFromCookieHeader,
} from "@/server/console/access";
import { authSecret, hashSessionToken } from "@/server/crypto/session-token";
import {
  authMember,
  authOrganization,
  authSession,
  authUser,
  authVerification,
} from "@/server/db/schema";

import {
  createHarness,
  seedFixture,
  truncateAll,
  type Harness,
} from "./support/harness";
import { insertSession, sessionCookie } from "./support/session";

/**
 * card:
 *   protects: a session token is stored only as its SHA-256, and sign-in, the
 *     Console gate, session renewal and sign-out all keep working with the
 *     cookie the browser holds
 *   fails_when: the cookie's token is in the database, a stored value works as a
 *     cookie, an endpoint that needs stored tokens back answers as if it worked,
 *     or an upgrade signs people out
 *   no_claim: does not cover copies of the token outside the database, such as
 *     the browser's own
 */

const START = new Date("2026-07-15T16:00:00.000Z");
const ORIGIN = "http://localhost:3000";
const USER = "morgan@example.com";
const USER_ID = "user-morgan";
const DAY_MS = 24 * 60 * 60_000;
const MIGRATION = new URL(
  "../../drizzle/0039_hash_session_tokens.sql",
  import.meta.url,
);

let harness: Harness;
let auth: WaycheckAuth;
let companyId: string;

beforeEach(async () => {
  harness = createHarness(START);
  await truncateAll(harness.db);
  companyId = (await seedFixture(harness.db)).company.id;
  await harness.db.insert(authUser).values({
    id: USER_ID,
    name: "Morgan Monitor",
    email: USER,
    emailVerified: false,
    createdAt: START,
    updatedAt: START,
  });
  await harness.db.insert(authOrganization).values({
    id: companyId,
    name: "Test Co",
    slug: "test-co",
    createdAt: START,
  });
  await harness.db.insert(authMember).values({
    id: "member-morgan",
    organizationId: companyId,
    userId: USER_ID,
    role: "monitor",
    createdAt: START,
  });
  auth = createAuth(
    harness.config,
    harness.mailer,
    harness.log,
    harness.clock,
  );
});

const post = (path: string, cookie?: string, body: unknown = {}) =>
  auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    }),
  );

const get = (path: string, cookie: string) =>
  auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      headers: { origin: ORIGIN, cookie },
    }),
  );

const access = (cookie: string) =>
  resolveBoardAccess(
    harness.db,
    sessionTokenFromCookieHeader(cookie, authSecret(harness.config)),
    new Date(),
  );

const rows = () => harness.db.select().from(authSession);

/** The newest link in the outbox. */
const sentLink = () =>
  new URL(/http\S+/.exec(harness.mailer.sent.at(-1)?.text ?? "")?.[0] ?? "");

/** Signs in with a real emailed link and returns the browser's Cookie header. */
async function signIn(): Promise<string> {
  const asked = await post("/sign-in/magic-link", undefined, {
    email: USER,
    callbackURL: "/console/live-board",
  });
  expect(asked.status).toBe(200);
  const opened = await auth.handler(new Request(sentLink()));
  expect(opened.headers.get("location")).toBe(`${ORIGIN}/console/live-board`);
  const cookie = opened.headers
    .getSetCookie()
    .find((line) => line.startsWith("better-auth.session_token="));
  return cookie?.split(";")[0] ?? "";
}

const tokenOf = (cookie: string) =>
  sessionTokenFromCookieHeader(cookie, authSecret(harness.config)) ?? "";

/** Everything the auth tables hold, as text. */
const stored = async () =>
  JSON.stringify([
    await rows(),
    await harness.db.select().from(authVerification),
  ]);

describe("a session from sign-in to sign-out", () => {
  it("works from the cookie, and stores only the token's hash", async () => {
    const cookie = await signIn();
    const token = tokenOf(cookie);
    expect(token).toMatch(/^[A-Za-z0-9]{32}$/);

    const [row, ...others] = await rows();
    expect(others).toHaveLength(0);
    expect(row?.token).toBe(hashSessionToken(token));
    expect(await stored()).not.toContain(token);

    expect(await access(cookie)).toMatchObject({
      allowed: true,
      companyId,
      userId: USER_ID,
    });
    const session = await (await get("/get-session", cookie)).json();
    expect(session).toMatchObject({
      session: { token, userId: USER_ID },
      user: { email: USER },
    });

    expect((await post("/sign-out", cookie)).status).toBe(200);
    expect(await rows()).toHaveLength(0);
    expect(await access(cookie)).toEqual({
      allowed: false,
      reason: "no_session",
    });
  });

  it("signs out one browser and leaves the other signed in", async () => {
    const first = await signIn();
    const second = await signIn();

    await post("/sign-out", first);

    expect(await access(first)).toMatchObject({ allowed: false });
    expect(await access(second)).toMatchObject({ allowed: true });
  });

  it("renews an ageing session under the same cookie", async () => {
    const cookie = await signIn();
    const soon = new Date(Date.now() + DAY_MS);
    await harness.db.update(authSession).set({ expiresAt: soon });

    const response = await get("/get-session", cookie);

    expect(await response.json()).toMatchObject({
      session: { token: tokenOf(cookie) },
    });
    const renewed = response.headers
      .getSetCookie()
      .find((line) => line.startsWith("better-auth.session_token="));
    expect(renewed?.split(";")[0]).toBe(cookie);
    const [row] = await rows();
    expect(row?.token).toBe(hashSessionToken(tokenOf(cookie)));
    expect(row?.expiresAt.getTime()).toBeGreaterThan(soon.getTime());
  });

  it("removes an expired session when its cookie is used", async () => {
    const cookie = await signIn();
    await harness.db
      .update(authSession)
      .set({ expiresAt: new Date(Date.now() - DAY_MS) });

    expect(await (await get("/get-session", cookie)).json()).toBeNull();
    expect(await rows()).toHaveLength(0);
  });

  it("ends every session of the user at once", async () => {
    const cookie = await signIn();
    await signIn();
    expect((await post("/revoke-sessions", cookie)).status).toBe(200);
    expect(await rows()).toHaveLength(0);
  });

  it("does not take the stored value for a token", async () => {
    await signIn();
    const [row] = await rows();
    expect(await access(sessionCookie(row?.token ?? ""))).toEqual({
      allowed: false,
      reason: "no_session",
    });
  });

  // protects: no endpoint reports success for something it could not do
  // fails_when: one that needs a stored token back to act is reachable
  // no_claim: Waycheck has no screen for any of them
  it.each([
    ["GET", "/list-sessions"],
    ["POST", "/revoke-session"],
    ["POST", "/revoke-other-sessions"],
  ])("does not offer %s %s", async (method, path) => {
    const cookie = await signIn();
    const response =
      method === "GET"
        ? await get(path, cookie)
        : await post(path, cookie, { token: tokenOf(cookie) });
    expect(response.status).toBe(404);
    expect(await rows()).toHaveLength(1);
  });
});

it("stores a sign-in link's token only as a hash, and the link works once", async () => {
  await post("/sign-in/magic-link", undefined, { email: USER });
  const link = sentLink();
  const linkToken = link.searchParams.get("token") ?? "";
  expect(linkToken).not.toBe("");
  expect(await harness.db.select().from(authVerification)).toHaveLength(1);
  expect(await stored()).not.toContain(linkToken);

  await auth.handler(new Request(link));
  expect(await rows()).toHaveLength(1);
  await auth.handler(new Request(link));
  expect(await rows()).toHaveLength(1);
});

// protects: people signed in before the upgrade stay signed in
// fails_when: the SQL's hash differs from the application's, or a second run hashes a hash
// no_claim: runs the migration's own statement on a row; the migration runner is not under test
it("converts a session stored before the upgrade, and its cookie still works", async () => {
  const cookie = await signIn();
  await harness.db.update(authSession).set({ token: tokenOf(cookie) });
  expect(await access(cookie)).toMatchObject({ allowed: false });

  const migration = readFileSync(MIGRATION, "utf8");
  await harness.db.execute(sql.raw(migration));
  await harness.db.execute(sql.raw(migration));

  expect(await stored()).not.toContain(tokenOf(cookie));
  expect(await access(cookie)).toMatchObject({ allowed: true });
  expect(await (await get("/get-session", cookie)).json()).toMatchObject({
    session: { token: tokenOf(cookie) },
  });
  await post("/sign-out", cookie);
  expect(await rows()).toHaveLength(0);
});

/**
 * card:
 *   protects: every adapter operation Better Auth has, not only those today's
 *     sign-in uses, so an upgrade cannot start storing or matching raw tokens
 *   fails_when: one stores a raw token, misses a row by its raw token, returns
 *     something else than the caller's token, or compares hashes by order
 *   no_claim: does not prove Better Auth adds no new operation; the types do not
 *     say so either
 */
describe("the session adapter", () => {
  const adapterWith = (transaction: boolean) =>
    withHashedSessionTokens(
      drizzleAdapter(harness.db, {
        provider: "pg",
        transaction,
        schema: {
          user: authUser,
          session: authSession,
          verification: authVerification,
        },
      }),
    )({});
  const byToken = (value: string) => [{ field: "token", value }];
  const byTokens = (value: string[]) => [
    { field: "token", operator: "in" as const, value },
  ];
  const model = "session";

  beforeEach(async () => {
    for (const token of ["one", "two"]) {
      await insertSession(harness.db, {
        id: `session-${token}`,
        token,
        userId: USER_ID,
        expiresAt: new Date(Date.now() + DAY_MS),
        createdAt: START,
        updatedAt: START,
      });
    }
  });

  it("finds by raw token, one or several, and gives the raw token back", async () => {
    const adapter = adapterWith(false);
    expect(
      await adapter.findOne({
        model,
        where: byToken("one"),
        join: { user: true },
      }),
    ).toMatchObject({ token: "one", user: { id: USER_ID } });
    const many = await adapter.findMany<{ token: string }>({
      model,
      where: byTokens(["one", "two", "three"]),
    });
    expect(many.map((row) => row.token).sort()).toEqual(["one", "two"]);
    expect(await adapter.count({ model, where: byToken("one") })).toBe(1);
  });

  it("leaves the hash in a row found some other way", async () => {
    const found = await adapterWith(false).findMany<{ token: string }>({
      model,
      where: [{ field: "userId", value: USER_ID }],
    });
    expect(found.map((row) => row.token).sort()).toEqual(
      ["one", "two"].map(hashSessionToken).sort(),
    );
  });

  it("hashes a token it updates, and returns the new one", async () => {
    const adapter = adapterWith(false);
    expect(
      await adapter.update({
        model,
        where: byToken("one"),
        update: { token: "renamed" },
      }),
    ).toMatchObject({ id: "session-one", token: "renamed" });
    expect(
      await adapter.updateMany({
        model,
        where: byToken("two"),
        update: { token: "renamed-too" },
      }),
    ).toBe(1);
    expect((await rows()).map((row) => row.token).sort()).toEqual(
      ["renamed", "renamed-too"].map(hashSessionToken).sort(),
    );
  });

  it("deletes and consumes by raw token", async () => {
    const adapter = adapterWith(false);
    await adapter.delete({ model, where: byToken("one") });
    expect(await rows()).toHaveLength(1);
    expect(
      await adapter.consumeOne({ model, where: byToken("two") }),
    ).toMatchObject({ token: "two" });
    expect(await rows()).toHaveLength(0);
    expect(await adapter.deleteMany({ model, where: byTokens(["one"]) })).toBe(
      0,
    );
  });

  it.each([false, true])(
    "hashes inside a transaction (real one: %s)",
    async (transaction) => {
      const created = await adapterWith(transaction).transaction((trx) =>
        trx.create<Record<string, unknown>>({
          model,
          data: {
            token: "three",
            userId: USER_ID,
            expiresAt: new Date(Date.now() + DAY_MS),
            createdAt: START,
            updatedAt: START,
          },
        }),
      );
      expect(created.token).toBe("three");
      const [row] = await harness.db
        .select()
        .from(authSession)
        .where(eq(authSession.token, hashSessionToken("three")));
      expect(row?.userId).toBe(USER_ID);
    },
  );

  it("refuses a comparison a hash cannot answer", async () => {
    await expect(
      adapterWith(false).findMany({
        model,
        where: [{ field: "token", operator: "starts_with", value: "o" }],
      }),
    ).rejects.toThrow(/session token/);
  });

  // Better Auth keys the check by the adapter object, so a copy would lose it.
  it("keeps Better Auth's own schema check", async () => {
    const { checkSchema } = await auth.$context;
    expect(checkSchema).toBeTypeOf("function");
    await checkSchema?.();
  });

  it("leaves other tables alone", async () => {
    expect(
      await adapterWith(false).findOne({
        model: "user",
        where: [{ field: "email", value: USER }],
      }),
    ).toMatchObject({ id: USER_ID });
  });
});
