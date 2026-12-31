import { and, desc, eq, ilike, lt, or } from "drizzle-orm";

import {
  ASK_AI_CONVERSATION_PAGE_SIZE,
  ASK_AI_CONVERSATION_SEARCH_MAX_CHARS,
  ASK_AI_CONVERSATION_TITLE_MAX_CHARS,
  ASK_AI_MESSAGE_PAGE_SIZE,
} from "../../config";
import type { Executor } from "../client";
import { aiConversation, aiMessage, type AiConversation } from "../schema";

/** Queries against `ai_conversation` and `ai_message`. No business rules. */

export interface AiConversationSummary {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
}

export interface AiStoredMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly parts: readonly unknown[];
  readonly createdAt: string;
}

export interface AiConversationPage {
  readonly items: readonly AiConversationSummary[];
  readonly nextCursor: string | null;
}

const DEFAULT_TITLE = "New chat";

function toSummary(row: AiConversation): AiConversationSummary {
  return { id: row.id, title: row.title, updatedAt: row.updatedAt.toISOString() };
}

function cleanTitle(title: string): string {
  const trimmed = title.trim().slice(0, ASK_AI_CONVERSATION_TITLE_MAX_CHARS);
  return trimmed || DEFAULT_TITLE;
}

function toStoredMessage(
  row: typeof aiMessage.$inferSelect,
): AiStoredMessage {
  const parts = Array.isArray(row.parts)
    ? row.parts
    : [{ type: "text", text: row.content }];
  return {
    id: row.id,
    role: row.role,
    content: row.content,
    parts,
    createdAt: row.createdAt.toISOString(),
  };
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeConversationCursor(at: Date, id: string): string {
  return Buffer.from(JSON.stringify({ at: at.toISOString(), id })).toString(
    "base64url",
  );
}

export function decodeConversationCursor(
  value: string,
): { at: Date; id: string } | null {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    );
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("at" in parsed) ||
      !("id" in parsed) ||
      typeof parsed.at !== "string" ||
      typeof parsed.id !== "string" ||
      !UUID_PATTERN.test(parsed.id)
    ) {
      return null;
    }
    const at = new Date(parsed.at);
    if (Number.isNaN(at.getTime())) return null;
    return { at, id: parsed.id };
  } catch {
    return null;
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}

