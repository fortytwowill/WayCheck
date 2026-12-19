import { describe, expect, it } from "vitest";

import {
  SOURCE_PROBE_TIMEOUT_MS,
  SOURCE_RESPONSE_MAX_BYTES,
} from "@/server/config";
import { BodyTooLargeError, readBoundedText } from "@/server/http-body";
import {
  fetchText,
  SourceUnreachableError,
  type FetchLike,
} from "@/server/sources/http";

/**
 * card:
 *   protects: the shared outside-source fetch boundary: responses are capped at
 *     SOURCE_RESPONSE_MAX_BYTES before decoding, oversize bodies are cancelled,
 *     redirects are refused even when a caller passed another policy, and errors
 *     name only the host
 *   fails_when: an oversize or redirecting response is read, an oversize body is
 *     not cancelled, a caller-supplied redirect policy wins, or a failure leaks
 *     the provider URL, key or raw error
 *   no_claim: no network call is made; every Fetch implementation is injected
 */

const HOST = "provider.example";
const URL_WITH_SECRET = `https://${HOST}/v1/feed?key=secret-key`;

const MiB = 1024 * 1024;

function infiniteStream(
  chunkBytes: number,
  onCancel?: () => void,
): ReadableStream<Uint8Array> {
  const chunk = new Uint8Array(chunkBytes).fill(97);
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(chunk);
    },
    cancel() {
      onCancel?.();
    },
  });
}

describe("readBoundedText", () => {
  it("returns an empty string for an absent or empty body", async () => {
    expect(await readBoundedText(null, 10)).toBe("");
    expect(await readBoundedText(new Response("").body, 10)).toBe("");
  });

  it("reads a body at the cap and rejects one past it with the reader cancelled", async () => {
    const atCap = new Uint8Array(8).fill(97);
    expect(await readBoundedText(new Response(atCap).body, 8)).toBe("aaaaaaaa");

    let cancelled = false;
    const stream = infiniteStream(4, () => {
      cancelled = true;
    });
    await expect(readBoundedText(stream, 8)).rejects.toBeInstanceOf(
      BodyTooLargeError,
    );
    expect(cancelled).toBe(true);
  });

  it("propagates an invalid UTF-8 decode failure to the caller", async () => {
    const invalid = new Uint8Array([0xff, 0xfe]);
    await expect(
      readBoundedText(new Response(invalid).body, 10),
    ).rejects.toThrow();
  });
});

describe("fetchText", () => {
  it("returns an ordinary response at the byte cap, and keeps provider error bodies", async () => {
    const body = "a".repeat(SOURCE_RESPONSE_MAX_BYTES);
    const fetchImpl: FetchLike = async () =>
      new Response(body, { status: 200 });

    const result = await fetchText(URL_WITH_SECRET, fetchImpl);
    expect(result.status).toBe(200);
    expect(result.body.length).toBe(SOURCE_RESPONSE_MAX_BYTES);

    const refused: FetchLike = async () =>
      new Response('{"error":"bad key"}', { status: 403 });
    expect(await fetchText(URL_WITH_SECRET, refused)).toEqual({
      status: 403,
      body: '{"error":"bad key"}',
    });
  });

  it("cancels an advertised oversize response without parsing its body", async () => {
    let cancelled = false;
    let read = false;
    const response = {
      status: 200,
      headers: new Headers({
        "content-length": String(SOURCE_RESPONSE_MAX_BYTES + 1),
      }),
      body: {
        cancel: async () => {
          cancelled = true;
        },
        getReader: () => {
          read = true;
          throw new Error("the body must not be parsed");
        },
      },
    } as unknown as Response;
    const fetchImpl: FetchLike = async () => response;

    await expect(fetchText(URL_WITH_SECRET, fetchImpl)).rejects.toThrow(
      new SourceUnreachableError(
        `Response from ${HOST} exceeded the size limit.`,
      ),
    );
    expect(cancelled).toBe(true);
    expect(read).toBe(false);
  });

  it("cancels a chunked body with no Content-Length once it passes the cap", async () => {
    let cancelled = false;
    const stream = infiniteStream(MiB, () => {
      cancelled = true;
    });
    const fetchImpl: FetchLike = async () => new Response(stream);

    await expect(fetchText(URL_WITH_SECRET, fetchImpl)).rejects.toThrow(
      new SourceUnreachableError(
        `Response from ${HOST} exceeded the size limit.`,
      ),
    );
    expect(cancelled).toBe(true);
  });

  it("forces redirect: error after spreading caller init", async () => {
    let seen: RequestInit | undefined;
    const fetchImpl: FetchLike = async (_url, init) => {
      seen = init;
      return new Response("ok", { status: 200 });
    };

    expect(
      await fetchText(URL_WITH_SECRET, fetchImpl, { redirect: "follow" }),
    ).toEqual({
      status: 200,
      body: "ok",
    });
    expect(seen?.redirect).toBe("error");
    expect(seen?.signal).toBeInstanceOf(AbortSignal);
  });

  it("reports only the host on connection and timeout failures", async () => {
    const refused: FetchLike = async () => {
      throw new Error(`connect failed for ${URL_WITH_SECRET}`);
    };
    await fetchText(URL_WITH_SECRET, refused).then(
      () => {
        throw new Error("expected rejection");
      },
      (error: unknown) => {
        expect(error).toBeInstanceOf(SourceUnreachableError);
        expect((error as Error).message).toBe(`Could not reach ${HOST}.`);
        expect((error as Error).message).not.toContain("secret-key");
        expect((error as Error).message).not.toContain("provider.example/v1");
      },
    );

    const timedOut: FetchLike = async () => {
      const error = new Error("timed out");
      error.name = "TimeoutError";
      throw error;
    };
    await expect(fetchText(URL_WITH_SECRET, timedOut)).rejects.toThrow(
      new SourceUnreachableError(
        `No answer from ${HOST} within ${String(SOURCE_PROBE_TIMEOUT_MS / 1000)} s.`,
      ),
    );
  });
});
