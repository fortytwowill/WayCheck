import { createHash, scryptSync } from "node:crypto";

/**
 * AES-256 keys derived from a passphrase with scrypt. The cost is part of the
 * `v3:` credential format (`credentials.ts`): changing a number here makes every
 * stored v3 value unreadable, so a new cost needs a new version.
 *
 * One derivation takes about a tenth of a second and 32 MiB, and it blocks the
 * event loop. A sealed credential is opened for every inbound webhook and every
 * send, so the newest keys are kept in memory: the cost is paid once per stored
 * value and process. Keys are never logged or written anywhere.
 */

const SCRYPT_COST = 2 ** 15;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLELISM = 3;
/** scrypt needs a little over 128 * cost * block size, 32 MiB, which is all Node allows by default. */
const SCRYPT_MAX_MEMORY_BYTES = 64 * 1024 * 1024;
const KEY_BYTES = 32;

export type DeriveKey = (passphrase: string, salt: Buffer) => Buffer;

/** A derivation that keeps its `maxKeys` most recently used keys. */
export function createKeyDerivation(maxKeys: number): DeriveKey {
  const kept = new Map<string, Buffer>();

  return (passphrase, salt) => {
    // The salt goes first and has a fixed length, so two pairs never share an id.
    const id = createHash("sha256")
      .update(salt)
      .update(passphrase, "utf8")
      .digest("base64");
    const key =
      kept.get(id) ??
      scryptSync(passphrase, salt, KEY_BYTES, {
        N: SCRYPT_COST,
        r: SCRYPT_BLOCK_SIZE,
        p: SCRYPT_PARALLELISM,
        maxmem: SCRYPT_MAX_MEMORY_BYTES,
      });
    kept.delete(id); // refresh its place in the least-recently-used order
    kept.set(id, key);
    if (kept.size > maxKeys) {
      const oldest = kept.keys().next();
      if (!oldest.done) kept.delete(oldest.value);
    }
    return key;
  };
}
