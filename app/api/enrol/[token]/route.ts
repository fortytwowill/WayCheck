import { SMALL_FORM_MAX_BYTES } from "@/server/config";
import { submitEnrolment } from "@/server/console/enrolment";
import { BodyTooLargeError, readBoundedJson } from "@/server/http-body";
import { webDeps } from "@/server/web-deps";
import { bodyTooLarge, noStoreJson } from "@/server/web-response";
import { ENROL_EXPIRED, ENROL_NOT_VALID } from "@/components/public-link-copy";
import { withCompanyScope } from "@/server/db/client";

/**
 * The public enrolment form's submit. No session: the link's token is the
 * credential, and at 256 random bits guessing one needs no
 * rate limit; `submitEnrolment` limits how often one link is used. Every answer
 * reads the same for a token that never existed and one that was cancelled.
 */

export const dynamic = "force-dynamic";

async function handlePost(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<Response> {
  let raw: unknown;
  try {
    raw = await readBoundedJson(request, SMALL_FORM_MAX_BYTES);
  } catch (error: unknown) {
    if (error instanceof BodyTooLargeError) return bodyTooLarge();
    return noStoreJson({ error: "Fill in every field." }, 400);
  }

  const outcome = await submitEnrolment(await webDeps(), {
    token: (await params).token,
    raw,
  });
  switch (outcome.kind) {
    case "submitted":
      return noStoreJson({ submitted: true }, 201);
    case "invalid":
      return noStoreJson({ error: outcome.message }, 400);
    case "not_found":
      return noStoreJson({ error: ENROL_NOT_VALID }, 404);
    case "expired":
      return noStoreJson({ error: ENROL_EXPIRED }, 410);
    case "already_submitted":
      return noStoreJson(
        { error: "These details have already been sent." },
        409,
      );
    case "too_many":
      return noStoreJson(
        { error: "Too many tries with this link today. Contact your Admin." },
        429,
      );
    case "conflict":
      return noStoreJson({ error: outcome.message }, 409);
  }
}

export const POST = withCompanyScope(handlePost);
