import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * card:
 *   protects: the database owner's password stays with db and migrate. The other
 *     services read the same env file, so compose has to blank what they must
 *     not receive
 *   fails_when: web, worker or watchdog reads the env file and does not blank an
 *     owner secret or another login's password
 *   no_claim: does not run compose; an env file that renames a secret gets through
 */

const OWNER_SECRETS = [
  "POSTGRES_PASSWORD",
  "MIGRATION_DATABASE_URL",
  "MIGRATION_DATABASE_URL_TEST",
  "APP_DB_PASSWORD",
  "AUTH_DB_PASSWORD",
  "WORKER_DB_PASSWORD",
];

interface Compose {
  services: Record<
    string,
    { env_file?: unknown; environment?: Record<string, string> }
  >;
}

/** Only Bun parses YAML without a new package; the coverage run is on Node. */
const { Bun } = globalThis as {
  Bun?: { YAML: { parse(text: string): unknown } };
};

describe.skipIf(!Bun)("docker-compose.prod.yml", () => {
  it("gives the owner's secrets to no service that runs the app", () => {
    const { services } = Bun!.YAML.parse(
      readFileSync("docker-compose.prod.yml", "utf8"),
    ) as Compose;
    const app = Object.entries(services).filter(([, s]) => s.env_file);

    expect(app.map(([name]) => name).sort()).toEqual([
      "watchdog",
      "web",
      "worker",
    ]);
    for (const [name, service] of app) {
      for (const secret of OWNER_SECRETS) {
        expect(service.environment?.[secret], `${name} ${secret}`).toBe("");
      }
    }
  });
});
