"use client";

import {
  Alert,
  Box,
  Button,
  Card,
  Container,
  Group,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { createAuthClient } from "better-auth/react";
import { magicLinkClient } from "better-auth/client/plugins";
import NextImage from "next/image";
import { useState, useSyncExternalStore, type FormEvent } from "react";

import { ThemeToggle } from "@/components/theme-toggle";

/**
 * Magic-link sign-in (`docs/adr/0004`): enter the work email, Waycheck emails
 * a one-use link, and the link opens the Console with that identity's roles.
 */

const authClient = createAuthClient({ plugins: [magicLinkClient()] });

// Never notifies: the address is fixed for the life of the page.
const subscribeNever = () => () => {};

export default function SignInPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Set by the Console gate when it was reached through a failed sign-in link.
  const linkFailed = useSyncExternalStore(
    subscribeNever,
    () => new URLSearchParams(window.location.search).get("link") === "failed",
    () => false,
  );

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await authClient.signIn.magicLink({
        email,
        callbackURL: "/console/live-board",
      });
      if (result.error) {
        setError(
          result.error.message ?? "That email could not be used. Try again.",
        );
        return;
      }
      setSent(true);
    } catch {
      setError(
        "The sign-in link could not be requested. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Container size={380} py="xl">
      <Stack gap="md">
        <Group justify="flex-end">
          <ThemeToggle />
        </Group>

        <Card withBorder p={{ base: "md", sm: "xl" }} radius="md">
          <Stack align="center" gap="xs" mb="md">
            <NextImage
              src="/icon.webp"
              alt="Waycheck"
              width={64}
              height={64}
              loading="eager"
            />
            <Title order={1} size="h2" ta="center">
              Sign in to Waycheck
            </Title>
          </Stack>

          {linkFailed && !sent && (
            <Alert
              color="yellow"
              title="That sign-in link did not work"
              mb="sm"
            >
              A sign-in link works once and expires shortly. Enter your email to
              get a new one.
            </Alert>
          )}

          {sent ? (
            <Stack gap="sm">
              <Alert color="green" title="Check your inbox">
                If {email} has Console access, a sign-in link is on its way. It
                works once and expires shortly.
              </Alert>
              <Button
                variant="subtle"
                size="compact-sm"
                onClick={() => setSent(false)}
              >
                Use a different email
              </Button>
            </Stack>
          ) : (
            <form onSubmit={submit}>
              <Stack gap="sm">
                <TextInput
                  label="Work email"
                  name="email"
                  placeholder="morgan@example.com"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.currentTarget.value)}
                  data-autofocus
                />
                {error && (
                  <Alert color="red" title="Sign-in problem">
                    {error}
                  </Alert>
                )}
                <Button type="submit" fullWidth loading={busy}>
                  Email me a sign-in link
                </Button>
              </Stack>
            </form>
          )}
        </Card>

        <Box ta="center">
          <Text size="xs" c="dimmed">
            Journey management by SMS or Prompted Call for people who travel by
            road.
          </Text>
        </Box>
      </Stack>
    </Container>
  );
}
