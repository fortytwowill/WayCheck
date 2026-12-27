import { Badge, Group, Stack, Text } from "@mantine/core";

import {
  RISK_LONG_JOURNEY_HOURS,
  RISK_SCORE_MAX,
  RISK_SCORE_THRESHOLD_DEFAULT,
  RISK_SLEEP_SHORT_MIN,
  RISK_SLEEP_VERY_SHORT_MIN,
} from "@/server/config";
import {
  COVERAGE_POINTS,
  LONG_JOURNEY_POINTS,
  NIGHT_POINTS,
  ROAD_POINTS,
  SLEEP_SHORT_POINTS,
  SLEEP_VERY_SHORT_POINTS,
  WEATHER_POINTS,
  riskBand,
  type RiskBand,
} from "@/server/domain/risk-score";

/**
 * The Risk Score as a coloured number (`SPEC.md` Risk Score). Dark text on all
 * three fills: contrast 6.70 green, 11.45 yellow, 5.61 red, so the number reads
 * without relying on the colour alone.
 */

/** The words the legend uses for each condition; points come from the scoring tables. */
const WEATHER_WORDS: Readonly<
  Record<keyof typeof WEATHER_POINTS, readonly string[]>
> = {
  clear: [],
  rain: ["rain"],
  wind: ["wind"],
  other: ["other"],
  snow: ["snow"],
  fog_or_smoke: ["fog", "smoke"],
  ice: ["ice"],
};

const ROAD_WORDS: Readonly<Record<keyof typeof ROAD_POINTS, readonly string[]>> = {
  dry: [],
  wet: ["wet"],
  other: ["other"],
  snow: ["snow", "slush"],
  closure: ["closure", "construction"],
  ice: ["icy"],
};

/** "a, b or c" */
function joinOr(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}

/** The words of every condition that scores `points`, in table order. */
function namesScoring<K extends string>(
  table: Readonly<Record<K, number>>,
  words: Readonly<Record<K, readonly string[]>>,
  points: number,
): string {
  const keys = Object.keys(table) as K[];
  return joinOr(
    keys.filter((key) => table[key] === points).flatMap((key) => words[key]),
  );
}

/** The scoring rules as the Monitor reads them; every number comes from the scoring code. */
function riskLegend(): string {
  const weather = (points: number) =>
    namesScoring(WEATHER_POINTS, WEATHER_WORDS, points);
  const roads = (points: number) => namesScoring(ROAD_POINTS, ROAD_WORDS, points);
  return (
    "Points come only from the Traveller's answers. " +
    `Sleep under ${RISK_SLEEP_SHORT_MIN / 60} hours ${SLEEP_SHORT_POINTS}, ` +
    `under ${RISK_SLEEP_VERY_SHORT_MIN / 60} hours ${SLEEP_VERY_SHORT_POINTS}. ` +
    "Tired or a little stressed 1, unwell or very stressed 2. " +
    `Weather along the route: ${weather(1)} 1; ${weather(2)} 2; ${weather(3)} 3. ` +
    `Roads: ${roads(1)} 1; ${roads(2)} 2; ${roads(3)} 3. ` +
    `Driving in the dark, or unsure, ${NIGHT_POINTS.yes}. ` +
    `Phone coverage unsure ${COVERAGE_POINTS.unsure}, none ${COVERAGE_POINTS.no}. ` +
    `A declared Journey over ${RISK_LONG_JOURNEY_HOURS} hours ${LONG_JOURNEY_POINTS}. ` +
    `The threshold is ${RISK_SCORE_THRESHOLD_DEFAULT}.`
  );
}

const BAND_COLOUR: Record<RiskBand, string> = {
  low: "green.7",
  near: "yellow.5",
  above: "red.6",
};

const BAND_LABEL: Record<RiskBand, string> = {
  low: "Low",
  near: "Near the threshold",
  above: "Above the threshold",
};

const DARK_TEXT = () => ({
  root: { "--badge-color": "var(--mantine-color-dark-9)" },
});

export function RiskScoreBadge({ score }: { score: number | null }) {
  if (score === null) {
    return (
      <Text span c="dimmed" title="Not scored">
        —
      </Text>
    );
  }
  const band = riskBand(score, RISK_SCORE_THRESHOLD_DEFAULT);
  return (
    <Badge
      circle
      size="lg"
      color={BAND_COLOUR[band]}
      vars={DARK_TEXT}
      aria-label={`Risk Score ${String(score)}, ${BAND_LABEL[band].toLowerCase()}`}
    >
      {score}
    </Badge>
  );
}

const RANGES: Record<RiskBand, string> = {
  low: `0–${String(RISK_SCORE_THRESHOLD_DEFAULT - 2)}`,
  near: `${String(RISK_SCORE_THRESHOLD_DEFAULT - 1)}–${String(RISK_SCORE_THRESHOLD_DEFAULT)}`,
  above: `${String(RISK_SCORE_THRESHOLD_DEFAULT + 1)}–${String(RISK_SCORE_MAX)}`,
};

export function RiskScoreLegend() {
  return (
    <Stack gap={4}>
      <Group gap="md">
        {(["low", "near", "above"] as const).map((band) => (
          <Group key={band} gap={6}>
            <Badge color={BAND_COLOUR[band]} vars={DARK_TEXT}>
              {RANGES[band]}
            </Badge>
            <Text size="xs">{BAND_LABEL[band]}</Text>
          </Group>
        ))}
      </Group>
      <Text size="xs">{riskLegend()}</Text>
      <Text size="xs" c="dimmed">
        Outside sources are stored for the record.
      </Text>
    </Stack>
  );
}
