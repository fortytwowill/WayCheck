import { z } from "zod";
import { convertToModelMessages, stepCountIs, streamText, tool, type UIMessage } from "ai";

import {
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
import { findCredential } from "@/server/db/repo/credential";
import { readLiveBoard } from "@/server/db/repo/live-board";
import { readReportTotals } from "@/server/db/repo/report";
import { createAiModel } from "@/server/ai/model";
import { createRateLimiter } from "@/server/rate-limit";
import { noStoreJson } from "@/server/web-response";
import { webContext } from "@/server/web-context";
import { withCompanyScope } from "@/server/db/client";

export const dynamic = "force-dynamic";

const refusal = "Ask AI is available to Monitors, Approvers and Admins";
const perCompany = createRateLimiter({
  max: ASK_AI_QUESTIONS_PER_WINDOW,
  windowMs: ASK_AI_WINDOW_MS,
});
const Message = z.object({
  id: z.string().optional(),
  role: z.enum(["user", "assistant"]),
  parts: z.array(z.unknown()).max(100),
});
const ChatBody = z.object({
  companyId: z.string().min(1),
  messages: z.array(Message).min(1).max(ASK_AI_MAX_MESSAGES),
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
  if (!perCompany.take(gate.companyId, now)) {
    return noStoreJson({ error: "Ask AI is receiving too many questions. Try again shortly." }, 429);
  }
  let userChars = 0;
  for (const message of body.messages) {
    if (message.role !== "user") continue;
    let messageChars = 0;
    for (const part of message.parts) {
      if (typeof part !== "object" || part === null || !("type" in part) || part.type !== "text" || !("text" in part) || typeof part.text !== "string") continue;
      messageChars += part.text.length;
      userChars += part.text.length;
    }
    if (messageChars > ASK_AI_MAX_MESSAGE_CHARS) {
      return noStoreJson({ error: `Each question must be ${ASK_AI_MAX_MESSAGE_CHARS} characters or fewer.` }, 413);
    }
  }
  if (userChars === 0) return noStoreJson({ error: "Enter a question first." }, 400);

  const credential = await findCredential(db, gate.companyId);
  if (!credential?.aiEnabled || !credential.aiApiKeyEncrypted || !credential.aiProvider || !credential.aiModel) {
    return noStoreJson({ error: "Ask AI is not configured for this Company." }, 403);
  }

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
    const messages = body.messages.map(({ id, role, parts }) => ({
      ...(id ? { id } : {}),
      role,
      parts: parts.filter((part): part is { type: "text"; text: string } =>
        typeof part === "object" && part !== null && "type" in part && part.type === "text" && "text" in part && typeof part.text === "string",
      ),
    })) as UIMessage[];
    const modelMessages = await convertToModelMessages(messages, { tools });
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
    return result.toUIMessageStreamResponse({ onError: () => "Ask AI could not complete that request." });
  } catch {
    log.warn("Ask AI request failed", { userId: gate.userId, provider: credential.aiProvider, model: credential.aiModel });
    return noStoreJson({ error: "Ask AI could not complete that request." }, 502);
  }
}

export const GET = withCompanyScope(handleGet);
export const POST = withCompanyScope(handlePost);
