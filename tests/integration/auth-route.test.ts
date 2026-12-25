import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";

import { resetConfigCache } from "@/server/config";
import type { WaycheckAuth } from "@/server/auth";
import { authTestDbUrl } from "./support/harness";

import { GET, POST } from "../../app/api/auth/[...all]/route";

/**
 * card:
 *   protects: a sign-in request that fails unexpectedly is logged once, through
 *     the logger, and the browser gets a plain 500
 *   fails_when: the values bound to the failed query are printed, the failure
 *     leaves no error line, or the error text reaches the browser
 *   no_claim: the auth tables are hidden by a wrong database name here; no real
 *     outage is staged
 */

const globalForAuth = globalThis as typeof globalThis & {
  __waycheckAuth?: WaycheckAuth;
};
const saved = {
  url: process.env.AUTH_DATABASE_URL,
  secret: process.env.BETTER_AUTH_SECRET,
};

beforeEach(() => {
  delete globalForAuth.__waycheckAuth;
  delete process.env.BETTER_AUTH_SECRET;
  const url = new URL(authTestDbUrl());
  url.pathname = "/waycheck_no_such_database";
  process.env.AUTH_DATABASE_URL = url.toString();
  resetConfigCache();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  delete globalForAuth.__waycheckAuth;
  if (saved.url === undefined) delete process.env.AUTH_DATABASE_URL;
  else process.env.AUTH_DATABASE_URL = saved.url;
  if (saved.secret !== undefined) process.env.BETTER_AUTH_SECRET = saved.secret;
  resetConfigCache();
});

it("logs an unexpected failure redacted and answers 500", async () => {
  const written: string[] = [];
  const keep = (chunk: unknown) => {
    written.push(String(chunk));
    return true;
  };
  vi.spyOn(process.stdout, "write").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation((...parts) => {
    written.push(parts.map((part) => `${String(part)}`).join(" "));
  });

  const response = await GET(
    new Request(
      "http://localhost:3000/api/auth/magic-link/verify?token=live-link-token",
    ),
  );
  vi.restoreAllMocks();

  expect(response.status).toBe(500);
  expect(await response.text()).not.toContain("live-link-token");
  const log = written.join("\n");
  expect(log).toContain("auth: a request failed");
  expect(log).toContain("waycheck_no_such_database");
  expect(log).not.toContain("live-link-token");
});

it("still answers a refused request with Better Auth's own status", async () => {
  const response = await POST(
    new Request("http://localhost:3000/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3000",
      },
      body: JSON.stringify({ email: "not an address" }),
    }),
  );
  expect(response.status).toBe(400);
});
