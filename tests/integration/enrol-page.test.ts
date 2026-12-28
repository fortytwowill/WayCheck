import { MantineProvider } from "@mantine/core";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { resetConfigCache } from "@/server/config";
import {
  hashEnrolmentToken,
  newEnrolmentToken,
} from "@/server/crypto/enrolment-token";
import { authUser, enrolment } from "@/server/db/schema";

import EnrolPage from "../../app/enrol/[token]/page";
import {
  createHarness,
  seedFixture,
  testDbUrl,
  truncateAll,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: a used enrolment link shows no email, and nothing about the person
 *     once the link's days are over
 *   fails_when: the page names the sign-in email, or still names the role or the
 *     Company after the link expired
 *   no_claim: does not cover the form or a browser
 */

const NOW = new Date("2026-07-15T16:00:00.000Z");
const savedDatabaseUrl = process.env.DATABASE_URL;
let harness: Harness;
let token = "";

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  process.env.DATABASE_URL = testDbUrl();
  resetConfigCache();
  harness = createHarness(NOW);
  await truncateAll(harness.db);
  const { company, monitor } = await seedFixture(harness.db);
  await harness.db.insert(authUser).values({
    id: "admin",
    name: "Admin",
    email: "admin@example.com",
    createdAt: NOW,
    updatedAt: NOW,
  });
  token = newEnrolmentToken().token;
  await harness.db.insert(enrolment).values({
    companyId: company.id,
    role: "monitor",
    state: "approved",
    name: "Casey",
    phone: "+14035550145",
    consentedAt: NOW,
    dutiesAcceptedAt: NOW,
    submittedAt: NOW,
    personId: monitor.id,
    email: "casey@example.com",
    invitedEmail: "casey@example.com",
    tokenHash: hashEnrolmentToken(token),
    tokenExpiresAt: new Date(NOW.getTime() + 60_000),
    invitedByUserId: "admin",
    linkSentAt: NOW,
  });
});

afterAll(() => {
  vi.useRealTimers();
  process.env.DATABASE_URL = savedDatabaseUrl;
  resetConfigCache();
});

const page = async () =>
  renderToStaticMarkup(
    createElement(
      MantineProvider,
      null,
      await EnrolPage({ params: Promise.resolve({ token }) }),
    ),
  );

describe("the link of an approved enrolment", () => {
  it("names the role but not the email, and nothing after it expires", async () => {
    const html = await page();
    expect(html).toContain("You are now a Monitor for Test Co");
    expect(html).not.toContain("casey@example.com");

    await harness.db
      .update(enrolment)
      .set({ tokenExpiresAt: NOW })
      .where(eq(enrolment.tokenHash, hashEnrolmentToken(token)));
    const later = await page();
    expect(later).toContain("This link has already been used.");
    expect(later).not.toMatch(/Monitor for|Test Co|casey@/);
  });
});
