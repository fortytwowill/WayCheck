import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  INVITATIONS_PER_COMPANY_MAX,
  INVITATIONS_PER_PERSON_MAX,
  resetConfigCache,
} from "@/server/config";
import { openContact } from "@/server/crypto/field-seal";
import { getDb, runWithCompanyContext } from "@/server/db/client";
import { resolveBoardAccess } from "@/server/console/access";
import {
  cancelEnrolment,
  duplicatePhoneMessage,
  decideEnrolment,
  sendInvitation,
  removeTraveller,
  submitEnrolment,
  updateTraveller,
} from "@/server/console/enrolment";
import { transitionEnrolment } from "@/server/db/repo/enrolment";
import {
  claimForSending,
  markFailed,
  releaseForRetry,
} from "@/server/db/repo/message-log";
import { createDeclaring } from "@/server/db/repo/journey";
import {
  authMember,
  authOrganization,
  authUser,
  company,
  enrolment,
  fallback,
  journey,
  messageLog,
  person,
  type PersonRole,
} from "@/server/db/schema";
import { handleInbound } from "@/server/inbound/handle-inbound";
import { runMessageSend } from "@/server/jobs/handlers/message-send";

import { GET as journeyRoute } from "../../app/api/console/journeys/[journeyId]/route";
import { DELETE as removeContact } from "../../app/api/console/contacts/route";
import {
  GET as listRoute,
  POST as invitePost,
} from "../../app/api/console/travellers/route";
import { POST as enrolRoute } from "../../app/api/enrol/[token]/route";
import {
  createHarness,
  seedFixture,
  testDbUrl,
  truncateAll,
  type Harness,
} from "./support/harness";
import { insertSession, sessionCookie } from "./support/session";

/**
 * card:
 *   protects: Enrolment, the only way a person becomes a Traveller, Monitor or
 *     Approver. A number texts Waycheck only after an Admin has invited it, the
 *     person has sent their details and an Admin has approved; removal closes
 *     the door again. A Monitor or Approver also gets a Console login at the
 *     role they were invited as, and loses it when removed from the list, but
 *     an Admin's login is never touched
 *   fails_when: an unapproved or removed number is answered, an invitation text
 *     does not reach a number nobody has enrolled yet, a link works after it
 *     expires, is replaced or is cancelled, an approval or rejection can be
 *     decided twice, a removed Traveller is not re-enrolled onto their old row,
 *     a Monitor or Approver is approved without the duties tick, lands on the
 *     wrong list or login role, keeps their login after removal, an Admin
 *     approved as a Monitor loses their Admin login, or the Console routes
 *     answer the wrong person
 *   no_claim: does not cover the pages, real email or SMS delivery (the
 *     FakeGateway and the recording mailer stand in), or Mantine rendering
 */

let harness: Harness;
vi.mock("@/server/web-deps", () => ({ webDeps: async () => appDeps() }));

const savedDatabaseUrl = process.env.DATABASE_URL;
afterAll(() => {
  vi.useRealTimers();
  process.env.DATABASE_URL = savedDatabaseUrl;
  resetConfigCache();
});

let fixture: Awaited<ReturnType<typeof seedFixture>>;
const now = new Date("2026-07-15T18:00:00.000Z");
const ADMIN = "auth-admin";
const NEW_PHONE = "+14035550120";

const FORM = {
  name: "Riley Rookie",
  phone: "403 555 0120",
  email: "Riley@Example.com",
  emergencyContactName: "Sam Rookie",
  emergencyContactPhone: "403 555 0199",
  emergencyContactRelationship: "Spouse",
  consent: true,
};

