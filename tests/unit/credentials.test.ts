import { createCipheriv, createHash, randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { openCredential, sealCredential } from "@/server/crypto/credentials";
import type { Config } from "@/server/config";

/**
 * Card:
 *   protects: the AES-256-GCM seal around per-Company Twilio tokens. A round
 *     trip returns the plaintext, each seal carries a fresh IV so identical
 *     plaintexts never produce identical rows, and any tampering with the
 *     sealed bytes fails the auth-tag check instead of yielding a wrong
 *     secret. A value belongs to one Company, and values stored before that
 *     rule still open.
 *   fails_when: the same plaintext seals to the same bytes (fixed IV), a
 *     flipped byte still decrypts, or a missing key silently produces
 *     garbage instead of an error
 *   no_claim: does not prove the key derivation is KMS-grade (it is a keyed
 *     hash of the environment passphrase — key management itself is a
 *     deployment concern) and does not touch the database
 */

const KEY = "waycheck-credentials-key-passphrase-0123456789";
const config = { credentialsKey: KEY } as Config;
const COMPANY = "0b7a3f52-6a1e-4c8e-9a55-2f1f0f6f1a01";
const OTHER_COMPANY = "0b7a3f52-6a1e-4c8e-9a55-2f1f0f6f1a02";

/** The format every value was stored in before it named its Company: base64(iv, tag, ciphertext). */
function sealedBeforeCompanies(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    createHash("sha256").update(KEY, "utf8").digest(),
    iv,
  );
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

describe("credential sealing", () => {
  it("round-trips the plaintext through seal and open", () => {
    const token = "super-secret-twilio-token";
    expect(openCredential(config, COMPANY, sealCredential(config, COMPANY, token))).toBe(token);
  });

  it("produces a different sealed value every time (fresh IV)", () => {
    const first = sealCredential(config, COMPANY, "same plaintext");
    const second = sealCredential(config, COMPANY, "same plaintext");
    expect(first).not.toBe(second);
    expect(openCredential(config, COMPANY, first)).toBe("same plaintext");
    expect(openCredential(config, COMPANY, second)).toBe("same plaintext");
  });

  it("fails the auth-tag check when the sealed bytes are tampered with", () => {
    const sealed = Buffer.from(
      sealCredential(config, COMPANY, "do not touch me").slice("v2:".length),
      "base64",
    );
    const last = sealed.length - 1;
    sealed[last]! ^= 0xff;
    expect(() =>
      openCredential(config, COMPANY, `v2:${sealed.toString("base64")}`),
    ).toThrow();
  });

  // protects: a sealed value opens only for the Company it was saved for, whatever row it sits in
  // fails_when: another Company opens it, or dropping the version makes it open
  // no_claim: does not cover a value stored before the version existed, which names no Company
  it("opens only for the Company it was sealed for", () => {
    const sealed = sealCredential(config, COMPANY, "company token");
    expect(sealed.startsWith("v2:")).toBe(true);
    expect(openCredential(config, COMPANY.toUpperCase(), sealed)).toBe(
      "company token",
    );
    expect(() => openCredential(config, OTHER_COMPANY, sealed)).toThrow();
    expect(() =>
      openCredential(config, COMPANY, sealed.slice("v2:".length)),
    ).toThrow();
  });

  // protects: an operator who upgrades keeps every key already saved, with the same WAYCHECK_CREDENTIALS_KEY
  // fails_when: a value stored in the earlier format stops opening
  // no_claim: does not reseal it; the next save does
  it("still opens a value stored before the version existed", () => {
    expect(
      openCredential(config, COMPANY, sealedBeforeCompanies("older token")),
    ).toBe("older token");
  });

  // protects: a version this build does not know is refused by name
  // fails_when: it is read as another format
  // no_claim: does not say what a later format holds
  it("refuses a version it does not know", () => {
    expect(() => openCredential(config, COMPANY, "v9:AAAA")).toThrow(
      /format/,
    );
  });

  it("throws rather than guessing when the key is missing", () => {
    expect(() =>
      sealCredential(
        { credentialsKey: undefined } as Config,
        COMPANY,
        "x",
      ),
    ).toThrow();
  });
});
