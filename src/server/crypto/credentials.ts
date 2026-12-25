import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

import {
  CREDENTIALS_KEY_MIN_LENGTH,
  DERIVED_KEYS_KEPT_MAX,
  type Config,
} from "../config";
import { createKeyDerivation } from "./derived-key";

/**
 * AES-256-GCM sealing for per-Company secrets (`docs/adr/0001`): each one is
 * encrypted under a key derived from `WAYCHECK_CREDENTIALS_KEY` and bound to its
 * Company, so a value copied into another Company's row does not open there.
 *
 * | Stored as                              | Key                    | Auth tag also covers |
 * | -------------------------------------- | ---------------------- | -------------------- |
 * | `v3:` base64(salt, iv, tag, encrypted) | scrypt, salt per value | version and Company  |
 * | `v2:` base64(iv, tag, encrypted)       | SHA-256                | Company              |
 * | base64(iv, tag, encrypted)             | SHA-256                | nothing              |
 *
 * Every save writes v3. The two earlier formats still open, and the next save of
 * that key replaces them.
 *
 * Tampering, or the wrong Company, fails the auth-tag check and surfaces as a
 * thrown Error, never as a wrong secret.
 */

const ALGORITHM = "aes-256-gcm";
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** A colon never appears in base64, so an unversioned value cannot be mistaken for a versioned one. */
const VERSION_SEPARATOR = ":";
const V3_PREFIX = `v3${VERSION_SEPARATOR}`;
const V2_PREFIX = `v2${VERSION_SEPARATOR}`;

const deriveKey = createKeyDerivation(DERIVED_KEYS_KEPT_MAX);

type Keyed = Pick<Config, "credentialsKey">;

interface SealingKey {
  readonly key: Buffer;
  /** What the auth tag covers besides the secret. */
  readonly bound?: Buffer;
}

function loadPassphrase(config: Keyed): string {
  const raw = config.credentialsKey;
  if (!raw || raw.length < CREDENTIALS_KEY_MIN_LENGTH) {
    throw new Error(
      "WAYCHECK_CREDENTIALS_KEY is not set (needs at least 16 characters). " +
        "Per-Company credentials cannot be stored or read without it.",
    );
  }
  return raw;
}

function v3Key(config: Keyed, companyId: string, salt: Buffer): SealingKey {
  return {
    key: deriveKey(loadPassphrase(config), salt),
    bound: Buffer.from(
      `waycheck:company-credential:v3:${companyId.toLowerCase()}`,
      "utf8",
    ),
  };
}

/** The key of both formats before v3. */
function hashedKey(config: Keyed): Buffer {
  return createHash("sha256").update(loadPassphrase(config), "utf8").digest();
}

function decrypt({ key, bound }: SealingKey, raw: Buffer): string {
  const decipher = createDecipheriv(ALGORITHM, key, raw.subarray(0, IV_BYTES), {
    authTagLength: TAG_BYTES,
  });
  if (bound) decipher.setAAD(bound);
  decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([
    decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString("utf8");
}

export function sealCredential(
  config: Config,
  companyId: string,
  plaintext: string,
): string {
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const { key, bound } = v3Key(config, companyId, salt);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: TAG_BYTES,
  });
  if (bound) cipher.setAAD(bound);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return (
    V3_PREFIX +
    Buffer.concat([salt, iv, cipher.getAuthTag(), encrypted]).toString("base64")
  );
}

export function openCredential(
  config: Keyed,
  companyId: string,
  sealed: string,
): string {
  if (sealed.startsWith(V3_PREFIX)) {
    const raw = Buffer.from(sealed.slice(V3_PREFIX.length), "base64");
    const salt = raw.subarray(0, SALT_BYTES);
    return decrypt(v3Key(config, companyId, salt), raw.subarray(SALT_BYTES));
  }
  if (sealed.startsWith(V2_PREFIX)) {
    const bound = Buffer.from(
      `waycheck:company-credential:${companyId.toLowerCase()}`,
      "utf8",
    );
    return decrypt(
      { key: hashedKey(config), bound },
      Buffer.from(sealed.slice(V2_PREFIX.length), "base64"),
    );
  }
  if (sealed.includes(VERSION_SEPARATOR)) {
    throw new Error("The saved credential is in a format this build cannot read.");
  }
  return decrypt({ key: hashedKey(config) }, Buffer.from(sealed, "base64"));
}