async function addUser(id: string, role: string, token: string): Promise<void> {
  await harness.db.insert(authUser).values({
    id,
    name: id,
    email: `${id === ADMIN ? "admin" : id}@example.com`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
  await harness.db.insert(authMember).values({
    id: `member-${id}`,
    organizationId: fixture.company.id,
    userId: id,
    role,
    createdAt: now,
  });
  await insertSession(harness.db, {
    id: `session-${id}`,
    token,
    expiresAt: new Date(now.getTime() + 60 * 60_000),
    createdAt: now,
    updatedAt: now,
    userId: id,
  });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  process.env.DATABASE_URL = testDbUrl();
  resetConfigCache();
  harness = createHarness(now);
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
  await harness.db.insert(authOrganization).values({
    id: fixture.company.id,
    name: fixture.company.name,
    slug: "test-co",
    createdAt: now,
    updatedAt: now,
  });
  await addUser(ADMIN, "admin", "admin-token");
});

const invite = (role: PersonRole, phone: string | null, email: string | null) =>
  sendInvitation(harness.deps, {
    companyId: fixture.company.id,
    userId: ADMIN,
    role,
    phone,
    email,
  });

const submit = (token: string, raw: unknown = FORM) =>
  submitEnrolment(harness.deps, { token, raw });

/** The harness on the app's own login, as the web process runs it. */
const appDeps = () => ({ ...harness.deps, db: getDb(testDbUrl()).db });

// Approval gives a Console login, which the database allows in the current Company only.
const decide = (enrolmentId: string, decision: "approve" | "reject") =>
  runWithCompanyContext(fixture.company.id, () =>
    decideEnrolment(appDeps(), {
      companyId: fixture.company.id,
      userId: ADMIN,
      enrolmentId,
      decision,
    }),
  );

const TOKEN = /\/enrol\/([A-Za-z0-9_-]+)/;

async function invitationRows() {
  return harness.db
    .select()
    .from(messageLog)
    .where(eq(messageLog.purpose, "enrolment_invitation"));
}

/** Every token any invitation text carried, so a resend's new one is the difference. */
async function smsTokens(): Promise<string[]> {
  const rows = await invitationRows();
  return rows
    .map((r) => TOKEN.exec(r.body)?.[1])
    .filter((t): t is string => t !== undefined);
}

/** Invites a phone and returns the one link that was not there before. */
async function inviteForToken(
  phone = NEW_PHONE,
  role: PersonRole = "traveller",
  email: string | null = null,
) {
  const before = await smsTokens();
  const outcome = await invite(role, phone, email);
  if (outcome.kind === "conflict") throw new Error(outcome.message);
  const [token] = (await smsTokens()).filter((t) => !before.includes(t));
  if (!token) throw new Error("the invitation text carried no new link");
  return { outcome, token };
}

async function enrolledAndApproved() {
  const { outcome, token } = await inviteForToken();
  await submit(token);
  const approved = await decide(outcome.enrolmentId, "approve");
  if (approved.kind !== "approved") throw new Error("expected approval");
  return {
    enrolmentId: outcome.enrolmentId,
    personId: approved.personId,
    token,
  };
}

async function enrolmentRow(id: string) {
  const [row] = await harness.db
    .select()
    .from(enrolment)
    .where(eq(enrolment.id, id));
  return openContact(harness.config, row!);
}

async function personByPhone(phone: string) {
  const [row] = await harness.db
    .select()
    .from(person)
    .where(eq(person.phone, phone));
  return row && openContact(harness.config, row);
}

/** Waits until this many other connections are queued behind a lock this test holds. */
async function untilBlocked(count = 1): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    const [row] = await harness.db.execute<{ waiting: number }>(
      sql`select count(*)::int as waiting from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'`,
    );
    if ((row?.waiting ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("nothing waited for the lock");
}

const inbound = (from: string, body: string, providerSid: string) =>
  handleInbound(harness.deps, {
    to: fixture.company.smsNumber,
    from,
    body,
    providerSid,
  });

describe("inviting", () => {
  it("texts a number nobody has enrolled and emails the address with the same link", async () => {
    const outcome = await invite(
      "traveller",
      NEW_PHONE,
      "new.traveller@example.com",
    );
    expect(outcome).toMatchObject({
      kind: "invited",
      smsQueued: true,
      emailSent: true,
    });

    const rows = await invitationRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      personId: null,
      toPhone: NEW_PHONE,
      status: "pending",
    });

    await runMessageSend(harness.deps, { messageId: rows[0]!.id });
    expect(harness.gateway.sent[0]?.to).toBe(NEW_PHONE);

    expect(harness.mailer.sent).toHaveLength(1);
    expect(harness.mailer.sent[0]?.to).toBe("new.traveller@example.com");
    expect(TOKEN.exec(harness.mailer.sent[0]!.text)?.[1]).toBe(
      TOKEN.exec(rows[0]!.body)?.[1],
    );
  });

  // protects: a stored text is not a working link once its sending is over
  // fails_when: a sent or failed row keeps the token, the text that goes out
  //   lacks it, or a row still waiting for a retry loses it
  it("drops the link from the row once the text is sent or given up on", async () => {
    await invite("traveller", NEW_PHONE, null);
    await invite("traveller", "+14035550777", null);
    const [first, second] = await invitationRows();
    const links = [TOKEN.exec(first!.body)?.[0], TOKEN.exec(second!.body)?.[0]];

    const claim = await claimForSending(harness.db, second!.id, now);
    await releaseForRetry(harness.db, claim!, "busy", now);
    expect((await invitationRows()).map((r) => r.body).join()).toContain(
      links[1],
    );

    await runMessageSend(harness.deps, { messageId: first!.id });
    const again = await claimForSending(harness.db, second!.id, now);
    await markFailed(harness.db, again!, "refused", now);

    expect(harness.gateway.sent[0]?.body).toContain(links[0]);
    for (const row of await invitationRows()) {
      expect(row.body).toContain("/enrol/[removed]");
      expect(row.body).not.toMatch(TOKEN);
    }
  });

  it("sends a fresh link on a second invitation and kills the old one", async () => {
    const first = await inviteForToken();
    const second = await inviteForToken();
    expect(second.outcome.kind).toBe("resent");
    expect(second.outcome.enrolmentId).toBe(first.outcome.enrolmentId);

    expect(await invitationRows()).toHaveLength(2);
    expect(await submit(first.token)).toEqual({ kind: "not_found" });
    expect(await submit(second.token)).toEqual({ kind: "submitted" });
  });

  // protects: an Admin who corrects the number or email of an open invitation sends the link to the corrected one
  // fails_when: the old number or email gets the new link, or the form is filled in with it
  // no_claim: does not cover a request that names only one of the two, which keeps the other as it was
  it("sends a corrected invitation to the corrected number and email", async () => {
    const wrongPhone = "+14035550131";
    const first = await invite("traveller", wrongPhone, "riley@example.com");
    const byEmail = await invite("traveller", NEW_PHONE, "riley@example.com");
    const byPhone = await invite("traveller", NEW_PHONE, "rookie@example.com");
    if (first.kind === "conflict" || byPhone.kind === "conflict")
      throw new Error("expected invitations");
    expect([byEmail.kind, byPhone.kind]).toEqual(["resent", "resent"]);

    expect((await invitationRows()).map((row) => row.toPhone).sort()).toEqual(
      [NEW_PHONE, NEW_PHONE, wrongPhone].sort(),
    );
    expect(harness.mailer.sent.map((mail) => mail.to)).toEqual([
      "riley@example.com",
      "riley@example.com",
      "rookie@example.com",
    ]);
    expect(await enrolmentRow(first.enrolmentId)).toMatchObject({
      invitedPhone: NEW_PHONE,
      invitedEmail: "rookie@example.com",
    });
  });

  it("refuses a number or email somebody already holds, and a person who already replied", async () => {
    expect(await invite("traveller", fixture.monitor.phone, null)).toEqual({
      kind: "conflict",
      message: duplicatePhoneMessage(fixture.monitor.phone, "Morgan Monitor"),
    });

    await harness.db
      .update(person)
      .set({ email: "Taylor@Example.com" })
      .where(eq(person.id, fixture.traveller.id));
    expect(await invite("traveller", null, "taylor@example.com")).toEqual({
      kind: "conflict",
      message:
        "taylor@example.com already belongs to the Traveller Taylor Traveller.",
    });

    const { token } = await inviteForToken();
    await submit(token);
    expect(await invite("traveller", NEW_PHONE, null)).toEqual({
      kind: "conflict",
      message: "This person has already sent their details. Review them below.",
    });
  });
});

