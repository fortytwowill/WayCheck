import type { Metadata } from "next";

import { ForbiddenView } from "@/components/forbidden-view";
import { isAdmin } from "@/server/console/access";

import { consolePageAccess } from "../page-access";
import { ReportsView } from "./ReportsView";

/**
 * The Reports page (`GLOSSARY.md`: Report). Same server-side gate as the Live
 * Board: no session means sign-in, a session without a Console role means a
 * refusal, and nothing about a Traveller is fetched before that is settled.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Reports" };

export default async function ReportsPage() {
  const { access } = await consolePageAccess();

  if (!access.allowed) {
    return (
      <ForbiddenView
        title="Not allowed"
        message="Reports are for Monitors, Approvers and Admins of their Company. This account cannot open them."
      />
    );
  }

  return <ReportsView canManage={isAdmin(access.role)} />;
}
