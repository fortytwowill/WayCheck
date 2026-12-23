"use client";

import { Button, Container, Group, Stack, Text, Title } from "@mantine/core";
import Link from "next/link";

import { useSignOut } from "@/components/sign-out-button";
import { WaycheckLogo } from "@/components/waycheck-logo";

/**
 * What a signed-in person sees on a Console page their role does not open. The
 * same two parts as the 404: `ForbiddenContent` draws, `ForbiddenView` reads
 * the sign-out state.
 */

export interface ForbiddenContentProps {
  readonly title: string;
  readonly message: string;
  /** Whether this account can open the Live Board. */
  readonly boardLink: boolean;
  readonly signingOut: boolean;
  readonly onSignOut: () => void;
}

export function ForbiddenContent({
  title,
  message,
  boardLink,
  signingOut,
  onSignOut,
}: ForbiddenContentProps) {
  return (
    <Container size={420} py="xl">
      <Stack align="center" gap="md">
        <WaycheckLogo state="missing" size={120} />
        <Title order={1} size="h2" ta="center">
          {title}
        </Title>
        <Text ta="center" c="dimmed">
          {message}
        </Text>
        <Group justify="center">
          {boardLink && (
            <Button component={Link} href="/console/live-board">
              Back to the Live Board
            </Button>
          )}
          <Button
            variant={boardLink ? "default" : "filled"}
            loading={signingOut}
            onClick={onSignOut}
          >
            Sign out
          </Button>
        </Group>
      </Stack>
    </Container>
  );
}

export function ForbiddenView({
  title,
  message,
  boardLink = false,
}: {
  readonly title: string;
  readonly message: string;
  readonly boardLink?: boolean;
}) {
  const { busy, signOut } = useSignOut();
  return (
    <ForbiddenContent
      title={title}
      message={message}
      boardLink={boardLink}
      signingOut={busy}
      onSignOut={() => void signOut()}
    />
  );
}
