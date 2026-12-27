/**
 * The token in an Enrolment or declaration link is a credential. Anything that
 * keeps or shows text drops it. The pattern is written to read the same in
 * JavaScript and in Postgres, where `message-log.ts` runs it.
 */
export const LINK_TOKEN = /\/(enrol|journey)\/[^\s/?#]+/g;

export const REMOVED_TOKEN = "[removed]";

export function withoutLinkTokens(text: string): string {
  return text.replace(LINK_TOKEN, `/$1/${REMOVED_TOKEN}`);
}