describe("submitting the form", () => {
  it("records the details, tells the inviter, and refuses a second submit", async () => {
    const { outcome, token } = await inviteForToken();
    expect(await submit(token)).toEqual({ kind: "submitted" });

    const row = await enrolmentRow(outcome.enrolmentId);
    expect(row).toMatchObject({
      state: "submitted",
      name: "Riley Rookie",
      phone: NEW_PHONE,
      email: "riley@example.com",
      emergencyContactName: "Sam Rookie",
      emergencyContactPhone: "+14035550199",
      emergencyContactRelationship: "Spouse",
    });
    expect(row.consentedAt).not.toBeNull();
    expect(harness.mailer.sent.at(-1)).toMatchObject({
      to: "admin@example.com",
      subject: "Riley Rookie sent their Waycheck enrolment",
    });

    expect(await submit(token)).toEqual({ kind: "already_submitted" });
  });

  it("refuses a link after seven days", async () => {
    const { token } = await inviteForToken();
    harness.clock.advanceMinutes(7 * 24 * 60 + 1);
    expect(await submit(token)).toEqual({ kind: "expired" });
  });

  it("refuses a number an enrolled person already holds, and an emergency number equal to their own", async () => {
    const { token } = await inviteForToken();
    expect(
      await submit(token, { ...FORM, phone: fixture.monitor.phone }),
    ).toEqual({
      kind: "conflict",
      message:
        "This number is already enrolled with Waycheck. Contact your Admin.",
    });
    expect(
      await submit(token, { ...FORM, emergencyContactPhone: FORM.phone }),
    ).toEqual({
      kind: "invalid",
      message: "Your emergency contact needs a different number from yours.",
    });
  });
});

describe("trying the form many times", () => {
  // protects: whoever holds one link cannot look up which numbers and emails the Company has
  // fails_when: the form keeps answering after five sets of details in a day
  // no_claim: the count is kept by one web process and starts again with it
  it("stops answering a link after five tries in a day", async () => {
    const { token } = await inviteForToken();
    const kinds: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      kinds.push(
        (await submit(token, { ...FORM, phone: fixture.monitor.phone })).kind,
      );
    }
    expect(kinds).toEqual([...Array<string>(5).fill("conflict"), "too_many"]);
    expect((await submit(token)).kind).toBe("too_many");

    // The refusal says to contact the Admin, so the link they send next has to work.
    const resent = await inviteForToken();
    expect(await submit(resent.token)).toEqual({ kind: "submitted" });

    // A mistake in the form is not a try, and another link has its own count.
    const other = await inviteForToken("+14035550131");
    for (let i = 0; i < 6; i += 1) {
      expect((await submit(other.token, { ...FORM, name: "" })).kind).toBe(
        "invalid",
      );
    }
    expect(await submit(other.token)).toEqual({ kind: "submitted" });
  });
});

describe("the access gate", () => {
  it("answers nobody until approval, then lets the Traveller declare a Journey", async () => {
    const { outcome, token } = await inviteForToken();
    expect(await inbound(NEW_PHONE, "JOURNEY", "SM1")).toEqual({
      handled: false,
      reason: "unknown_sender",
    });

    await submit(token);
    expect(await inbound(NEW_PHONE, "JOURNEY", "SM2")).toEqual({
      handled: false,
      reason: "unknown_sender",
    });

    await decide(outcome.enrolmentId, "approve");
    expect(await inbound(NEW_PHONE, "JOURNEY", "SM3")).toMatchObject({
      handled: true,
    });
    const riley = await personByPhone(NEW_PHONE);
    const questions = await harness.db
      .select()
      .from(messageLog)
      .where(
        and(
          eq(messageLog.purpose, "declaration_question"),
          eq(messageLog.personId, riley!.id),
        ),
      );
    expect(questions).toHaveLength(1);
  });
});

