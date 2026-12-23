/**
 * Waycheck's logo as inline SVG. Static: the app plays no autoplaying motion.
 *
 * Source of truth: this file. The shapes are drawn on a 512 x 512 grid: a road
 * running to the horizon, and a check laid across its near end. The road's
 * edge lines lean 70 degrees on their outer side and 75 on their inner side;
 * the check's arms rise at 30 and 45 degrees.
 *
 * The picture files are renders of this component, not separate drawings:
 * `app/icon.png` and `public/icon.webp` (as drawn), `app/apple-icon.png` and
 * the iOS launcher icon (on a full navy square), and the Android launcher
 * icons under `mobile/`. Render every one after any shape or colour change,
 * then the README banner, which shows `app/icon.png`: its drawing is
 * `.github/assets/waycheck-banner.html`.
 * The phone splash images under `mobile/` are renders too, and
 * `mobile/www/index.html`, `mobile/www/error.html` and
 * `public/maintenance.html` hold copies of the paths, kept in step by
 * `tests/unit/static-pages.test.ts`.
 * Never cut one out of another picture: that is what once left a white arc on
 * the corners.
 * shortcut: a one-off script renders them; add one under `scripts/` if the
 * logo changes again.
 *
 * Each road edge line runs 3 px underneath the check where the two touch, so
 * no dark hairline shows between them.
 */

const NAVY = "#011034";
const WHITE = "#FFFFFF";
const ORANGE = "#FE9703";

const ROAD_EDGES =
  "M159.3 76.6A4 4 0 0 1 163.1 74L183.1 74A4 4 0 0 1 187 79L125.8 307.1L84.2 283.1Z" +
  "M237.7 79A4 4 0 0 1 241.5 74L261.5 74A4 4 0 0 1 265.3 76.6L325.9 243.4L291 278.3Z";

const LANE_DASHES =
  "M201.5 94.8A3 3 0 0 1 204.5 92L220.1 92A3 3 0 0 1 223.1 94.8L224.7 118.8A3 3 0 0 1 221.7 122L202.9 122A3 3 0 0 1 199.9 118.8Z" +
  "M198.2 144.8A3 3 0 0 1 201.2 142L223.5 142A3 3 0 0 1 226.4 144.8L229.1 185.3A3 3 0 0 1 226.1 188.5L198.5 188.5A3 3 0 0 1 195.5 185.3Z" +
  "M193 222.3A3 3 0 0 1 196 219.5L228.6 219.5A3 3 0 0 1 231.6 222.3L235.9 288.4A3 3 0 0 1 233 291.6L191.7 291.6A3 3 0 0 1 188.7 288.4Z";

const CHECK =
  "M228.3 428.6A10 10 0 0 1 216.2 430.2L70.2 345.8A10 10 0 0 1 65.8 333.8L85.1 280.6L205.7 350.2A10 10 0 0 0 217.7 348.6L396.8 169.5A10 10 0 0 1 410.9 169.5L442 200.6A10 10 0 0 1 442 214.8Z";

interface WaycheckLogoProps {
  /** `loading`: the full logo. `missing`: the check is gone and its dashed outline stands in its place. */
  readonly state: "loading" | "missing";
  /** Width and height in CSS pixels. */
  readonly size: number;
}

export function WaycheckLogo({ state, size }: WaycheckLogoProps) {
  return (
    <svg
      className="waycheck-logo"
      viewBox="0 0 512 512"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
    >
      <rect width="512" height="512" rx="115.5" fill={NAVY} />
      <path d={ROAD_EDGES} fill={WHITE} />
      <path d={LANE_DASHES} fill={ORANGE} />
      {state === "missing" ? (
        <path
          d={CHECK}
          fill="none"
          stroke={ORANGE}
          strokeWidth={10}
          strokeDasharray="26 16"
          strokeLinejoin="round"
        />
      ) : (
        <path d={CHECK} fill={ORANGE} />
      )}
    </svg>
  );
}
