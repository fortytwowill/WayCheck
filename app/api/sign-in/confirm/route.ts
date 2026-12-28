import { systemClock } from "@/server/clock";
import { originAllowed } from "@/server/console/api";
import { withCompanyScope } from "@/server/db/client";
import {
  emailOfSignInLink,
  signInCookie,
  VERIFY_PATH,
} from "@/server/sign-in-link";
import { webContext } from "@/server/web-context";
import { NO_STORE, noStoreJson } from "@/server/web-response";

/**
 * The button on `/sign-in/confirm`: this browser may now open the link, so it is
 * sent on to it. The link's own query travels in the address and is checked there.
 */

export const dynamic = "force-dynamic";

async function handlePost(request: Request): Promise<Response> {
  const { config } = webContext();
  if (!originAllowed(request, config.publicBaseUrl)) {
    return noStoreJson(
      { error: "This request did not come from Waycheck" },
      403,
    );
  }
  const { search, searchParams } = new URL(request.url);
  const email = await emailOfSignInLink(
    config,
    searchParams.get("token"),
    systemClock.now(),
  );
  const headers = new Headers({
    ...NO_STORE,
    location: email ? `${VERIFY_PATH}${search}` : "/sign-in?link=failed",
  });
  if (email) headers.append("set-cookie", signInCookie(config, email));
  return new Response(null, { status: 303, headers });
}

export const POST = withCompanyScope(handlePost);
