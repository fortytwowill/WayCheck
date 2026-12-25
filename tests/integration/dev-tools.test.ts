import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";

import {
  assertDevTools,
  DevToolsDisabledError,
  DEV_TOOLS_SESSION_COOKIE,
  devToolsSessionFor,
  requireDevToolsToken,
} from "@/dev/guard";
import {
  collectConsoleState,
  enrolledPeople,
  findSimulationTarget,
} from "@/dev/queries";
import {
  ConfigError,
  loadConfig,
  resetConfigCache,
  type Config,
} from "@/server/config";
import { insertOutbound } from "@/server/db/repo/message-log";
import { journey } from "@/server/db/schema";

import { POST } from "../../app/api/dev/simulate/route";
import { GET } from "../../app/api/dev/state/route";
import {
  createHarness,
  seedFixture,
  truncateAll,
  ownerTestDbUrl,
  testDbUrl,
  type Fixture,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: safety invariant 9, development tools never reach production. The
 *     startup guard refuses the production-plus-flag combination and a missing
 *     token, assertDevTools refuses a missing, duplicate or wrong session cookie
 *     or a cleared flag, and a dev route answers 404 rather than serving anything
 *     when any refusal applies
 *   fails_when: the app starts with NODE_ENV=production and DEV_TOOLS_ENABLED=true,
 *     enabling dev tools without DEV_TOOLS_TOKEN, a dev route answers without the
 *     session cookie derived from the token, a dev route serves data while the
 *     flag is false, or a 403 leaks the route's existence
 *   no_claim: does not prove the /dev page itself renders (that is a React server
 *     component exercised by hand), does not prove the Jobs tab reads real pg-boss
 *     rows (the pgboss schema is created by the worker, not by this test), and
 *     proves nothing about the compose profiles, which are checked by inspection
 */

const START = new Date("2026-07-15T16:00:00.000Z");

/** A loopback origin a real browser on the developer's machine would use. */
const LOCAL_ORIGIN = "http://localhost:3000";

const DEV_TOKEN = "a".repeat(64);
const OTHER_TOKEN = "b".repeat(64);

const BASE_ENV = {
  NODE_ENV: "development",
  DATABASE_URL: "postgres://waycheck_app:waycheck_app@localhost:5434/waycheck",
} as const;

function configWith(overrides: Readonly<Record<string, string>>): Config {
  return loadConfig({ ...BASE_ENV, ...overrides });
}

const devToolsOn = (): Config =>
  configWith({ DEV_TOOLS_ENABLED: "true", DEV_TOOLS_TOKEN: DEV_TOKEN });

function sessionCookie(config: Config, token: string = DEV_TOKEN): string {
  const value = devToolsSessionFor(token, config);
  if (value === undefined) {
    throw new Error("test fixture could not derive a session cookie");
  }
  return `${DEV_TOOLS_SESSION_COOKIE}=${value}`;
}

let harness: Harness;
let fixture: Fixture;

beforeAll(() => {
  harness = createHarness(START);
});

beforeEach(async () => {
  await truncateAll(harness.db);
  harness = createHarness(START);
  fixture = await seedFixture(harness.db);
});

describe("startup guard", () => {
  it("refuses to start with NODE_ENV=production and DEV_TOOLS_ENABLED=true", () => {
    expect(() =>
      configWith({ NODE_ENV: "production", DEV_TOOLS_ENABLED: "true" }),
    ).toThrow(ConfigError);
  });

  it("refuses to start with dev tools enabled and no token", () => {
    expect(() => configWith({ DEV_TOOLS_ENABLED: "true" })).toThrow(
      /DEV_TOOLS_ENABLED=true requires DEV_TOOLS_TOKEN/,
    );
  });

  it("starts in production when the flag is false", () => {
    expect(
      configWith({
        NODE_ENV: "production",
        DEV_TOOLS_ENABLED: "false",
        BUG_REPORT_PROXY_SECRET: "x".repeat(32),
        WAYCHECK_CREDENTIALS_KEY: "k".repeat(32),
      }).devToolsEnabled,
    ).toBe(false);
  });
});

describe("assertDevTools", () => {
  it("passes with the session cookie derived from the token", () => {
    const config = devToolsOn();
    expect(() => assertDevTools(sessionCookie(config), config)).not.toThrow();
    expect(() =>
      assertDevTools(`other=1; ${sessionCookie(config)}`, config),
    ).not.toThrow();
  });

  it("fails for a missing or wrong cookie even with the flag on", () => {
    const config = devToolsOn();
    expect(() => assertDevTools(null, config)).toThrow(DevToolsDisabledError);
    expect(() => assertDevTools("", config)).toThrow(DevToolsDisabledError);
    expect(() => assertDevTools("other=1", config)).toThrow(
      DevToolsDisabledError,
    );
    expect(() =>
      assertDevTools(`${DEV_TOOLS_SESSION_COOKIE}=deadbeef`, config),
    ).toThrow(DevToolsDisabledError);
    expect(() =>
      assertDevTools(`${DEV_TOOLS_SESSION_COOKIE}=${"f".repeat(64)}`, config),
    ).toThrow(DevToolsDisabledError);
  });

  it("fails for a duplicate session cookie", () => {
    const config = devToolsOn();
    const cookie = sessionCookie(config);
    expect(() => assertDevTools(`${cookie}; ${cookie}`, config)).toThrow(
      DevToolsDisabledError,
    );
  });

  it("fails when the flag is off, whatever the cookie", () => {
    const off = configWith({ DEV_TOOLS_ENABLED: "false" });
    expect(() => assertDevTools(sessionCookie(devToolsOn()), off)).toThrow(
      DevToolsDisabledError,
    );
    expect(() =>
      assertDevTools(sessionCookie(devToolsOn()), configWith({})),
    ).toThrow(DevToolsDisabledError);
  });

  it("fails in production, which no config can reach with the flag on", () => {
    // The startup guard already refuses this combination, so the only way here
    // is a Config built by hand. The check stays as the second line of defence.
    const smuggled: Config = { ...devToolsOn(), nodeEnv: "production" };
    expect(() => assertDevTools(sessionCookie(devToolsOn()), smuggled)).toThrow(
      DevToolsDisabledError,
    );
  });

  it("derives a session only for the exact configured token", () => {
    const config = devToolsOn();
    const value = devToolsSessionFor(DEV_TOKEN, config);
    expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(devToolsSessionFor(`${DEV_TOKEN}0`, config)).toBeUndefined();
    expect(devToolsSessionFor(OTHER_TOKEN, config)).toBeUndefined();
    expect(devToolsSessionFor(null, config)).toBeUndefined();
    expect(
      devToolsSessionFor(DEV_TOKEN, { ...config, nodeEnv: "production" }),
    ).toBeUndefined();
    expect(
      devToolsSessionFor(DEV_TOKEN, configWith({ DEV_TOOLS_ENABLED: "false" })),
    ).toBeUndefined();
  });

  it("requireDevToolsToken returns the token or refuses disabled, production and missing", () => {
    expect(requireDevToolsToken(devToolsOn())).toBe(DEV_TOKEN);
    expect(() =>
      requireDevToolsToken(configWith({ DEV_TOOLS_ENABLED: "false" })),
    ).toThrow(DevToolsDisabledError);
    expect(() =>
      requireDevToolsToken({ ...devToolsOn(), nodeEnv: "production" }),
    ).toThrow(DevToolsDisabledError);
    expect(() =>
      requireDevToolsToken({ ...devToolsOn(), devToolsToken: undefined }),
    ).toThrow(DevToolsDisabledError);
  });
});

describe("dev routes", () => {
  const saved = {
    url: process.env.DATABASE_URL,
    ownerUrl: process.env.MIGRATION_DATABASE_URL,
    flag: process.env.DEV_TOOLS_ENABLED,
    token: process.env.DEV_TOOLS_TOKEN,
  };

  function setEnv(flag: string, token: string | undefined = undefined): void {
    // The route reads the process config, so the environment is set and the
    // cache cleared, the same way a restart would change it.
    process.env.DATABASE_URL = testDbUrl();
    process.env.MIGRATION_DATABASE_URL = ownerTestDbUrl();
    process.env.DEV_TOOLS_ENABLED = flag;
    if (token === undefined) {
      delete process.env.DEV_TOOLS_TOKEN;
    } else {
      process.env.DEV_TOOLS_TOKEN = token;
    }
    resetConfigCache();
  }

  function unlocked(): string {
    // Only synthetic env vars and the config cache are touched.
    setEnv("true", DEV_TOKEN);
    return sessionCookie(devToolsOn());
  }

  afterAll(() => {
    process.env.DATABASE_URL = saved.url;
    process.env.MIGRATION_DATABASE_URL = saved.ownerUrl;
    process.env.DEV_TOOLS_ENABLED = saved.flag;
    if (saved.token === undefined) {
      delete process.env.DEV_TOOLS_TOKEN;
    } else {
      process.env.DEV_TOOLS_TOKEN = saved.token;
    }
    resetConfigCache();
  });

  it("returns 404 when the flag is off", async () => {
    setEnv("false");
    const response = await GET(new Request(`${LOCAL_ORIGIN}/api/dev/state`));
    expect(response.status).toBe(404);
  });

  it("returns 404 for a loopback request with no cookie", async () => {
    setEnv("true", DEV_TOKEN);
    const response = await GET(new Request(`${LOCAL_ORIGIN}/api/dev/state`));
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("returns 404 for a wrong cookie", async () => {
    setEnv("true", DEV_TOKEN);
    const response = await GET(
      new Request(`${LOCAL_ORIGIN}/api/dev/state`, {
        headers: { cookie: `${DEV_TOOLS_SESSION_COOKIE}=${"0".repeat(64)}` },
      }),
    );
    expect(response.status).toBe(404);
  });

  it("serves the console state with the unlocked session cookie", async () => {
    const cookie = unlocked();
    await insertOutbound(
      harness.db,
      {
        companyId: fixture.company.id,
        personId: fixture.traveller.id,
        purpose: "checkin_prompt",
        body: "Waycheck check-in 1 of 2: reply OK if you are safe.",
        dedupeKey: "checkin_prompt:dev-console",
      },
      harness.clock.now(),
    );

    const response = await GET(
      new Request(`${LOCAL_ORIGIN}/api/dev/state`, {
        headers: { cookie },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const body = (await response.json()) as Awaited<
      ReturnType<typeof collectConsoleState>
    >;
    expect(body.messages.map((row) => row.purpose)).toContain("checkin_prompt");
  });

  function simulatePost(
    origin: string,
    form: Readonly<Record<string, string>>,
    options: { readonly requestOrigin?: string; readonly cookie?: string } = {},
  ): Request {
    const body = new FormData();
    for (const [key, value] of Object.entries(form)) {
      body.set(key, value);
    }
    const headers: Record<string, string> = {};
    if (options.cookie) headers.cookie = options.cookie;
    if (options.requestOrigin) headers.origin = options.requestOrigin;
    return new Request(`${origin}/api/dev/simulate`, {
      method: "POST",
      body,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    });
  }

  // protects: a page served by another local dev server cannot drive the simulator
  // fails_when: an authenticated Origin on a different local port is accepted or writes state
  // no_claim: does not cover the browser's own form encoding
  it("refuses a simulated text from another local port without writing", async () => {
    const cookie = unlocked();
    const before = await harness.db.select().from(journey);
    expect(before).toHaveLength(0);
    const response = await POST(
      simulatePost(
        LOCAL_ORIGIN,
        { personId: fixture.traveller.id, body: "JOURNEY" },
        { requestOrigin: "http://localhost:8080", cookie },
      ),
    );
    expect(response.status).toBe(403);
    expect(await harness.db.select().from(journey)).toHaveLength(0);
  });

  // protects: the dev console's own form still works
  // fails_when: the same-origin request is refused
  // no_claim: does not cover the rendered page
  it("accepts a simulated text from the console’s own origin", async () => {
    const cookie = unlocked();
    const response = await POST(
      simulatePost(
        LOCAL_ORIGIN,
        { personId: fixture.traveller.id, body: "JOURNEY" },
        { requestOrigin: LOCAL_ORIGIN, cookie },
      ),
    );
    expect(response.status).toBe(303);
  });

  // protects: authentication alone does not admit a request with no Origin
  // fails_when: an authenticated same-site POST with no origin header is accepted
  // no_claim: does not cover browsers that omit Origin on form posts
  it("refuses a simulated text with no origin after authentication", async () => {
    const cookie = unlocked();
    const response = await POST(
      simulatePost(
        LOCAL_ORIGIN,
        { personId: fixture.traveller.id, body: "JOURNEY" },
        { cookie },
      ),
    );
    expect(response.status).toBe(403);
  });

  it("refuses a simulated text when the flag is off", async () => {
    setEnv("false");
    const response = await POST(
      simulatePost(LOCAL_ORIGIN, {
        personId: fixture.traveller.id,
        body: "JOURNEY",
      }),
    );
    expect(response.status).toBe(404);
  });

  it("refuses a simulated text with no cookie even from loopback", async () => {
    setEnv("true", DEV_TOKEN);
    const response = await POST(
      simulatePost(
        LOCAL_ORIGIN,
        { personId: fixture.traveller.id, body: "JOURNEY" },
        {
          requestOrigin: LOCAL_ORIGIN,
        },
      ),
    );
    expect(response.status).toBe(404);
  });

  it("rejects an empty or malformed simulated text before touching the queue", async () => {
    const cookie = unlocked();
    const empty = await POST(
      simulatePost(
        LOCAL_ORIGIN,
        { personId: fixture.traveller.id, body: "   " },
        { requestOrigin: LOCAL_ORIGIN, cookie },
      ),
    );
    expect(empty.status).toBe(400);

    const nonsense = await POST(
      simulatePost(
        LOCAL_ORIGIN,
        { personId: "not-a-uuid", body: "JOURNEY" },
        { requestOrigin: LOCAL_ORIGIN, cookie },
      ),
    );
    expect(nonsense.status).toBe(400);
  });
});

describe("console queries", () => {
  it("lists the newest messages first, with the person they concern", async () => {
    for (const seq of [1, 2]) {
      await insertOutbound(
        harness.db,
        {
          companyId: fixture.company.id,
          personId: fixture.traveller.id,
          purpose: "checkin_prompt",
          body: `Check-in ${seq}`,
          dedupeKey: `checkin_prompt:dev:${seq}`,
        },
        new Date(START.getTime() + seq * 60_000),
      );
    }

    const state = await collectConsoleState(harness.db);
    expect(state.messages.map((row) => row.body)).toEqual([
      "Check-in 2",
      "Check-in 1",
    ]);
    expect(state.messages[0]?.person).toBe("Taylor Traveller");
    expect(state.messages[0]?.status).toBe("pending");
  });

  it("lists a Journey with its Check-ins", async () => {
    const [row] = await harness.db
      .insert(journey)
      .values({
        companyId: fixture.company.id,
        travellerId: fixture.traveller.id,
        monitorId: fixture.monitor.id,
        state: "declaring",
        declarationStep: "start_point",
      })
      .returning();
    expect(row).toBeDefined();

    const state = await collectConsoleState(harness.db);
    expect(state.journeys).toHaveLength(1);
    expect(state.journeys[0]?.state).toBe("declaring");
    expect(state.journeys[0]?.checkIns).toEqual([]);
  });

  it("reports why the Jobs tab is empty rather than hiding it", async () => {
    // Invariant 1: no silent failure. The pgboss schema is created the first
    // time the worker starts, so which branch runs depends on whether a worker
    // has ever touched this database. Both must carry information.
    const { jobs } = await collectConsoleState(harness.db);
    if ("unavailable" in jobs) {
      expect(jobs.unavailable).toContain("pgboss");
    } else {
      expect(jobs.rows.every((job) => job.queue.length > 0)).toBe(true);
    }
  });

  it("finds the two numbers a simulated text needs", async () => {
    const target = await findSimulationTarget(harness.db, fixture.traveller.id);
    expect(target).toEqual({
      to: fixture.company.smsNumber,
      from: fixture.traveller.phone,
    });
  });

  it("refuses to invent a sender for a person who is not enrolled", async () => {
    expect(
      await findSimulationTarget(
        harness.db,
        "00000000-0000-4000-8000-000000000000",
      ),
    ).toBeUndefined();
  });

  it("offers every enrolled person to the Simulate form", async () => {
    const people = await enrolledPeople(harness.db);
    expect(people.map((p) => p.role).sort()).toEqual(["monitor", "traveller"]);
    // The form shows a masked number: the console is a dev tool, not a directory.
    expect(people.map((p) => p.phone)).toEqual(
      expect.arrayContaining(["***0101", "***0102"]),
    );
  });
});
