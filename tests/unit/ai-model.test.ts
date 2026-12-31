import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));

import { lookup } from "node:dns/promises";
import { AI_RESPONSE_MAX_BYTES } from "@/server/config";
import { assertPublicAiUrl, guardedFetch } from "@/server/ai/model";

/**
 * card:
 *   protects: Company-configured OpenAI-compatible endpoints cannot target known non-public network ranges
 *   fails_when: a private, reserved, mixed, credentialed, or non-HTTPS endpoint passes validation
 *   no_claim: does not retry a request after a possible connection or transmission
 */

describe("assertPublicAiUrl", () => {
  beforeEach(() => vi.mocked(lookup).mockReset());
  afterEach(() => vi.unstubAllGlobals());

  it("accepts HTTPS hosts that resolve only to public addresses", async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: "8.8.8.8", family: 4 }] as never);
    await expect(assertPublicAiUrl("https://api.example.test/v1")).resolves.toBeInstanceOf(URL);
  });

  it.each(["10.0.0.1", "100.64.0.1", "169.254.1.2", "192.0.2.1", "198.18.0.1", "224.0.0.1", "::1", "fc00::1", "fe80::1", "2001:db8::1", "2001:0::1", "2001::1", "200::1", "2002:c0a8:1::1", "3fff::1"])(
    "rejects non-public DNS answer %s",
    async (address) => {
      vi.mocked(lookup).mockResolvedValue([{ address, family: address.includes(":") ? 6 : 4 }] as never);
      await expect(assertPublicAiUrl("https://api.example.test/v1")).rejects.toThrow("resolve only to public addresses");
    },
  );

  it.each(["2001:200::1", "2001:3ff::1"])(
    "accepts public IPv6 DNS answer %s",
    async (address) => {
      vi.mocked(lookup).mockResolvedValue([{ address, family: 6 }] as never);
      await expect(assertPublicAiUrl("https://api.example.test/v1")).resolves.toBeInstanceOf(URL);
    },
  );

  it("aborts promptly when DNS lookup is still pending", async () => {
    const controller = new AbortController();
    const reason = new DOMException("Request cancelled", "AbortError");
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("unexpected"));
    const dns = Promise.withResolvers<{ address: string; family: number }[]>();
    vi.stubGlobal("fetch", fetchMock);
    vi.mocked(lookup).mockReturnValue(dns.promise as never);

    const pending = guardedFetch("https://api.example.test/v1", { signal: controller.signal });
    controller.abort(reason);

    await expect(pending).rejects.toBe(reason);
    expect(fetchMock).not.toHaveBeenCalled();
    dns.resolve([{ address: "8.8.8.8", family: 4 }]);
  });

  it("pins the request to the validated IP and preserves origin details", async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: "8.8.8.8", family: 4 }] as never);
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);

    await guardedFetch("https://api.example.test/v1", { headers: { authorization: "Bearer token" } });

    const [target, options] = fetchMock.mock.calls[0] ?? [];
    expect(String(target)).toBe("https://8.8.8.8/v1");
    expect(new Headers(options?.headers).get("host")).toBe("api.example.test");
    expect(new Headers(options?.headers).get("authorization")).toBe("Bearer token");
    expect(options).toMatchObject({
      redirect: "error",
      proxy: false,
      tls: { serverName: "api.example.test" },
    });
  });

  it("tries the next public address after a connection refusal", async () => {
    vi.mocked(lookup).mockResolvedValue([
      { address: "8.8.8.8", family: 4 },
      { address: "1.1.1.1", family: 4 },
    ] as never);
    const refusal = Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
    const fetchMock = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("fetch failed", { cause: refusal }))
      .mockResolvedValueOnce(new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);

    await expect(guardedFetch("https://api.example.test/v1", { method: "POST", body: '{"question":"safe"}' }))
      .resolves.toMatchObject({ status: 200 });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("https://1.1.1.1/v1");
  });

  it("does not retry after an ambiguous connection reset", async () => {
    vi.mocked(lookup).mockResolvedValue([
      { address: "8.8.8.8", family: 4 },
      { address: "1.1.1.1", family: 4 },
    ] as never);
    const reset = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
    const fetchMock = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("fetch failed", { cause: reset }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(guardedFetch("https://api.example.test/v1", { method: "POST", body: '{"question":"safe"}' }))
      .rejects.toThrow("fetch failed");

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects IPv6 addresses outside global unicast", async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: "200::1", family: 6 }] as never);
    await expect(assertPublicAiUrl("https://api.example.test")).rejects.toThrow("resolve only to public addresses");
  });

  it("enforces the cumulative provider response byte limit while streaming", async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: "8.8.8.8", family: 4 }] as never);
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(AI_RESPONSE_MAX_BYTES));
        controller.enqueue(new Uint8Array(1));
        controller.close();
      },
    })));
    vi.stubGlobal("fetch", fetchMock);

    const response = await guardedFetch("https://api.example.test/v1");
    await expect(response.text()).rejects.toThrow("AI provider response exceeds the configured limit.");
  });

  it("pins an IPv6 DNS result as a literal URL host", async () => {
    vi.mocked(lookup).mockResolvedValue([{ address: "2606:4700:4700::1111", family: 6 }] as never);
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);

    await guardedFetch("https://api.example.test/v1");

    const [target, options] = fetchMock.mock.calls[0] ?? [];
    expect(String(target)).toBe("https://[2606:4700:4700::1111]/v1");
    expect(new Headers(options?.headers).get("host")).toBe("api.example.test");
    expect(options).toMatchObject({ tls: { serverName: "api.example.test" } });
  });

  it("rejects mixed public and private DNS answers", async () => {
    vi.mocked(lookup).mockResolvedValue([
      { address: "8.8.8.8", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ] as never);
    await expect(assertPublicAiUrl("https://api.example.test")).rejects.toThrow("resolve only to public addresses");
  });

  it("rejects non-HTTPS endpoints before DNS lookup", async () => {
    await expect(assertPublicAiUrl("http://api.example.test")).rejects.toThrow("must use HTTPS");
    expect(lookup).not.toHaveBeenCalled();
  });
});
