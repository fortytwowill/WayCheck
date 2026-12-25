import { SMALL_FORM_MAX_BYTES } from "@/server/config";
import { submitEnrolment } from "@/server/console/enrolment";
import { BodyTooLargeError, readBoundedJson } from "@/server/http-body";
import { webDeps } from "@/server/web-deps";
import { bodyTooLarge, noStoreJson } from "@/server/web-response";
import { withCompanyScope } from "@/server/db/client";

/**
 * The public enrolment form's submit. No session: the link's token is the
 * credential, and at 256 random bits it needs no rate limit. Every answer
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
      return noStoreJson(
        { error: "This link is not valid. Ask your Admin to send a new one." },
        404,
      );
    case "expired":
      return noStoreJson(
        { error: "This link has expired. Ask your Admin to send a new one." },
        410,
      );
    case "already_submitted":
      return noStoreJson(
        { error: "These details have already been sent." },
        409,
      );
    case "conflict":
      return noStoreJson({ error: outcome.message }, 409);
  }
}

export const POST = withCompanyScope(handlePost);
