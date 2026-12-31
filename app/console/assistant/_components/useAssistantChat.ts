"use client";

import {
  parseJsonEventStream,
  readUIMessageStream,
  uiMessageChunkSchema,
  type UIMessage,
} from "ai";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { failureMessage, sendJson } from "@/components/send-json";

export interface AssistantConversationSummary {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
}

interface StoredMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly parts: readonly unknown[];
  readonly createdAt: string;
}

interface ConversationDetail {
  readonly conversation: AssistantConversationSummary;
  readonly messages: readonly StoredMessage[];
  readonly olderCursor: string | null;
  readonly error?: string;
}

interface ConversationList {
  readonly items: readonly AssistantConversationSummary[];
  readonly nextCursor: string | null;
  readonly error?: string;
}

interface MessagePage {
  readonly messages: readonly StoredMessage[];
  readonly olderCursor: string | null;
  readonly error?: string;
}

export interface AssistantAvailability {
  readonly companyId: string;
  readonly enabled: boolean;
  readonly maxMessages: number;
  readonly maxMessageChars: number;
}

function toUiMessage(row: StoredMessage): UIMessage {
  return {
    id: row.id,
    role: row.role,
    parts: (Array.isArray(row.parts)
      ? row.parts
      : [{ type: "text", text: row.content }]) as UIMessage["parts"],
  };
}

function sendErrorMessage(status: number, serverError?: string): string {
  if (serverError) return serverError;
  switch (status) {
    case 400:
    case 413:
      return "Each question must be 4000 characters or fewer.";
    case 403:
      return "Ask AI is not configured for this Company.";
    case 404:
      return "Conversation not found.";
    case 409:
      return "Company changed. Ask your question again.";
    case 429:
      return "Ask AI is receiving too many questions. Try again shortly.";
    default:
      return "Ask AI could not complete that request.";
  }
}

