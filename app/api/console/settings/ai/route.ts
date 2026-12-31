import { z } from "zod";

import { systemClock } from "@/server/clock";
import { ADMIN_ONLY, consoleGate, readJson } from "@/server/console/api";
import { aiSummary } from "@/server/console/settings-summary";
import { sealCredential } from "@/server/crypto/credentials";
import { upsertCredentialFields, findCredential } from "@/server/db/repo/credential";
import { aiProvider } from "@/server/db/schema";
import { noStoreJson } from "@/server/web-response";
import { webContext } from "@/server/web-context";
import { withCompanyScope } from "@/server/db/client";
import { assertPublicAiUrl } from "@/server/ai/model";

export const dynamic = "force-dynamic";

const AiSettingsBody = z.object({
  enabled: z.boolean(),
  provider: z.enum(aiProvider.enumValues),
  model: z.string().trim().min(1).max(200),
  baseUrl: z.string().trim().max(2_000).optional().or(z.literal("")),
  apiKey: z.string().min(1).max(4_000).optional(),
});

async function handleGet(request: Request): Promise<Response> {
  const { db } = webContext();
  const access = await consoleGate(request, db, systemClock.now(), ADMIN_ONLY);
  if (access instanceof Response) return access;
  return noStoreJson({ ai: aiSummary(await findCredential(db, access.companyId)) });
}

async function handlePut(request: Request): Promise<Response> {
  const { config, db } = webContext();
  const access = await consoleGate(request, db, systemClock.now(), ADMIN_ONLY);
  if (access instanceof Response) return access;
  const body = await readJson(request, AiSettingsBody);
  if (body instanceof Response) return body;

  const baseUrl = body.baseUrl || null;
  if (body.enabled && body.provider === "openai_compatible") {
    if (!baseUrl) return noStoreJson({ error: "Enter an HTTPS endpoint URL." }, 400);
    try {
      await assertPublicAiUrl(baseUrl);
    } catch (error: unknown) {
      return noStoreJson({ error: error instanceof Error ? error.message : "Invalid AI endpoint." }, 400);
    }
  }
  const old = await findCredential(db, access.companyId);
  const destinationChanged = old?.aiProvider !== body.provider ||
    old?.aiBaseUrl !== (body.provider === "openai_compatible" ? baseUrl : null);
  const encryptedKey = body.apiKey
    ? sealCredential(config, access.companyId, body.apiKey)
    : destinationChanged
      ? null
      : old?.aiApiKeyEncrypted;
  if (body.enabled && !encryptedKey) {
    return noStoreJson({ error: "Enter an API key before enabling Ask AI." }, 400);
  }

  await upsertCredentialFields(db, access.companyId, {
    aiEnabled: body.enabled,
    aiProvider: body.provider,
    aiModel: body.model,
    aiBaseUrl: body.provider === "openai_compatible" ? baseUrl : null,
    aiApiKeyEncrypted: encryptedKey ?? null,
    updatedBy: access.userId,
  }, systemClock.now());
  return noStoreJson({ ai: aiSummary(await findCredential(db, access.companyId)) });
}

export const GET = withCompanyScope(handleGet);
export const PUT = withCompanyScope(handlePut);
