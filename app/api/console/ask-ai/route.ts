import { z } from "zod";
import {
  convertToModelMessages,
  stepCountIs,
  streamText,
  tool,
  type ModelMessage,
  type UIMessage,
} from "ai";

import {
  ASK_AI_CONVERSATION_TITLE_MAX_CHARS,
  ASK_AI_JOURNEYS_MAX,
  ASK_AI_MAX_MESSAGE_CHARS,
  ASK_AI_MAX_MESSAGES,
  ASK_AI_MAX_OUTPUT_TOKENS,
  ASK_AI_MAX_REQUEST_BYTES,
  ASK_AI_MAX_STEPS,
  ASK_AI_QUESTIONS_PER_WINDOW,
  ASK_AI_TIMEOUT_MS,
  ASK_AI_WINDOW_MS,
} from "@/server/config";
import { systemClock } from "@/server/clock";
import { consoleGate, readJson } from "@/server/console/api";
import { openCredential } from "@/server/crypto/credentials";
import {
  appendMessage,
  createConversationWithMessage,
  findOwnedConversation,
  readRecentConversationMessages,
  touchConversation,
  type AiStoredMessage,
} from "@/server/db/repo/ask-ai-conversation";
import { findCredential } from "@/server/db/repo/credential";
import { readLiveBoard } from "@/server/db/repo/live-board";
import { readReportTotals } from "@/server/db/repo/report";
import { createAiModel } from "@/server/ai/model";
import { createRateLimiter } from "@/server/rate-limit";
import { noStoreJson } from "@/server/web-response";
import { webContext } from "@/server/web-context";
import { runWithCompanyContext, withCompanyScope } from "@/server/db/client";

export const dynamic = "force-dynamic";

const refusal = "Ask AI is available to Monitors, Approvers and Admins";
const perCompany = createRateLimiter({
  max: ASK_AI_QUESTIONS_PER_WINDOW,
  windowMs: ASK_AI_WINDOW_MS,
});
const ChatBody = z.object({
  companyId: z.string().min(1),
  conversationId: z.string().uuid().optional(),
  prompt: z.string(),
});

async function handleGet(request: Request): Promise<Response> {
  const { db } = webContext();
  const gate = await consoleGate(request, db, systemClock.now(), { refusal });
  if (gate instanceof Response) return gate;
  const credential = await findCredential(db, gate.companyId);
  return noStoreJson({
    companyId: gate.companyId,
    enabled: credential?.aiEnabled === true && Boolean(credential.aiApiKeyEncrypted),
    maxMessages: ASK_AI_MAX_MESSAGES,
    maxMessageChars: ASK_AI_MAX_MESSAGE_CHARS,
  });
}

function toUiMessages(rows: readonly AiStoredMessage[]): UIMessage[] {
  return rows.map((row) => ({
    id: row.id,
    role: row.role,
    parts: (Array.isArray(row.parts)
      ? row.parts
      : [{ type: "text", text: row.content }]) as UIMessage["parts"],
  }));
}

function isTextPart(part: unknown): part is { type: "text"; text: string } {
  return (
    typeof part === "object" &&
    part !== null &&
    "type" in part &&
    part.type === "text" &&
    "text" in part &&
    typeof part.text === "string"
  );
}

function isStepOrToolPart(part: unknown): boolean {
  if (typeof part !== "object" || part === null || !("type" in part) || typeof part.type !== "string") {
    return true;
  }
  return (
    part.type === "step-start" ||
    part.type === "reasoning" ||
    part.type === "dynamic-tool" ||
    part.type.startsWith("tool-")
  );
}

