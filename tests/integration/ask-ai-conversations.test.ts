import type * as AiModule from "ai";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { resetConfigCache } from "@/server/config";
import { sealCredential } from "@/server/crypto/credentials";
import {
  createConversationWithMessage,
} from "@/server/db/repo/ask-ai-conversation";
import {
  aiConversation,
  aiMessage,
  authMember,
  authOrganization,
  authUser,
  company,
  companyCredential,
} from "@/server/db/schema";

import {
  GET as askAiGet,
  POST as askAiPost,
} from "../../app/api/console/ask-ai/route";
import { GET as conversationsGet } from "../../app/api/console/ask-ai/conversations/route";
import {
  DELETE as conversationDelete,
  GET as conversationGet,
  PATCH as conversationPatch,
} from "../../app/api/console/ask-ai/conversations/[conversationId]/route";

import {
  createHarness,
  seedFixture,
  testDbUrl,
  truncateAll,
  type Harness,
} from "./support/harness";
import { insertSession, sessionCookie } from "./support/session";

const aiMock = vi.hoisted(() => ({
  requests: [] as Array<{
    readonly messages?: unknown;
    readonly system?: string;
  }>,
  nextParts: [{ type: "text", text: "Answer **with markdown**" }] as unknown[],
}));

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof AiModule>();
  return {
    ...actual,
    streamText: (options: { messages?: unknown; system?: string }) => {
      aiMock.requests.push(options);
      return {
        toUIMessageStreamResponse: async (streamOptions: {
          headers?: Record<string, string>;
          onEnd?: (event: {
            messages: unknown[];
            responseMessage: { id: string; role: "assistant"; parts: unknown[] };
            isContinuation: boolean;
            isAborted: boolean;
            outcome: string;
          }) => Promise<void> | void;
        }) => {
          await streamOptions.onEnd?.({
            messages: [],
            responseMessage: {
              id: "assistant-message",
              role: "assistant",
              parts: aiMock.nextParts,
            },
            isContinuation: false,
            isAborted: false,
            outcome: "success",
          });
          return new Response("ok", {
            status: 200,
            ...(streamOptions.headers ? { headers: streamOptions.headers } : {}),
          });
        },
      };
    },
  };
});

/**
 * card:
 *   protects: Ask AI conversations stay private to their Company and Console
 *     user, and the model receives history from the database, not the browser
 *   fails_when: another user reads or changes a conversation, a second turn
 *     forgets the first, search or rename ignores the owner, or delete leaves
 *     messages behind
 *   no_claim: does not call an external AI provider; the stream is mocked
 */

const savedDatabaseUrl = process.env.DATABASE_URL;

function useTestDatabase(): void {
  process.env.DATABASE_URL = testDbUrl();
  resetConfigCache();
}

afterAll(() => {
  process.env.DATABASE_URL = savedDatabaseUrl;
  resetConfigCache();
});

let harness: Harness;
let fixture: Awaited<ReturnType<typeof seedFixture>>;
const now = new Date("2026-07-15T16:00:00.000Z");

beforeEach(async () => {
  useTestDatabase();
  harness = createHarness(now);
  aiMock.requests.length = 0;
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
  await harness.db.insert(authOrganization).values({
    id: fixture.company.id,
    name: fixture.company.name,
    slug: "test-co",
    createdAt: now,
    updatedAt: now,
  });
});