export async function createConversation(
  exec: Executor,
  values: { readonly companyId: string; readonly userId: string; readonly title?: string },
  now: Date,
): Promise<AiConversationSummary> {
  const [row] = await exec
    .insert(aiConversation)
    .values({
      companyId: values.companyId,
      userId: values.userId,
      title: cleanTitle(values.title ?? DEFAULT_TITLE),
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) throw new Error("createConversation returned no row");
  return toSummary(row);
}

export async function findOwnedConversation(
  exec: Executor,
  companyId: string,
  userId: string,
  conversationId: string,
): Promise<AiConversationSummary | null> {
  const [row] = await exec
    .select()
    .from(aiConversation)
    .where(
      and(
        eq(aiConversation.companyId, companyId),
        eq(aiConversation.userId, userId),
        eq(aiConversation.id, conversationId),
      ),
    )
    .limit(1);
  return row ? toSummary(row) : null;
}

export async function listConversations(
  exec: Executor,
  companyId: string,
  userId: string,
  options: { readonly query?: string; readonly cursor?: { readonly at: Date; readonly id: string } },
): Promise<AiConversationPage> {
  const query = (options.query ?? "")
    .trim()
    .slice(0, ASK_AI_CONVERSATION_SEARCH_MAX_CHARS);
  const conditions = [
    eq(aiConversation.companyId, companyId),
    eq(aiConversation.userId, userId),
  ];
  if (query.length > 0) {
    conditions.push(ilike(aiConversation.title, `%${escapeLike(query)}%`));
  }
  if (options.cursor) {
    const { at, id } = options.cursor;
    const older = or(
      lt(aiConversation.updatedAt, at),
      and(eq(aiConversation.updatedAt, at), lt(aiConversation.id, id)),
    );
    if (older) conditions.push(older);
  }
  const rows = await exec
    .select()
    .from(aiConversation)
    .where(and(...conditions))
    .orderBy(desc(aiConversation.updatedAt), desc(aiConversation.id))
    .limit(ASK_AI_CONVERSATION_PAGE_SIZE + 1);
  const pageRows = rows.slice(0, ASK_AI_CONVERSATION_PAGE_SIZE);
  const last = pageRows[pageRows.length - 1];
  return {
    items: pageRows.map(toSummary),
    nextCursor:
      rows.length > ASK_AI_CONVERSATION_PAGE_SIZE && last
        ? encodeConversationCursor(last.updatedAt, last.id)
        : null,
  };
}

export async function readConversationMessages(
  exec: Executor,
  companyId: string,
  conversationId: string,
  options: { readonly cursor?: { readonly at: Date; readonly id: string } } = {},
): Promise<{
  readonly messages: readonly AiStoredMessage[];
  readonly olderCursor: string | null;
}> {
  const conditions = [
    eq(aiMessage.companyId, companyId),
    eq(aiMessage.conversationId, conversationId),
  ];
  if (options.cursor) {
    const { at, id } = options.cursor;
    const older = or(
      lt(aiMessage.createdAt, at),
      and(eq(aiMessage.createdAt, at), lt(aiMessage.id, id)),
    );
    if (older) conditions.push(older);
  }
  const rows = await exec
    .select()
    .from(aiMessage)
    .where(and(...conditions))
    .orderBy(desc(aiMessage.createdAt), desc(aiMessage.id))
    .limit(ASK_AI_MESSAGE_PAGE_SIZE + 1);
  const pageRows = rows.slice(0, ASK_AI_MESSAGE_PAGE_SIZE);
  const oldest = pageRows[pageRows.length - 1];
  return {
    messages: pageRows.reverse().map(toStoredMessage),
    olderCursor:
      rows.length > ASK_AI_MESSAGE_PAGE_SIZE && oldest
        ? encodeConversationCursor(oldest.createdAt, oldest.id)
        : null,
  };
}

export async function readRecentConversationMessages(
  exec: Executor,
  companyId: string,
  conversationId: string,
  limit: number,
): Promise<readonly AiStoredMessage[]> {
  const rows = await exec
    .select()
    .from(aiMessage)
    .where(
      and(
        eq(aiMessage.companyId, companyId),
        eq(aiMessage.conversationId, conversationId),
      ),
    )
    .orderBy(desc(aiMessage.createdAt), desc(aiMessage.id))
    .limit(limit);
  return rows.reverse().map(toStoredMessage);
}

export async function touchConversation(
  exec: Executor,
  companyId: string,
  conversationId: string,
  now: Date,
): Promise<void> {
  await exec
    .update(aiConversation)
    .set({ updatedAt: now })
    .where(
      and(
        eq(aiConversation.companyId, companyId),
        eq(aiConversation.id, conversationId),
      ),
    );
}

export async function appendMessage(
  exec: Executor,
  values: {
    readonly companyId: string;
    readonly conversationId: string;
    readonly role: "user" | "assistant";
    readonly content: string;
    readonly parts: readonly unknown[];
  },
  now: Date,
): Promise<AiStoredMessage> {
  const [latest] = await exec
    .select({ createdAt: aiMessage.createdAt })
    .from(aiMessage)
    .where(
      and(
        eq(aiMessage.companyId, values.companyId),
        eq(aiMessage.conversationId, values.conversationId),
      ),
    )
    .orderBy(desc(aiMessage.createdAt))
    .limit(1);
  const createdAt =
    latest && latest.createdAt.getTime() >= now.getTime()
      ? new Date(latest.createdAt.getTime() + 1)
      : now;
  const [row] = await exec
    .insert(aiMessage)
    .values({
      companyId: values.companyId,
      conversationId: values.conversationId,
      role: values.role,
      content: values.content,
      parts: values.parts,
      createdAt,
    })
    .returning();
  if (!row) throw new Error("appendMessage returned no row");
  await touchConversation(exec, values.companyId, values.conversationId, now);
  return toStoredMessage(row);
}

export async function renameConversation(
  exec: Executor,
  companyId: string,
  userId: string,
  conversationId: string,
  title: string,
  now: Date,
): Promise<AiConversationSummary | null> {
  const [row] = await exec
    .update(aiConversation)
    .set({ title: cleanTitle(title), updatedAt: now })
    .where(
      and(
        eq(aiConversation.companyId, companyId),
        eq(aiConversation.userId, userId),
        eq(aiConversation.id, conversationId),
      ),
    )
    .returning();
  return row ? toSummary(row) : null;
}

export async function deleteConversation(
  exec: Executor,
  companyId: string,
  userId: string,
  conversationId: string,
): Promise<boolean> {
  const rows = await exec
    .delete(aiConversation)
    .where(
      and(
        eq(aiConversation.companyId, companyId),
        eq(aiConversation.userId, userId),
        eq(aiConversation.id, conversationId),
      ),
    )
    .returning({ id: aiConversation.id });
  return rows.length > 0;
}

export async function createConversationWithMessage(
  exec: Executor,
  values: {
    readonly companyId: string;
    readonly userId: string;
    readonly title: string;
    readonly content: string;
    readonly parts: readonly unknown[];
  },
  now: Date,
): Promise<{
  readonly conversation: AiConversationSummary;
  readonly message: AiStoredMessage;
}> {
  const conversation = await createConversation(
    exec,
    { companyId: values.companyId, userId: values.userId, title: values.title },
    now,
  );
  const message = await appendMessage(
    exec,
    {
      companyId: values.companyId,
      conversationId: conversation.id,
      role: "user",
      content: values.content,
      parts: values.parts,
    },
    now,
  );
  return { conversation, message };
}

