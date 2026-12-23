import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { resetConfigCache } from "@/server/config";
import { createLogger, type Logger } from "@/server/log";
import { testDbUrl } from "./support/harness";

/**
 * card:
 *   protects: the browser crash endpoint. A crash leaves one error line with
 *     phone numbers masked, another origin cannot write to the log, an
 *     oversized message is refused, and a crash loop is capped with a record
 *     that reports were dropped
 *   fails_when: a full phone number reaches the log, a cross-origin post is
 *     accepted, or more than ten error lines are written in one minute
 *   no_claim: no browser runs here and nothing is sent to Sentry, so this does
 *     not prove the crash page calls the endpoint. The browser check does.
 */

const savedDatabaseUrl = process.env.DATABASE_URL;
const globalForWeb = globalThis as typeof globalThis & {
  __waycheckWebLog?: Logger;
};

interface Line {
  readonly level: string;
  readonly msg: string;
  readonly clientMessage?: string;
}

let lines: Line[] = [];
let post: (request: Request) => Promise<Response>;

beforeEach(async () => {
  process.env.DATABASE_URL = testDbUrl();
  resetConfigCache();
  lines = [];
  globalForWeb.__waycheckWebLog = createLogger(
    {
      level: "debug",
      now: () => new Date("2026-07-15T16:00:00.000Z"),
      sink: (line) => lines.push(JSON.parse(line) as Line),
    },
    { process: "web" },
  );
  // A fresh module, so each test starts with an empty rate window.
  vi.resetModules();
  ({ POST: post } = await import("../../app/api/client-errors/route"));
});

afterAll(() => {
  delete globalForWeb.__waycheckWebLog;
  // Assigning undefined would store the string "undefined".
  if (savedDatabaseUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = savedDatabaseUrl;
  resetConfigCache();
});

function report(message: string, origin = "http://localhost"): Request {
  return new Request("http://localhost/api/client-errors", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ message, scope: "page" }),
  });
}

describe("the browser crash endpoint", () => {
  it("logs one error line with the phone number masked", async () => {
    const response = await post(report("boom +14035550101"));

    expect(response.status).toBe(204);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.level).toBe("error");
    expect(lines[0]?.msg).toBe("web: a page crashed in the browser");
    expect(lines[0]?.clientMessage).toContain("***0101");
    expect(lines[0]?.clientMessage).not.toContain("4035550101");
  });

  it("refuses another origin and logs nothing", async () => {
    const response = await post(report("boom", "https://evil.example"));

    expect(response.status).toBe(403);
    expect(lines).toHaveLength(0);
  });

  it("refuses a message over the limit and logs nothing", async () => {
    const response = await post(report("x".repeat(501)));

    expect(response.status).toBe(400);
    expect(lines).toHaveLength(0);
  });

  it("caps a crash loop at ten a minute and says so once", async () => {
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 12; attempt += 1) {
      statuses.push((await post(report("loop"))).status);
    }

    expect(statuses.slice(9)).toEqual([204, 429, 429]);
    expect(lines.filter((line) => line.level === "error")).toHaveLength(10);
    expect(lines.filter((line) => line.level === "warn")).toHaveLength(1);
  });
});
