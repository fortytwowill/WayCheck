"use client";

import { Button, Card, Group, PasswordInput, Select, Stack, Switch, Text, TextInput, Title } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useCallback, useState } from "react";

import { saveSetting, sendJson } from "@/components/send-json";
import { SaveButton } from "@/components/save-button";
import { useSavedFlash } from "@/components/use-saved-flash";

import type { AiSettingsJson } from "./types";

interface Props {
  readonly ai: AiSettingsJson;
  readonly onSaved: () => Promise<void>;
}

export function AiCard({ ai, onSaved }: Props) {
  const [enabled, setEnabled] = useState(ai.enabled);
  const [provider, setProvider] = useState<"anthropic" | "openai_compatible">(ai.provider ?? "anthropic");
  const [model, setModel] = useState(ai.model ?? "claude-sonnet-4-5");
  const [baseUrl, setBaseUrl] = useState(ai.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saved, flash] = useSavedFlash();
  const changed = enabled !== ai.enabled ||
    provider !== (ai.provider ?? "anthropic") ||
    model.trim() !== (ai.model ?? "claude-sonnet-4-5") ||
    (provider === "openai_compatible" && baseUrl.trim() !== (ai.baseUrl ?? "")) ||
    Boolean(apiKey.trim());

  const save = useCallback(async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    try {
      const body = { enabled, provider, model: model.trim(), baseUrl: baseUrl.trim(), ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) };
      if (await saveSetting("/api/console/settings/ai", body)) {
        setApiKey("");
        flash();
        window.dispatchEvent(new Event("waycheck:ai-settings-saved"));
        await onSaved();
      }
    } finally {
      setSaving(false);
    }
  }, [enabled, provider, model, baseUrl, apiKey, flash, onSaved]);

  const test = useCallback(async () => {
    setTesting(true);
    try {
      const sent = await sendJson<{ ok: boolean; detail: string }>("/api/console/settings/ai/test", "POST", {});
      notifications.show({
        color: sent.ok && sent.body?.ok ? "green" : "red",
        message: sent.body?.detail ?? "Could not connect to the AI provider.",
      });
    } finally {
      setTesting(false);
    }
  }, []);

  return (
    <Card withBorder p="lg">
      <Stack gap="sm">
        <Title order={2} size="h4">Ask AI</Title>
        <Text size="sm" c="dimmed">Company-configured assistant. It can read Console information available to your role, but cannot change records. Conversations are saved for this Company and visible to the Console user who started them.</Text>
        <form onSubmit={save}>
          <Stack gap="sm">
            <Select label="Provider" data={[{ value: "anthropic", label: "Anthropic" }, { value: "openai_compatible", label: "OpenAI-compatible endpoint" }]} value={provider} onChange={(value) => { if (value === "anthropic" || value === "openai_compatible") setProvider(value); }} />
            <TextInput label="Model" value={model} onChange={(event) => setModel(event.currentTarget.value)} required maxLength={200} />
            {provider === "openai_compatible" && <TextInput label="Endpoint URL" description="HTTPS only. Public hosts only; redirects are rejected." value={baseUrl} onChange={(event) => setBaseUrl(event.currentTarget.value)} required />}
            <PasswordInput label="API key" description={ai.hasKey ? "A key is saved. Leave blank to keep it while the provider and endpoint stay unchanged." : "Saved encrypted for this Company."} autoComplete="new-password" value={apiKey} onChange={(event) => setApiKey(event.currentTarget.value)} />
            <Switch label="Enable Ask AI" checked={enabled} onChange={(event) => setEnabled(event.currentTarget.checked)} />
            <Group justify="space-between">
              <Button type="button" variant="light" loading={testing} disabled={!ai.ready || changed} onClick={() => void test()}>Test connection</Button>
              <SaveButton type="submit" loading={saving} saved={saved}>Save AI settings</SaveButton>
            </Group>
          </Stack>
        </form>
      </Stack>
    </Card>
  );
}
