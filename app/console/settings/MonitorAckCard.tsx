"use client";

import {
  Button,
  Card,
  Group,
  NumberInput,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { saveSetting } from "@/components/send-json";
import { useCallback, useState } from "react";

import type { MonitorAcknowledgementJson } from "./types";

interface Props {
  readonly monitorAcknowledgement: MonitorAcknowledgementJson;
  readonly onSaved: () => Promise<void>;
}

/**
 * How long a Monitor has to acknowledge a delivered alert before Waycheck
 * escalates (Issue C2a). Starts after confirmed delivery; applies to new
 * windows only, never a deadline already armed.
 */
export function MonitorAckCard({ monitorAcknowledgement, onSaved }: Props) {
  const [value, setValue] = useState<number | string>(
    monitorAcknowledgement.timeoutMin,
  );
  const [saving, setSaving] = useState(false);

  const save = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setSaving(true);
      try {
        const saved = await saveSetting(
          "/api/console/settings/monitor-acknowledgement",
          { timeoutMin: Number(value) },
          "Monitor acknowledgement wait saved.",
        );
        if (saved) await onSaved();
      } finally {
        setSaving(false);
      }
    },
    [value, onSaved],
  );

  return (
    <Card withBorder p="lg">
      <Stack gap="sm">
        <Title order={2} size="h4">
          Monitor acknowledgement
        </Title>
        <Text size="sm" c="dimmed">
          How long a Monitor has to acknowledge a delivered alert before
          Waycheck calls the same person and then the next Fallback. The wait
          begins after confirmed delivery and applies to new windows; a deadline
          already armed is not changed.
        </Text>
        <form onSubmit={save}>
          <Group align="flex-end" gap="sm">
            <NumberInput
              label="Monitor acknowledgement wait (minutes)"
              min={monitorAcknowledgement.minMinutes}
              max={monitorAcknowledgement.maxMinutes}
              allowDecimal={false}
              value={value}
              onChange={setValue}
            />
            <Button type="submit" loading={saving} mb={2}>
              Save
            </Button>
          </Group>
        </form>
      </Stack>
    </Card>
  );
}
