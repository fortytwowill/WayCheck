"use client";

import {
  Card,
  Group,
  NumberInput,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { saveSetting } from "@/components/send-json";
import { SaveButton } from "@/components/save-button";
import { useSavedFlash } from "@/components/use-saved-flash";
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
  const [saved, flash] = useSavedFlash();

  const save = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      setSaving(true);
      try {
        if (
          await saveSetting("/api/console/settings/monitor-acknowledgement", {
            timeoutMin: Number(value),
          })
        ) {
          flash();
          await onSaved();
        }
      } finally {
        setSaving(false);
      }
    },
    [value, onSaved, flash],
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
            <SaveButton saved={saved} type="submit" loading={saving} mb={2}>
              Save
            </SaveButton>
          </Group>
        </form>
      </Stack>
    </Card>
  );
}