async function handlePost(request: Request): Promise<Response> {
  const { config, db, clock, log } = webContext();
  const now = clock.now();
  const gate = await consoleGate(request, db, now, { refusal });
  if (gate instanceof Response) return gate;
  const body = await readJson(request, ChatBody, ASK_AI_MAX_REQUEST_BYTES);
  if (body instanceof Response) return body;
  if (body.companyId !== gate.companyId) {
    return noStoreJson({ error: "This Ask AI conversation belongs to another Company." }, 409);
  }
  if (body.prompt.trim() === "") {
    return noStoreJson({ error: "Enter a question first." }, 400);
  }
  if (body.prompt.length > ASK_AI_MAX_MESSAGE_CHARS) {
    return noStoreJson(
      { error: `Each question must be ${ASK_AI_MAX_MESSAGE_CHARS} characters or fewer.` },
      413,
    );
  }
  if (!perCompany.take(gate.companyId, now)) {
    return noStoreJson({ error: "Ask AI is receiving too many questions. Try again shortly." }, 429);
  }

  const credential = await findCredential(db, gate.companyId);
  if (!credential?.aiEnabled || !credential.aiApiKeyEncrypted || !credential.aiProvider || !credential.aiModel) {
    return noStoreJson({ error: "Ask AI is not configured for this Company." }, 403);
  }

  const parts = [{ type: "text", text: body.prompt }];
  let conversationId: string;
  if (body.conversationId) {
    const owned = await findOwnedConversation(db, gate.companyId, gate.userId, body.conversationId);
    if (!owned) return noStoreJson({ error: "Conversation not found." }, 404);
    conversationId = owned.id;
    await appendMessage(
      db,
      {
        companyId: gate.companyId,
        conversationId,
        role: "user",
        content: body.prompt,
        parts,
      },
      now,
    );
  } else {
    const title =
      body.prompt.trim().slice(0, ASK_AI_CONVERSATION_TITLE_MAX_CHARS) || "New chat";
    const created = await db.transaction((tx) =>
      createConversationWithMessage(
        tx,
        {
          companyId: gate.companyId,
          userId: gate.userId,
          title,
          content: body.prompt,
          parts,
        },
        now,
      ),
    );
    conversationId = created.conversation.id;
  }

  const rows = await readRecentConversationMessages(
    db,
    gate.companyId,
    conversationId,
    ASK_AI_MAX_MESSAGES,
  );
  const history = toUiMessages(rows);

  try {
    const apiKey = openCredential(config, gate.companyId, credential.aiApiKeyEncrypted);
    const model = createAiModel({
      provider: credential.aiProvider,
      model: credential.aiModel,
      baseUrl: credential.aiBaseUrl,
      apiKey,
    });
    const tools = {
      liveBoard: tool({
        description: "Read current underway Journey status and Company messaging health. Never modify records.",
        inputSchema: z.object({}),
        execute: async () => {
          const board = await readLiveBoard(db, clock.now(), gate.companyId);
          return {
            readAt: board.readAt,
            health: {
              outageOpen: board.health.outageOpen,
              messagingDown: board.health.messagingDown,
              heartbeatAgeSec: board.health.heartbeatAgeSec,
            },
            journeys: board.rows.slice(0, ASK_AI_JOURNEYS_MAX).map((row) => ({
              travellerName: row.travellerName,
              startPoint: row.startPoint,
              destination: row.destination,
              expectedArrival: row.expectedArrival,
              flaggedCheckIns: row.flaggedCount,
              unacknowledgedAlerts: row.unacknowledgedAlertCount,
              incidentOpen: row.incidentOpen,
            })),
            totalUnderway: board.rows.length,
          };
        },
      }),
      reportTotals: tool({
        description: "Read all-time totals for finished Journeys. Never modify records.",
        inputSchema: z.object({}),
        execute: () => readReportTotals(db, gate.companyId, { from: null, to: null }),
      }),
    };
    let modelMessages: ModelMessage[];
    try {
      modelMessages = await convertToModelMessages(history, {
        tools,
        ignoreIncompleteToolCalls: true,
      });
    } catch {
      const plain = toUiMessages(
        rows.map((row) => ({
          ...row,
          parts: [{ type: "text", text: row.content }],
        })),
      );
      modelMessages = await convertToModelMessages(plain, {
        tools,
        ignoreIncompleteToolCalls: true,
      });
    }
    const startedAt = clock.now().getTime();
    const result = streamText({
      model,
      system: "You are Ask AI, a read-only assistant for this Company's Waycheck Console. Answer only from tool data and conversation context. Say when data is unavailable. Do not infer personal or health details. Never claim to send messages or change records. Dates are ISO timestamps.",
      messages: modelMessages,
      tools,
      stopWhen: stepCountIs(ASK_AI_MAX_STEPS),
      maxOutputTokens: ASK_AI_MAX_OUTPUT_TOKENS,
      abortSignal: request.signal,
      timeout: ASK_AI_TIMEOUT_MS,
      onError: () => {
        log.warn("Ask AI provider stream failed", {
          userId: gate.userId,
          provider: credential.aiProvider,
          model: credential.aiModel,
        });
      },
      onFinish: ({ usage, steps }) => {
        log.info("Ask AI request completed", {
          userId: gate.userId,
          provider: credential.aiProvider,
          model: credential.aiModel,
          durationMs: clock.now().getTime() - startedAt,
          steps: steps.length,
          toolNames: steps.flatMap((step) => step.toolCalls.map((call) => call.toolName)),
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
        });
      },
    });
    const companyId = gate.companyId;
    const userId = gate.userId;
    return result.toUIMessageStreamResponse({
      originalMessages: history,
      generateMessageId: () => crypto.randomUUID(),
      headers: {
        "x-conversation-id": conversationId,
        "cache-control": "no-store",
      },
      onError: () => "Ask AI could not complete that request.",
      onEnd: async ({ responseMessage }) => {
        const responseParts = Array.isArray(responseMessage?.parts) ? responseMessage.parts : [];
        const content = responseParts
          .filter(isTextPart)
          .map((part) => part.text)
          .join("");
        const hasContent =
          content.length > 0 ||
          responseParts.some(
            (part) => !isStepOrToolPart(part) && !isTextPart(part),
          );
        try {
          await runWithCompanyContext(companyId, async () => {
            const savedAt = clock.now();
            if (hasContent) {
              await appendMessage(
                db,
                {
                  companyId,
                  conversationId,
                  role: "assistant",
                  content,
                  parts: responseParts as unknown[],
                },
                savedAt,
              );
            } else {
              await touchConversation(db, companyId, conversationId, savedAt);
            }
          });
        } catch {
          log.warn("Ask AI answer could not be saved", { userId });
        }
      },
    });
  } catch {
    log.warn("Ask AI request failed", { userId: gate.userId, provider: credential.aiProvider, model: credential.aiModel });
    return noStoreJson({ error: "Ask AI could not complete that request." }, 502);
  }
}

export const GET = withCompanyScope(handleGet);
export const POST = withCompanyScope(handlePost);
