import { describe, expect, it } from "vitest";

import { clientAddress, trustedClientIp } from "@/server/client-ip";
import { createRateLimiter } from "@/server/rate-limit";

/**
 * card:
 *   protects: a request limit counts each key on its own, starts again after its
 *     window, and forgets old keys; an address is believed only from the proxy
 *   fails_when: one key uses up another's limit, a window never ends, the
 *     number of remembered keys grows without end, or a client names its own
 *     address
 *   no_claim: nothing here is shared between processes
 */

const at = (seconds: number) =>
  new Date(Date.UTC(2026, 6, 15, 16) + seconds * 1000);

describe("createRateLimiter", () => {
  it("allows max requests per key per window", () => {
    const limiter = createRateLimiter({ max: 2, windowMs: 60_000 });
    expect(limiter.take("a", at(0))).toBe(true);
    expect(limiter.take("a", at(1))).toBe(true);
    expect(limiter.take("a", at(59))).toBe(false);
    expect(limiter.take("b", at(59))).toBe(true);
    expect(limiter.take("a", at(60))).toBe(true);
  });

  it("remembers at most maxKeys keys, dropping the oldest", () => {
    const limiter = createRateLimiter({ max: 1, windowMs: 60_000, maxKeys: 2 });
    limiter.take("a", at(0));
    limiter.take("b", at(1));
    limiter.take("c", at(2));
    expect(limiter.take("c", at(3))).toBe(false);
    expect(limiter.take("b", at(3))).toBe(false);
    expect(limiter.take("a", at(3))).toBe(true);
  });
});

describe("clientAddress", () => {
  const SECRET = "integration-test-proxy-secret-32-characters";
  const request = (headers: Record<string, string>) =>
    new Request("http://localhost/", { headers });

  it("believes the address only with the proxy's secret", () => {
    const real = { "x-real-ip": "198.51.100.7" };
    expect(
      trustedClientIp(
        request({ ...real, "x-waycheck-proxy-secret": SECRET }),
        SECRET,
      ),
    ).toBe("198.51.100.7");
    expect(clientAddress(request(real), SECRET).kind).toBe("untrusted");
    expect(
      clientAddress(
        request({ ...real, "x-waycheck-proxy-secret": "guess" }),
        SECRET,
      ).kind,
    ).toBe("untrusted");
    expect(clientAddress(request(real), undefined).kind).toBe("unconfigured");
    expect(
      clientAddress(request({ "x-waycheck-proxy-secret": SECRET }), SECRET)
        .kind,
    ).toBe("missing");
  });
});
