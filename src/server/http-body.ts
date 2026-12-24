/** Thrown when a body delivers more bytes than its caller allows. */
export class BodyTooLargeError extends Error {
  override readonly name = "BodyTooLargeError";
}

/**
 * Reads a body as UTF-8 text, refusing once delivered bytes exceed maxBytes.
 * Bytes are counted before decoding each chunk; decode failures propagate to
 * the caller. An absent body reads as the empty string.
 */
export async function readBoundedText(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<string> {
  if (body === null) {
    return "";
  }
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // A failed cancel must not hide the size refusal.
        }
        throw new BodyTooLargeError("The body exceeded the size limit.");
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

/**
 * A request's whole body as text, refused with `BodyTooLargeError` before it is
 * read when its own `Content-Length` is over the limit, and while it is read
 * when it declares none or a false one. Every route that takes a body reads it
 * through here or `readBoundedJson`, never through `request.json()`.
 */
export async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<string> {
  const declared = request.headers.get("content-length");
  if (
    declared !== null &&
    /^\d+$/.test(declared) &&
    Number(declared) > maxBytes
  ) {
    try {
      await request.body?.cancel();
    } catch {
      // A failed cancel must not hide the size refusal.
    }
    throw new BodyTooLargeError("The body exceeded the size limit.");
  }
  return readBoundedText(request.body, maxBytes);
}

/** A request's bounded body as JSON. Throws `SyntaxError` when it is not JSON. */
export async function readBoundedJson(
  request: Request,
  maxBytes: number,
): Promise<unknown> {
  return JSON.parse(await readBoundedBody(request, maxBytes)) as unknown;
}
