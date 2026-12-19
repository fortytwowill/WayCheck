import { afterEach, describe, expect, it, vi } from "vitest";

import { sendJson } from "@/components/send-json";

/**
 * protects: a request that gets no answer at all (offline, timed out) is a
 *   failure the caller can show, not an exception that skips its error message
 * fails_when: `sendJson` rejects and the caller's "was not saved" sentence never
 *   runs
 * no_claim: says nothing about how the caller words that failure
 */
describe("sendJson", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports a lost connection as an ordinary failure", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.reject(new TypeError("Failed to fetch")),
    );

    await expect(sendJson("/x", "POST", {})).resolves.toEqual({
      ok: false,
      body: null,
    });
  });
});
