import { SOURCE_PROBE_TIMEOUT_MS, SOURCE_RESPONSE_MAX_BYTES } from "../config";
import {
  validSunWindow,
  type LatLng,
  type SourceCheckResult,
} from "../domain/source-check";
import { BodyTooLargeError, readBoundedText } from "../http-body";

/**
 * What `check.ts` (a declared Journey), `routes.ts` (its Routes) and `probes.ts`
 * (a Settings key test) share about the outside services: one timed fetch, the
 * readers for what comes back, and the request URLs, so they cannot drift apart.
 * A failure carries only the host, never the URL: the URL holds the API key.
 */

export type FetchLike = typeof fetch;

/** Whether a service answered well, with a message safe to show. */
export interface ProbeResult {
  readonly ok: boolean;
  readonly detail: string;
}

/** Thrown when the host never answered; its message is safe to show and to store. */
export class SourceUnreachableError extends Error {}

/** A host that never answered becomes that check's failed outcome; anything else is a bug. */
export async function guarded<T>(
  run: () => Promise<T>,
  failed: (detail: string) => T,
): Promise<T> {
  try {
    return await run();
  } catch (error: unknown) {
    if (error instanceof SourceUnreachableError) return failed(error.message);
    throw error;
  }
}

export function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

export async function fetchText(
  url: string,
  fetchImpl: FetchLike,
  init: RequestInit = {},
): Promise<{ status: number; body: string }> {
  const host = new URL(url).host;
  const signal = AbortSignal.timeout(SOURCE_PROBE_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      redirect: "error",
      signal,
    });
  } catch (error: unknown) {
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new SourceUnreachableError(
      timedOut
        ? `No answer from ${host} within ${String(SOURCE_PROBE_TIMEOUT_MS / 1000)} s.`
        : `Could not reach ${host}.`,
    );
  }

  try {
    const advertised = response.headers.get("content-length");
    if (
      advertised !== null &&
      /^\d+$/.test(advertised) &&
      Number(advertised) > SOURCE_RESPONSE_MAX_BYTES
    ) {
      try {
        await response.body?.cancel();
      } catch {
        // A failed cancel must not hide the size refusal.
      }
      throw new SourceUnreachableError(
        `Response from ${host} exceeded the size limit.`,
      );
    }
    const body = await readBoundedText(
      response.body,
      SOURCE_RESPONSE_MAX_BYTES,
    );
    return { status: response.status, body };
  } catch (error: unknown) {
    if (error instanceof SourceUnreachableError) {
      throw error;
    }
    if (error instanceof BodyTooLargeError) {
      throw new SourceUnreachableError(
        `Response from ${host} exceeded the size limit.`,
      );
    }
    const timedOut = error instanceof Error && error.name === "TimeoutError";
    throw new SourceUnreachableError(
      timedOut
        ? `No answer from ${host} within ${String(SOURCE_PROBE_TIMEOUT_MS / 1000)} s.`
        : `Could not reach ${host}.`,
    );
  }
}

export function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

export type Json = Record<string, unknown>;

export function asObject(value: unknown): Json {
  return typeof value === "object" && value !== null ? (value as Json) : {};
}

export function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** The calendar date on a wall clock in `zone`, as `YYYY-MM-DD` (the `en-CA` format). */
export function localDateIso(instant: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(instant);
}

export function sunriseSunsetUrl(at: LatLng, date: string): string {
  return `https://api.sunrise-sunset.org/json?lat=${String(at.lat)}&lng=${String(at.lng)}&formatted=0&date=${date}`;
}

/**
 * Reads a sunrise-sunset.org answer for the requested Company calendar day.
 * Non-OK responses keep their status text. An OK answer whose pair is unusable
 * or has neither endpoint on that day returns an invalid-times failure without
 * timestamps; a valid short window crossing midnight is kept.
 */
export function parseSun(
  json: unknown,
  date: string,
  zone: string,
): SourceCheckResult["daylight"]["start"] {
  const body = asObject(json);
  const status = text(body.status);
  if (status === "OK") {
    const results = asObject(body.results);
    const sunrise = text(results.sunrise);
    const sunset = text(results.sunset);
    if (sunrise && sunset) {
      const check = { ok: true, detail: "", sunrise, sunset };
      const window = validSunWindow(check);
      if (
        window &&
        (localDateIso(window.sunrise, zone) === date ||
          localDateIso(window.sunset, zone) === date)
      ) {
        return check;
      }
    }
    return {
      ok: false,
      detail: "sunrise-sunset.org returned invalid daylight times.",
    };
  }
  return {
    ok: false,
    detail: `sunrise-sunset.org answered ${status ?? "nothing readable"}.`,
  };
}

export function googleWeatherUrl(key: string, at: LatLng): string {
  return `https://weather.googleapis.com/v1/currentConditions:lookup?key=${encodeURIComponent(key)}&location.latitude=${String(at.lat)}&location.longitude=${String(at.lng)}`;
}
