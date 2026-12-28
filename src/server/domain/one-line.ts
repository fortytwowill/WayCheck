/**
 * A person's or a provider's words as one line: line breaks, control characters
 * and hidden formatting become a space, so they cannot pass for another message
 * in a text or an email.
 */
export function oneLine(value: string): string {
  return value.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
}
