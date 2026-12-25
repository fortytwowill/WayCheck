import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * A declaration link carries the Journey id and a signature over it. Nothing is
 * stored: the link stops working when the Journey leaves `declaring`, which is
 * also how it expires (the declaration idle timer cancels the Journey).
 */

/** 22 base64url characters are 128 bits, short enough to keep the text small. */
const MAC_CHARS = 22;

const TOKEN =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([\w-]{22})$/;

function mac(journeyId: string, secret: string): string {
  return createHmac("sha256", secret)
    .update(`declaration:${journeyId}`)
    .digest("base64url")
    .slice(0, MAC_CHARS);
}

export function declarationToken(journeyId: string, secret: string): string {
  return `${journeyId}.${mac(journeyId, secret)}`;
}

/** The Journey id, or undefined when the signature is not ours. */
export function journeyIdFromDeclarationToken(
  token: string,
  secret: string,
): string | undefined {
  const [, journeyId, given] = TOKEN.exec(token) ?? [];
  if (!journeyId || !given) return undefined;
  return timingSafeEqual(
    Buffer.from(given),
    Buffer.from(mac(journeyId, secret)),
  )
    ? journeyId
    : undefined;
}
