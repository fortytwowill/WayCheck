import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";

import type { Config } from "../config";

/**
 * Sensitive columns at rest: emergency contacts (`person`, `enrolment`) and the
 * sleep and condition answers (`declared_condition`), sealed with AES-256-GCM.
 * The key is per Company, HKDF-SHA256 of `WAYCHECK_CREDENTIALS_KEY`, and the
 * auth tag covers the column name, so a value copied to another Company or
 * column does not open. It protects dumps and backups, not a compromised app.
 *
 * Cheap on purpose: `credentials.ts` runs scrypt per value, far too slow for a
 * list of people. Stored as `enc:v1:` base64(iv, tag, encrypted).
 *
 * Production requires the key. Without one (development) values are stored as
 * they are, and `bun run db:migrate` seals them once a key is set.
 */

export type SealedColumn =
  | "emergency_contact_name"
  | "emergency_contact_phone"
  | "emergency_contact_relationship"
  | "minutes_slept"
  | "physical_condition"
  | "mental_condition";

type Keyed = Pick<Config, "credentialsKey">;

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const PREFIX = "enc:v1:";

export function isSealed(stored: string): boolean {
  return stored.startsWith(PREFIX);
}

function companyKey(passphrase: string, companyId: string): Buffer {
  return Buffer.from(
    hkdfSync(
      "sha256",
      passphrase,
      companyId.toLowerCase(),
      "waycheck:sealed-column:v1",
      KEY_BYTES,
    ),
  );
}

export function sealField(
  config: Keyed,
  companyId: string,
  column: SealedColumn,
  value: string,
): string {
  if (!config.credentialsKey) return value;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(
    ALGORITHM,
    companyKey(config.credentialsKey, companyId),
    iv,
    { authTagLength: TAG_BYTES },
  );
  cipher.setAAD(Buffer.from(column));
  const encrypted = Buffer.concat([
    cipher.update(value, "utf8"),
    cipher.final(),
  ]);
  return (
    PREFIX +
    Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64")
  );
}

export function openField(
  config: Keyed,
  companyId: string,
  column: SealedColumn,
  stored: string,
): string {
  if (!isSealed(stored)) return stored;
  if (!config.credentialsKey) {
    throw new Error(
      "WAYCHECK_CREDENTIALS_KEY is not set: a sealed value cannot be read.",
    );
  }
  const raw = Buffer.from(stored.slice(PREFIX.length), "base64");
  const decipher = createDecipheriv(
    ALGORITHM,
    companyKey(config.credentialsKey, companyId),
    raw.subarray(0, IV_BYTES),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(Buffer.from(column));
  decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([
    decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString("utf8");
}

/** The three emergency contact columns of `person` and `enrolment`. */
export interface ContactColumns {
  readonly emergencyContactName: string | null;
  readonly emergencyContactPhone: string | null;
  readonly emergencyContactRelationship: string | null;
}

export function sealContact(
  config: Keyed,
  companyId: string,
  contact: {
    readonly name: string;
    readonly phone: string;
    readonly relationship: string;
  } | null,
): ContactColumns {
  const seal = (column: SealedColumn, value: string | undefined) =>
    value === undefined ? null : sealField(config, companyId, column, value);
  return {
    emergencyContactName: seal("emergency_contact_name", contact?.name),
    emergencyContactPhone: seal("emergency_contact_phone", contact?.phone),
    emergencyContactRelationship: seal(
      "emergency_contact_relationship",
      contact?.relationship,
    ),
  };
}

/** A `person` or `enrolment` row with its emergency contact readable. */
export function openContact<
  Row extends ContactColumns & { readonly companyId: string },
>(config: Keyed, row: Row): Row {
  const open = (column: SealedColumn, stored: string | null) =>
    stored === null ? null : openField(config, row.companyId, column, stored);
  return {
    ...row,
    emergencyContactName: open(
      "emergency_contact_name",
      row.emergencyContactName,
    ),
    emergencyContactPhone: open(
      "emergency_contact_phone",
      row.emergencyContactPhone,
    ),
    emergencyContactRelationship: open(
      "emergency_contact_relationship",
      row.emergencyContactRelationship,
    ),
  };
}