describe("approving and rejecting", () => {
  it("creates the Traveller, texts and emails instructions, and cannot be decided twice", async () => {
    const { outcome, token } = await inviteForToken();
    await submit(token);

    const approved = await decide(outcome.enrolmentId, "approve");
    expect(approved).toMatchObject({ kind: "approved", emailSent: true });

    const riley = await personByPhone(NEW_PHONE);
    expect(riley).toMatchObject({
      role: "traveller",
      consent: "granted",
      name: "Riley Rookie",
      emergencyContactName: "Sam Rookie",
      emergencyContactPhone: "+14035550199",
      emergencyContactRelationship: "Spouse",
    });
    expect((await enrolmentRow(outcome.enrolmentId)).personId).toBe(riley!.id);
    // What the database itself holds is sealed.
    const [stored] = await harness.db
      .select()
      .from(person)
      .where(eq(person.id, riley!.id));
    expect(stored!.emergencyContactName).toMatch(/^enc:v1:/);
    expect(stored!.emergencyContactPhone).toMatch(/^enc:v1:/);

    const welcomes = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.purpose, "traveller_welcome"));
    expect(welcomes).toHaveLength(1);
    expect(welcomes[0]).toMatchObject({
      personId: riley!.id,
      body: "Waycheck: welcome, Riley Rookie. Test Co has approved you. Before you drive, text JOURNEY to +14035550100 and answer the questions. Text START when you leave, OK at each Check-in and ARRIVED when you get there.",
    });
    expect(harness.mailer.sent.at(-1)).toMatchObject({
      to: "riley@example.com",
      subject: "You are approved for Waycheck",
    });

    expect(await decide(outcome.enrolmentId, "approve")).toEqual({
      kind: "not_pending",
    });
    expect(await decide(outcome.enrolmentId, "reject")).toEqual({
      kind: "not_pending",
    });
  });

  // protects: an approval that overlaps another Admin's rejection leaves nothing behind
  // fails_when: the enrolment ends rejected while the person, their list position or their Console login was written, or a welcome is queued
  // no_claim: drives two connections with a held row lock, not two browsers
  it("grants nothing when a rejection lands while an approval is running", async () => {
    const { outcome, token } = await inviteForToken(
      "+14035550145",
      "monitor",
      "drew@example.com",
    );
    expect(
      await submit(token, {
        name: "Drew Double",
        phone: "403 555 0145",
        email: "drew@example.com",
        consent: true,
        duties: true,
      }),
    ).toEqual({ kind: "submitted" });
    const row = await enrolmentRow(outcome.enrolmentId);

    let rejected!: () => void;
    const rejection = new Promise<void>((resolve) => {
      rejected = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const rejecting = harness.db.transaction(async (tx) => {
      await transitionEnrolment(
        tx,
        row,
        "rejected",
        { decidedByUserId: ADMIN, decidedAt: now },
        now,
      );
      rejected();
      await gate;
    });
    await rejection;
    const approving = decide(outcome.enrolmentId, "approve");
    await untilBlocked();
    release();
    await rejecting;

    expect(await approving).toEqual({ kind: "not_pending" });
    expect((await enrolmentRow(outcome.enrolmentId)).state).toBe("rejected");
    expect(await personByPhone("+14035550145")).toBeUndefined();
    expect(
      await harness.db
        .select()
        .from(authUser)
        .where(eq(authUser.email, "drew@example.com")),
    ).toHaveLength(0);
    const list = await harness.db.select().from(fallback);
    expect(list.map((entry) => entry.personId)).toEqual([fixture.monitor.id]);
    expect(
      await harness.db
        .select()
        .from(messageLog)
        .where(eq(messageLog.purpose, "contact_welcome")),
    ).toHaveLength(0);
  });

  // protects: two Admins approving the same person at once make one Traveller, and the second is told it was already decided
  // fails_when: the second approval errors, or a second person or welcome is written
  // no_claim: does not cover two different enrolments for the same number
  it("answers the second of two approvals at once as already decided", async () => {
    const { outcome, token } = await inviteForToken();
    await submit(token);

    const both = await Promise.all([
      decide(outcome.enrolmentId, "approve"),
      decide(outcome.enrolmentId, "approve"),
    ]);

    expect(both.map((result) => result.kind).sort()).toEqual([
      "approved",
      "not_pending",
    ]);
    expect(
      await harness.db
        .select()
        .from(messageLog)
        .where(eq(messageLog.purpose, "traveller_welcome")),
    ).toHaveLength(1);
  });

  // protects: two people approved at once both get a place on the list, or the second is refused and gets no login
  // fails_when: one takes the other's place, or a login is left for somebody on no list
  // no_claim: the table lock stands in for the timing of two real requests
  describe("of two people at once", () => {
    async function submitted(
      role: PersonRole,
      invited: string,
      email: string,
      phone = invited,
    ) {
      const { outcome, token } = await inviteForToken(invited, role, email);
      expect(
        await submit(token, {
          name: `Person ${email.slice(0, 1)}`,
          phone,
          email,
          consent: true,
          duties: true,
        }),
      ).toEqual({ kind: "submitted" });
      return outcome.enrolmentId;
    }

    /** Approves both while no list row can be written, so both have read before either writes. */
    async function approveTogether(first: string, second: string) {
      let both!: Promise<Awaited<ReturnType<typeof decide>>[]>;
      await harness.db.transaction(async (tx) => {
        await tx.execute(sql`lock table fallback in share mode`);
        const one = decide(first, "approve");
        await untilBlocked();
        both = Promise.all([one, decide(second, "approve")]);
        await untilBlocked(2);
      });
      return both;
    }

    const loginsAndList = async () => ({
      logins: (
        await harness.db
          .select({ email: authUser.email })
          .from(authMember)
          .innerJoin(authUser, eq(authUser.id, authMember.userId))
          .where(sql`${authMember.role} <> 'admin'`)
      )
        .map((row) => row.email)
        .sort(),
      list: (
        await harness.db
          .select({ email: person.email, position: fallback.position })
          .from(fallback)
          .innerJoin(person, eq(person.id, fallback.personId))
          .where(sql`${person.id} <> ${fixture.monitor.id}`)
      )
        .map((row) => `${String(row.position)} ${row.email ?? ""}`)
        .sort(),
    });

    it("gives each Monitor a place of their own", async () => {
      const first = await submitted("monitor", "+14035550145", "a@example.com");
      const second = await submitted(
        "monitor",
        "+14035550146",
        "b@example.com",
      );

      const results = await approveTogether(first, second);

      expect(results.map((r) => r.kind)).toEqual(["approved", "approved"]);
      expect(await loginsAndList()).toEqual({
        logins: ["a@example.com", "b@example.com"],
        list: ["2 a@example.com", "3 b@example.com"],
      });
    });

    it("refuses the second when both use the number of one past contact", async () => {
      await harness.db.insert(person).values({
        companyId: fixture.company.id,
        name: "Past Contact",
        phone: "+14035550145",
        role: "monitor",
        consent: "granted",
      });
      const first = await submitted("monitor", "+14035550145", "a@example.com");
      const second = await submitted(
        "approver",
        "+14035550146",
        "b@example.com",
        "+14035550145",
      );

      const results = await approveTogether(first, second);

      expect(results.map((r) => r.kind)).toEqual(["approved", "conflict"]);
      expect(await loginsAndList()).toEqual({
        logins: ["a@example.com"],
        list: ["2 a@example.com"],
      });
    });
  });

  it("rejects without creating anyone or sending anything", async () => {
    const { outcome, token } = await inviteForToken();
    await submit(token);
    const sentBefore = harness.mailer.sent.length;
    const rowsBefore = (await harness.db.select().from(messageLog)).length;

    expect(await decide(outcome.enrolmentId, "reject")).toEqual({
      kind: "rejected",
    });

    expect((await enrolmentRow(outcome.enrolmentId)).state).toBe("rejected");
    expect(await personByPhone(NEW_PHONE)).toBeUndefined();
    expect(harness.mailer.sent).toHaveLength(sentBefore);
    expect(await harness.db.select().from(messageLog)).toHaveLength(rowsBefore);
    expect(await submit(token)).toEqual({ kind: "not_found" });
  });

  it("cancels an unanswered invitation and kills its link, but not an answered one", async () => {
    const { outcome, token } = await inviteForToken();
    const cancel = (enrolmentId: string) =>
      cancelEnrolment(harness.deps, {
        companyId: fixture.company.id,
        enrolmentId,
      });
    expect(await cancel(outcome.enrolmentId)).toEqual({ kind: "cancelled" });
    expect(await submit(token)).toEqual({ kind: "not_found" });

    const answered = await inviteForToken("+14035550121");
    await submit(answered.token, { ...FORM, phone: "403 555 0121" });
    expect(await cancel(answered.outcome.enrolmentId)).toEqual({
      kind: "not_pending",
    });
  });
});

