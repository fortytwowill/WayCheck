import { notifications } from "@mantine/notifications";

export interface Sent<T> {
  readonly ok: boolean;
  /** The parsed JSON answer, or `null` when the answer was not JSON. */
  readonly body: T | null;
}

/**
 * Sends one request to a Console API route and reads the answer. Every route
 * answers JSON, and a failure carries `{ error }` for the caller to show.
 * It never rejects: a request that gets no answer at all is reported as an
 * ordinary failure, so each caller shows its own "was not saved" sentence.
 */
export async function sendJson<T = { error?: string }>(
  url: string,
  method: string,
  json?: unknown,
): Promise<Sent<T>> {
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
  } catch {
    // No answer at all (offline, timed out): the caller shows its own sentence.
    return { ok: false, body: null };
  }
  return {
    ok: response.ok,
    body: (await response.json().catch(() => null)) as T | null,
  };
}

/**
 * Saves one Settings change and tells the Admin how it went: the server's own
 * reason when it refused, `saved` when it did not. True when it saved.
 */
export async function saveSetting(
  url: string,
  json: unknown,
  saved: string,
): Promise<boolean> {
  const { ok, body } = await sendJson(url, "PUT", json);
  notifications.show(
    ok
      ? { color: "green", message: saved }
      : {
          color: "red",
          message: body?.error ?? "The save failed.",
          autoClose: false,
        },
  );
  return ok;
}