async function enrol(options: {
  email: string;
  role: string;
  token: string;
  companyId?: string;
}): Promise<string> {
  const userId = `user-${options.email.replace(/[^a-z]/g, "")}`;
  const companyId = options.companyId ?? fixture.company.id;
  await harness.db.insert(authUser).values({
    id: userId,
    name: options.email,
    email: options.email,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await harness.db.insert(authMember).values({
    id: `member-${userId}`,
    organizationId: companyId,
    userId,
    role: options.role,
    createdAt: now,
  });
  await insertSession(harness.db, {
    id: `session-${userId}`,
    token: options.token,
    expiresAt: new Date(Date.now() + 60 * 60_000),
    createdAt: now,
    updatedAt: now,
    userId,
  });
  return userId;
}

async function configureAi(): Promise<void> {
  await harness.db.insert(companyCredential).values({
    companyId: fixture.company.id,
    aiEnabled: true,
    aiProvider: "anthropic",
    aiModel: "claude-test",
    aiApiKeyEncrypted: sealCredential(harness.config, fixture.company.id, "sk-test-key"),
    updatedAt: now,
  });
}

function request(
  path: string,
  method: string,
  token?: string,
  body?: unknown,
): Request {
  return new Request(`http://localhost${path}`, {
    method,
    headers: {
      ...(token ? { cookie: sessionCookie(token) } : {}),
      ...(method === "GET" ? {} : { origin: "http://localhost" }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function askPost(token: string, body: Record<string, unknown>): Request {
  return request("/api/console/ask-ai", "POST", token, {
    companyId: fixture.company.id,
    ...body,
  });
}

describe("Ask AI saved conversations", () => {
  it("creates a conversation, persists both turns and lists it", async () => {
    await configureAi();
    const token = "ask-token";
    await enrol({ email: "ask@example.com", role: "monitor", token });
    const prompt = "Which journeys are underway right now?";
    const response = await askAiPost(askPost(token, { prompt }));
    expect(response.status).toBe(200);
    const conversationId = response.headers.get("x-conversation-id");
    expect(conversationId).toBeTruthy();

    const conversations = await conversationsGet(
      request("/api/console/ask-ai/conversations", "GET", token),
    );
    expect(conversations.status).toBe(200);
    const listBody = (await conversations.json()) as {
      items: Array<{ id: string; title: string }>;
      nextCursor: string | null;
    };
    expect(listBody.items).toEqual([
      expect.objectContaining({ id: conversationId, title: prompt }),
    ]);

    const detail = await conversationGet(
      request(`/api/console/ask-ai/conversations/${conversationId}`, "GET", token),
      { params: Promise.resolve({ conversationId: conversationId ?? "" }) },
    );
    expect(detail.status).toBe(200);
    const detailBody = (await detail.json()) as {
      conversation: { id: string; title: string };
      messages: Array<{ role: string; content: string; parts: unknown[] }>;
      olderCursor: string | null;
    };
    expect(detailBody.conversation).toMatchObject({ id: conversationId, title: prompt });
    expect(detailBody.messages).toEqual([
      expect.objectContaining({
        role: "user",
        content: prompt,
        parts: [{ type: "text", text: prompt }],
      }),
      expect.objectContaining({
        role: "assistant",
        content: "Answer **with markdown**",
        parts: [{ type: "text", text: "Answer **with markdown**" }],
      }),
    ]);
  });

  it("replays the stored conversation to the model on the next turn", async () => {
    await configureAi();
    const token = "ask-token";
    await enrol({ email: "ask@example.com", role: "monitor", token });
    const first = await askAiPost(
      askPost(token, { prompt: "How many journeys finished this month?" }),
    );
    const conversationId = first.headers.get("x-conversation-id") ?? "";
    expect(conversationId).not.toBe("");

    const second = await askAiPost(
      askPost(token, { conversationId, prompt: "And last week?" }),
    );
    expect(second.status).toBe(200);
    expect(aiMock.requests).toHaveLength(2);
    const modelMessages = JSON.stringify(aiMock.requests[1]?.messages ?? []);
    expect(modelMessages).toContain("How many journeys finished this month?");
    expect(modelMessages).toContain("Answer **with markdown**");
    expect(modelMessages).toContain("And last week?");

    const rows = await harness.db
      .select()
      .from(aiMessage)
      .where(
        and(
          eq(aiMessage.companyId, fixture.company.id),
          eq(aiMessage.conversationId, conversationId),
        ),
      );
    expect(rows).toHaveLength(4);
  });

  it("searches titles case-insensitively and rejects a malformed cursor", async () => {
    const token = "ask-token";
    const userId = await enrol({ email: "ask@example.com", role: "monitor", token });
    await createConversationWithMessage(
      harness.db,
      {
        companyId: fixture.company.id,
        userId,
        title: "Alpha Journeys",
        content: "hello",
        parts: [{ type: "text", text: "hello" }],
      },
      now,
    );
    await createConversationWithMessage(
      harness.db,
      {
        companyId: fixture.company.id,
        userId,
        title: "Beta Check-ins",
        content: "hello",
        parts: [{ type: "text", text: "hello" }],
      },
      now,
    );

    const search = await conversationsGet(
      request("/api/console/ask-ai/conversations?query=alpha", "GET", token),
    );
    expect(search.status).toBe(200);
    const searchBody = (await search.json()) as { items: Array<{ title: string }> };
    expect(searchBody.items.map((item) => item.title)).toEqual(["Alpha Journeys"]);

    const badCursor = await conversationsGet(
      request("/api/console/ask-ai/conversations?cursor=not-a-cursor", "GET", token),
    );
    expect(badCursor.status).toBe(400);
  });

  it("renames, validates titles, and deletes with message cascade", async () => {
    const token = "ask-token";
    const userId = await enrol({ email: "ask@example.com", role: "monitor", token });
    const created = await createConversationWithMessage(
      harness.db,
      {
        companyId: fixture.company.id,
        userId,
        title: "Old title",
        content: "hello",
        parts: [{ type: "text", text: "hello" }],
      },
      now,
    );
    const id = created.conversation.id;
    const params = { params: Promise.resolve({ conversationId: id }) };

    const renamed = await conversationPatch(
      request(`/api/console/ask-ai/conversations/${id}`, "PATCH", token, {
        title: "  New title  ",
      }),
      params,
    );
    expect(renamed.status).toBe(200);
    const renamedBody = (await renamed.json()) as {
      conversation: { title: string };
    };
    expect(renamedBody.conversation.title).toBe("New title");

    const tooLong = await conversationPatch(
      request(`/api/console/ask-ai/conversations/${id}`, "PATCH", token, {
        title: "x".repeat(101),
      }),
      params,
    );
    expect(tooLong.status).toBe(400);

    const removed = await conversationDelete(
      request(`/api/console/ask-ai/conversations/${id}`, "DELETE", token),
      params,
    );
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ ok: true });
    const remainingConversations = await harness.db
      .select()
      .from(aiConversation)
      .where(eq(aiConversation.id, id));
    expect(remainingConversations).toHaveLength(0);
    const remainingMessages = await harness.db
      .select()
      .from(aiMessage)
      .where(eq(aiMessage.conversationId, id));
    expect(remainingMessages).toHaveLength(0);
  });

  it("keeps conversations private to their owner and Company", async () => {
    const ownerToken = "owner-user-token";
    const ownerId = await enrol({ email: "ask@example.com", role: "monitor", token: ownerToken });
    const created = await createConversationWithMessage(
      harness.db,
      {
        companyId: fixture.company.id,
        userId: ownerId,
        title: "Private thread",
        content: "secret",
        parts: [{ type: "text", text: "secret" }],
      },
      now,
    );
    const id = created.conversation.id;
    const params = { params: Promise.resolve({ conversationId: id }) };

    const peerToken = "peer-token";
    await enrol({ email: "peer@example.com", role: "monitor", token: peerToken });
    const peerList = await conversationsGet(
      request("/api/console/ask-ai/conversations", "GET", peerToken),
    );
    const peerListBody = (await peerList.json()) as { items: unknown[] };
    expect(peerListBody.items).toEqual([]);
    expect(
      (
        await conversationGet(
          request(`/api/console/ask-ai/conversations/${id}`, "GET", peerToken),
          params,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await conversationPatch(
          request(`/api/console/ask-ai/conversations/${id}`, "PATCH", peerToken, {
            title: "Hijacked",
          }),
          params,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await conversationDelete(
          request(`/api/console/ask-ai/conversations/${id}`, "DELETE", peerToken),
          params,
        )
      ).status,
    ).toBe(404);

    const [otherCompany] = await harness.db
      .insert(company)
      .values({
        name: "Other Co",
        timeZone: "America/Edmonton",
        smsNumber: "+14035550101",
      })
      .returning();
    const otherCompanyId = otherCompany?.id ?? "";
    await harness.db.insert(authOrganization).values({
      id: otherCompanyId,
      name: "Other Co",
      slug: "other-co",
      createdAt: now,
      updatedAt: now,
    });
    const outsiderToken = "outsider-token";
    await enrol({
      email: "outsider@example.com",
      role: "monitor",
      token: outsiderToken,
      companyId: otherCompanyId,
    });
    expect(
      (
        await conversationGet(
          request(`/api/console/ask-ai/conversations/${id}`, "GET", outsiderToken),
          params,
        )
      ).status,
    ).toBe(404);
  });

  it("refuses empty, oversized and unknown-conversation prompts", async () => {
    const token = "ask-token";
    await enrol({ email: "ask@example.com", role: "monitor", token });

    const empty = await askAiPost(askPost(token, { prompt: "   " }));
    expect(empty.status).toBe(400);
    const oversized = await askAiPost(askPost(token, { prompt: "x".repeat(4_001) }));
    expect(oversized.status).toBe(413);

    const notConfigured = await askAiPost(askPost(token, { prompt: "Hi" }));
    expect(notConfigured.status).toBe(403);
    const availability = await askAiGet(
      request("/api/console/ask-ai", "GET", token),
    );
    expect(availability.status).toBe(200);
    expect(await availability.json()).toMatchObject({ enabled: false });

    await configureAi();
    const unknown = await askAiPost(
      askPost(token, {
        conversationId: "11111111-1111-4111-8111-111111111111",
        prompt: "Hi",
      }),
    );
    expect(unknown.status).toBe(404);
  });

});
