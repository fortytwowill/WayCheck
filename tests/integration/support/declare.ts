import { authSecret } from "@/server/crypto/session-token";
import { declarationToken } from "@/server/crypto/declaration-token";
import { findById } from "@/server/db/repo/journey";
import { MS_PER_HOUR } from "@/server/clock";
import {
  planWebDeclaration,
  submitWebDeclaration,
  type SubmitOutcome,
} from "@/server/inbound/declaration-web";
import { runSourceCheck } from "@/server/jobs/handlers/source-check";

import type { Harness } from "./harness";

/** The answers of a Journey that needs no Approval; a test overrides what it is about. */
export const FORM_ANSWERS = {
  startPoint: "Calgary",
  destination: "Red Deer",
  departure: "14:30",
  route: "2",
  hoursSlept: "7",
  physical: "1",
  mental: "1",
  weather: "1",
  road: "1",
  night: "NO",
  coverage: "YES",
  handsFree: "YES",
};

/**
 * Fills the form behind a declaring Journey's link, as a Traveller does. The
 * harness runs the fake maps provider, so the Routes are the fixed test offer:
 * 3 h, 3 h 30 min and 1 h 30 min, arriving 17:30, 18:00 and 16:00.
 */
export async function fillForm(
  harness: Harness,
  journeyId: string,
  overrides: Partial<typeof FORM_ANSWERS> & {
    readonly weatherNote?: string;
    readonly roadNote?: string;
  } = {},
): Promise<SubmitOutcome> {
  const token = declarationToken(journeyId, authSecret(harness.config));
  const answers = { ...FORM_ANSWERS, ...overrides };
  const planned = await planWebDeclaration(harness.deps, token, answers);
  if (planned.kind !== "routes") {
    throw new Error(`the form showed no Routes: ${JSON.stringify(planned)}`);
  }
  return submitWebDeclaration(harness.deps, token, answers);
}

/**
 * Answers the sun lookup with one window for both ends of the drive. Every other
 * host is refused, so the weather and road sources are recorded as unreachable.
 */
export function sunFetch(window: {
  readonly sunrise: Date;
  readonly sunset: Date;
}): typeof fetch {
  return (input) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    if (url.host !== "api.sunrise-sunset.org") {
      return Promise.reject(new TypeError(`no stub for ${url.host}`));
    }
    return Promise.resolve(
      Response.json({
        status: "OK",
        results: {
          sunrise: window.sunrise.toISOString(),
          sunset: window.sunset.toISOString(),
        },
      }),
    );
  };
}

/**
 * Runs the `sources.check` job for a declared Journey with daylight that covers
 * the whole drive, so the Journey needs no Approval unless a test says otherwise.
 */
export async function checkSourcesInDaylight(
  harness: Harness,
  journeyId: string,
): Promise<void> {
  const row = await findById(harness.db, journeyId);
  if (!row?.plannedDeparture || !row.expectedArrival) {
    throw new Error(`Journey ${journeyId} has no declared times to check`);
  }
  const window = {
    sunrise: new Date(row.plannedDeparture.getTime() - 6 * MS_PER_HOUR),
    sunset: new Date(row.expectedArrival.getTime() + 6 * MS_PER_HOUR),
  };
  await runSourceCheck(harness.deps, { journeyId }, sunFetch(window));
}
