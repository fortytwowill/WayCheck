import { systemClock } from "@/server/clock";
import { consoleGate } from "@/server/console/api";
import {
  decodeConversationCursor,
  listConversations,
} from "@/server/db/repo/ask-ai-conversation";
import { noStoreJson } from "@/server/web-response";
import { webContext } from "@/server/web-context";
import { withCompanyScope } from "@/server/db/client";

export const dynamic = "force-dynamic";

const refusal = "Ask AI is available to Monitors, Approvers and Admins";

async function handleGet(request: Request): Promise<Response> {
  const { db } = webContext();
  const gate = await consoleGate(request, db, systemClock.now(), { refusal });
  if (gate instanceof Response) return gate;
  const url = new URL(request.url);
  const query = url.searchParams.get("query") ?? "";
  const rawCursor = url.searchParams.get("cursor");
  const cursor = rawCursor ? decodeConversationCursor(rawCursor) : null;
  if (rawCursor && !cursor) {
    return noStoreJson({ error: "Invalid cursor." }, 400);
  }
  const page = await listConversations(db, gate.companyId, gate.userId, {
    query,
    ...(cursor ? { cursor } : {}),
  });
  return noStoreJson({ items: page.items, nextCursor: page.nextCursor });
}

export const GET = withCompanyScope(handleGet);
