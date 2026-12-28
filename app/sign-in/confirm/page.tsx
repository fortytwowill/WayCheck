import { Button, Card, Container, Stack, Text, Title } from "@mantine/core";
import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { systemClock } from "@/server/clock";
import { emailOfSignInLink } from "@/server/sign-in-link";
import { webContext } from "@/server/web-context";

/**
 * Where a sign-in link leads in a browser that did not ask for it: another device,
 * or somebody else's link. It names the account before anyone is signed in to it.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Confirm sign-in",
  // The address holds the link's token. The form still has to say where it came from.
  referrer: "same-origin",
};

export default async function ConfirmSignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (typeof value === "string") query.set(key, value);
  }
  const email = await emailOfSignInLink(
    webContext().config,
    query.get("token"),
    systemClock.now(),
  );
  if (!email) redirect("/sign-in?link=failed");

  return (
    <Container size={380} py="xl">
      <Card withBorder p={{ base: "md", sm: "xl" }} radius="md">
        <form method="post" action={`/api/sign-in/confirm?${query.toString()}`}>
          <Stack gap="md">
            <Title order={1} size="h2" ta="center">
              Sign in to Waycheck
            </Title>
            <Text>
              This link signs you in as <strong>{email}</strong>. Continue only
              if that is your email and you asked for the link.
            </Text>
            <Button type="submit" fullWidth>
              Sign in
            </Button>
          </Stack>
        </form>
      </Card>
    </Container>
  );
}
