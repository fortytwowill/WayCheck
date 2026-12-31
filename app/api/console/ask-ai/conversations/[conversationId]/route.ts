import { z } from "zod";

import { ASK_AI_CONVERSATION_TITLE_MAX_CHARS } from "@/server/config";
import { systemClock } from "@/server/clock";
import { consoleGate, readJson } from "@/server/console/api";
import {
  decodeConversationCursor,
  deleteConversation,
  findOwnedConversation,
  readConversationMessages,
  renameConversation,
} from "@/server/db/repo/ask-ai-conversation";
import { noStoreJson } from "@/server/web-response";
import { webContext } from "@/server/web-context";
import { withCompanyScope } from "@/server/db/client";

export const dynamic = "force-dynamic";

const refusal = "Ask AI is available to Monitors, Approvers and Admins";
const notFound = (): Response => noStoreJson({ error: "Conversation not found." }, 404);
type Params = { params: Promise<{ conversationId: string }> };

const TitleBody = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(ASK_AI_CONVERSATION_TITLE_MAX_CHARS),
});

async function handleGet(request: Request, { params }: Params): Promise<Response> {
  const { db } = webContext();
  const gate = await consoleGate(request, db, systemClock.now(), { refusal });
  if (gate instanceof Response) return gate;
  const id = z.uuid().safeParse((await params).conversationId);
  if (!id.success) return notFound();
  const conversation = await findOwnedConversation(db, gate.companyId, gate.userId, id.data);
  if (!conversation) return notFound();
  const rawCursor = new URL(request.url).searchParams.get("cursor");
  const cursor = rawCursor ? decodeConversationCursor(rawCursor) : null;
  if (rawCursor && !cursor) {
    return noStoreJson({ error: "Invalid cursor." }, 400);
  }
  const page = await readConversationMessages(db, gate.companyId, id.data, {
    ...(cursor ? { cursor } : {}),
  });
  return noStoreJson({
    conversation,
    messages: page.messages,
    olderCursor: page.olderCursor,
  });
}

async function handlePatch(request: Request, { params }: Params): Promise<Response> {
  const { db, clock } = webContext();
  const gate = await consoleGate(request, db, clock.now(), { refusal });
  if (gate instanceof Response) return gate;
  const id = z.uuid().safeParse((await params).conversationId);
  if (!id.success) return notFound();
  const body = await readJson(request, TitleBody);
  if (body instanceof Response) return body;
  const conversation = await renameConversation(
    db,
    gate.companyId,
    gate.userId,
    id.data,
    body.title,
    clock.now(),
  );
  if (!conversation) return notFound();
  return noStoreJson({ conversation });
}

async function handleDelete(request: Request, { params }: Params): Promise<Response> {
  const { db } = webContext();
  const gate = await consoleGate(request, db, systemClock.now(), { refusal });
  if (gate instanceof Response) return gate;
  const id = z.uuid().safeParse((await params).conversationId);
  if (!id.success) return notFound();
  const removed = await deleteConversation(db, gate.companyId, gate.userId, id.data);
  if (!removed) return notFound();
  return noStoreJson({ ok: true });
}

export const GET = withCompanyScope(handleGet);
export const PATCH = withCompanyScope(handlePatch);
export const DELETE = withCompanyScope(handleDelete);
