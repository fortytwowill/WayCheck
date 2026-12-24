import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

  describe("behind the trusted proxy", () => {
    const SECRET = "integration-test-proxy-secret-32-characters";
    const savedSecret = process.env.BUG_REPORT_PROXY_SECRET;

    beforeEach(() => {
      process.env.BUG_REPORT_PROXY_SECRET = SECRET;
      resetConfigCache();
    });
    afterEach(() => {
      if (savedSecret === undefined) delete process.env.BUG_REPORT_PROXY_SECRET;
      else process.env.BUG_REPORT_PROXY_SECRET = savedSecret;
      resetConfigCache();
    });

    const from = (ip: string, secret = SECRET): Request => {
      const request = report("loop");
      request.headers.set("x-real-ip", ip);
      request.headers.set("x-waycheck-proxy-secret", secret);
      return request;
    };
    const statuses = async (requests: readonly Request[]) => {
      const seen: number[] = [];
      for (const request of requests) seen.push((await post(request)).status);
      return seen;
    };

    it("keeps one address's crash loop from dropping another's report", async () => {
      const loop = await statuses(
        Array.from({ length: 11 }, () => from("198.51.100.7")),
      );
      expect(loop.at(-1)).toBe(429);
      expect(await statuses([from("203.0.113.9")])).toEqual([204]);
    });

    it("gives requests that name their own address one shared window", async () => {
      const spoofed = await statuses(
        Array.from({ length: 11 }, (_, i) =>
          from(`203.0.113.${String(i)}`, "guess"),
        ),
      );
      expect(spoofed.at(-1)).toBe(429);
    });

    it("stops at sixty a minute from all addresses together", async () => {
      const many = await statuses(
        Array.from({ length: 61 }, (_, i) => from(`203.0.113.${String(i)}`)),
      );
      expect(many.filter((status) => status === 204)).toHaveLength(60);
      expect(many.at(-1)).toBe(429);
      expect(lines.filter((line) => line.level === "warn")).toHaveLength(1);
    });
  });
});
