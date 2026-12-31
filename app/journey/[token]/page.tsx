import { Alert, Card, Container, Group, Stack } from "@mantine/core";
import type { Metadata } from "next";

import { JOURNEY_CLOSED, JOURNEY_NOT_VALID } from "@/components/public-link-copy";
import { ThemeToggle } from "@/components/theme-toggle";
import { enterCompanyScope } from "@/server/db/client";
import { roadCondition, weatherCondition } from "@/server/db/schema";
import { findWebDeclaration } from "@/server/inbound/declaration-web";
import {
  MENTAL,
  PHYSICAL,
  ROAD_TEXT,
  WEATHER_TEXT,
} from "@/server/domain/risk-evaluation";
import { webContext } from "@/server/web-context";
import { findCredential } from "@/server/db/repo/credential";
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
  const context = webContext();
  const found = await findWebDeclaration(context, token);
  const aiDisclosure =
    found.kind === "open" &&
    (await findCredential(context.db, found.parties.company.id))?.aiEnabled === true;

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
              physical={PHYSICAL}
              mental={MENTAL}
              weather={weatherCondition.enumValues.map((v) => WEATHER_TEXT[v])}
              roads={roadCondition.enumValues.map((v) => ROAD_TEXT[v])}
              aiDisclosure={aiDisclosure}
            />
          ) : (
            <Alert color="red">
              {found.kind === "closed"
                ? JOURNEY_CLOSED
                : JOURNEY_NOT_VALID}
            </Alert>
          )}
        </Card>
      </Stack>
    </Container>
  );
}
