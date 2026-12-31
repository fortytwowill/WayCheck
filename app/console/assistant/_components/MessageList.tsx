"use client";

import { Alert, Button, Group, Stack, Text, ThemeIcon } from "@mantine/core";
import type { UIMessage } from "ai";
import { Sparkles } from "lucide-react";
import { useEffect, useRef } from "react";

import { ChatMarkdown } from "./ChatMarkdown";

const SUGGESTIONS = [
  "Which journeys are underway right now, and which ones need attention?",
  "How many journeys finished in the last 30 days?",
  "Which travellers have flagged check-ins?",
  "What incidents are open right now?",
] as const;

function textOf(message: UIMessage): string {
  return message.parts
    .filter(
      (part): part is { type: "text"; text: string } =>
        part.type === "text" && "text" in part && typeof part.text === "string",
    )
    .map((part) => part.text)
    .join("");
}

function MessageParts({ message, busy }: { readonly message: UIMessage; readonly busy: boolean }) {
  const texts = message.parts.filter(
    (part): part is { type: "text"; text: string } =>
      part.type === "text" && "text" in part && typeof part.text === "string",
  );
  if (texts.length === 0) {
    return busy ? (
      <Text size="sm" c="dimmed">
        Looking up Console information…
      </Text>
    ) : null;
  }
  return (
    <Stack gap="xs">
      {texts.map((part, index) => (
        <ChatMarkdown key={index} text={part.text} />
      ))}
    </Stack>
  );
}

export function MessageList({
  messages,
  busy,
  stopped,
  error,
  olderCursor,
  onLoadOlder,
  onSuggestion,
}: {
  readonly messages: readonly UIMessage[];
  readonly busy: boolean;
  readonly stopped: boolean;
  readonly error: string | null;
  readonly olderCursor: string | null;
  readonly onLoadOlder: () => void;
  readonly onSuggestion: (text: string) => void;
}) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const lastUserRef = useRef<HTMLDivElement | null>(null);
  const lastIdRef = useRef<string | null>(null);
  const lastMessage = messages[messages.length - 1];
  const lastUserId = [...messages].reverse().find((message) => message.role === "user")?.id;

  useEffect(() => {
    const last = messages[messages.length - 1];
    if (!last) {
      lastIdRef.current = null;
      return;
    }
    if (last.id !== lastIdRef.current) {
      lastIdRef.current = last.id;
      if (last.role === "assistant") {
        lastUserRef.current?.scrollIntoView({ block: "start" });
      } else {
        bottomRef.current?.scrollIntoView({ block: "end" });
      }
    } else if (last.role === "assistant" && last.parts.length > 0 && busy) {
      bottomRef.current?.scrollIntoView({ block: "end" });
    }
  }, [messages, busy]);

  if (messages.length === 0) {
    return (
      <Stack align="center" gap="md" py="md">
        <ThemeIcon size={48} radius="xl" variant="light">
          <Sparkles size={24} />
        </ThemeIcon>
        <Text ta="center">
          Ask about this Company&apos;s journeys, check-ins, alerts or reports. Answers are read-only.
        </Text>
        <Stack gap="xs" w="100%" maw="32rem">
          {SUGGESTIONS.map((suggestion) => (
            <Button
              key={suggestion}
              variant="default"
              h="auto"
              py="xs"
              px="sm"
              styles={{
                inner: { justifyContent: "flex-start" },
                label: { whiteSpace: "normal", textAlign: "left" },
              }}
              onClick={() => onSuggestion(suggestion)}
            >
              {suggestion}
            </Button>
          ))}
        </Stack>
      </Stack>
    );
  }

  return (
    <Stack gap="md" align="stretch">
      {olderCursor && (
        <Button variant="subtle" size="xs" onClick={onLoadOlder}>
          Load older messages
        </Button>
      )}
      {messages.map((message) => {
        if (message.role === "user") {
          return (
            <div
              key={message.id}
              ref={message.id === lastUserId ? lastUserRef : undefined}
              className="ask-ai-user-bubble"
            >
              {textOf(message)}
            </div>
          );
        }
        const isLastAssistant = message.id === lastMessage?.id;
        const hasText = textOf(message).length > 0;
        return (
          <Group key={message.id} align="flex-start" gap="sm" wrap="nowrap">
            <ThemeIcon variant="light" size="md" radius="xl">
              <Sparkles size={16} />
            </ThemeIcon>
            <div style={{ flex: 1, minWidth: 0 }}>
              {isLastAssistant && busy && !hasText ? (
                <Text size="sm" c="dimmed">
                  Looking up Console information…
                </Text>
              ) : (
                <MessageParts message={message} busy={busy} />
              )}
            </div>
          </Group>
        );
      })}
      {error && (
        <Alert color="red" role="alert">
          {error}
        </Alert>
      )}
      {stopped && !busy && (
        <Text size="sm" c="dimmed">
          Stopped.
        </Text>
      )}
      <div ref={bottomRef} />
    </Stack>
  );
}
