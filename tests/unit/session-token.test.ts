import { expect, it } from "vitest";

import { hashSessionToken } from "@/server/crypto/session-token";

/**
 * card:
 *   protects: the stored form of a session token, which the migration that
 *     converted existing rows computes in SQL
 *   fails_when: the digest or its encoding changes, which signs everybody out
 *   no_claim: does not touch the database; the migration has its own test
 */
it("is the lower-case hex SHA-256 of the token", () => {
  // printf %s session-token-example | shasum -a 256
  expect(hashSessionToken("session-token-example")).toBe(
    "467bb7ff1ca961ab8a9bf090853e52da11c3ce8a4eddb0c7f57e3b67e9259505",
  );
});
