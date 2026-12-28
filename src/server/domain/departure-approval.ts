import type { PhoneCoverage } from "../db/schema";

import {
  isInTheDark,
  validSunWindow,
  type SourceCheckResult,
} from "./source-check";

/**
 * Which Journeys need Approval before START (SPEC.md Journey lifecycle 4): the
 * Risk Score is above the threshold, phone coverage is not full, or part of the
 * drive falls outside the Daylight Window. A failed sun lookup counts as needing
 * Approval. Pure: the caller supplies the times and the answers.
 */

export type ApprovalReason =
  "risk_score" | "phone_coverage" | "daylight_outside" | "daylight_unknown";

type Daylight = SourceCheckResult["daylight"];

export type DaylightVerdict =
  | { readonly kind: "inside" }
  | { readonly kind: "outside" }
  | { readonly kind: "unknown" };

export interface DaylightWindow {
  readonly sunrise: Date;
  readonly sunset: Date;
}

interface SunTimes {
  readonly startSunrise: Date;
  readonly startSunset: Date;
  readonly destinationSunrise: Date;
  readonly destinationSunset: Date;
}

/** All four sun times, or undefined when either side's lookup is not a valid window. */
function sunTimes(daylight: Daylight): SunTimes | undefined {
  const start = validSunWindow(daylight.start);
  const destination = validSunWindow(daylight.destination);
  if (!start || !destination) return undefined;
  return {
    startSunrise: start.sunrise,
    startSunset: start.sunset,
    destinationSunrise: destination.sunrise,
    destinationSunset: destination.sunset,
  };
}

/** The start's sunrise to the destination's sunset: the span the texts name. */
export function daylightWindow(daylight: Daylight): DaylightWindow | null {
  const times = sunTimes(daylight);
  return times
    ? { sunrise: times.startSunrise, sunset: times.destinationSunset }
    : null;
}

export function daylightVerdict(input: {
  readonly departure: Date;
  readonly arrival: Date;
  readonly daylight: Daylight;
}): DaylightVerdict {
  const times = sunTimes(input.daylight);
  if (!times) return { kind: "unknown" };
  const dark = isInTheDark({
    departure: input.departure,
    arrival: input.arrival,
    ...times,
  });
  return { kind: dark ? "outside" : "inside" };
}

/**
 * Whether an Arrival Extension ends in daylight at the destination (SPEC.md
 * Journey lifecycle 8). The departure is not judged again: it was before START.
 */
export function arrivalVerdict(
  arrival: Date,
  daylight: Daylight | undefined,
): DaylightVerdict {
  const times = daylight && sunTimes(daylight);
  if (!times) return { kind: "unknown" };
  const dark =
    arrival.getTime() < times.destinationSunrise.getTime() ||
    arrival.getTime() > times.destinationSunset.getTime();
  return { kind: dark ? "outside" : "inside" };
}

/** The reasons in SPEC order, empty when the Journey can start without Approval. */
export function departureApprovalReasons(input: {
  readonly riskScore: number | null;
  readonly threshold: number;
  readonly phoneCoverage: PhoneCoverage | null;
  readonly daylight: DaylightVerdict;
}): ApprovalReason[] {
  const reasons: ApprovalReason[] = [];
  if (input.riskScore !== null && input.riskScore > input.threshold)
    reasons.push("risk_score");
  if (input.phoneCoverage === "no" || input.phoneCoverage === "unsure")
    reasons.push("phone_coverage");
  if (input.daylight.kind === "outside") reasons.push("daylight_outside");
  if (input.daylight.kind === "unknown") reasons.push("daylight_unknown");
  return reasons;
}

/** The `approval.reasons` column: written by `formatReasons`, read back here. */
export function formatReasons(reasons: readonly ApprovalReason[]): string {
  return reasons.join(",");
}

// shortcut: trusts the stored column, which only formatReasons writes; a hand-edited row with an unknown reason passes through, upgrade to a filter against the four values if rows are ever edited by hand
export function parseReasons(text: string): ApprovalReason[] {
  return text.split(",") as ApprovalReason[];
}
