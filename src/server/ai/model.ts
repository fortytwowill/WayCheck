import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

import {
  AI_RESPONSE_MAX_BYTES,
  ANTHROPIC_API_URL,
  ASK_AI_DEFAULT_ANTHROPIC_MODEL,
} from "@/server/config";
import type { AiProvider } from "@/server/db/schema";

const BLOCKED_IPV4 = [
  [0x00000000, 8],
  [0x0a000000, 8],
  [0x64400000, 10],
  [0x7f000000, 8],
  [0xa9fe0000, 16],
  [0xac100000, 12],
  [0xc0000000, 24],
  [0xc0000200, 24],
  [0xc0586300, 24],
  [0xc0a80000, 16],
  [0xc6120000, 15],
  [0xc6336400, 24],
  [0xcb007100, 24],
  [0xe0000000, 4],
  [0xf0000000, 4],
] as const;

function publicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const value = address.split(".").reduce((result, octet) => (result << 8) | Number(octet), 0) >>> 0;
    return BLOCKED_IPV4.every(([network, bits]) => (value >>> (32 - bits)) !== (network >>> (32 - bits)));
  }
  if (isIP(address) !== 6) return false;
  const value = address.toLowerCase();
  const firstHextet = Number.parseInt(value.split(":")[0] || "0", 16);
  const secondHextet = Number.parseInt(value.split(":")[1] || "0", 16);
  return (
    firstHextet >= 0x2000 &&
    firstHextet <= 0x3fff &&
    !(value.startsWith("2001:") && secondHextet <= 0x1ff) &&
    !value.startsWith("2001:db8:") &&
    !value.startsWith("2001:0db8:") &&
    !value.startsWith("2002:") &&
    !value.startsWith("3fff:")
  );
}

async function resolvePublicAiUrl(raw: string, signal?: AbortSignal): Promise<{ url: URL; addresses: string[] }> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Enter a valid AI endpoint URL.");
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
    throw new Error("AI endpoint must use HTTPS on the standard port.");
  }
  const hostname = url.hostname.toLowerCase();
  if (hostname === "localhost" || hostname.endsWith(".localhost") || isIP(hostname)) {
    throw new Error("AI endpoint must use a public hostname.");
  }
  let addresses: { address: string; family: number }[];
  let onAbort: (() => void) | undefined;
  try {
    const dnsLookup = lookup(hostname, { all: true, verbatim: true });
    if (!signal) {
      addresses = await dnsLookup;
    } else {
      if (signal.aborted) throw signal.reason;
      const { promise: aborted, reject } = Promise.withResolvers<never>();
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      addresses = await Promise.race([dnsLookup, aborted]);
    }
  } catch {
    if (signal?.aborted) throw signal.reason;
    throw new Error("AI endpoint hostname could not be resolved.");
  } finally {
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
  if (addresses.length === 0 || addresses.some(({ address }) => !publicAddress(address))) {
    throw new Error("AI endpoint must resolve only to public addresses.");
  }
  return { url, addresses: addresses.map(({ address }) => address) };
}

export async function assertPublicAiUrl(raw: string): Promise<URL> {
  return (await resolvePublicAiUrl(raw)).url;
}

const PRE_SEND_NETWORK_ERRORS = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH"]);

function isPreSendNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause = error.cause;
  const causeCode = typeof cause === "object" && cause !== null && "code" in cause
    ? cause.code
    : undefined;
  const code = typeof causeCode === "string"
    ? causeCode
    : "code" in error && typeof (error as Error & { code?: unknown }).code === "string"
      ? (error as Error & { code: string }).code
      : undefined;
  return code !== undefined && PRE_SEND_NETWORK_ERRORS.has(code);
}

export async function guardedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = input instanceof Request ? input : undefined;
  const url = new URL(request?.url ?? String(input));
  const signal = init?.signal ?? request?.signal;
  const { addresses } = await resolvePublicAiUrl(url.href, signal);
  const body = init?.body ?? request?.body;
  const replayableBody = body === null || body === undefined || typeof body === "string";
  const headers = new Headers(request?.headers);
  new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
  headers.set("host", url.host);

  for (let index = 0; index < addresses.length; index += 1) {
    const address = addresses[index]!;
    const pinnedUrl = new URL(url);
    pinnedUrl.hostname = address.includes(":") ? `[${address}]` : address;
    try {
      const response = await fetch(pinnedUrl, {
        ...init,
        ...(request ? { method: init?.method ?? request.method } : {}),
        ...(request?.body && init?.body === undefined ? { body: request.body } : {}),
        headers,
        redirect: "error",
        proxy: false,
        tls: { serverName: url.hostname },
      } as RequestInit);
      if (!response.body) return response;
      let receivedBytes = 0;
      const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          receivedBytes += chunk.byteLength;
          if (receivedBytes > AI_RESPONSE_MAX_BYTES) {
            controller.error(new Error("AI provider response exceeds the configured limit."));
            return;
          }
          controller.enqueue(chunk);
        },
      }));
      return new Response(body, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    } catch (error) {
      if (!replayableBody || index === addresses.length - 1 || !isPreSendNetworkError(error)) throw error;
    }
  }

  throw new Error("AI endpoint has no usable addresses.");
}

export function createAiModel(settings: {
  provider: AiProvider;
  model: string | null;
  baseUrl: string | null;
  apiKey: string;
}): LanguageModel {
  if (settings.provider === "anthropic") {
    return createAnthropic({
      apiKey: settings.apiKey,
      baseURL: ANTHROPIC_API_URL,
      fetch: guardedFetch,
    })(settings.model || ASK_AI_DEFAULT_ANTHROPIC_MODEL);
  }
  if (!settings.model || !settings.baseUrl) throw new Error("AI model settings are incomplete.");
  return createOpenAICompatible({
    name: "company-ai",
    baseURL: settings.baseUrl,
    apiKey: settings.apiKey,
    fetch: guardedFetch,
  })(settings.model);
}
