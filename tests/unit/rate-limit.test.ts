import { describe, expect, it } from "vitest";

import { callerKey, clientAddress, trustedClientIp } from "@/server/client-ip";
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

  // protects: invented keys do not clear the count of a key that used up its window
  // fails_when: filling the memory lets the blocked key through again
  // no_claim: a flood that uses up every remembered key still drops the oldest
  it("drops a key with requests left before one that used up its window", () => {
    const limiter = createRateLimiter({ max: 2, windowMs: 60_000, maxKeys: 3 });
    limiter.take("blocked", at(0));
    limiter.take("blocked", at(0));
    for (let i = 0; i < 20; i += 1) {
      expect(limiter.take(`invented-${String(i)}`, at(1))).toBe(true);
    }
    expect(limiter.take("blocked", at(2))).toBe(false);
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

// protects: a per-caller limit sees one IPv6 network as one caller however its addresses are written, and leaves IPv4 callers apart
// fails_when: two spellings of one /64 count apart, two networks or two IPv4 addresses count together
// no_claim: a caller with several networks still has several keys
describe("callerKey", () => {
  it.each([
    ["2001:db8:0:1::5", "2001:db8:0:1::/64"],
    ["2001:0DB8:0000:0001:ffff:1:2:3", "2001:db8:0:1::/64"],
    ["2001:db8:0:2::5", "2001:db8:0:2::/64"],
    ["::1", "0:0:0:0::/64"],
    ["fe80::1%eth0", "fe80:0:0:0::/64"],
    ["::ffff:198.51.100.7", "198.51.100.7"],
    ["198.51.100.7", "198.51.100.7"],
    ["unknown", "unknown"],
  ])("%s counts as %s", (ip, key) => {
    expect(callerKey(ip)).toBe(key);
  });
});
