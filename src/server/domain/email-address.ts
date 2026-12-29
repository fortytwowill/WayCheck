import { z } from "zod";

/**
 * Whether a From setting is something a provider will accept: `a@b.co`, or
 * `Name <a@b.co>`. A host with no dot (`no-reply@localhost`) is refused, as a
 * provider refuses it too. The same rule runs in the Settings form and the API,
 * because a disabled button is not a validation.
 */

const DISPLAY_NAME_ADDRESS = /^([^<>]*)<([^<>]+)>$/;

/** The sentence shown when a From setting fails `isUsableFromAddress`. */
export const FROM_RULE =
  'Must be an email address, optionally as "Name <address@domain>".';

/** A From setting taken apart: the name a mail program shows, and the address. */
export interface FromAddress {
  readonly name: string;
  readonly address: string;
}

/**
 * The name and the address of a From setting. The mail library gets them
 * apart, so a name that itself holds an address is never read as the sender.
 */
export function splitFromAddress(value: string): FromAddress {
  const trimmed = value.trim();
  const bracketed = DISPLAY_NAME_ADDRESS.exec(trimmed);
  if (!bracketed) return { name: "", address: trimmed };
  const [, name = "", address = ""] = bracketed;
  return {
    // A quoted name goes on without its quotes and escapes; the mail library adds its own.
    name: name
      .trim()
      .replace(/^"(.*)"$/, (_, inner: string) => inner.replace(/\\(.)/g, "$1")),
    address: address.trim(),
  };
}

export function isUsableFromAddress(value: string): boolean {
  return z.email().safeParse(splitFromAddress(value).address).success;
}
