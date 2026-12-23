import { afterEach, describe, expect, it, vi } from "vitest";

import {
  failureMessage,
  isSignedOut,
  noteSession,
  sendJson,
} from "@/components/send-json";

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
      status: null,
      body: null,
    });
  });
});

/**
 * card:
 *   protects: a dead session is noticed from any request and stays noticed until
 *     a request succeeds, and a failed request is explained in plain words
 *   fails_when: a 401 goes unnoticed, an outage or server error clears the
 *     signed-out notice, or a status number or thrown text reaches the reader
 *   no_claim: does not prove a page draws the notice. The browser check does.
 */
describe("the signed-out state", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    noteSession(200);
  });

  const answer = (status: number) =>
    vi.stubGlobal("fetch", () =>
      Promise.resolve(Response.json({}, { status })),
    );

  it("is set by a 401 and cleared only by a success", async () => {
    answer(401);
    await sendJson("/x", "GET");
    expect(isSignedOut()).toBe(true);

    answer(500);
    await sendJson("/x", "GET");
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));
    await sendJson("/x", "GET");
    expect(isSignedOut()).toBe(true);

    answer(200);
    await sendJson("/x", "GET");
    expect(isSignedOut()).toBe(false);
  });
});

describe("failureMessage", () => {
  it.each([
    [
      null,
      "Waycheck could not be reached. Check your connection and try again.",
    ],
    [401, "You are signed out. Sign in again to continue."],
    [409, "Already closed."],
  ])("words status %s for a person", (status, sentence) => {
    expect(failureMessage(status, "Already closed.", "Not saved.")).toBe(
      sentence,
    );
  });

  it("falls back to the caller's sentence when the server gave none", () => {
    expect(failureMessage(500, undefined, "Not saved.")).toBe("Not saved.");
  });
});
