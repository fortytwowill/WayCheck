import { headers } from "next/headers";
import { redirect } from "next/navigation";

import {
  needsSignIn,
  resolveBoardAccess,
  sessionTokenFromCookieHeader,
} from "@/server/console/access";
import { authSecret } from "@/server/crypto/session-token";
import { enterCompanyScope, setCompanyContext } from "@/server/db/client";
import { webContext } from "@/server/web-context";

/**
 * The role gate every Console page runs server-side before it renders. Same
 * parser and same lookup as the API routes (`src/server/console/api.ts`), so
 * page and API can never disagree about what a session is.
 *
 * No session, or a dead one, goes to sign-in. A signed-in user the Console
 * refuses (no organization, no Console role) comes back as `allowed: false` for
 * the page to explain: a redirect would loop them back to a form that does not
 * bounce signed-in users.
 *
 * `linkFailed` says the visitor came from a sign-in link that did not work, so
 * the sign-in page can explain why they are there.
 */
export async function consolePageAccess(linkFailed = false) {
  enterCompanyScope();
  const { config, db, clock } = webContext();
  const token = sessionTokenFromCookieHeader(
    (await headers()).get("cookie"),
    authSecret(config),
  );
  const access = await resolveBoardAccess(db, token, clock.now());
  if (!access.allowed && needsSignIn(access)) {
    redirect(linkFailed ? "/sign-in?link=failed" : "/sign-in");
  }
  if (access.allowed) {
    setCompanyContext(access.companyId);
  }
  return { db, access };
}
