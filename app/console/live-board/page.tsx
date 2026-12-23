import type { Metadata } from "next";

import { ForbiddenView } from "@/components/forbidden-view";
import { canActOnJourneys, isAdmin } from "@/server/console/access";
import { findCompanyById } from "@/server/db/repo/person";
import { consolePageAccess } from "../page-access";
import { LiveBoardView } from "./LiveBoardView";

/**
 * The Live Board page (`SPEC.md` Reliability 7). The role gate runs server-side
 * before anything renders: no session means sign-in, a session without a
 * Monitor or Admin role means a refusal — the page never fetches board data it
 * is not allowed to show.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Live Board" };

export default async function LiveBoardPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  // Better Auth sends a used or expired sign-in link here with `?error=`.
  const { db, access } = await consolePageAccess(
    (await searchParams).error !== undefined,
  );

  if (!access.allowed) {
    return (
      <ForbiddenView
        title="Not allowed"
        message="The Live Board is for Monitors, Approvers and Admins of their Company. This account cannot open it."
      />
    );
  }

  const company = await findCompanyById(db, access.companyId);
  if (!company) {
    return (
      <ForbiddenView
        title="Not allowed"
        message="The Company for this account could not be found."
      />
    );
  }

  return (
    <LiveBoardView
      canManage={isAdmin(access.role)}
      canAct={canActOnJourneys(access.role)}
      timeZone={company.timeZone}
    />
  );
}
