import { POST as authPost } from "../../app/api/auth/[...all]/route";
import { inspect } from "node:util";

import { DrizzleQueryError } from "drizzle-orm";
import { z } from "zod";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  ASK_AI_MAX_MESSAGE_CHARS,
  ASK_AI_MAX_MESSAGES,
  resetConfigCache,
} from "@/server/config";
import { resolveBoardAccess } from "@/server/console/access";
import { recordBeat, WATCHDOG_PROCESS } from "@/server/db/repo/watchdog";
import {
  authMember,
  authOrganization,
  authUser,
  company,
  journey,
  person,
} from "@/server/db/schema";

import {
  GET as board,
  POST as boardRefresh,
} from "../../app/api/console/live-board/route";
import {
  GET as askAi,
  POST as askAiPost,
} from "../../app/api/console/ask-ai/route";
import {
  createHarness,
  seedFixture,
  testDbUrl,
  truncateAll,
  type Harness,
} from "./support/harness";
import { insertSession, sessionCookie } from "./support/session";

/**
 * card:
 *   protects: the Console's role gate. The Live Board carries a Traveller's
 *     location and the number that reaches them, so it answers only a valid,
 *     unexpired session whose member role may see it, and it serves that
 *     member's own Company
 *   fails_when: a missing, unknown or expired session reads the board, a
 *     member without a Console role reads it, or a member is served a Company
 *     they do not belong to, or a leftover `owner` membership is served
 *   no_claim: does not prove the Better Auth sign-in flow itself (that is the
 *     vendor's), does not prove the page renders, and does not cover other
 *     console routes, which arrive with their own issues
 */

const savedDatabaseUrl = process.env.DATABASE_URL;

function useTestDatabase(): void {
  process.env.DATABASE_URL = testDbUrl();
  resetConfigCache();
}

afterAll(() => {
  process.env.DATABASE_URL = savedDatabaseUrl;
  resetConfigCache();
});

let harness: Harness;
let fixture: Awaited<ReturnType<typeof seedFixture>>;
const now = new Date("2026-07-15T16:00:00.000Z");

/** The board response, validated once at the boundary before any field is read. */
const BoardResponse = z.object({
  rows: z.array(
    z.object({
      journeyId: z.string(),
      travellerName: z.string(),
      travellerPhone: z.string(),
      flaggedCount: z.number(),
      undeliveredAlertCount: z.number(),
    }),
  ),
  health: z.object({
    heartbeatAgeSec: z.number().nullable(),
    outageOpen: z.boolean(),
  }),
  readAt: z.string(),
});

const ErrorBody = z.object({ error: z.string(), reason: z.string() });

beforeEach(async () => {
  useTestDatabase();
  harness = createHarness(now);
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);

  // ADR 0004: the organization shares the Company's UUID.
  await harness.db.insert(authOrganization).values({
    id: fixture.company.id,
    name: fixture.company.name,
    slug: "test-co",
    createdAt: now,
    updatedAt: now,
  });
});

