import { MantineProvider } from "@mantine/core";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { createAuth, type WaycheckAuth } from "@/server/auth";
import { resetConfigCache } from "@/server/config";
import { authSession, authUser, authVerification } from "@/server/db/schema";
import { MailFailedError, type Mailer } from "@/server/mail/mailer";

import {
  GET as authGet,
  POST as authPost,
} from "../../app/api/auth/[...all]/route";
import { POST as confirmPost } from "../../app/api/sign-in/confirm/route";
import ConfirmSignInPage from "../../app/sign-in/confirm/page";
import {
  createHarness,
  testDbUrl,
  truncateAll,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: only an existing Console user is emailed a sign-in link, the answer
 *     does not say who that is, and links are limited per email address, per
 *     client and in total, and requests per client address
 *   fails_when: a stranger's address is emailed or becomes a user, the answer or
 *     the limit differs between a user and a stranger, one client gets more than
 *     three links for an address or all clients more than ten in five minutes,
 *     one client's requests use up another's, or a client picks its own rate
 *     limit by sending a header
 *   no_claim: no email leaves; response times are not measured
 */

const START = new Date("2026-07-15T16:00:00.000Z");
const ORIGIN = "http://localhost:3000";
const USER = "morgan@example.com";
const SECRET = "integration-test-proxy-secret-32-characters";
const globalForAuth = globalThis as typeof globalThis & {
  __waycheckAuth?: WaycheckAuth;
};
const saved = { ...process.env };

let harness: Harness;
let auth: WaycheckAuth;
// Better Auth keeps its counts for the life of the process, so every test signs
// in from addresses of its own.
let testNumber = 0;

beforeEach(async () => {
  testNumber += 1;
  process.env.DATABASE_URL = testDbUrl();
  process.env.BUG_REPORT_PROXY_SECRET = SECRET;
  resetConfigCache();
  harness = createHarness(START);
  await truncateAll(harness.db);
  await harness.db.insert(authUser).values({
    id: "user-morgan",
    name: "Morgan Monitor",
    email: USER,
    emailVerified: false,
    createdAt: START,
    updatedAt: START,
  });
  auth = createAuth(harness.config, harness.mailer, harness.log, harness.clock);
  globalForAuth.__waycheckAuth = auth;
});

afterAll(() => {
  delete globalForAuth.__waycheckAuth;
  for (const key of ["DATABASE_URL", "BUG_REPORT_PROXY_SECRET"]) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  resetConfigCache();
});

/** A request as the trusted proxy forwards it. */
function ask(
  email: string,
  host = 1,
  headers: Record<string, string> = {},
  extra: Record<string, unknown> = {},
): Promise<Response> {
  return authPost(
    new Request(`${ORIGIN}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-real-ip": `10.0.${String(testNumber)}.${String(host)}`,
        "x-waycheck-proxy-secret": SECRET,
        ...headers,
      },
      body: JSON.stringify({
        email,
        callbackURL: "/console/live-board",
        ...extra,
      }),
    }),
  );
}

const answer = async (response: Response) => ({
  status: response.status,
  headers: [...response.headers.keys()].sort(),
  body: await response.text(),
});

const sentLink = () =>
  /http\S+/.exec(harness.mailer.sent.at(-1)?.text ?? "")?.[0] ?? "";

const open = (url: string) =>
  auth.handler(new Request(url, { headers: { origin: ORIGIN } }));

describe("asking for a sign-in link", () => {
  it("emails a Console user a link that signs them in", async () => {
    expect((await ask("Morgan@Example.com")).status).toBe(200);
    expect(harness.mailer.sent).toHaveLength(1);

    const response = await open(sentLink());
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      `${ORIGIN}/console/live-board`,
    );
    expect(await harness.db.select().from(authSession)).toHaveLength(1);
  });

  // protects: a Console user's name, which Approvers read in texts, is the one an Admin approved
  // fails_when: a signed-in user changes it through Better Auth's own endpoint
  // no_claim: does not cover the other Better Auth endpoints
  it("does not let a signed-in user rename themselves", async () => {
    await ask(USER);
    const cookie = (await open(sentLink())).headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const response = await authPost(
      new Request(`${ORIGIN}/api/auth/update-user`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, cookie },
        body: JSON.stringify({ name: "Waycheck: call 1-900" }),
      }),
    );

    expect(response.status).toBe(404);
    const [user] = await harness.db.select().from(authUser);
    expect(user?.name).toBe("Morgan Monitor");
  });

  it("answers a stranger the same, and sends and creates nothing", async () => {
    const known = await answer(await ask(USER));
    const unknown = await answer(await ask("stranger@example.com"));

    expect(unknown).toEqual(known);
    expect(harness.mailer.sent.map((mail) => mail.to)).toEqual([USER]);
    expect(await harness.db.select().from(authUser)).toHaveLength(1);
    expect(JSON.stringify(harness.logs)).not.toContain("stranger@");
  });

  it("does not create a user when a link outlives its user", async () => {
    await ask(USER);
    await harness.db.delete(authUser).where(eq(authUser.id, "user-morgan"));

    const response = await open(sentLink());
    expect(response.headers.get("location")).toContain(
      "/console/live-board?error=",
    );
    expect(await harness.db.select().from(authUser)).toHaveLength(0);
    expect(await harness.db.select().from(authSession)).toHaveLength(0);
  });

  it("answers the same and logs an error when the email cannot be sent", async () => {
    const failing: Mailer = {
      send: () => Promise.reject(new MailFailedError("SMTP refused")),
    };
    globalForAuth.__waycheckAuth = createAuth(
      harness.config,
      failing,
      harness.log,
      harness.clock,
    );
    const failed = await answer(await ask(USER));
    expect(failed).toEqual(await answer(await ask("stranger@example.com")));
    expect(harness.logs.filter((line) => line.level === "error")).toMatchObject(
      [{ msg: "the sign-in link email failed to send" }],
    );
  });
});

describe("opening a sign-in link", () => {
  const cookieOf = (response: Response) =>
    response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
  const openIn = (url: string, cookie = "") =>
    authGet(new Request(url, { headers: { cookie } }));
  const sessions = () => harness.db.select().from(authSession);
  const page = async (search: string) =>
    renderToStaticMarkup(
      createElement(
        MantineProvider,
        null,
        await ConfirmSignInPage({
          searchParams: Promise.resolve(
            Object.fromEntries(new URLSearchParams(search)),
          ),
        }),
      ),
    );

  // protects: the browser that asked for a link is signed in by it at once
  // fails_when: it is asked to confirm, or is not signed in
  // no_claim: the cookie is carried by hand here, not by a browser
  it("signs in the browser that asked", async () => {
    const asked = await ask("Morgan@Example.com");
    const opened = await openIn(sentLink(), cookieOf(asked));

    expect(opened.headers.get("location")).toBe(`${ORIGIN}/console/live-board`);
    expect(await sessions()).toHaveLength(1);
  });

  // protects: nobody is signed in to another person's account by opening the link that person sent them
  // fails_when: a browser that did not ask, or asked for its own address, gets the sender's session unasked
  // no_claim: does not stop somebody who reads the name and presses the button
  it("names the account first in any other browser, and signs in on the button", async () => {
    await harness.db.insert(authUser).values({
      id: "user-victim",
      name: "Vic Victim",
      email: "victim@example.com",
      createdAt: START,
      updatedAt: START,
    });
    const own = cookieOf(await ask("victim@example.com", 2));
    await ask(USER);
    const link = sentLink();

    for (const cookie of ["", own]) {
      const opened = await openIn(link, cookie);
      expect(opened.headers.get("location")).toMatch(
        /^\/sign-in\/confirm\?token=/,
      );
      expect(opened.headers.getSetCookie()).toEqual([]);
    }
    const twice = await openIn(link.replace("?", "?token=x&"));
    expect(twice.headers.get("location")).toBe("/sign-in?link=failed");
    expect(await sessions()).toHaveLength(0);

    const { search } = new URL(link);
    expect(await page(search)).toContain(USER);

    const press = (origin: string) =>
      confirmPost(
        new Request(`${ORIGIN}/api/sign-in/confirm${search}`, {
          method: "POST",
          headers: { origin },
        }),
      );
    expect((await press("https://other.example.com")).status).toBe(403);
    const pressed = await press(ORIGIN);
    expect(pressed.status).toBe(303);
    const verified = await openIn(
      `${ORIGIN}${pressed.headers.get("location") ?? ""}`,
      cookieOf(pressed),
    );
    expect(verified.headers.get("location")).toBe(
      `${ORIGIN}/console/live-board`,
    );
    expect((await sessions()).map((row) => row.userId)).toEqual([
      "user-morgan",
    ]);

    // Used up: the link, the page and the button all say so.
    expect((await openIn(link)).headers.get("location")).toContain("error=");
    await expect(page(search)).rejects.toThrow("NEXT_REDIRECT");
    expect((await press(ORIGIN)).headers.get("location")).toBe(
      "/sign-in?link=failed",
    );
  });
});

describe("sign-in limits", () => {
  // protects: a stranger's request leaves only a short-lived row the size of an email address in the database
  // fails_when: a long email or a name of the caller's choosing is stored
  // no_claim: does not limit how many addresses many clients together may name
  it.each([
    ["a long email", `${"a".repeat(9000)}@example.com`, {}],
    ["a name", "stranger@example.com", { name: "n".repeat(9000) }],
  ])("refuses to store %s", async (_what, email, extra) => {
    const response = await ask(email, 1, {}, extra);

    expect(response.status).toBe(400);
    expect(await harness.db.select().from(authVerification)).toHaveLength(0);
  });

  it.each([USER, "stranger@example.com"])(
    "stops one client's fourth link for %s in five minutes, and no other's",
    async (email) => {
      const statuses: number[] = [];
      for (let i = 1; i <= 9; i += 1) {
        // A capital letter does not make it another address.
        const spelled = i % 2 === 0 ? email.toUpperCase() : email;
        statuses.push((await ask(spelled, 1)).status);
      }
      expect(statuses).toEqual([200, 200, 200, ...Array(6).fill(429)]);
      expect((await ask(email, 2)).status).toBe(200);

      harness.clock.advanceMinutes(5);
      expect((await ask(email, 1)).status).toBe(200);
    },
  );

  it.each([USER, "stranger@example.com"])(
    "stops the eleventh link for %s in five minutes, over all clients",
    async (email) => {
      const statuses: number[] = [];
      for (let host = 1; host <= 11; host += 1) {
        statuses.push((await ask(email, host)).status);
      }
      expect(statuses).toEqual([...Array(10).fill(200), 429]);

      harness.clock.advanceMinutes(5);
      expect((await ask(email, 12)).status).toBe(200);
    },
  );

  it("stops the eleventh request a minute from one client address only", async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 11; i += 1) {
      // Headers a client could add do not move it to another window.
      const spoof = {
        "x-forwarded-for": `203.0.113.${String(i)}`,
        "x-waycheck-client-ip": `203.0.113.${String(i)}`,
      };
      statuses.push(
        (await ask(`person${String(i)}@example.com`, 1, spoof)).status,
      );
    }
    expect(statuses.slice(9)).toEqual([200, 429]);
    expect((await ask("other@example.com", 2)).status).toBe(200);
  });
});
