import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

import type { Config } from "../config";

/**
 * AES-256-GCM sealing for per-Company secrets (`docs/adr/0001`): each one is
 * encrypted under `WAYCHECK_CREDENTIALS_KEY` (any passphrase: the key material
 * is derived from it) and bound to its Company, so a value copied into another
 * Company's row does not open there.
 *
 * Stored as `v2:` and base64(iv‖tag‖ciphertext). A value with no version was
 * stored before the binding existed: it still opens, and the next save of that
 * key writes the current format. The key itself is the same for both.
 *
 * Tampering, or the wrong Company, fails the auth-tag check and surfaces as a
 * thrown Error, never as a wrong secret.
 */

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** A colon never appears in base64, so an unversioned value cannot be mistaken for a versioned one. */
const VERSION_SEPARATOR = ":";
const CURRENT_PREFIX = `v2${VERSION_SEPARATOR}`;

/** What the auth tag covers besides the secret: the Company it belongs to. */
function companyBinding(companyId: string): Buffer {
  return Buffer.from(
    `waycheck:company-credential:${companyId.toLowerCase()}`,
    "utf8",
  );
}

function loadKey(config: Config): Buffer {
  const raw = config.credentialsKey;
  if (!raw || raw.length < 16) {
    throw new Error(
      "WAYCHECK_CREDENTIALS_KEY is not set (needs at least 16 characters). " +
        "Per-Company credentials cannot be stored or read without it.",
    );
  }
  return createHash("sha256").update(raw, "utf8").digest();
}

export function sealCredential(
  config: Config,
  companyId: string,
  plaintext: string,
): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, loadKey(config), iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(companyBinding(companyId));
  const sealed = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return (
    CURRENT_PREFIX +
    Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64")
  );
}

export function openCredential(
  config: Config,
  companyId: string,
  sealed: string,
): string {
  const bound = sealed.startsWith(CURRENT_PREFIX);
  if (!bound && sealed.includes(VERSION_SEPARATOR)) {
    throw new Error("The saved credential is in a format this build cannot read.");
  }
  const raw = Buffer.from(
    bound ? sealed.slice(CURRENT_PREFIX.length) : sealed,
    "base64",
  );
  const decipher = createDecipheriv(
    ALGORITHM,
    loadKey(config),
    raw.subarray(0, IV_BYTES),
    { authTagLength: TAG_BYTES },
  );
  if (bound) decipher.setAAD(companyBinding(companyId));
  decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([
    decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString("utf8");
}
