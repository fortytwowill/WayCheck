import {
  createCipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from "node:crypto";

import { describe, expect, it } from "vitest";

import { openCredential, sealCredential } from "@/server/crypto/credentials";
import { createKeyDerivation } from "@/server/crypto/derived-key";
import type { Config } from "@/server/config";

/**
 * Card:
 *   protects: the AES-256-GCM seal around per-Company Twilio tokens. A round
 *     trip returns the plaintext, each seal carries a fresh salt and IV so identical
 *     plaintexts never produce identical rows, and any tampering with the
 *     sealed bytes fails the auth-tag check instead of yielding a wrong
 *     secret. A value belongs to one Company, and values stored before that
 *     rule still open.
 *   fails_when: the same plaintext seals to the same bytes (fixed IV), a
 *     flipped byte still decrypts, or a missing key silently produces
 *     garbage instead of an error
 *   no_claim: does not prove the environment passphrase is a good one (key
 *     management is a deployment concern) and does not touch the database
 */

const KEY = "waycheck-credentials-key-passphrase-0123456789";
const config = { credentialsKey: KEY } as Config;
const COMPANY = "0b7a3f52-6a1e-4c8e-9a55-2f1f0f6f1a01";
const OTHER_COMPANY = "0b7a3f52-6a1e-4c8e-9a55-2f1f0f6f1a02";

const flip = (sealed: string, at: number): string => {
  const raw = Buffer.from(sealed.slice("v3:".length), "base64");
  const index = at < 0 ? raw.length + at : at;
  raw[index]! ^= 0xff;
  return `v3:${raw.toString("base64")}`;
};

/** The `v2:` format: the key is a plain hash, and the auth tag covers the Company. */
function sealedAsV2(plaintext: string, companyId = COMPANY): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    "aes-256-gcm",
    createHash("sha256").update(KEY, "utf8").digest(),
    iv,
  );
  cipher.setAAD(Buffer.from(`waycheck:company-credential:${companyId}`));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `v2:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64")}`;
}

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

  it.each([
    ["salt", 0],
    ["IV", 16],
    ["auth tag", 28],
    ["ciphertext", -1],
  ])("fails the auth-tag check when the %s is tampered with", (_part, at) => {
    const sealed = sealCredential(config, COMPANY, "do not touch me");
    expect(() => openCredential(config, COMPANY, flip(sealed, at))).toThrow();
  });

  it("refuses a value cut short", () => {
    const sealed = sealCredential(config, COMPANY, "token");
    expect(() =>
      openCredential(config, COMPANY, sealed.slice(0, "v3:".length + 24)),
    ).toThrow();
  });

  // protects: a sealed value opens only for the Company it was saved for, whatever row it sits in
  // fails_when: another Company opens it, or changing the version makes it open
  // no_claim: does not cover a value stored before the version existed, which names no Company
  it("opens only for the Company it was sealed for", () => {
    const sealed = sealCredential(config, COMPANY, "company token");
    expect(sealed.startsWith("v3:")).toBe(true);
    expect(openCredential(config, COMPANY.toUpperCase(), sealed)).toBe(
      "company token",
    );
    expect(() => openCredential(config, OTHER_COMPANY, sealed)).toThrow();
    const body = sealed.slice("v3:".length);
    expect(() => openCredential(config, COMPANY, body)).toThrow();
    expect(() => openCredential(config, COMPANY, `v2:${body}`)).toThrow();
  });

  // protects: the stored layout, so a value saved today opens in a later build
  // fails_when: the salt, the scrypt cost, the order of the parts or the bound text changes under the same version
  // no_claim: does not say the cost is enough for a short passphrase
  it("opens a v3 value built from the documented layout", () => {
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const key = scryptSync(KEY, salt, 32, {
      N: 2 ** 15,
      r: 8,
      p: 3,
      maxmem: 64 * 1024 * 1024,
    });
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(`waycheck:company-credential:v3:${COMPANY}`));
    const body = Buffer.concat([cipher.update("fixed", "utf8"), cipher.final()]);
    const value = Buffer.concat([salt, iv, cipher.getAuthTag(), body]);
    expect(
      openCredential(config, COMPANY, `v3:${value.toString("base64")}`),
    ).toBe("fixed");
  });

  // protects: every value has a salt of its own, and a kept key only serves its own passphrase
  // fails_when: two saves share a salt, or another passphrase opens a value whose key is kept
  // no_claim: does not measure time
  it("uses a new salt for every value, and opens it with its own passphrase only", () => {
    const first = sealCredential(config, COMPANY, "token");
    const second = sealCredential(config, COMPANY, "token");
    const saltOf = (sealed: string) =>
      Buffer.from(sealed.slice("v3:".length), "base64")
        .subarray(0, 16)
        .toString("hex");
    expect(saltOf(first)).not.toBe(saltOf(second));

    const other = { credentialsKey: `${KEY}-other` } as Config;
    expect(openCredential(config, COMPANY, first)).toBe("token");
    expect(() => openCredential(other, COMPANY, first)).toThrow();
  });

  // protects: an operator who upgrades keeps every key already saved, with the same WAYCHECK_CREDENTIALS_KEY
  // fails_when: a value stored in the earlier format stops opening
  // no_claim: does not reseal it; the next save does
  it("still opens a value stored before the version existed", () => {
    expect(
      openCredential(config, COMPANY, sealedBeforeCompanies("older token")),
    ).toBe("older token");
  });

  // protects: the same, for a value stored as v2, which stays bound to its Company
  // fails_when: it stops opening, or another Company opens it
  // no_claim: does not reseal it; the next save does
  it("still opens a v2 value, for its own Company only", () => {
    const sealed = sealedAsV2("v2 token");
    expect(openCredential(config, COMPANY, sealed)).toBe("v2 token");
    expect(() => openCredential(config, OTHER_COMPANY, sealed)).toThrow();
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

// protects: a webhook or a send does not pay for a derivation each time, and the kept keys stay bounded
// fails_when: the same passphrase and salt are derived again while kept, the least recently used key is not the one dropped, or a dropped key comes back different
// no_claim: does not measure time or memory
describe("derived keys", () => {
  it("keeps the most recently used keys, up to the limit", () => {
    const derive = createKeyDerivation(2);
    const [a, b, c] = [1, 2, 3].map((fill) => Buffer.alloc(16, fill)) as [
      Buffer,
      Buffer,
      Buffer,
    ];
    const keyA = derive(KEY, a);
    const keyB = derive(KEY, b);
    expect(keyA).toHaveLength(32);
    expect(keyA.equals(keyB)).toBe(false);
    expect(derive(KEY, a)).toBe(keyA);

    derive(KEY, c); // drops b, the least recently used
    expect(derive(KEY, a)).toBe(keyA);
    const again = derive(KEY, b);
    expect(again).not.toBe(keyB);
    expect(again.equals(keyB)).toBe(true);
  });
});
