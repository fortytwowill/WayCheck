/**
 * Masking for free text: error messages, provider refusals and anything else
 * whose content this code did not write. The log, Sentry, traces and
 * `message_log.error` all use it (safety invariant 7).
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

/**
 * An E.164-shaped run of digits that is not part of an id, with a plain or a
 * URL-encoded plus sign.
 */
const PHONE_RUN = /(?:%2B|(?<![\w-])\+?)\d{10,15}(?![\w-])/gi;

/** Cuts every phone-like digit run in free text down to its last four digits. */
export function maskPhoneRuns(text: string): string {
  return text.replace(PHONE_RUN, (run) => `***${run.slice(-4)}`);
}

/** Drizzle's message for a failed query: the SQL, then every bound value. */
const QUERY_VALUES = /(Failed query: [\s\S]*?\nparams: )[\s\S]*$/;

/**
 * Free text made safe to log, store or send: the bound values of a failed query
 * are dropped, because a session token looks like any other word, and email
 * addresses and phone numbers are masked.
 */
export function redactText(text: string): string {
  return maskRuns(text.replace(QUERY_VALUES, "$1[redacted]"));
}

function maskRuns(text: string): string {
  return maskPhoneRuns(maskEmailRuns(text));
}

/** A stack repeats the message, so that part is swapped and the frames stay. */
function redactStack(stack: string, message: string): string {
  const at = stack.indexOf(message);
  if (at < 0) return redactText(stack);
  return (
    maskRuns(stack.slice(0, at)) +
    redactText(message) +
    maskRuns(stack.slice(at + message.length))
  );
}

export interface RedactedError {
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
  readonly cause?: RedactedError;
}

/** How many linked causes are kept. A driver error sits one level down. */
const MAX_CAUSES = 3;

/**
 * An error's readable parts with `redactText` applied, and its causes: once a
 * failed query's values are gone, the driver's own reason is what is left to
 * read.
 */
export function redactError(error: Error, depth = 0): RedactedError {
  return {
    name: error.name,
    message: redactText(error.message),
    ...(error.stack === undefined
      ? {}
      : { stack: redactStack(error.stack, error.message) }),
    ...(error.cause instanceof Error && depth < MAX_CAUSES
      ? { cause: redactError(error.cause, depth + 1) }
      : {}),
  };
}

/** The readable reason in anything thrown, made safe to log or store. */
export function redactReason(error: unknown): string {
  return redactText(error instanceof Error ? error.message : String(error));
}
