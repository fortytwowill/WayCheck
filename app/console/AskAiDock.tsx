"use client";

import { APICallError, DefaultChatTransport } from "ai";
import { useChat } from "@ai-sdk/react";
import { Button, Drawer, Group, Stack, Text, Textarea } from "@mantine/core";
import { useEffect, useMemo, useRef, useState } from "react";

import { sendJson } from "@/components/send-json";

export function AskAiDock() {
  const [limits, setLimits] = useState<{ maxMessages: number; maxMessageChars: number } | null>(null);
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const [input, setInput] = useState("");
  const transport = useMemo(
    () => new DefaultChatTransport({ api: "/api/console/ask-ai", body: { companyId } }),
    [companyId],
  );
  const chat = useChat({
    transport,
    onFinish: ({ isAbort, isDisconnect, isError }) => {
      if (!isAbort && !isDisconnect && !isError) setInput("");
    },
  });
  const busy = chat.status === "submitted" || chat.status === "streaming";
  const handledError = useRef<Error | undefined>(undefined);

  const currentCompanyId = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    let latestRefresh = 0;
    const refresh = () => {
      const refreshId = ++latestRefresh;
      void sendJson<{ companyId: string; enabled: boolean; maxMessages: number; maxMessageChars: number }>("/api/console/ask-ai", "GET").then((sent) => {
        if (!active || refreshId !== latestRefresh) return;
        if (sent.ok && sent.body) {
          if (currentCompanyId.current !== null && currentCompanyId.current !== sent.body.companyId) {
            chat.setMessages([]);
            chat.clearError();
            setInput("");
          }
          currentCompanyId.current = sent.body.companyId;
          setCompanyId(sent.body.companyId);
        }
        if (sent.ok && sent.body?.enabled) {
          setLimits({ maxMessages: sent.body.maxMessages, maxMessageChars: sent.body.maxMessageChars });
        } else {
          setLimits(null);
          setOpened(false);
        }
      });
    };
    refresh();
    window.addEventListener("waycheck:ai-settings-saved", refresh);
    return () => {
      active = false;
      window.removeEventListener("waycheck:ai-settings-saved", refresh);
    };
  }, [chat.clearError, chat.setMessages]);

  const chatError = chat.error;
  const setMessages = chat.setMessages;

  useEffect(() => {
    if (!chatError) {
      handledError.current = undefined;
      return;
    }
    if (handledError.current === chatError) return;
    handledError.current = chatError;
    setMessages((messages) => {
      for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (messages[index]?.role === "user") return messages.slice(0, index);
      }
      return messages;
    });
  }, [chatError, setMessages]);

  if (!limits) return null;

  return (
    <>
      <Button
        aria-label="Open Ask AI"
        onClick={() => setOpened(true)}
        className="ask-ai-launcher"
      >
        Ask AI
      </Button>
      <Drawer opened={opened} onClose={() => setOpened(false)} title="Ask AI" position="right" size="md">
        <Stack h="calc(100dvh - 6rem)" justify="space-between">
          <Stack gap="sm" style={{ overflowY: "auto" }}>
            <Text size="sm" c="dimmed">
              Read-only answers use Console information available to your role. Check important details against the source. Conversations are not saved.
            </Text>
            {chat.messages.map((message) => {
              const text = message.parts
                .filter((part) => part.type === "text")
                .map((part) => part.text)
                .join("");
              return text ? (
                <Text key={message.id} style={{ whiteSpace: "pre-wrap" }}>
                  <strong>{message.role === "user" ? "You: " : "Ask AI: "}</strong>{text}
                </Text>
              ) : null;
            })}
            {chat.error && (
              <Text c="red">
                {APICallError.isInstance(chat.error) && chat.error.statusCode === 413
                  ? "Conversation or question is too long. Clear chat or shorten question."
                  : APICallError.isInstance(chat.error) && chat.error.statusCode === 429
                    ? "Too many questions. Try again shortly."
                    : "Ask AI could not finish that response. Try again."}
              </Text>
            )}
          </Stack>
          <Stack gap="xs">
            <Textarea
              label="Question"
              value={input}
              onChange={(event) => setInput(event.currentTarget.value)}
              maxLength={limits.maxMessageChars}
              disabled={busy}
              autosize
              minRows={2}
              maxRows={5}
            />
            <Group justify="space-between">
              <Button variant="subtle" onClick={() => { chat.setMessages([]); chat.clearError(); }} disabled={busy || chat.messages.length === 0}>
                Clear chat
              </Button>
              <Button
                onClick={() => {
                  const text = input.trim();
                  if (!text || busy || chat.messages.length >= limits.maxMessages) return;
                  void chat.sendMessage({ text });
                }}
                loading={busy}
                disabled={!input.trim() || busy || chat.messages.length >= limits.maxMessages}
              >
                Send
              </Button>
            </Group>
          </Stack>
        </Stack>
      </Drawer>
    </>
  );
}
