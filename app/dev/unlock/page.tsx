import {
  Alert,
  Button,
  Container,
  Stack,
  TextInput,
  Title,
} from "@mantine/core";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";

import {
  devLogger,
  devToolsSessionFor,
  DEV_TOOLS_SESSION_COOKIE,
  requireDevToolsToken,
} from "@/dev/guard";
import { getConfig } from "@/server/config";

/**
 * Development console unlock (docs/DEVTOOLS.md). Disabled or production returns
 * 404. The form posts the local DEV_TOOLS_TOKEN to a module-level server action;
 * the action never closes over the secret and sets a host-only session cookie.
 */

export const dynamic = "force-dynamic";

interface DevUnlockPageProps {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

async function unlock(formData: FormData): Promise<void> {
  "use server";
  const config = getConfig();
  try {
    requireDevToolsToken(config);
  } catch {
    notFound();
  }
  const session = devToolsSessionFor(formData.get("token"), config);
  if (session === undefined) {
    devLogger().warn("dev tools unlock refused");
    redirect("/dev/unlock?denied=1");
  }
  (await cookies()).set(DEV_TOOLS_SESSION_COOKIE, session, {
    secure: true,
    httpOnly: true,
    sameSite: "strict",
    path: "/",
  });
  redirect("/dev");
}

export default async function DevUnlockPage({
  searchParams,
}: DevUnlockPageProps) {
  try {
    requireDevToolsToken();
  } catch {
    notFound();
  }

  const params = await searchParams;
  const denied = params.denied === "1";

  return (
    <Container size="xs" py="lg">
      <form action={unlock}>
        <Stack gap="md">
          <Title order={1}>Development tools</Title>
          {denied ? (
            <Alert color="red">Incorrect development tools token.</Alert>
          ) : null}
          <TextInput
            label="Development tools token"
            name="token"
            type="password"
            autoComplete="current-password"
            required
          />
          <Button type="submit" w="fit-content">
            Unlock
          </Button>
        </Stack>
      </form>
    </Container>
  );
}