export function useAssistantChat(initialConversationId: string | null) {
  const router = useRouter();
  const [availability, setAvailability] = useState<AssistantAvailability | null>(null);
  const [messages, setMessages] = useState<UIMessage[]>([]);
  const [activeId, setActiveId] = useState<string | null>(initialConversationId);
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [conversations, setConversations] = useState<readonly AssistantConversationSummary[]>([]);
  const [conversationsCursor, setConversationsCursor] = useState<string | null>(null);
  const [conversationsError, setConversationsError] = useState<string | null>(null);
  const [conversationsLoaded, setConversationsLoaded] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const listQueryRef = useRef("");
  const listSeqRef = useRef(0);
  const refreshActiveRef = useRef(false);
  const refreshSeqRef = useRef(0);
  const currentCompanyRef = useRef<string | null>(null);
  const activeIdRef = useRef<string | null>(initialConversationId);

  const loadConversations = useCallback(
    async (options: { query?: string; cursor?: string | null; append?: boolean } = {}) => {
      const query = options.query ?? listQueryRef.current;
      const seq = ++listSeqRef.current;
      const params = new URLSearchParams();
      if (query.trim()) params.set("query", query);
      if (options.cursor) params.set("cursor", options.cursor);
      const queryString = params.toString();
      const sent = await sendJson<ConversationList>(
        `/api/console/ask-ai/conversations${queryString ? `?${queryString}` : ""}`,
        "GET",
      );
      if (seq !== listSeqRef.current) return;
      if (!sent.ok || !sent.body) {
        setConversationsError(
          failureMessage(sent.status, sent.body?.error, "Conversations could not load."),
        );
        setConversationsLoaded(true);
        return;
      }
      const page = sent.body;
      setConversationsError(null);
      setConversations((current) => {
        if (!options.append) return page.items;
        const seen = new Set(current.map((item) => item.id));
        return [...current, ...page.items.filter((item) => !seen.has(item.id))];
      });
      setConversationsCursor(page.nextCursor);
      setConversationsLoaded(true);
    },
    [],
  );

  const searchConversations = useCallback(
    async (query: string) => {
      listQueryRef.current = query;
      await loadConversations({ query, cursor: null, append: false });
    },
    [loadConversations],
  );

  const loadMoreConversations = useCallback(async () => {
    if (!conversationsCursor) return;
    await loadConversations({ cursor: conversationsCursor, append: true });
  }, [conversationsCursor, loadConversations]);

  const refreshSettings = useCallback(async () => {
    const seq = ++refreshSeqRef.current;
    const sent = await sendJson<AssistantAvailability>(
      "/api/console/ask-ai",
      "GET",
    );
    if (!refreshActiveRef.current || seq !== refreshSeqRef.current) return;
    if (!sent.ok || !sent.body) {
      setAvailability(null);
      return;
    }
    const body = sent.body;
    if (currentCompanyRef.current !== null && currentCompanyRef.current !== body.companyId) {
      abortRef.current?.abort();
      setMessages([]);
      setError(null);
      setStopped(false);
      setInput("");
      setActiveId(null);
      activeIdRef.current = null;
      if (window.location.pathname !== "/console/assistant") {
        router.replace("/console/assistant");
      }
    }
    currentCompanyRef.current = body.companyId;
    setAvailability(body);
  }, [router]);

  useEffect(() => {
    refreshActiveRef.current = true;
    const first = setTimeout(() => {
      void refreshSettings();
      void loadConversations({ query: "" });
    }, 0);
    const onSaved = () => void refreshSettings();
    window.addEventListener("waycheck:ai-settings-saved", onSaved);
    return () => {
      clearTimeout(first);
      refreshActiveRef.current = false;
      refreshSeqRef.current += 1;
      listSeqRef.current += 1;
      window.removeEventListener("waycheck:ai-settings-saved", onSaved);
    };
  }, [loadConversations, refreshSettings]);

  useEffect(() => {
    abortRef.current?.abort();
    if (!initialConversationId) return;
    let cancelled = false;
    void (async () => {
      const sent = await sendJson<ConversationDetail>(
        `/api/console/ask-ai/conversations/${initialConversationId}`,
        "GET",
      );
      if (cancelled) return;
      if (sent.status === 404) {
        router.replace("/console/assistant");
        return;
      }
      if (!sent.ok || !sent.body) {
        setError(
          failureMessage(sent.status, sent.body?.error, "The conversation could not load."),
        );
        return;
      }
      const detail = sent.body;
      setMessages(detail.messages.map(toUiMessage));
      setOlderCursor(detail.olderCursor);
    })();
    return () => {
      cancelled = true;
    };
  }, [initialConversationId, router]);

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const send = useCallback(
    async (rawPrompt: string) => {
      if (rawPrompt.trim() === "" || busy || !availability?.enabled) return;
      setInput("");
      setError(null);
      setStopped(false);
      setBusy(true);
      const assistantId = crypto.randomUUID();
      const userMessage: UIMessage = {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text: rawPrompt }],
      };
      const placeholder: UIMessage = { id: assistantId, role: "assistant", parts: [] };
      setMessages((current) => [...current, userMessage, placeholder]);
      const controller = new AbortController();
      abortRef.current = controller;
      let conversationId = activeIdRef.current;
      try {
        const response = await fetch("/api/console/ask-ai", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            companyId: availability.companyId,
            ...(conversationId ? { conversationId } : {}),
            prompt: rawPrompt,
          }),
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          const body = (await response.json().catch(() => ({}))) as { error?: string };
          if (response.status === 409) void refreshSettings();
          setError(sendErrorMessage(response.status, body.error));
          setMessages((current) => current.filter((message) => message.id !== assistantId));
          return;
        }
        const returnedId = response.headers.get("x-conversation-id");
        if (returnedId && returnedId !== conversationId) {
          conversationId = returnedId;
          activeIdRef.current = returnedId;
          setActiveId(returnedId);
          window.history.replaceState(null, "", `/console/assistant/${returnedId}`);
        }
        const chunks = parseJsonEventStream({
          stream: response.body,
          schema: uiMessageChunkSchema,
        }).pipeThrough(
          new TransformStream({
            transform(chunk, output) {
              if (!chunk.success) {
                output.error(chunk.error);
                return;
              }
              output.enqueue(chunk.value);
            },
          }),
        );
        for await (const uiMessage of readUIMessageStream({
          stream: chunks,
          terminateOnError: true,
        })) {
          setMessages((current) =>
            current.map((message) =>
              message.id === assistantId
                ? { ...message, parts: uiMessage.parts }
                : message,
            ),
          );
        }
      } catch (caught) {
        if (controller.signal.aborted) {
          setStopped(true);
        } else {
          setError("Ask AI could not finish that response. Try again.");
        }
        void caught;
      } finally {
        if (controller.signal.aborted) setStopped(true);
        setMessages((current) => {
          const target = current.find((message) => message.id === assistantId);
          if (!target) return current;
          const hasText = target.parts.some(
            (part) =>
              part.type === "text" &&
              "text" in part &&
              typeof part.text === "string" &&
              part.text.length > 0,
          );
          return hasText
            ? current
            : current.filter((message) => message.id !== assistantId);
        });
        if (abortRef.current === controller) abortRef.current = null;
        setBusy(false);
        void loadConversations({ query: listQueryRef.current });
      }
    },
    [availability, busy, loadConversations, refreshSettings],
  );

  const loadOlder = useCallback(async () => {
    const id = activeIdRef.current;
    if (!id || !olderCursor) return;
    const sent = await sendJson<MessagePage>(
      `/api/console/ask-ai/conversations/${id}?cursor=${encodeURIComponent(olderCursor)}`,
      "GET",
    );
    if (!sent.ok || !sent.body) {
      setError(
        failureMessage(sent.status, sent.body?.error, "Older messages could not load."),
      );
      return;
    }
    const page = sent.body;
    setMessages((current) => [...page.messages.map(toUiMessage), ...current]);
    setOlderCursor(page.olderCursor);
  }, [olderCursor]);

  const newChat = useCallback(() => {
    abortRef.current?.abort();
    activeIdRef.current = null;
    setActiveId(null);
    setMessages([]);
    setOlderCursor(null);
    setError(null);
    setStopped(false);
    setInput("");
    router.replace("/console/assistant");
  }, [router]);

  const rename = useCallback(async (id: string, title: string) => {
    const sent = await sendJson<{ conversation: AssistantConversationSummary; error?: string }>(
      `/api/console/ask-ai/conversations/${id}`,
      "PATCH",
      { title },
    );
    if (!sent.ok || !sent.body) {
      setConversationsError(
        failureMessage(sent.status, sent.body?.error, "The conversation could not be renamed."),
      );
      return false;
    }
    const renamed = sent.body.conversation;
    setConversations((current) =>
      current.map((item) => (item.id === id ? renamed : item)),
    );
    setConversationsError(null);
    return true;
  }, []);

  const remove = useCallback(
    async (id: string) => {
      const sent = await sendJson<{ ok: boolean; error?: string }>(
        `/api/console/ask-ai/conversations/${id}`,
        "DELETE",
      );
      if (!sent.ok) {
        setConversationsError(
          failureMessage(sent.status, sent.body?.error, "The conversation could not be deleted."),
        );
        return false;
      }
      setConversations((current) => current.filter((item) => item.id !== id));
      setConversationsError(null);
      if (activeIdRef.current === id) {
        abortRef.current?.abort();
        activeIdRef.current = null;
        setActiveId(null);
        setMessages([]);
        setOlderCursor(null);
        setError(null);
        setStopped(false);
        router.replace("/console/assistant");
      }
      return true;
    },
    [router],
  );

  const askSuggestion = useCallback((text: string) => {
    setInput(text);
  }, []);

  return useMemo(
    () => ({
      availability,
      messages,
      activeId,
      busy,
      stopped,
      error,
      olderCursor,
      input,
      setInput,
      conversations,
      conversationsCursor,
      conversationsError,
      conversationsLoaded,
      send,
      stop,
      loadOlder,
      newChat,
      rename,
      remove,
      searchConversations,
      loadMoreConversations,
      askSuggestion,
    }),
    [
      availability,
      messages,
      activeId,
      busy,
      stopped,
      error,
      olderCursor,
      input,
      conversations,
      conversationsCursor,
      conversationsError,
      conversationsLoaded,
      send,
      stop,
      loadOlder,
      newChat,
      rename,
      remove,
      searchConversations,
      loadMoreConversations,
      askSuggestion,
    ],
  );
}
