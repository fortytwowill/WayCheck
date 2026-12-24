/**
 * Masking for free text: error messages, provider refusals and anything else
 * whose content this code did not write. The log, Sentry, traces and
 * `message_log.last_error` all use it (safety invariant 7).
 *
 * It imports nothing, so both the logger and the error reporter can use it.
 */

/** An email address. The bounds keep a long line without an `@` cheap to scan. */
const EMAIL_RUN =
  /(?<![\w.%+'-])[\w.%+'-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,63}/g;

/** Masks an email address to its first character and domain: `m***@example.com`. */
export function maskEmail(value: string): string {
  const at = value.lastIndexOf("@");
  return at < 1 ? "***" : `${value.slice(0, 1)}***${value.slice(at)}`;
}

/** Masks every email address inside free text. */
export function maskEmailRuns(text: string): string {
  return text.replace(EMAIL_RUN, maskEmail);
}
