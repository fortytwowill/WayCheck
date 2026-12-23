"use client";

import { Button, Container, Group, Stack, Text, Title } from "@mantine/core";
import Link from "next/link";

import { WaycheckLogo } from "@/components/waycheck-logo";

export const CRASH_TITLE = "Something went wrong";
export const CRASH_MESSAGE =
  "Waycheck hit a problem showing this page. Try again, or go back to home.";

export function CrashContent({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <Container size={420} py="xl">
      <Stack align="center" gap="md">
        <WaycheckLogo state="missing" size={120} />
        <Title order={1} size="h2" ta="center">
          {CRASH_TITLE}
        </Title>
        <Text ta="center" c="dimmed">
          {CRASH_MESSAGE}
        </Text>
        <Group justify="center">
          <Button onClick={onRetry}>Try again</Button>
          <Button variant="default" component={Link} href="/">
            Back to home
          </Button>
        </Group>
      </Stack>
    </Container>
  );
}
