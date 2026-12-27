import {
  RISK_LONG_JOURNEY_HOURS,
  RISK_SLEEP_SHORT_MIN,
  RISK_SLEEP_VERY_SHORT_MIN,
} from "../config";
import { MS_PER_HOUR } from "../clock";
import type {
  NightTravelAnswer,
  PhoneCoverage,
  RoadCondition,
  WeatherCondition,
} from "../db/schema";

/**
 * The Risk Score (`docs/adr/0011`): the sum of one weight per thing the
 * Traveller texted. Outside sources are stored for audit and never score.
 * Pure: the declaration flow supplies the answers.
 */

export const WEATHER_POINTS: Readonly<Record<WeatherCondition, number>> = {
  clear: 0,
  rain: 1,
  wind: 1,
  other: 1,
  snow: 2,
  fog_or_smoke: 2,
  ice: 3,
};

export const ROAD_POINTS: Readonly<Record<RoadCondition, number>> = {
  dry: 0,
  wet: 1,
  other: 1,
  snow: 2,
  closure: 2,
  ice: 3,
};

export const NIGHT_POINTS: Readonly<Record<NightTravelAnswer, number>> = {
  no: 0,
  yes: 1,
  unsure: 1,
};

export const COVERAGE_POINTS: Readonly<Record<PhoneCoverage, number>> = {
  yes: 0,
  unsure: 1,
  no: 2,
};

/** Points for sleep under the short and very short limits. */
export const SLEEP_SHORT_POINTS = 1;
export const SLEEP_VERY_SHORT_POINTS = 2;
/** Points for a Journey longer than `RISK_LONG_JOURNEY_HOURS`. */
export const LONG_JOURNEY_POINTS = 1;

/** Condition answers 1, 2, 3 score 0, 1, 2. */
export interface RiskAnswers {
  readonly minutesSlept: number;
  readonly physicalCondition: number;
  readonly mentalCondition: number;
  readonly declaredWeather: WeatherCondition;
  readonly declaredRoad: RoadCondition;
  readonly nightTravel: NightTravelAnswer;
  readonly phoneCoverage: PhoneCoverage;
  readonly durationMs: number;
}

export type RiskFactor =
  | "sleep"
  | "physical"
  | "mental"
  | "weather"
  | "roads"
  | "night"
  | "coverage"
  | "duration";

/** Points per factor, in the order the risk evaluation lists them. */
export function riskBreakdown(
  a: RiskAnswers,
): Readonly<Record<RiskFactor, number>> {
  return {
    sleep:
      a.minutesSlept < RISK_SLEEP_VERY_SHORT_MIN
        ? SLEEP_VERY_SHORT_POINTS
        : a.minutesSlept < RISK_SLEEP_SHORT_MIN
          ? SLEEP_SHORT_POINTS
          : 0,
    physical: a.physicalCondition - 1,
    mental: a.mentalCondition - 1,
    weather: WEATHER_POINTS[a.declaredWeather],
    roads: ROAD_POINTS[a.declaredRoad],
    night: NIGHT_POINTS[a.nightTravel],
    coverage: COVERAGE_POINTS[a.phoneCoverage],
    duration:
      a.durationMs > RISK_LONG_JOURNEY_HOURS * MS_PER_HOUR
        ? LONG_JOURNEY_POINTS
        : 0,
  };
}

export function riskScore(a: RiskAnswers): number {
  return Object.values(riskBreakdown(a)).reduce(
    (sum, points) => sum + points,
    0,
  );
}

export type RiskBand = "low" | "near" | "above";

/** `above` needs Approval; `near` is one point short of it. */
export function riskBand(score: number, threshold: number): RiskBand {
  if (score > threshold) return "above";
  if (score >= threshold - 1) return "near";
  return "low";
}