describe("removing a Traveller", () => {
  it("is refused while a Journey is in progress", async () => {
    await createDeclaring(
      harness.db,
      {
        companyId: fixture.company.id,
        travellerId: fixture.traveller.id,
        monitorId: fixture.monitor.id,
      },
      now,
    );
    const result = await removeTraveller(harness.deps, {
      companyId: fixture.company.id,
      personId: fixture.traveller.id,
    });
    expect(result).toEqual({
      kind: "busy",
      message:
        "Taylor Traveller has a Journey in progress. Close it on the Live Board first.",
    });
  });

  it("revokes consent so texts are ignored, and a re-invitation re-enrols the same row", async () => {
    const first = await enrolledAndApproved();
    expect(
      await removeTraveller(harness.deps, {
        companyId: fixture.company.id,
        personId: first.personId,
      }),
    ).toEqual({
      kind: "removed",
    });
    expect((await personByPhone(NEW_PHONE))?.consent).toBe("revoked");
    expect(await inbound(NEW_PHONE, "JOURNEY", "SM9")).toEqual({
      handled: false,
      reason: "no_consent",
    });

    const second = await inviteForToken();
    expect(second.outcome.kind).toBe("invited");
    await submit(second.token);
    const approved = await decide(second.outcome.enrolmentId, "approve");

    expect(approved).toMatchObject({
      kind: "approved",
      personId: first.personId,
    });
    expect((await personByPhone(NEW_PHONE))?.consent).toBe("granted");
  });
});

