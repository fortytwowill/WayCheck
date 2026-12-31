import type { CompanyCredential } from "../db/schema";

/** What Settings may say about saved secrets: that they exist, never what they are. */

export function sourcesSummary(row: CompanyCredential | undefined) {
  return {
    googleMaps: Boolean(row?.googleMapsKeyEncrypted),
    roadAlberta: Boolean(row?.roadAlbertaKeyEncrypted),
    roadSaskatchewan: Boolean(row?.roadSaskatchewanKeyEncrypted),
    roadManitoba: Boolean(row?.roadManitobaKeyEncrypted),
    roadBcEnabled: row?.roadBcEnabled ?? false,
  };
}

export function emailSummary(row: CompanyCredential | undefined) {
  return {
    configured: Boolean(row?.resendApiKeyEncrypted && row.resendFrom),
    from: row?.resendFrom ?? null,
  };
}

export function hasAiSettings(row: CompanyCredential | undefined): boolean {
  if (!row?.aiProvider || !row.aiApiKeyEncrypted) return false;
  return row.aiProvider === "anthropic" || Boolean(row.aiModel && row.aiBaseUrl);
}

export function aiSummary(row: CompanyCredential | undefined) {
  return {
    enabled: row?.aiEnabled ?? false,
    ready: Boolean(row?.aiEnabled) && hasAiSettings(row),
    provider: row?.aiProvider ?? null,
    model: row?.aiModel ?? null,
    baseUrl: row?.aiBaseUrl ?? null,
    hasKey: Boolean(row?.aiApiKeyEncrypted),
  };
}
