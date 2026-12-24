import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  BUG_REPORT_BODY_MAX_BYTES,
  CLIENT_ERROR_BODY_MAX_BYTES,
  CONSOLE_JSON_MAX_BYTES,
  resetConfigCache,
  SMALL_FORM_MAX_BYTES,
} from "@/server/config";
import { readJson } from "@/server/console/api";

import { POST as authPost } from "../../app/api/auth/[...all]/route";
import { POST as bugReport } from "../../app/api/bug-reports/route";
import { POST as clientError } from "../../app/api/client-errors/route";
import { POST as simulate } from "../../app/api/dev/simulate/route";
import { POST as enrol } from "../../app/api/enrol/[token]/route";
import { DEV_TOOLS_SESSION_COOKIE, devToolsSessionFor } from "@/dev/guard";
import { createHarness, testDbUrl, type Harness } from "./support/harness";

/**
 * card:
 *   protects: no route holds more of a request body than its limit. A body that
 *     declares its size is refused unread, and one that does not is cut off
 *     while it streams
 *   fails_when: a route reads an endless body to its end, answers an oversize
 *     body with anything but 413, or refuses a body at the limit for its size
 *   no_claim: does not measure memory, and does not cover the Twilio webhooks,
 *     which twilio-webhook.test.ts does
 */

let harness: Harness;
vi.mock("@/server/web-deps", () => ({ webDeps: async () => harness.deps }));

const saved = { ...process.env };
const DEV_TOKEN = "ab".repeat(32);

beforeEach(() => {
  process.env.DATABASE_URL = testDbUrl();
  process.env.DEV_TOOLS_ENABLED = "true";
  process.env.DEV_TOOLS_TOKEN = DEV_TOKEN;
  delete process.env.BUG_REPORT_PROXY_SECRET;
  delete process.env.BETTER_AUTH_SECRET;
  resetConfigCache();
  harness = createHarness(new Date("2026-07-15T16:00:00.000Z"));
});

afterAll(() => {
  for (const key of ["DATABASE_URL", "DEV_TOOLS_ENABLED", "DEV_TOOLS_TOKEN"]) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  if (saved.BUG_REPORT_PROXY_SECRET !== undefined)
    process.env.BUG_REPORT_PROXY_SECRET = saved.BUG_REPORT_PROXY_SECRET;
  if (saved.BETTER_AUTH_SECRET !== undefined)
    process.env.BETTER_AUTH_SECRET = saved.BETTER_AUTH_SECRET;
  resetConfigCache();
});

const consoleRoute = async (request: Request): Promise<Response> => {
  const body = await readJson(request, z.unknown());
  return body instanceof Response ? body : new Response(null, { status: 204 });
};

const ROUTES: ReadonlyArray<
  [string, (request: Request) => Promise<Response>, number]
> = [
  ["a Console route", consoleRoute, CONSOLE_JSON_MAX_BYTES],
  [
    "the Enrolment form",
    (request) => enrol(request, { params: Promise.resolve({ token: "none" }) }),
    SMALL_FORM_MAX_BYTES,
  ],
  ["the bug report", bugReport, BUG_REPORT_BODY_MAX_BYTES],
  ["the crash report", clientError, CLIENT_ERROR_BODY_MAX_BYTES],
  ["sign-in", authPost, SMALL_FORM_MAX_BYTES],
  ["the dev simulator", simulate, SMALL_FORM_MAX_BYTES],
];

const URL_OF_ROUTE = "http://localhost/api/auth/sign-in/magic-link";

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "application/json",
    origin: "http://localhost",
    cookie: `${DEV_TOOLS_SESSION_COOKIE}=${devToolsSessionFor(DEV_TOKEN) ?? ""}`,
    ...extra,
  };
}

/** A body with no declared size that gives up only when the reader does. */
function endless(maxBytes: number) {
  const chunk = new TextEncoder().encode(" ".repeat(64 * 1024));
  const state = { sent: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.sent += chunk.byteLength;
      // A stop well past the limit, so a route without one fails, not hangs.
      if (state.sent > maxBytes + 4 * 1024 * 1024) controller.close();
      else controller.enqueue(chunk);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { body, state };
}

describe.each(ROUTES)("%s", (_name, post, maxBytes) => {
  it("stops reading a body that never declared its size", async () => {
    const { body, state } = endless(maxBytes);
    const response = await post(
      new Request(URL_OF_ROUTE, {
        method: "POST",
        headers: headers(),
        body,
        duplex: "half",
      } as RequestInit),
    );

    expect(response.status).toBe(413);
    expect(state.cancelled).toBe(true);
    expect(state.sent).toBeLessThanOrEqual(maxBytes + 3 * 64 * 1024);
  });

  it("refuses a declared size over the limit", async () => {
    const response = await post(
      new Request(URL_OF_ROUTE, {
        method: "POST",
        headers: headers({ "content-length": String(maxBytes + 1) }),
        body: "{}",
      }),
    );
    expect(response.status).toBe(413);
  });

  it("does not refuse a body at the limit for its size", async () => {
    const response = await post(
      new Request(URL_OF_ROUTE, {
        method: "POST",
        headers: headers(),
        body: "{}".padEnd(maxBytes, " "),
      }),
    );
    expect(response.status).not.toBe(413);
    expect(response.status).toBeLessThan(500);
  });
});
