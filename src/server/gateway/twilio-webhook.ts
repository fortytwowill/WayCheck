import { z } from "zod";

import { TWILIO_WEBHOOK_MAX_BYTES } from "../config";
import { openCredential } from "../crypto/credentials";
import { setCompanyContext, type Database } from "../db/client";
import { companyIdByMessageId } from "../db/repo/company-scope";
import { findCredential } from "../db/repo/credential";
import { BodyTooLargeError, readBoundedText } from "../http-body";
import type { Logger } from "../log";
import type { WebContext } from "../web-context";
import { isValidTwilioSignature } from "./twilio-signature";

/**
 * What every Twilio webhook route does before it trusts a field: refuse unless
 * this deployment sends through Twilio, require a signature header and the
 * configured public origin, read only a bounded URL-encoded form, find the
 * Company the request is about, and check the signature with that Company's own
 * token.
 *
 * The token is chosen by the request's subject, never by a field Twilio sends:
 * `AccountSid` is not trusted for this. A request about Company B is therefore
 * checked against Company B's token, and Company A's token cannot sign it.
 *
 * Everything after that, including which fields to trust, is the route's.
 */

export interface VerifiedTwilioRequest {
  /** The form fields, all strings. Empty for a GET: Twilio signs a GET over the URL alone. */
  readonly params: Readonly<Record<string, string>>;
  /** The Company the request is about. Its saved token signed the request. */
  readonly companyId: string;
  /** The configured public origin the signed URL was rebuilt on. */
  readonly publicBaseUrl: string;
}

/**
 * Names the Company a request is about, from its fields or its query string.
 * Undefined when no Company matches, which the caller refuses.
 */
export type CompanyOfRequest = (
  params: Readonly<Record<string, string>>,
  query: URLSearchParams,
) => Promise<string | undefined>;

function refuse(
  log: Logger,
  what: string,
  status: number,
  reason: string,
): Response {
  log.warn(`${what} rejected: ${reason}`);
  return new Response(null, { status });
}

/**
 * Reads the bounded `application/x-www-form-urlencoded` form, or the response
 * to send back. An absent body with no declared media type is an empty form;
 * other declared types are 415, oversize 413 and unreadable or duplicate fields
 * 400. Names and values are decoded into own properties only.
 */
async function readFormParams(
  request: Request,
  what: string,
  log: Logger,
): Promise<Readonly<Record<string, string>> | Response> {
  const contentType = request.headers.get("content-type");
  const mediaType = contentType?.split(";")[0]?.trim().toLowerCase();
  if (
    contentType !== null &&
    mediaType !== "application/x-www-form-urlencoded"
  ) {
    return refuse(
      log,
      what,
      415,
      "the body must be application/x-www-form-urlencoded",
    );
  }
  if (request.body === null) {
    return {};
  }
  if (mediaType === undefined) {
    return refuse(
      log,
      what,
      415,
      "the body must be application/x-www-form-urlencoded",
    );
  }

  const advertised = request.headers.get("content-length");
  if (
    advertised !== null &&
    /^\d+$/.test(advertised) &&
    Number(advertised) > TWILIO_WEBHOOK_MAX_BYTES
  ) {
    try {
      await request.body.cancel();
    } catch {
      // A failed cancel must not hide the size refusal.
    }
    return refuse(log, what, 413, "the request body exceeds the size limit");
  }

  let raw: string;
  try {
    raw = await readBoundedText(request.body, TWILIO_WEBHOOK_MAX_BYTES);
  } catch (error: unknown) {
    if (error instanceof BodyTooLargeError) {
      return refuse(log, what, 413, "the request body exceeds the size limit");
    }
    return refuse(log, what, 400, "the request body could not be read");
  }

  const params: Record<string, string> = Object.create(null);
  const seen = new Set<string>();
  for (const [name, value] of new URLSearchParams(raw)) {
    if (seen.has(name)) {
      return refuse(log, what, 400, "the form repeats a field name");
    }
    seen.add(name);
    params[name] = value;
  }
  return params;
}

/**
 * The Company's saved Twilio token, opened for checking a signature. Undefined
 * when none is saved or it cannot be opened, and the request is then refused.
 */
async function savedAuthToken(
  context: WebContext,
  companyId: string,
  what: string,
): Promise<string | undefined> {
  const credential = await findCredential(context.db, companyId);
  if (!credential?.twilioAuthTokenEncrypted) {
    context.log.warn(
      `${what} rejected: the Company has no Twilio token saved`,
      { companyId },
    );
    return undefined;
  }
  try {
    return openCredential(
      context.config,
      companyId,
      credential.twilioAuthTokenEncrypted,
    );
  } catch (error: unknown) {
    context.log.error(
      `${what} rejected: the saved Twilio token could not be opened`,
      {
        companyId,
        error,
      },
    );
    return undefined;
  }
}

/**
 * The verified request, or the response to send back as-is.
 *
 * @param path      The route's own path. Twilio signed the URL it was configured
 *                  with, which behind a proxy is not the URL this process sees,
 *                  so it is rebuilt on `PUBLIC_BASE_URL` with the request's
 *                  original query bytes kept.
 * @param what      Names the route in the log line a rejection leaves (invariant
 *                  1). The body is never logged: it is unverified input.
 * @param companyOf Finds the Company the request is about (see CompanyOfRequest).
 */
export async function verifyTwilioWebhook(
  request: Request,
  context: WebContext,
  path: string,
  what: string,
  companyOf: CompanyOfRequest,
): Promise<VerifiedTwilioRequest | Response> {
  const { config, log } = context;

  // The webhook exists only for a Twilio deployment. On a `fake` deployment it
  // is not a route that happens to reject: it is not there at all.
  if (config.smsProvider !== "twilio") {
    return new Response(null, { status: 404 });
  }

  const signature = request.headers.get("x-twilio-signature");
  if (!signature || signature.trim().length === 0) {
    return refuse(log, what, 403, "the Twilio signature is missing");
  }

  const publicBaseUrl = config.publicBaseUrl;
  if (!publicBaseUrl) {
    return refuse(log, what, 403, "PUBLIC_BASE_URL is not configured");
  }

  const params =
    request.method === "GET" ? {} : await readFormParams(request, what, log);
  if (params instanceof Response) {
    return params;
  }

  const search = new URL(request.url).search;
  const companyId = await companyOf(params, new URLSearchParams(search));
  if (!companyId) {
    return refuse(log, what, 403, "no Company matches this request");
  }
  setCompanyContext(companyId);

  const authToken = await savedAuthToken(context, companyId, what);
  if (authToken === undefined) {
    return new Response(null, { status: 403 });
  }

  const valid = isValidTwilioSignature({
    authToken,
    signature,
    url: new URL(`${path}${search}`, publicBaseUrl).toString(),
    params,
  });

  if (!valid) {
    return refuse(log, what, 403, "the Twilio signature did not verify");
  }

  return { params, companyId, publicBaseUrl };
}

/**
 * The Company a voice route is about: the one its message row was written for,
 * named by the `messageId` in the query string.
 */
export function companyOfMessageId(db: Database): CompanyOfRequest {
  return async (_params, query) => {
    const messageId = z.uuid().safeParse(query.get("messageId"));
    if (!messageId.success) return undefined;
    return companyIdByMessageId(db, messageId.data);
  };
}

/** TwiML, not JSON. The provider refuses anything else. */
export function twimlResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/xml; charset=utf-8" },
  });
}
