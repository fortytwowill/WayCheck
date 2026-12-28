import {
  Alert,
  Anchor,
  Box,
  Card,
  Container,
  Group,
  Stack,
  Text,
} from "@mantine/core";
import type { Metadata } from "next";
import NextImage from "next/image";
import Link from "next/link";

import {
  ENROL_EXPIRED,
  ENROL_NOT_VALID,
  ENROL_SUBMITTED,
  ENROL_USED,
} from "@/components/public-link-copy";
import { ThemeToggle } from "@/components/theme-toggle";
import { systemClock } from "@/server/clock";
import { hashEnrolmentToken } from "@/server/crypto/enrolment-token";
import { enterCompanyScope, setCompanyContext } from "@/server/db/client";
import { companyIdByEnrolmentTokenHash } from "@/server/db/repo/company-scope";
import { webContext } from "@/server/web-context";
import { findEnrolmentByTokenHash } from "@/server/db/repo/enrolment";
import { findCompanyById } from "@/server/db/repo/person";
import { withArticle } from "@/server/domain/enrolment";
import { EnrolForm } from "./EnrolForm";

/**
 * The page an enrolment link opens: no sign-in, the token in the URL is the
 * credential. A token that never existed, one an Admin cancelled and one an
 * Admin rejected all read the same, so the page does not say which people an
 * Admin invited.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Enrol" };

export default async function EnrolPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  enterCompanyScope();
  const { token } = await params;
  const { db } = webContext();
  const tokenHash = hashEnrolmentToken(token);
  const companyId = await companyIdByEnrolmentTokenHash(db, tokenHash);
  if (companyId) {
    setCompanyContext(companyId);
  }
  const row = companyId
    ? await findEnrolmentByTokenHash(db, tokenHash)
    : undefined;
  const company = row ? await findCompanyById(db, row.companyId) : undefined;

  let body: React.ReactNode;
  if (
    !row ||
    !company ||
    row.state === "cancelled" ||
    row.state === "rejected"
  ) {
    body = <Alert color="red">{ENROL_NOT_VALID}</Alert>;
  } else if (row.state === "submitted") {
    body = <Alert color="green">{ENROL_SUBMITTED}</Alert>;
  } else if (
    row.state === "approved" &&
    row.tokenExpiresAt.getTime() <= systemClock.now().getTime()
  ) {
    body = <Alert color="green">{ENROL_USED}</Alert>;
  } else if (row.state === "approved") {
    body =
      row.role === "traveller" ? (
        <Alert color="green">{`You are enrolled. Text JOURNEY to ${company.smsNumber} before you drive.`}</Alert>
      ) : (
        <Alert color="green">
          {`You are now ${withArticle(row.role)} for ${company.name}. `}
          <Anchor component={Link} href="/sign-in">
            Sign in to the Console
          </Anchor>
          {" with the email address you gave."}
        </Alert>
      );
  } else if (row.tokenExpiresAt.getTime() <= systemClock.now().getTime()) {
    body = <Alert color="red">{ENROL_EXPIRED}</Alert>;
  } else {
    body = (
      <EnrolForm
        token={token}
        companyName={company.name}
        phone={row.invitedPhone ?? ""}
        email={row.invitedEmail ?? ""}
        role={row.role}
      />
    );
  }

  return (
    <Container size="xs" py="xl">
      <Stack gap="md">
        <Group justify="flex-end">
          <ThemeToggle />
        </Group>
        <Card withBorder p={{ base: "md", sm: "xl" }} radius="md">
          {row && company && row.state === "invited" ? (
            body
          ) : (
            <Stack align="center" gap="md">
              <NextImage
                src="/icon.webp"
                alt="Waycheck"
                width={64}
                height={64}
                loading="eager"
              />
              {body}
            </Stack>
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
