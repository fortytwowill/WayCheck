import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { ForbiddenView } from "@/components/forbidden-view";
import { isAdmin } from "@/server/console/access";
import { findOwnedConversation } from "@/server/db/repo/ask-ai-conversation";
import { consolePageAccess } from "../../page-access";
import { AssistantView } from "../_components/AssistantView";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Ask AI" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function AssistantConversationPage({
  params,
}: {
  readonly params: Promise<{ conversationId: string }>;
}) {
  const { db, access } = await consolePageAccess();

  if (!access.allowed) {
    return (
      <ForbiddenView
        title="Not allowed"
        message="Ask AI is for Monitors, Approvers and Admins of their Company. This account cannot open it."
      />
    );
  }

  const { conversationId } = await params;
  if (!UUID.test(conversationId)) redirect("/console/assistant");
  const conversation = await findOwnedConversation(
    db,
    access.companyId,
    access.userId,
    conversationId,
  );
  if (!conversation) redirect("/console/assistant");

  return (
    <AssistantView
      key={conversationId}
      canManage={isAdmin(access.role)}
      initialConversationId={conversationId}
    />
  );
}
