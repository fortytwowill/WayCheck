import { Alert, Card, Container, Group, Stack } from "@mantine/core";
import type { Metadata } from "next";

import { ThemeToggle } from "@/components/theme-toggle";
import { enterCompanyScope } from "@/server/db/client";
import { findWebDeclaration } from "@/server/inbound/declaration-web";
import { webContext } from "@/server/web-context";
import { JourneyForm } from "./JourneyForm";

/**
 * The page a declaration link opens: no sign-in, the signed token in the URL is
 * the credential.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Declare a Journey",
  referrer: "no-referrer",
};

export default async function JourneyPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  enterCompanyScope();
  const { token } = await params;
  const found = await findWebDeclaration(webContext(), token);

  return (
    <Container size="xs" py="xl">
      <Stack gap="md">
        <Group justify="flex-end">
          <ThemeToggle />
        </Group>
        <Card withBorder p={{ base: "md", sm: "xl" }} radius="md">
          {found.kind === "open" ? (
            <JourneyForm
              token={token}
              zone={found.parties.company.timeZone}
              startPoint={found.parties.journey.startPoint ?? ""}
              destination={found.parties.journey.destination ?? ""}
            />
          ) : (
            <Alert color="red">
              {found.kind === "closed"
                ? "This link has been used or has expired. Text JOURNEY to start again."
                : "This link is not valid."}
            </Alert>
          )}
        </Card>
      </Stack>
    </Container>
  );
}