/** A console identity: user + member, plus an optional live session. */
async function enrol(options: {
  email: string;
  role: string;
  session?: { token: string; expiresInMin?: number };
}): Promise<void> {
  const userId = `user-${options.email.replace(/[^a-z]/g, "")}`;
  await harness.db.insert(authUser).values({
    id: userId,
    name: options.email,
    email: options.email,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await harness.db.insert(authMember).values({
    id: `member-${userId}`,
    organizationId: fixture.company.id,
    userId,
    role: options.role,
    createdAt: now,
  });
  if (options.session) {
    // The route checks expiry against the real clock (it runs on
    // `systemClock`), so the session must be relative to now, not to the
    // harness's fixed test instant.
    await insertSession(harness.db, {
      id: `session-${userId}`,
      token: options.session.token,
      expiresAt: new Date(
        Date.now() + (options.session.expiresInMin ?? 60) * 60_000,
      ),
      createdAt: now,
      updatedAt: now,
      userId,
    });
  }
}

function boardRequest(sessionToken?: string): Request {
  return new Request("http://localhost/api/console/live-board", {
    headers: sessionToken ? { cookie: sessionCookie(sessionToken) } : {},
  });
}

function askAiRequest(
  sessionToken?: string,
  method = "GET",
  body?: unknown,
): Request {
  const requestBody = method === "POST" && typeof body === "object" && body !== null
    ? { companyId: fixture.company.id, ...body }
    : body;
  return new Request("http://localhost/api/console/ask-ai", {
    method,
    headers: {
      ...(sessionToken ? { cookie: sessionCookie(sessionToken) } : {}),
      ...(method === "POST" ? { origin: "http://localhost" } : {}),
      ...(requestBody === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(requestBody === undefined ? {} : { body: JSON.stringify(requestBody) }),
  });
}

/** One underway Journey so the board has a row to serve or withhold. */
async function seedUnderway(): Promise<void> {
  await harness.db.insert(journey).values({
    companyId: fixture.company.id,
    travellerId: fixture.traveller.id,
    monitorId: fixture.monitor.id,
    state: "underway",
    startPoint: "Calgary",
    destination: "Edmonton",
    plannedDeparture: now,
    expectedArrival: new Date(now.getTime() + 180 * 60_000),
    handsFree: true,
    startedAt: now,
    lastInboundAt: now,
    createdAt: now,
    updatedAt: now,
  });
}

describe("the Live Board role gate", () => {
  it("serves the board to a Monitor", async () => {
    await enrol({ email: "morgan@example.com", role: "monitor" });
    await enrol({
      email: "session-morgan@example.com",
      role: "monitor",
      session: { token: "token-monitor" },
    });
    await seedUnderway();

    const response = await board(boardRequest("token-monitor"));
    expect(response.status).toBe(200);
    const body = BoardResponse.parse(await response.json());
    expect(body.rows.map((row) => row.travellerName)).toEqual([
      "Taylor Traveller",
    ]);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("serves the board to an Admin", async () => {
    await enrol({
      email: "admin@example.com",
      role: "admin",
      session: { token: "token-admin" },
    });

    const response = await board(boardRequest("token-admin"));
    expect(response.status).toBe(200);
  });

  it("refuses a membership still marked owner", async () => {
    await enrol({
      email: "owner@example.com",
      role: "owner",
      session: { token: "token-owner" },
    });

    const response = await board(boardRequest("token-owner"));
    expect(response.status).toBe(403);
    expect(ErrorBody.parse(await response.json()).reason).toBe("forbidden");
  });

  it("serves the board to an Approver, who reads it to reach a risk evaluation", async () => {
    await enrol({
      email: "alex@example.com",
      role: "approver",
      session: { token: "token-approver" },
    });

    const response = await board(boardRequest("token-approver"));
    expect(response.status).toBe(200);
  });

  it("refuses a request with no session cookie", async () => {
    const response = await board(boardRequest(undefined));
    expect(response.status).toBe(401);
    expect(ErrorBody.parse(await response.json()).reason).toBe("no_session");
  });

  it("refuses a real token whose cookie is unsigned or tampered with", async () => {
    await enrol({
      email: "morgan@example.com",
      role: "monitor",
      session: { token: "token-monitor" },
    });
    const signed = sessionCookie("token-monitor");
    for (const cookie of [
      "better-auth.session_token=token-monitor",
      "better-auth.session_token=token-monitor.signature",
      signed.replace("token-monitor", "token-monitorx"),
    ]) {
      const response = await board(
        new Request("http://localhost/api/console/live-board", {
          headers: { cookie },
        }),
      );
      expect(response.status, cookie).toBe(401);
    }
  });

  it("accepts the __Secure- name Better Auth uses behind HTTPS", async () => {
    await enrol({
      email: "morgan@example.com",
      role: "monitor",
      session: { token: "token-monitor" },
    });
    const response = await board(
      new Request("http://localhost/api/console/live-board", {
        headers: {
          cookie: sessionCookie(
            "token-monitor",
            "__Secure-better-auth.session_token",
          ),
        },
      }),
    );
    expect(response.status).toBe(200);
  });

  it("refuses an unknown session token", async () => {
    const response = await board(boardRequest("no-such-token"));
    expect(response.status).toBe(401);
    expect(ErrorBody.parse(await response.json()).reason).toBe("no_session");
  });

  it("refuses an expired session", async () => {
    await enrol({
      email: "stale@example.com",
      role: "monitor",
      session: { token: "token-stale", expiresInMin: -1 },
    });

    const response = await board(boardRequest("token-stale"));
    expect(response.status).toBe(401);
    expect(ErrorBody.parse(await response.json()).reason).toBe("expired");
  });

  it("refuses a member with no Console role", async () => {
    await enrol({ email: "plain@example.com", role: "member" });
    await enrol({
      email: "session-plain@example.com",
      role: "member",
      session: { token: "token-plain" },
    });

    const response = await board(boardRequest("token-plain"));
    expect(response.status).toBe(403);
    expect(ErrorBody.parse(await response.json()).reason).toBe("forbidden");
  });

  it("refuses a user with no organization membership", async () => {
    const userId = "user-lonely";
    await harness.db.insert(authUser).values({
      id: userId,
      name: "Lonely",
      email: "lonely@example.com",
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    await insertSession(harness.db, {
      id: "session-lonely",
      token: "token-lonely",
      // Expiry is checked against the real clock, so it must be relative to it.
      expiresAt: new Date(Date.now() + 60 * 60_000),
      createdAt: now,
      updatedAt: now,
      userId,
    });

    const response = await board(boardRequest("token-lonely"));
    expect(response.status).toBe(403);
    expect(ErrorBody.parse(await response.json()).reason).toBe(
      "no_organization",
    );
  });

  it("serves only the member own Company rows", async () => {
    // A second Company with its own underway Journey, which the member must
    // never see.
    const [otherCompany] = await harness.db
      .insert(company)
      .values({
        name: "Other Co",
        timeZone: "America/Edmonton",
        smsNumber: "+14035550900",
      })
      .returning();
    const [otherTraveller] = await harness.db
      .insert(person)
      .values({
        companyId: otherCompany?.id ?? "",
        name: "Other Traveller",
        phone: "+14035550901",
        role: "traveller",
        consent: "granted",
      })
      .returning();
    await harness.db.insert(journey).values({
      companyId: otherCompany?.id ?? "",
      travellerId: otherTraveller?.id ?? "",
      monitorId: otherTraveller?.id ?? "",
      state: "underway",
      startPoint: "Elsewhere",
      destination: "Nowhere",
      plannedDeparture: now,
      expectedArrival: new Date(now.getTime() + 60 * 60_000),
      handsFree: true,
      startedAt: now,
      lastInboundAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await seedUnderway();

    await enrol({
      email: "morgan@example.com",
      role: "monitor",
      session: { token: "token-fixture" },
    });

    const response = await board(boardRequest("token-fixture"));
    const body = BoardResponse.parse(await response.json());
    expect(body.rows.map((row) => row.travellerName)).toEqual([
      "Taylor Traveller",
    ]);
  });
});

describe("a session lookup that fails", () => {
  // protects: the session token bound to the failed query is not in the error,
  //   which Next.js prints itself when nothing catches it
  // fails_when: the thrown error or anything on it holds the token, or the
  //   database's own reason is lost
  // no_claim: the failure is made up here; no database goes down
  it("throws the driver's reason without the token", async () => {
    const driver = new Error("connection refused");
    const failing = {
      execute: () => {
        throw new DrizzleQueryError("select 1", ["live-token"], driver);
      },
    } as unknown as Harness["db"];

    const thrown = await resolveBoardAccess(failing, "live-token", now).catch(
      (error: unknown) => error,
    );
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).cause).toBe(driver);
    expect(inspect(thrown)).not.toContain("live-token");
  });
});

describe("the Live Board refresh (POST)", () => {
  function refreshRequest(sessionToken?: string): Request {
    return new Request("http://localhost/api/console/live-board", {
      method: "POST",
      headers: {
        origin: "http://localhost",
        ...(sessionToken ? { cookie: sessionCookie(sessionToken) } : {}),
      },
    });
  }

  it("refuses a request with no session", async () => {
    const response = await boardRefresh(refreshRequest(undefined));
    expect(response.status).toBe(401);
  });

  it("refuses a member with no Console role", async () => {
    await enrol({
      email: "plain@example.com",
      role: "member",
      session: { token: "token-plain" },
    });

    const response = await boardRefresh(refreshRequest("token-plain"));
    expect(response.status).toBe(403);
  });

  it("serves a Monitor the board and says the Watchdog answered when it just checked", async () => {
    await enrol({
      email: "morgan@example.com",
      role: "monitor",
      session: { token: "token-monitor" },
    });
    // The route runs on the real clock, so the beat must be a real "just now".
    await recordBeat(harness.db, WATCHDOG_PROCESS, new Date());
    await seedUnderway();

    const response = await boardRefresh(refreshRequest("token-monitor"));
    expect(response.status).toBe(200);
    const body = BoardResponse.extend({ watchdogAnswered: z.boolean() }).parse(
      await response.json(),
    );
    expect(body.watchdogAnswered).toBe(true);
    expect(body.rows).toHaveLength(1);
  });

  // protects: a signed-in Monitor's cookie cannot be used by a page on a sibling
  //           origin to trigger the refresh, which asks the Watchdog to check
  // fails_when: a valid session on a POST from another origin, or from none, is served
  // no_claim: does not model the browser sending the cookie; it supplies the cookie itself
  it.each([
    ["a sibling origin", { origin: "http://localhost:8000" }],
    ["a null origin", { origin: "null" }],
    ["no origin at all", {}],
  ])(
    "refuses a signed-in Monitor's POST from %s, before reading the session",
    async (_name, extra) => {
      await enrol({
        email: "morgan@example.com",
        role: "monitor",
        session: { token: "token-monitor" },
      });
      await seedUnderway();

      const response = await boardRefresh(
        new Request("http://localhost/api/console/live-board", {
          method: "POST",
          headers: {
            cookie: sessionCookie("token-monitor"),
            ...extra,
          },
        }),
      );

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ reason: "cross_origin" });
    },
  );
});

/**
 * card:
 *   protects: Ask AI's Console role gate and bounded question text
 *   fails_when: an owner can read AI availability, a non-Console session can
 *     invoke Ask AI, or oversized/empty questions reach the provider
 *   no_claim: does not call an external AI provider or prove streamed answers
 */

describe("Ask AI route boundary", () => {
  it("allows a Monitor to read availability without exposing credentials", async () => {
    await enrol({
      email: "ask-monitor@example.com",
      role: "monitor",
      session: { token: "ask-monitor-token" },
    });
    const response = await askAi(askAiRequest("ask-monitor-token"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      companyId: fixture.company.id,
      enabled: false,
      maxMessages: ASK_AI_MAX_MESSAGES,
      maxMessageChars: ASK_AI_MAX_MESSAGE_CHARS,
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses an owner role", async () => {
    await enrol({
      email: "ask-owner@example.com",
      role: "owner",
      session: { token: "ask-owner-token" },
    });
    const response = await askAi(askAiRequest("ask-owner-token"));
    expect(response.status).toBe(403);
  });

  it("rejects conversation history from another Company", async () => {
    await enrol({
      email: "ask-mismatched-company@example.com",
      role: "monitor",
      session: { token: "ask-mismatched-company-token" },
    });
    const response = await askAiPost(
      askAiRequest("ask-mismatched-company-token", "POST", {
        companyId: "another-company",
        messages: [{ role: "user", parts: [{ type: "text", text: "Sensitive conversation" }] }],
      }),
    );
    expect(response.status).toBe(409);
  });

  it("rejects an oversized question before contacting a provider", async () => {
    await enrol({
      email: "ask-oversized@example.com",
      role: "monitor",
      session: { token: "ask-oversized-token" },
    });
    const response = await askAiPost(
      askAiRequest("ask-oversized-token", "POST", {
        messages: [{ role: "user", parts: [{ type: "text", text: "x".repeat(4_001) }] }],
      }),
    );
    expect(response.status).toBe(413);
  });

  it("sums text parts within each user message", async () => {
    await enrol({
      email: "ask-split-too-long@example.com",
      role: "monitor",
      session: { token: "ask-split-too-long-token" },
    });
    const response = await askAiPost(
      askAiRequest("ask-split-too-long-token", "POST", {
        messages: [{
          role: "user",
          parts: [
            { type: "text", text: "x".repeat(2_100) },
            { type: "text", text: "y".repeat(2_000) },
          ],
        }],
      }),
    );
    expect(response.status).toBe(413);
  });

  it("does not sum separate questions against the per-question limit", async () => {
    await enrol({
      email: "ask-two-questions@example.com",
      role: "monitor",
      session: { token: "ask-two-questions-token" },
    });
    const response = await askAiPost(
      askAiRequest("ask-two-questions-token", "POST", {
        messages: [
          { role: "user", parts: [{ type: "text", text: "x".repeat(3_000) }] },
          { role: "user", parts: [{ type: "text", text: "y".repeat(3_000) }] },
        ],
      }),
    );
    expect(response.status).toBe(403);
  });

  it("rejects a chat without question text", async () => {
    await enrol({
      email: "ask-empty@example.com",
      role: "monitor",
      session: { token: "ask-empty-token" },
    });
    const response = await askAiPost(
      askAiRequest("ask-empty-token", "POST", {
        messages: [{ role: "user", parts: [] }],
      }),
    );
    expect(response.status).toBe(400);
  });
});

describe("organization-management API exposure", () => {
  it("does not expose Better Auth organization creation to self-registered users", async () => {
    const response = await authPost(
      new Request("http://localhost/api/auth/organization/create", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Unapproved", slug: "unapproved" }),
      }),
    );
    expect(response.status).toBe(404);
  });
});