describe("editing a Traveller", () => {
  it("refuses a number another person holds", async () => {
    const result = await updateTraveller(harness.deps, {
      companyId: fixture.company.id,
      personId: fixture.traveller.id,
      raw: { name: "Taylor Traveller", phone: fixture.monitor.phone },
    });
    expect(result).toEqual({
      kind: "conflict",
      message: duplicatePhoneMessage(fixture.monitor.phone, "Morgan Monitor"),
    });
  });

  it("clears the emergency contact to null when all three fields are empty", async () => {
    const { personId } = await enrolledAndApproved();
    const result = await updateTraveller(harness.deps, {
      companyId: fixture.company.id,
      personId,
      raw: {
        name: "Riley Rookie",
        phone: NEW_PHONE,
        email: "",
        emergencyContactName: "",
      },
    });
    expect(result).toEqual({ kind: "updated" });
    expect(await personByPhone(NEW_PHONE)).toMatchObject({
      email: null,
      emergencyContactName: null,
      emergencyContactPhone: null,
      emergencyContactRelationship: null,
    });
  });

  // protects: a declaration link sent to a Traveller's old number stops working when an Admin changes the number
  // fails_when: whoever holds the old phone can still open and submit the declaration
  // no_claim: does not cover an edit that keeps the number, which leaves the link alone
  it("ends an open declaration when the number changes, and tells the new number", async () => {
    await inbound(fixture.traveller.phone, "JOURNEY", "SM-open");
    const edit = (phone: string) =>
      updateTraveller(harness.deps, {
        companyId: fixture.company.id,
        personId: fixture.traveller.id,
        raw: { name: "Taylor Traveller", phone },
      });
    const state = async () =>
      (await harness.db.select().from(journey)).map((row) => row.state);

    expect(await edit(fixture.traveller.phone)).toEqual({ kind: "updated" });
    expect(await state()).toEqual(["declaring"]);

    expect(await edit("+14035550177")).toEqual({ kind: "updated" });
    expect(await state()).toEqual(["expired"]);
    const told = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.purpose, "journey_expired"));
    expect(told.map((row) => row.personId)).toEqual([fixture.traveller.id]);
    expect(harness.enqueued.at(-1)).toMatchObject({
      queue: "message.send",
      payload: { messageId: told[0]?.id },
    });
  });

  it("will not edit a Monitor through the Traveller route", async () => {
    const result = await updateTraveller(harness.deps, {
      companyId: fixture.company.id,
      personId: fixture.monitor.id,
      raw: { name: "Morgan Monitor", phone: fixture.monitor.phone },
    });
    expect(result).toEqual({ kind: "not_found" });
  });
});

describe("the routes", () => {
  const get = (token?: string) =>
    listRoute(
      new Request("http://localhost/api/console/travellers", {
        headers: token ? { cookie: sessionCookie(token) } : {},
      }),
    );

  const post = (token: string | undefined, body: unknown) =>
    invitePost(
      new Request("http://localhost/api/console/travellers", {
        method: "POST",
        headers: {
          origin: "http://localhost",
          "content-type": "application/json",
          ...(token ? { cookie: sessionCookie(token) } : {}),
        },
        body: JSON.stringify(body),
      }),
    );

  it("answers 401 with no session, a read-only list for a Monitor, and the three lists for the Admin", async () => {
    await addUser("mon", "monitor", "monitor-token");
    expect((await get()).status).toBe(401);

    const asMonitor = await get("monitor-token");
    expect(asMonitor.status).toBe(200);
    const monitorBody = (await asMonitor.json()) as {
      manage: boolean;
      travellers: object[];
    };
    expect(monitorBody.manage).toBe(false);
    expect(monitorBody).not.toHaveProperty("invited");
    expect(Object.keys(monitorBody.travellers[0]!)).toEqual([
      "personId",
      "name",
      "phone",
      "emergencyContactName",
      "emergencyContactPhone",
      "emergencyContactRelationship",
    ]);
    expect(
      (
        await post("monitor-token", {
          role: "traveller",
          phone: "403 555 0121",
        })
      ).status,
    ).toBe(403);

    await invite("traveller", "+14035550121", null);
    await invite("monitor", null, "waiting@example.com");
    const response = await get("admin-token");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      manage: boolean;
      invited: { role: string }[];
      submitted: unknown[];
      travellers: unknown[];
    };
    expect(body.manage).toBe(true);
    expect(body.invited.map((row) => row.role).sort()).toEqual([
      "monitor",
      "traveller",
    ]);
    expect(body.submitted).toHaveLength(0);
    expect(body.travellers).toHaveLength(1);
  });

  // protects: an Admin cannot make Waycheck text or email one person, or the whole world, without end
  // fails_when: a sixth invitation in an hour goes to one number or email, or a hundred and first to anybody
  // no_claim: the counts are kept by one web process and start again with it
  it("limits invitations to one person and for the whole Company", async () => {
    const send = async (body: object) =>
      (await post("admin-token", { role: "traveller", ...body })).status;
    const toOne: number[] = [];
    for (let i = 0; i <= INVITATIONS_PER_PERSON_MAX; i += 1) {
      toOne.push(await send({ phone: "403 555 0121" }));
    }
    expect(toOne).toEqual([
      ...Array<number>(INVITATIONS_PER_PERSON_MAX).fill(201),
      429,
    ]);
    expect(await invitationRows()).toHaveLength(INVITATIONS_PER_PERSON_MAX);

    const toMany: number[] = [];
    const left = INVITATIONS_PER_COMPANY_MAX - INVITATIONS_PER_PERSON_MAX;
    for (let i = 0; i <= left; i += 1) {
      toMany.push(await send({ email: `person${String(i)}@example.com` }));
    }
    expect(toMany).toEqual([...Array<number>(left).fill(201), 429]);
  });

  // protects: an Approver's Travellers list names and numbers Travellers only
  // fails_when: any emergency contact field reaches an Approver
  // no_claim: does not render the page
  it("leaves emergency contacts out of an Approver's list", async () => {
    await enrolledAndApproved();
    await addUser("app", "approver", "approver-token");

    const response = await get("approver-token");
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text) as { travellers: object[] };
    expect(body.travellers).toHaveLength(2);
    for (const who of body.travellers)
      expect(Object.keys(who)).toEqual(["personId", "name", "phone"]);
    expect(text).not.toContain("Sam Rookie");
  });

  it("answers a token that never existed with 404 and the sentence a cancelled link gets", async () => {
    const response = await enrolRoute(
      new Request("http://localhost/api/enrol/not-a-real-token", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(FORM),
      }),
      { params: Promise.resolve({ token: "not-a-real-token" }) },
    );
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({
      error: "This link is not valid. Ask your Admin to send a new one.",
    });
  });

  it("shows the Traveller's emergency contact on their Journey's Timeline to an Admin and a Monitor, not an Approver", async () => {
    const { personId } = await enrolledAndApproved();
    const startedAt = new Date(now.getTime() - 30 * 60_000);
    const [row] = await harness.db
      .insert(journey)
      .values({
        companyId: fixture.company.id,
        travellerId: personId,
        monitorId: fixture.monitor.id,
        state: "underway",
        startPoint: "Calgary",
        destination: "Red Deer",
        plannedDeparture: startedAt,
        expectedArrival: new Date(startedAt.getTime() + 60 * 60_000),
        handsFree: true,
        startedAt,
        lastInboundAt: startedAt,
      })
      .returning();

    const contactFor = async (token: string) => {
      const response = await journeyRoute(
        new Request(`http://localhost/api/console/journeys/${row!.id}`, {
          headers: { cookie: sessionCookie(token) },
        }),
        { params: Promise.resolve({ journeyId: row!.id }) },
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { emergencyContact: unknown })
        .emergencyContact;
    };
    const contact = {
      name: "Sam Rookie",
      phone: "+14035550199",
      relationship: "Spouse",
    };
    await addUser("mon", "monitor", "monitor-token");
    await addUser("app", "approver", "approver-token");
    expect(await contactFor("admin-token")).toEqual(contact);
    expect(await contactFor("monitor-token")).toEqual(contact);
    expect(await contactFor("approver-token")).toBeNull();
  });
});

