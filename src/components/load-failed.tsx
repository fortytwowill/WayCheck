"use client";

import { Alert, Button, Group, Text } from "@mantine/core";

/** A page's data did not load: what went wrong, and a way to ask again. */
export function LoadFailed({
  title,
  message,
  onRetry,
}: {
  readonly title: string;
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <Alert color="red" title={title}>
      <Group gap="sm">
        <Text size="sm">{message}</Text>
        <Button size="compact-sm" variant="light" onClick={onRetry}>
          Try again
        </Button>
      </Group>
    </Alert>
  );
}
