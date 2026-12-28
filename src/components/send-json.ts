import { notifications } from "@mantine/notifications";
import { useSyncExternalStore } from "react";

export interface Sent<T> {
  readonly ok: boolean;
  /** The HTTP status, or `null` when there was no answer at all (offline, timed out). */
  readonly status: number | null;
  /** The parsed JSON answer, or `null` when the answer was not JSON. */
  readonly body: T | null;
}

// Whether the last answer about the session was "you have none". Kept here, in
// one place, so every Console page learns it from any request it makes.
let signedOut = false;
const listeners = new Set<() => void>();

/** Records what one answer says about the session; other statuses say nothing. */
export function noteSession(status: number): void {
  const next =
    status === 401 ? true : status >= 200 && status < 300 ? false : signedOut;
  if (next === signedOut) return;
  signedOut = next;
  for (const listener of listeners) listener();
}

export function isSignedOut(): boolean {
  return signedOut;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useSignedOut(): boolean {
  return useSyncExternalStore(subscribe, isSignedOut, () => false);
}

export const SIGNED_OUT_MESSAGE = "Signed out";

/** The sentence for a failed request: no answer, no session, or the server's own. */
export function failureMessage(
  status: number | null,
  error: string | undefined,
  fallback: string,
): string {
  if (status === null) {
    return "Waycheck could not be reached. Check your connection and try again.";
  }
  if (status === 401) return "You are signed out. Sign in again to continue.";
  return error ?? fallback;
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
      cache: "no-store",
      headers: { "Content-Type": "application/json" },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    });
  } catch {
    // No answer at all (offline, timed out): the caller shows its own sentence.
    return { ok: false, status: null, body: null };
  }
  noteSession(response.status);
  return {
    ok: response.ok,
    status: response.status,
    body: (await response.json().catch(() => null)) as T | null,
  };
}

/** How long a saved file's object URL stays valid, so that the browser can read it. */
const OBJECT_URL_KEEP_MS = 60_000;

/**
 * Downloads a file from a Console API route and has the browser save it under
 * the server's name. Null when it was saved, otherwise the sentence to show: a
 * plain download link would save the `{ error }` answer as the file.
 */
export async function downloadFile(
  url: string,
  fallback: string,
): Promise<string | null> {
  let file: Blob;
  let disposition: string | null;
  try {
    const response = await fetch(url, { cache: "no-store" });
    noteSession(response.status);
    if (!response.ok) {
      const body = (await response.json().catch(() => null)) as {
        error?: string;
      } | null;
      return failureMessage(response.status, body?.error, fallback);
    }
    disposition = response.headers.get("Content-Disposition");
    file = await response.blob();
  } catch {
    return failureMessage(null, undefined, fallback);
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = /filename="([^"]+)"/.exec(disposition ?? "")?.[1] ?? "";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), OBJECT_URL_KEEP_MS);
  return null;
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
  const { ok, status, body } = await sendJson(url, "PUT", json);
  notifications.show(
    ok
      ? { color: "green", message: saved }
      : {
          color: "red",
          message: failureMessage(status, body?.error, "The save failed."),
          autoClose: false,
        },
  );
  return ok;
}
