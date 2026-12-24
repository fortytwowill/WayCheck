import { z } from "zod";

import {
  BREAK_ALLOWANCE_MIN_PER_DRIVING_HOUR,
  MAX_JOURNEY_HOURS,
  MAX_ROUTE_OPTIONS,
} from "../config";
import { formatLocalDate } from "./parse-time";
import {
  distanceToSegmentKm,
  KM_PER_DEGREE_LAT,
  kmPerDegreeLng,
  type LatLng,
} from "./source-check";

/**
 * The Routes Google offers for a Journey, and the rules that turn one into the
 * expected arrival (`docs/adr/0014`). An Estimated Duration is the driving time
 * plus the break allowance, so the arrival a Traveller agrees to is one they
 * could keep.
 */

const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_BREAK_MINUTE = 60;
/** Google writes a Route's coordinates as a polyline at this precision. */
const POLYLINE_PRECISION = 1e5;
/** Each polyline character carries five bits of value, offset by 63. */
const POLYLINE_CHAR_OFFSET = 63;
const POLYLINE_CHUNK_BITS = 0x1f;
const POLYLINE_CONTINUATION = 0x20;

const Point = z.object({
  address: z.string().optional(),
  lat: z.number(),
  lng: z.number(),
});

export const RouteOptionSchema = z.object({
  description: z.string(),
  durationSec: z.number().int().positive(),
  distanceKm: z.number().min(0),
  estimatedDurationSec: z.number().int().positive(),
  polyline: z.string().nullable(),
});
export type RouteOption = z.infer<typeof RouteOptionSchema>;

export const RouteOfferSchema = z.object({
  places: z.object({ start: Point, destination: Point }),
  routes: z.array(RouteOptionSchema).min(1).max(MAX_ROUTE_OPTIONS),
});
export type RouteOffer = z.infer<typeof RouteOfferSchema>;

/** Driving time plus a break for every driving hour, in proportion, to the minute. */
export function estimatedDurationSec(drivingSec: number): number {
  const breakMinutes = Math.round(
    (drivingSec / SECONDS_PER_HOUR) * BREAK_ALLOWANCE_MIN_PER_DRIVING_HOUR,
  );
  return drivingSec + breakMinutes * SECONDS_PER_BREAK_MINUTE;
}

export type RouteFit = "ok" | "too_long" | "next_day";

/**
 * Whether a Route can be declared at all: a Journey lasts at most
 * MAX_JOURNEY_HOURS, and is same-day (ADR 0002), so the arrival must fall on the
 * day the Traveller leaves.
 */
export function routeFit(
  departure: Date,
  option: RouteOption,
  zone: string,
): RouteFit {
  if (option.estimatedDurationSec > MAX_JOURNEY_HOURS * SECONDS_PER_HOUR)
    return "too_long";
  const arrival = new Date(
    departure.getTime() + option.estimatedDurationSec * 1000,
  );
  return formatLocalDate(arrival, zone) === formatLocalDate(departure, zone)
    ? "ok"
    : "next_day";
}

/** Google's encoded polyline format, decoded to points. No dependency. */
export function decodePolyline(encoded: string): LatLng[] {
  const points: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;

  // One signed value: five bits per character, the sign in the lowest bit.
  const next = (): number => {
    let result = 0;
    let shift = 0;
    let chunk: number;
    do {
      chunk = encoded.charCodeAt(index) - POLYLINE_CHAR_OFFSET;
      index += 1;
      result |= (chunk & POLYLINE_CHUNK_BITS) << shift;
      shift += 5;
    } while (chunk >= POLYLINE_CONTINUATION);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };

  while (index < encoded.length) {
    lat += next();
    lng += next();
    points.push({
      lat: lat / POLYLINE_PRECISION,
      lng: lng / POLYLINE_PRECISION,
    });
  }
  return points;
}

/** Segments measured together or passed over together by `indexPath`. */
const PATH_CHUNK_SEGMENTS = 32;

/** A run of a path's segments with the box they lie in. */
interface PathChunk {
  readonly first: number;
  readonly end: number;
  readonly south: number;
  readonly north: number;
  readonly west: number;
  readonly east: number;
  /** The narrowest degree of longitude in the run, so a box distance is never too long. */
  readonly kmPerDegreeLng: number;
}

function chunkOf(path: readonly LatLng[], first: number): PathChunk {
  const end = Math.min(first + PATH_CHUNK_SEGMENTS, path.length - 1);
  let [south, north, west, east] = [Infinity, -Infinity, Infinity, -Infinity];
  let narrowest = Infinity;
  for (let i = first; i <= end; i += 1) {
    const at = path[i];
    if (!at) continue;
    south = Math.min(south, at.lat);
    north = Math.max(north, at.lat);
    west = Math.min(west, at.lng);
    east = Math.max(east, at.lng);
    const next = i < end ? path[i + 1] : undefined;
    if (next)
      narrowest = Math.min(narrowest, Math.abs(kmPerDegreeLng(at, next)));
  }
  return { first, end, south, north, west, east, kmPerDegreeLng: narrowest };
}

/** No part of the run is closer to the point than this. */
function boxDistanceKm(p: LatLng, box: PathChunk): number {
  const lat = Math.max(0, box.south - p.lat, p.lat - box.north);
  const lng = Math.max(0, box.west - p.lng, p.lng - box.east);
  return Math.hypot(lat * KM_PER_DEGREE_LAT, lng * box.kmPerDegreeLng);
}

/**
 * Prepares a path for many distance questions. The answer is the distance in
 * kilometres to the nearest part of the path, or Infinity when that is more than
 * `withinKm`. Runs of segments that cannot be nearer than the best so far are
 * passed over, which is what keeps a large feed along a detailed Route quick.
 */
export function indexPath(
  path: readonly LatLng[],
): (p: LatLng, withinKm: number) => number {
  // A one-point path is one segment of no length.
  const points = path.length === 1 ? [...path, ...path] : path;
  const chunks: PathChunk[] = [];
  for (let i = 0; i < points.length - 1; i += PATH_CHUNK_SEGMENTS)
    chunks.push(chunkOf(points, i));

  return (p, withinKm) => {
    let limit = withinKm;
    let nearest = Number.POSITIVE_INFINITY;
    for (const chunk of chunks) {
      if (boxDistanceKm(p, chunk) > limit) continue;
      for (let i = chunk.first; i < chunk.end; i += 1) {
        const from = points[i];
        const to = points[i + 1];
        if (!from || !to) continue;
        const distanceKm = distanceToSegmentKm(p, from, to);
        if (distanceKm <= limit) {
          nearest = distanceKm;
          limit = distanceKm;
        }
      }
    }
    return nearest;
  };
}

/** How far a point is from the nearest part of a path, in kilometres. */
export function distanceToPathKm(p: LatLng, path: readonly LatLng[]): number {
  return indexPath(path)(p, Number.POSITIVE_INFINITY);
}
