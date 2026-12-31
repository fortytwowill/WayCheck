import { generateText } from "ai";
import { z } from "zod";

import { systemClock } from "@/server/clock";
import { ASK_AI_TEST_TIMEOUT_MS } from "@/server/config";
import { ADMIN_ONLY, consoleGate, readJson } from "@/server/console/api";
import { openCredential } from "@/server/crypto/credentials";
import { findCredential } from "@/server/db/repo/credential";
import { createAiModel } from "@/server/ai/model";
import { noStoreJson } from "@/server/web-response";
import { webContext } from "@/server/web-context";
import { withCompanyScope } from "@/server/db/client";

export const dynamic = "force-dynamic";
const TestBody = z.object({});

async function handlePost(request: Request): Promise<Response> {
  const { config, db, log } = webContext();
  const access = await consoleGate(request, db, systemClock.now(), ADMIN_ONLY);
  if (access instanceof Response) return access;
  const body = await readJson(request, TestBody);
  if (body instanceof Response) return body;

  const row = await findCredential(db, access.companyId);
  if (!row?.aiProvider || !row.aiApiKeyEncrypted) {
    return noStoreJson({ ok: false, detail: "Save AI provider settings first." });
  }
  const startedAt = systemClock.now().getTime();
  try {
    await generateText({
      model: createAiModel({
        provider: row.aiProvider,
        model: row.aiModel,
        baseUrl: row.aiBaseUrl,
        apiKey: openCredential(config, access.companyId, row.aiApiKeyEncrypted),
      }),
      prompt: "Reply with exactly: connected",
      maxOutputTokens: 16,
      abortSignal: AbortSignal.timeout(ASK_AI_TEST_TIMEOUT_MS),
    });
    log.info("AI connection test", {
      provider: row.aiProvider,
      model: row.aiModel,
      durationMs: systemClock.now().getTime() - startedAt,
      ok: true,
    });
    return noStoreJson({ ok: true, detail: "AI provider connected." });
  } catch {
    log.info("AI connection test", {
      provider: row.aiProvider,
      model: row.aiModel,
      durationMs: systemClock.now().getTime() - startedAt,
      ok: false,
    });
    return noStoreJson({ ok: false, detail: "Could not connect to the AI provider. Check settings and try again." });
  }
}

export const POST = withCompanyScope(handlePost);
