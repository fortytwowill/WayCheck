"use client";

import { Container, Stack } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useCallback, useEffect, useState } from "react";

import { ConsoleHeader } from "@/components/console-header";
import { LoadFailed } from "@/components/load-failed";
import { LoadingRows } from "@/components/loading-rows";
import { failureMessage, sendJson } from "@/components/send-json";

import { ContactListCard } from "./ContactListCard";
import { EmailCard } from "./EmailCard";
import { MessagingCard } from "./MessagingCard";
import { MonitorAckCard } from "./MonitorAckCard";
import { ServicesCard } from "./ServicesCard";
import { WatchdogCard } from "./WatchdogCard";
import type { SettingsJson } from "./types";

/**
 * The Settings page (`docs/adr/0001` + `SPEC.md` Company configuration):
 * per-Company messaging credentials and the Monitor and Approver lists.
 * Admin only — Monitors are refused server-side before anything renders.
 */

export function SettingsView() {
  const [loading, setLoading] = useState(true);
  const [refused, setRefused] = useState<string | null>(null);
  const [data, setData] = useState<SettingsJson | null>(null);

  const load = useCallback(async () => {
    const sent = await sendJson<SettingsJson & { error?: string }>(
      "/api/console/settings",
      "GET",
    );
    if (sent.ok && sent.body) {
      setData(sent.body);
      setRefused(null);
    } else {
      const message = failureMessage(
        sent.status,
        sent.body?.error,
        "The settings could not load.",
      );
      setRefused(message);
      // A failed reload after a save must not blank a page that already loaded.
      // One id, so a repeated Retry does not stack toasts.
      notifications.show({
        id: "settings-load-failed",
        color: "red",
        message,
        autoClose: false,
      });
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load]);

  const header = <ConsoleHeader title="Settings" canManage />;

  if (loading || !data) {
    return (
      <Container size="lg" py="xl">
        <Stack gap="lg">
          {header}
          <Stack gap="lg" maw={760} w="100%" mx="auto">
            {refused ? (
              <LoadFailed
                title="Settings could not load"
                message={refused}
                onRetry={() => {
                  setRefused(null);
                  void load();
                }}
              />
            ) : (
              <LoadingRows label="Loading settings" />
            )}
          </Stack>
        </Stack>
      </Container>
    );
  }

  return (
    <Container size="lg" py="xl">
      <Stack gap="lg">
        {header}

        {/* Cards read better narrow; the header keeps the Live Board's width so it does not jump between pages. */}
        <Stack gap="lg" maw={760} w="100%" mx="auto">
          <MessagingCard credentials={data.credentials} onSaved={load} />

          <EmailCard
            key={`${String(data.email.configured)}:${data.email.from ?? ""}`}
            email={data.email}
            onSaved={load}
          />

          <ServicesCard
            key={String(data.sources.roadBcEnabled)}
            sources={data.sources}
            onSaved={load}
          />

          <ContactListCard
            ladder="monitor"
            rows={data.monitorList}
            onChanged={load}
          />

          <ContactListCard
            ladder="approver"
            rows={data.approverList}
            onChanged={load}
          />

          <WatchdogCard
            key={data.watchdog.intervalSec}
            watchdog={data.watchdog}
            onSaved={load}
          />

          <MonitorAckCard
            key={data.monitorAcknowledgement.timeoutMin}
            monitorAcknowledgement={data.monitorAcknowledgement}
            onSaved={load}
          />
        </Stack>
      </Stack>
    </Container>
  );
}
