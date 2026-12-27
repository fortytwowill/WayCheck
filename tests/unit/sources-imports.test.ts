import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SOURCES_DIR = join(process.cwd(), "src/server/sources");
/** Sibling imports and re-exports, type-only ones included. */
const SIBLING_IMPORT = /\bfrom\s+"\.\/([\w-]+)"/g;

const imports = new Map(
  readdirSync(SOURCES_DIR)
    .filter((file) => /^[^.].*\.ts$/.test(file))
    .map((file) => [
      file.slice(0, -".ts".length),
      [
        ...readFileSync(join(SOURCES_DIR, file), "utf8").matchAll(
          SIBLING_IMPORT,
        ),
      ].map((match) => match[1]!),
    ]),
);

function cycleFrom(name: string, path: string[] = []): string[] | undefined {
  if (path.includes(name)) return [...path.slice(path.indexOf(name)), name];
  for (const next of imports.get(name) ?? []) {
    const found = cycleFrom(next, [...path, name]);
    if (found) return found;
  }
  return undefined;
}

/**
 * card:
 *   protects: the outside-source modules load in one order, with shared helpers
 *     in `http.ts` and none taken from a module that depends on the taker
 *   fails_when: a file in `src/server/sources` imports a sibling that imports it
 *     back, directly or through others
 *   no_claim: does not look at cycles that leave the folder
 */
describe("src/server/sources", () => {
  it("has no import cycle", () => {
    const cycles = [...imports.keys()].flatMap(
      (name) => cycleFrom(name)?.join(" -> ") ?? [],
    );
    expect(cycles).toEqual([]);
  });
});
