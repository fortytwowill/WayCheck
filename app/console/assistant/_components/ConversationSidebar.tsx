"use client";

import {
  ActionIcon,
  Button,
  Group,
  Menu,
  Modal,
  NavLink,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { EllipsisVertical } from "lucide-react";
import Link from "next/link";
import { useState, type FormEvent } from "react";

import type { AssistantConversationSummary } from "./useAssistantChat";

export function ConversationSidebar({
  conversations,
  activeId,
  query,
  onQueryChange,
  cursor,
  error,
  loaded,
  onNew,
  onLoadMore,
  onRename,
  onDelete,
}: {
  readonly conversations: readonly AssistantConversationSummary[];
  readonly activeId: string | null;
  readonly query: string;
  readonly onQueryChange: (value: string) => void;
  readonly cursor: string | null;
  readonly error: string | null;
  readonly loaded: boolean;
  readonly onNew: () => void;
  readonly onLoadMore: () => void;
  readonly onRename: (id: string, title: string) => Promise<boolean>;
  readonly onDelete: (id: string) => Promise<boolean>;
}) {
  const [renameTarget, setRenameTarget] = useState<AssistantConversationSummary | null>(null);
  const [renameTitle, setRenameTitle] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<AssistantConversationSummary | null>(null);
  const [saving, setSaving] = useState(false);

  const submitRename = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!renameTarget || renameTitle.trim() === "" || saving) return;
    setSaving(true);
    try {
      if (await onRename(renameTarget.id, renameTitle.trim())) setRenameTarget(null);
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || saving) return;
    setSaving(true);
    try {
      if (await onDelete(deleteTarget.id)) setDeleteTarget(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Stack gap="sm" p="xs">
      <Button variant="light" fullWidth onClick={onNew}>
        New chat
      </Button>
      <TextInput
        placeholder="Search conversations"
        aria-label="Search conversations"
        maxLength={100}
        value={query}
        onChange={(event) => onQueryChange(event.currentTarget.value)}
      />
      {error && (
        <Text size="xs" c="red" role="alert">
          {error}
        </Text>
      )}
      <Stack gap={2}>
        {conversations.map((conversation) => (
          <Group key={conversation.id} gap={2} wrap="nowrap">
            <NavLink
              component={Link}
              href={`/console/assistant/${conversation.id}`}
              label={conversation.title}
              active={conversation.id === activeId}
              style={{ flex: 1, minWidth: 0 }}
            />
            <Menu withinPortal position="bottom-end">
              <Menu.Target>
                <ActionIcon
                  variant="subtle"
                  size="sm"
                  aria-label={`Actions for ${conversation.title}`}
                >
                  <EllipsisVertical size={16} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  onClick={() => {
                    setRenameTarget(conversation);
                    setRenameTitle(conversation.title);
                  }}
                >
                  Rename
                </Menu.Item>
                <Menu.Item color="red" onClick={() => setDeleteTarget(conversation)}>
                  Delete
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        ))}
      </Stack>
      {loaded && conversations.length === 0 && (
        <Text size="sm" c="dimmed">
          {query.trim()
            ? "No conversations match your search."
            : "No conversations yet."}
        </Text>
      )}
      {cursor && (
        <Button variant="subtle" size="xs" onClick={onLoadMore}>
          Load more
        </Button>
      )}

      <Modal
        opened={renameTarget !== null}
        onClose={() => setRenameTarget(null)}
        title="Rename conversation"
      >
        <form onSubmit={submitRename}>
          <Stack gap="sm">
            <TextInput
              label="Conversation title"
              value={renameTitle}
              onChange={(event) => setRenameTitle(event.currentTarget.value)}
              maxLength={100}
              required
              data-autofocus
            />
            <Group justify="flex-end">
              <Button variant="subtle" type="button" onClick={() => setRenameTarget(null)}>
                Cancel
              </Button>
              <Button
                type="submit"
                loading={saving}
                disabled={renameTitle.trim() === ""}
              >
                Save
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>

      <Modal
        opened={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="Delete conversation"
      >
        <Stack gap="sm">
          <Text>Delete this conversation? This cannot be undone.</Text>
          <Group justify="flex-end">
            <Button variant="subtle" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button color="red" loading={saving} onClick={() => void confirmDelete()}>
              Delete
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
