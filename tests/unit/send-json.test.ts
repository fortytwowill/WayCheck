import { afterEach, describe, expect, it, vi } from "vitest";

import {
  downloadFile,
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

/**
 * card:
 *   protects: a refused download tells the reader why, and saves nothing; an
 *     accepted one is saved under the name the server gave
 *   fails_when: the server's `{ error }` answer is saved as if it were the file,
 *     or a refusal or a lost connection says nothing
 *   no_claim: stubs the page, so it does not prove a browser writes the file
 */
describe("downloadFile", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    noteSession(200);
  });

  const page = () => {
    const link = { href: "", download: "", click: vi.fn() };
    vi.stubGlobal("document", { createElement: () => link });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:file");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue(undefined);
    return link;
  };

  it("saves the answer under the server's file name", async () => {
    const link = page();
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response("PK", {
          headers: {
            "Content-Disposition": 'attachment; filename="report-all.xlsx"',
          },
        }),
      ),
    );

    expect(await downloadFile("/x", "It failed.")).toBeNull();
    expect(link).toMatchObject({
      href: "blob:file",
      download: "report-all.xlsx",
    });
    expect(link.click).toHaveBeenCalledTimes(1);
  });

  it("returns the server's reason and saves nothing when refused", async () => {
    const link = page();
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        Response.json({ error: "Choose a shorter period." }, { status: 413 }),
      ),
    );

    expect(await downloadFile("/x", "It failed.")).toBe(
      "Choose a shorter period.",
    );
    expect(link.click).not.toHaveBeenCalled();
  });

  it("explains a lost connection", async () => {
    const link = page();
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("offline")));

    expect(await downloadFile("/x", "It failed.")).toContain(
      "could not be reached",
    );
    expect(link.click).not.toHaveBeenCalled();
  });
});
