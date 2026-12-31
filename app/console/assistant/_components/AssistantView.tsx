"use client";

import {
  ActionIcon,
  Box,
  Button,
  Drawer,
  Group,
  Loader,
  Stack,
  Text,
  Textarea,
} from "@mantine/core";
import { Menu as MenuIcon, Square } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { ConsoleHeader } from "@/components/console-header";

import { ConversationSidebar } from "./ConversationSidebar";
import { MessageList } from "./MessageList";
import { useAssistantChat } from "./useAssistantChat";

export function AssistantView({
  canManage,
  initialConversationId,
}: {
  readonly canManage: boolean;
  readonly initialConversationId: string | null;
}) {
  const chat = useAssistantChat(initialConversationId);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [query, setQuery] = useState("");
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastQueryRef = useRef("");
  const searchConversations = chat.searchConversations;

  useEffect(() => {
    return () => clearTimeout(debounceRef.current ?? undefined);
  }, []);

  useEffect(() => {
    if (chat.availability?.enabled) composerRef.current?.focus();
  }, [chat.availability?.enabled, initialConversationId]);

  const changeQuery = useCallback(
    (value: string) => {
      setQuery(value);
      clearTimeout(debounceRef.current ?? undefined);
      debounceRef.current = setTimeout(() => {
        if (value === lastQueryRef.current) return;
        lastQueryRef.current = value;
        void searchConversations(value);
      }, 250);
    },
    [searchConversations],
  );

  const sidebar = (
    <ConversationSidebar
      conversations={chat.conversations}
      activeId={chat.activeId}
      query={query}
      onQueryChange={changeQuery}
      cursor={chat.conversationsCursor}
      error={chat.conversationsError}
      loaded={chat.conversationsLoaded}
      onNew={() => {
        setDrawerOpen(false);
        chat.newChat();
      }}
      onLoadMore={() => void chat.loadMoreConversations()}
      onRename={chat.rename}
      onDelete={chat.remove}
    />
  );

  const enabled = chat.availability?.enabled === true;

  return (
    <Box className="ask-ai-layout" px="md" py="md" style={{ display: "flex", flexDirection: "column" }}>
      <ConsoleHeader title="Ask AI" canManage={canManage} />
      <Box
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          marginTop: "var(--mantine-spacing-md)",
        }}
      >
        <Box
          visibleFrom="sm"
          style={{
            width: 280,
            flexShrink: 0,
            borderRight: "1px solid var(--mantine-color-default-border)",
            overflowY: "auto",
            paddingRight: "var(--mantine-spacing-sm)",
          }}
        >
          {sidebar}
        </Box>

        <Box
          style={{
            flex: 1,
            minWidth: 0,
            display: "flex",
            flexDirection: "column",
          }}
        >
          <Group hiddenFrom="sm" gap="xs" mb="xs">
            <ActionIcon
              variant="default"
              size="lg"
              aria-label="Conversations"
              onClick={() => setDrawerOpen(true)}
            >
              <MenuIcon size={18} />
            </ActionIcon>
          </Group>
          <Drawer
            opened={drawerOpen}
            onClose={() => setDrawerOpen(false)}
            position="left"
            title="Conversations"
          >
            {sidebar}
          </Drawer>

          <Box
            style={{
              flex: 1,
              minHeight: 0,
              overflowY: "auto",
              width: "100%",
              maxWidth: "48rem",
              margin: "0 auto",
              padding: "0 var(--mantine-spacing-xs)",
            }}
          >
            {chat.availability === null ? (
              <Group justify="center" py="xl">
                <Loader size="sm" />
              </Group>
            ) : !enabled ? (
              <Stack align="center" justify="center" gap="sm" h="100%" py="xl">
                <Text c="dimmed">Ask AI is not set up for this Company.</Text>
                {canManage && (
                  <Button component={Link} href="/console/settings" variant="light">
                    Set up Ask AI
                  </Button>
                )}
              </Stack>
            ) : (
              <MessageList
                messages={chat.messages}
                busy={chat.busy}
                stopped={chat.stopped}
                error={chat.error}
                olderCursor={chat.olderCursor}
                onLoadOlder={() => void chat.loadOlder()}
                onSuggestion={(text) => {
                  chat.askSuggestion(text);
                  composerRef.current?.focus();
                }}
              />
            )}
          </Box>

          {enabled && chat.availability && (
            <Box
              style={{
                width: "100%",
                maxWidth: "48rem",
                margin: "0 auto",
                paddingTop: "var(--mantine-spacing-sm)",
              }}
            >
              <Stack gap="xs">
                <Textarea
                  ref={composerRef}
                  aria-label="Question"
                  placeholder="Ask about journeys, check-ins, alerts or reports"
                  autosize
                  minRows={1}
                  maxRows={6}
                  maxLength={chat.availability.maxMessageChars}
                  value={chat.input}
                  onChange={(event) => chat.setInput(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      if (!chat.busy) void chat.send(chat.input);
                    }
                  }}
                />
                <Group justify="flex-end">
                  {chat.busy ? (
                    <Button
                      variant="light"
                      color="red"
                      leftSection={<Square size={12} />}
                      onClick={chat.stop}
                    >
                      Stop
                    </Button>
                  ) : (
                    <Button
                      disabled={chat.input.trim() === ""}
                      onClick={() => void chat.send(chat.input)}
                    >
                      Send
                    </Button>
                  )}
                </Group>
                <Text size="xs" c="dimmed">
                  Chat history is saved for this Company. Questions, and the Console
                  information needed to answer them, are sent to your Company&apos;s AI
                  provider.
                </Text>
              </Stack>
            </Box>
          )}
        </Box>
      </Box>
    </Box>
  );
}
