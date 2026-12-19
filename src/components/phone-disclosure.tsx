"use client";

import { ActionIcon, Popover, Tooltip } from "@mantine/core";
import { IconPhone } from "@tabler/icons-react";
import { useState } from "react";

import { formatPhone } from "@/server/domain/phone";
import { PhoneLink } from "./phone-link";

/** A contact's phone number stays hidden until hovered or pressed. */
export function PhoneDisclosure({
  phone,
  name,
}: {
  readonly phone: string;
  readonly name: string;
}) {
  const [opened, setOpened] = useState(false);
  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      withinPortal
      trapFocus
      returnFocus
    >
      <Tooltip label={formatPhone(phone)} disabled={opened}>
        <Popover.Target>
          <ActionIcon
            type="button"
            variant="subtle"
            size="sm"
            aria-label={`Show phone number for ${name}`}
            onClick={() => setOpened((open) => !open)}
          >
            <IconPhone size={16} aria-hidden="true" />
          </ActionIcon>
        </Popover.Target>
      </Tooltip>
      <Popover.Dropdown>
        <PhoneLink phone={phone} />
      </Popover.Dropdown>
    </Popover>
  );
}
