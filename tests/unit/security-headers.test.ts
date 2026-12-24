import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * card:
 *   protects: every answer tells the browser not to frame Waycheck, not to load
 *     code from another origin and not to guess content types
 *   fails_when: a header is dropped from next.config.ts, a route is left out, or
 *     the allowances the dev server needs reach a production build
 *   no_claim: reads the configuration only. That pages work under the policy was
 *     checked in a browser against a production build
 */

async function headersFor(nodeEnv: string): Promise<Record<string, string>> {
  vi.stubEnv("NODE_ENV", nodeEnv);
  vi.resetModules();
  const { default: config } = await import("../../next.config");
  const rules = (await config.headers?.()) ?? [];
  expect(rules.map((rule) => rule.source)).toEqual(["/:path*"]);
  return Object.fromEntries(
    rules[0]!.headers.map(({ key, value }) => [key.toLowerCase(), value]),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("security headers", () => {
  it("cover every route in production", async () => {
    const headers = await headersFor("production");
    const policy = headers["content-security-policy"] ?? "";

    expect(policy.split("; ")).toEqual(
      expect.arrayContaining([
        "default-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ]),
    );
    expect(policy).not.toContain("unsafe-eval");
    expect(policy).not.toMatch(/https?:|wss?:|\*/);
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["permissions-policy"]).toContain("geolocation=()");
    expect(headers["strict-transport-security"]).toBe("max-age=31536000");
  });

  it("let the dev server hot reload", async () => {
    const policy = (await headersFor("development"))["content-security-policy"];
    expect(policy).toContain("'unsafe-eval'");
    expect(policy).toContain("connect-src 'self' ws: wss:");
  });
});