describe("inviting a Monitor or an Approver", () => {
  const CASEY = {
    name: "Casey Cover",
    phone: "403 555 0140",
    email: "Casey@Example.com",
    consent: true,
    duties: true,
  };
  const CASEY_PHONE = "+14035550140";

  const membershipsFor = (email: string) =>
    harness.db
      .select({ role: authMember.role })
      .from(authMember)
      .innerJoin(authUser, eq(authUser.id, authMember.userId))
      .where(eq(authUser.email, email));

  const list = async (ladder: "monitor" | "approver") =>
    (
      await harness.db
        .select()
        .from(fallback)
        .where(eq(fallback.ladder, ladder))
        .orderBy(fallback.position)
    ).map((row) => row.personId);

  /** Invites, submits and approves; returns the approved Person's id. */
  async function join(
    role: "monitor" | "approver",
    phone: string,
    email: string,
    form: Record<string, unknown>,
  ) {
    const { outcome, token } = await inviteForToken(phone, role, email);
    expect(await submit(token, form)).toEqual({ kind: "submitted" });
    const approved = await decide(outcome.enrolmentId, "approve");
    if (approved.kind !== "approved") throw new Error("expected approval");
    return approved.personId;
  }

  const removeFromContacts = (ladder: string, personId: string) =>
    removeContact(
      new Request(
        `http://localhost/api/console/contacts?ladder=${ladder}&personId=${personId}`,
        {
          method: "DELETE",
          headers: {
            origin: "http://localhost",
            cookie: sessionCookie("admin-token"),
          },
        },
      ),
    );

  async function signInAs(email: string, token: string): Promise<void> {
    const [user] = await harness.db
      .select()
      .from(authUser)
      .where(eq(authUser.email, email));
    await insertSession(harness.db, {
      id: `session-${token}`,
      token,
      expiresAt: new Date(now.getTime() + 60 * 60_000),
      createdAt: now,
      updatedAt: now,
      userId: user!.id,
    });
  }

  it("adds an approved Monitor to the bottom of the list with a Monitor login and a welcome", async () => {
    const personId = await join(
      "monitor",
      CASEY_PHONE,
      "casey@example.com",
      CASEY,
    );

    expect(await personByPhone(CASEY_PHONE)).toMatchObject({
      id: personId,
      role: "monitor",
      consent: "granted",
      emergencyContactName: null,
      emergencyContactPhone: null,
      emergencyContactRelationship: null,
    });
    expect(await list("monitor")).toEqual([fixture.monitor.id, personId]);
    expect(await membershipsFor("casey@example.com")).toEqual([
      { role: "monitor" },
    ]);

    const welcomes = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.purpose, "contact_welcome"));
    expect(welcomes.map((row) => row.body)).toEqual([
      "Waycheck: welcome, Casey Cover. Test Co has added you as a Monitor. If a Traveller misses a Check-in or does not arrive, Waycheck texts you, then calls. Call the Traveller straight away. Sign in to the Console at http://localhost:3000/sign-in",
    ]);
    expect(harness.mailer.sent.at(-1)).toMatchObject({
      to: "casey@example.com",
      subject: "You are a Waycheck Monitor for Test Co",
    });

    await signInAs("casey@example.com", "casey-token");
    expect(
      await resolveBoardAccess(harness.db, "casey-token", now),
    ).toMatchObject({
      allowed: true,
      role: "monitor",
    });
  });

  it("refuses a Monitor form that does not accept the duties", async () => {
    const { token } = await inviteForToken(CASEY_PHONE, "monitor");
    expect(await submit(token, { ...CASEY, duties: false })).toEqual({
      kind: "invalid",
      message: "Please confirm you accept the responsibilities above.",
    });
  });

  it("makes the first approved Approver the Approver, with an Approver login", async () => {
    const personId = await join(
      "approver",
      "+14035550141",
      "avery@example.com",
      {
        ...CASEY,
        name: "Avery Approver",
        phone: "403 555 0141",
        email: "avery@example.com",
      },
    );

    expect(await list("approver")).toEqual([personId]);
    expect(await membershipsFor("avery@example.com")).toEqual([
      { role: "approver" },
    ]);
    const welcomes = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.purpose, "contact_welcome"));
    expect(welcomes).toHaveLength(1);
    expect(welcomes[0]?.body).toContain("reply YES or NO");
  });

  it("keeps an Admin login when the Admin is approved as a Monitor and later removed from the list", async () => {
    const personId = await join(
      "monitor",
      "+14035550142",
      "admin@example.com",
      {
        ...CASEY,
        name: "Ada Admin",
        phone: "403 555 0142",
        email: "admin@example.com",
      },
    );
    expect(await membershipsFor("admin@example.com")).toEqual([
      { role: "admin" },
    ]);
    expect(await list("monitor")).toEqual([fixture.monitor.id, personId]);

    expect((await removeFromContacts("monitor", personId)).status).toBe(200);
    expect(await membershipsFor("admin@example.com")).toEqual([
      { role: "admin" },
    ]);
  });

  it("refuses to invite an address that already has a Console login other than an Admin", async () => {
    await addUser("mon", "monitor", "monitor-token");
    expect(await invite("monitor", "+14035550143", "mon@example.com")).toEqual({
      kind: "conflict",
      message: "mon@example.com already has Console access in this Company.",
    });
  });

  // protects: an approved Monitor can open the Console of the Company that
  //   approved them. An address whose login belongs to another Company is
  //   refused where the Admin sees it, and the Company is not named
  // fails_when: the approval succeeds, leaves a list entry or a membership
  //   behind, or the same person cannot be approved with another address
  // no_claim: does not prove who owns an address, and does not race two Companies
  it("refuses to approve an address whose Console login is in another Company", async () => {
    const [other] = await harness.db
      .insert(company)
      .values({
        name: "Other Co",
        timeZone: "America/Edmonton",
        smsNumber: "+14035550900",
      })
      .returning();
    await harness.db.insert(authOrganization).values({
      id: other!.id,
      name: "Other Co",
      slug: "other-co",
      createdAt: now,
    });
    await harness.db.insert(authUser).values({
      id: "casey",
      name: "Casey",
      email: "casey@example.com",
      createdAt: now,
      updatedAt: now,
    });
    await harness.db.insert(authMember).values({
      id: "member-casey",
      organizationId: other!.id,
      userId: "casey",
      role: "monitor",
      createdAt: now,
    });

    const { outcome, token } = await inviteForToken(CASEY_PHONE, "monitor");
    expect(await submit(token, CASEY)).toEqual({ kind: "submitted" });
    const refused = await decide(outcome.enrolmentId, "approve");

    expect(refused).toMatchObject({ kind: "conflict" });
    expect(JSON.stringify(refused)).not.toContain("Other Co");
    expect(await membershipsFor("casey@example.com")).toHaveLength(1);
    expect(await list("monitor")).toEqual([fixture.monitor.id]);
    expect(await personByPhone(CASEY_PHONE)).toBeUndefined();

    expect(await decide(outcome.enrolmentId, "reject")).toEqual({
      kind: "rejected",
    });
    await join("monitor", CASEY_PHONE, "casey@work.example.com", {
      ...CASEY,
      email: "casey@work.example.com",
    });
    expect(await membershipsFor("casey@work.example.com")).toEqual([
      { role: "monitor" },
    ]);

    // The database holds the rule too, for a path that skips the check above.
    await expect(
      harness.db.insert(authMember).values({
        id: "member-casey-again",
        organizationId: fixture.company.id,
        userId: "casey",
        role: "monitor",
        createdAt: now,
      }),
    ).rejects.toMatchObject({ cause: { code: "23505" } });
  });

  it("refuses a second invitation for the same number under another role", async () => {
    await invite("traveller", NEW_PHONE, null);
    expect(await invite("monitor", NEW_PHONE, null)).toEqual({
      kind: "conflict",
      message:
        "This number or email already has an open invitation for a Traveller. Cancel it first.",
    });
  });

  it("refuses a number an enrolled Monitor already holds", async () => {
    expect(await invite("approver", fixture.monitor.phone, null)).toEqual({
      kind: "conflict",
      message: duplicatePhoneMessage(fixture.monitor.phone, "Morgan Monitor"),
    });
  });

  it("takes the login away on removal, and gives it back on a fresh invitation to the same row", async () => {
    const personId = await join(
      "monitor",
      CASEY_PHONE,
      "casey@example.com",
      CASEY,
    );
    await signInAs("casey@example.com", "casey-token");

    expect((await removeFromContacts("monitor", personId)).status).toBe(200);
    expect(await membershipsFor("casey@example.com")).toEqual([]);
    expect(
      await resolveBoardAccess(harness.db, "casey-token", now),
    ).toMatchObject({
      allowed: false,
      reason: "no_organization",
    });
    expect(await list("monitor")).toEqual([fixture.monitor.id]);

    const again = await join(
      "monitor",
      CASEY_PHONE,
      "casey@example.com",
      CASEY,
    );
    expect(again).toBe(personId);
    expect(await list("monitor")).toEqual([fixture.monitor.id, personId]);
    expect(await membershipsFor("casey@example.com")).toEqual([
      { role: "monitor" },
    ]);
    // The browser signed in before the removal stays out: access given again starts with a new sign-in.
    expect(
      await resolveBoardAccess(harness.db, "casey-token", now),
    ).toMatchObject({ allowed: false, reason: "no_session" });
  });
});
