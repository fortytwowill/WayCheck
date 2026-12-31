import type { Metadata } from "next";

import { ForbiddenView } from "@/components/forbidden-view";
import { isAdmin } from "@/server/console/access";
import { consolePageAccess } from "../page-access";
import { AssistantView } from "./_components/AssistantView";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Ask AI" };

export default async function AssistantPage() {
  const { access } = await consolePageAccess();

  if (!access.allowed) {
    return (
      <ForbiddenView
        title="Not allowed"
        message="Ask AI is for Monitors, Approvers and Admins of their Company. This account cannot open it."
      />
    );
  }

  return (
    <AssistantView canManage={isAdmin(access.role)} initialConversationId={null} />
  );
}
