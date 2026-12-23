import type { Metadata } from "next";

import { ForbiddenView } from "@/components/forbidden-view";
import { isAdmin } from "@/server/console/access";
import { consolePageAccess } from "../page-access";
import { SettingsView } from "./SettingsView";

/**
 * The Settings page (`docs/adr/0001` + `SPEC.md` Company configuration). The
 * role gate runs server-side: Monitors are refused before anything renders,
 * Admins get the page.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const { access } = await consolePageAccess();

  if (!access.allowed || !isAdmin(access.role)) {
    return (
      <ForbiddenView
        title="Admins only"
        message="Settings hold this Company's credentials and contacts. Ask an Admin for access."
        boardLink={access.allowed}
      />
    );
  }

  return <SettingsView />;
}
