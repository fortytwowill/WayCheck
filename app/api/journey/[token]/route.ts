import { SMALL_FORM_MAX_BYTES } from "@/server/config";
import { JOURNEY_CLOSED, JOURNEY_NOT_VALID } from "@/components/public-link-copy";
import { withCompanyScope } from "@/server/db/client";
import { BodyTooLargeError, readBoundedJson } from "@/server/http-body";
import {
  planWebDeclaration,
  submitWebDeclaration,
} from "@/server/inbound/declaration-web";
import { webDeps } from "@/server/web-deps";
import { bodyTooLarge, noStoreJson } from "@/server/web-response";

/**
 * The declaration form's two submits. No session: the link's signed token is
 * the credential. A body with a `route` answers the Routes; one without asks
 * for them.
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

  const { token } = await params;
  const answersRoute =
    typeof raw === "object" && raw !== null && "route" in raw;
  const outcome = answersRoute
    ? await submitWebDeclaration(await webDeps(), token, raw)
    : await planWebDeclaration(await webDeps(), token, raw);
  switch (outcome.kind) {
    case "routes":
      return noStoreJson({ routes: outcome.routes }, 200);
    case "declared":
      return noStoreJson({ declared: true }, 201);
    case "blocked":
      return noStoreJson({ blocked: outcome.message }, 200);
    case "disclosure_required":
      return noStoreJson({ disclosureRequired: true }, 409);
    case "invalid":
      return noStoreJson({ error: outcome.message }, 400);
    case "not_found":
      return noStoreJson({ error: JOURNEY_NOT_VALID }, 404);
    case "closed":
      return noStoreJson(
        {
          error: JOURNEY_CLOSED,
        },
        410,
      );
  }
}

export const POST = withCompanyScope(handlePost);
