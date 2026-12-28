import { eq, sql } from "drizzle-orm";
import twilio from "twilio";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ConfigError,
  loadConfig,
  RECEIPT_SID_RETRY_MS,
  resetConfigCache,
  TWILIO_WEBHOOK_MAX_BYTES,
} from "@/server/config";
import { askApprover } from "@/server/approval-flow";
import {
  findApprovalById,
  insertPendingApproval,
} from "@/server/db/repo/approval";
import { insertArrivalExtension } from "@/server/db/repo/arrival-extension";
import { insertOutbound } from "@/server/db/repo/message-log";
import { findList } from "@/server/db/repo/person";
import { upsertCredential } from "@/server/db/repo/credential";
import { sealCredential } from "@/server/crypto/credentials";
import {
  authUser,
  company,
  fallback,
  journey,
  messageLog,
  monitorAlert,
  person,
} from "@/server/db/schema";

import * as webDepsModule from "@/server/web-deps";
import { POST as inbound } from "../../app/api/sms/route";
import { POST as receipt } from "../../app/api/sms/status/route";
import {
  appConnectionPids,
  createHarness,
  seedFixture,
  testDbUrl,
  truncateAll,
  type Fixture,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: the Twilio trust boundary. Both webhooks reject an unsigned or
 *     wrongly signed request before reading anything from the body, answer 404
 *     when the deployment is not a Twilio one, and a signed inbound text takes
 *     the same `handleInbound` path a simulated one does. Delivery receipts move
 *     a row to delivered, undelivered or failed, and never move a terminal row
 *   fails_when: a forged request reaches `handleInbound` or moves a row, the
 *     signature is checked against the wrong URL, a receipt for an unknown SID
 *     is treated as an error, a late `sent` erases a `delivered`, an
 *     unrecognised status is guessed at, or the webhook answers on a `fake`
 *     deployment
 *   no_claim: does not prove Twilio's own signing (the test signs with Twilio's
 *     own helper, so it proves the two agree, not that Twilio is correct), and
 *     does not send anything: `TwilioGateway.sendSms` needs a real account and
 *     is exercised by hand
 */

const START = new Date("2026-07-15T16:00:00.000Z");
const AUTH_TOKEN = "test-auth-token-not-a-real-one";
const BASE_URL = "https://waycheck.example.com";
const INBOUND_URL = `${BASE_URL}/api/sms`;
const RECEIPT_URL = `${BASE_URL}/api/sms/status`;

/** Twilio's own helper, so a valid signature here is valid by its definition. */
function sign(url: string, params: Readonly<Record<string, string>>): string {
  return twilio.getExpectedTwilioSignature(AUTH_TOKEN, url, { ...params });
}

function request(
  url: string,
  params: Readonly<Record<string, string>>,
  signature: string | null,
): Request {
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    body.append(key, value);
  }

  return new Request(url, {
    method: "POST",
    body,
    ...(signature === null
      ? {}
      : { headers: { "x-twilio-signature": signature } }),
  });
}

const CREDENTIALS_KEY = "test-credentials-key-of-16-plus-chars";

const saved = {
  databaseUrl: process.env.DATABASE_URL,
  provider: process.env.SMS_PROVIDER,
  maps: process.env.MAPS_PROVIDER,
  base: process.env.PUBLIC_BASE_URL,
  credentialsKey: process.env.WAYCHECK_CREDENTIALS_KEY,
};

/** Puts the process on a Twilio deployment, the way a restart would. Tokens live per Company, not in the environment. */
function useTwilioDeployment(): void {
  process.env.DATABASE_URL = testDbUrl();
  process.env.SMS_PROVIDER = "twilio";
  process.env.MAPS_PROVIDER = "google";
  process.env.PUBLIC_BASE_URL = BASE_URL;
  process.env.WAYCHECK_CREDENTIALS_KEY = CREDENTIALS_KEY;
  resetConfigCache();
}

function useFakeDeployment(): void {
  process.env.DATABASE_URL = testDbUrl();
  process.env.SMS_PROVIDER = "fake";
  delete process.env.PUBLIC_BASE_URL;
  resetConfigCache();
}

let harness: Harness;
let fixture: Fixture;

beforeEach(async () => {
  useTwilioDeployment();
  harness = createHarness(START, { WAYCHECK_CREDENTIALS_KEY: CREDENTIALS_KEY });
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
  await saveTwilioAccount(fixture.company.id, AUTH_TOKEN);
});

/** Saves a Company's own Twilio account, sealed the way Settings seals it. */
async function saveTwilioAccount(
  companyId: string,
  token: string,
): Promise<void> {
  await upsertCredential(
    harness.db,
    companyId,
    {
      twilioAccountSid: "AC00000000000000000000000000000000",
      twilioAuthTokenEncrypted: sealCredential(
        harness.config,
        companyId,
        token,
      ),
      updatedBy: "test",
    },
    START,
  );
}

afterAll(() => {
  process.env.DATABASE_URL = saved.databaseUrl;
  for (const [key, value] of [
    ["SMS_PROVIDER", saved.provider],
    ["MAPS_PROVIDER", saved.maps],
    ["PUBLIC_BASE_URL", saved.base],
    ["WAYCHECK_CREDENTIALS_KEY", saved.credentialsKey],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetConfigCache();
});

describe("startup", () => {
  const base = {
    NODE_ENV: "development",
    DATABASE_URL: "postgres://x/y",
  } as const;

  it("refuses SMS_PROVIDER=twilio with no WAYCHECK_CREDENTIALS_KEY, because saved tokens cannot be opened without it", () => {
    expect(() =>
      loadConfig({
        ...base,
        SMS_PROVIDER: "twilio",
        PUBLIC_BASE_URL: "https://x.example.com",
      }),
    ).toThrow(ConfigError);
  });

  it("refuses SMS_PROVIDER=twilio with no PUBLIC_BASE_URL, because the signature needs it", () => {
    expect(() =>
      loadConfig({
        ...base,
        SMS_PROVIDER: "twilio",
        WAYCHECK_CREDENTIALS_KEY: CREDENTIALS_KEY,
      }),
    ).toThrow(ConfigError);
  });

  it("refuses SMS_PROVIDER=twilio with the fake maps provider, so a Traveller is never offered a made-up Route", () => {
    expect(() =>
      loadConfig({
        ...base,
        SMS_PROVIDER: "twilio",
        PUBLIC_BASE_URL: "https://x.example.com",
        WAYCHECK_CREDENTIALS_KEY: CREDENTIALS_KEY,
      }),
    ).toThrow("requires MAPS_PROVIDER=google");
  });

  it("defaults to the fake gateway, so sending for real is never a side effect", () => {
    expect(loadConfig(base).smsProvider).toBe("fake");
  });
});

describe("the inbound webhook", () => {
  const text = {
    MessageSid: "SM00000000000000000000000000000001",
    From: "+14035550101",
    To: "+14035550100",
    Body: "JOURNEY",
  };

  it("answers 404 on a deployment that is not a Twilio one", async () => {
    useFakeDeployment();

    const response = await inbound(
      request(INBOUND_URL, text, sign(INBOUND_URL, text)),
    );

    expect(response.status).toBe(404);
    expect(await harness.db.select().from(journey)).toEqual([]);
  });

  it("rejects a request with no signature and declares no Journey", async () => {
    const response = await inbound(request(INBOUND_URL, text, null));

    expect(response.status).toBe(403);
    expect(await harness.db.select().from(journey)).toEqual([]);
  });

  it("rejects a signature computed over different fields", async () => {
    const forged = sign(INBOUND_URL, { ...text, Body: "OK" });

    const response = await inbound(request(INBOUND_URL, text, forged));

    expect(response.status).toBe(403);
    expect(await harness.db.select().from(journey)).toEqual([]);
  });

  it("rejects a signature computed over a different URL", async () => {
    const response = await inbound(
      request(
        INBOUND_URL,
        text,
        sign("https://attacker.example/api/sms", text),
      ),
    );

    expect(response.status).toBe(403);
  });

  // protects: a request that has not proved it comes from Twilio cannot make the process open database connections, one Company after another
  // fails_when: each unsigned request for another Company opens a pool of its own
  // no_claim: does not limit how often anybody may call the webhook
  it("opens no Company connection for a request whose signature is wrong", async () => {
    const phones = Array.from(
      { length: 6 },
      (_, i) => `+1403555080${String(i)}`,
    );
    const others = await harness.db
      .insert(company)
      .values(
        phones.map((smsNumber, i) => ({
          name: `Other ${String(i)}`,
          timeZone: "America/Edmonton",
          smsNumber,
        })),
      )
      .returning();
    for (const other of others) await saveTwilioAccount(other.id, AUTH_TOKEN);
    // The connection every Company shares is open before the count starts.
    await inbound(request(INBOUND_URL, { ...text, To: "+14035559999" }, "x"));
    const before = await appConnectionPids(harness.db);

    for (const To of phones) {
      const response = await inbound(
        request(INBOUND_URL, { ...text, To }, "wrong"),
      );
      expect(response.status).toBe(403);
    }

    const opened = [...(await appConnectionPids(harness.db))].filter(
      (pid) => !before.has(pid),
    );
    expect(opened).toEqual([]);
  });

  it("accepts a signed text and declares a Journey through handleInbound", async () => {
    const response = await inbound(
      request(INBOUND_URL, text, sign(INBOUND_URL, text)),
    );

    expect(response.status).toBe(204);

    const rows = await harness.db.select().from(journey);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.state).toBe("declaring");
    expect(rows[0]?.travellerId).toBe(fixture.traveller.id);
  });

  // protects: a text is handled for the Company whose token signed it
  // fails_when: the number moves to another Company after the check and that Company gets the text
  // no_claim: the move is made at a fixed point, not by a real concurrent save
  it("keeps a text with the Company that signed it when the number moves meanwhile", async () => {
    const [other] = await harness.db
      .insert(company)
      .values({
        name: "Other Co",
        timeZone: "America/Edmonton",
        smsNumber: "+14035550900",
      })
      .returning();
    const moveNumber = vi
      .spyOn(webDepsModule, "webDeps")
      .mockImplementationOnce(async () => {
        await harness.db
          .update(company)
          .set({ smsNumber: "+14035550901" })
          .where(eq(company.id, fixture.company.id));
        await harness.db
          .update(company)
          .set({ smsNumber: fixture.company.smsNumber })
          .where(eq(company.id, other!.id));
        return harness.deps;
      });

    const response = await inbound(
      request(INBOUND_URL, text, sign(INBOUND_URL, text)),
    );
    moveNumber.mockRestore();

    expect(response.status).toBe(204);
    const rows = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.direction, "inbound"));
    expect(rows.map((row) => row.companyId)).toEqual([fixture.company.id]);
  });

  it("processes a redelivered text once, because the provider SID is unique", async () => {
    const signature = sign(INBOUND_URL, text);

    await inbound(request(INBOUND_URL, text, signature));
    const second = await inbound(request(INBOUND_URL, text, signature));

    expect(second.status).toBe(204);
    expect(await harness.db.select().from(journey)).toHaveLength(1);
  });

  it("rejects a signed request that is missing a field Waycheck needs", async () => {
    const partial = {
      MessageSid: "SM2",
      From: "+14035550101",
      To: "+14035550100",
    };

    const response = await inbound(
      request(INBOUND_URL, partial, sign(INBOUND_URL, partial)),
    );

    expect(response.status).toBe(400);
  });

  // protects: a signed YES from the Approver asked decides the Approval through the real route
  // fails_when: the route answers anything but 204, or the Approval is not approved
  // no_claim: does not cover an Approver who was never asked (approval.test.ts does)
  it("approves a pending Approval on a signed YES from the Approver asked", async () => {
    const approverPhone = "+14035550104";
    await harness.db.insert(authUser).values({
      id: "auth-monitor",
      name: "Morgan Monitor",
      email: "monitor@example.com",
      emailVerified: true,
      createdAt: START,
      updatedAt: START,
    });
    const [alex] = await harness.db
      .insert(person)
      .values({
        companyId: fixture.company.id,
        name: "Alex Approver",
        phone: approverPhone,
        role: "approver",
        consent: "granted",
      })
      .returning();
    await harness.db.insert(fallback).values({
      companyId: fixture.company.id,
      ladder: "approver",
      personId: alex!.id,
      position: 1,
    });
    const [underway] = await harness.db
      .insert(journey)
      .values({
        companyId: fixture.company.id,
        travellerId: fixture.traveller.id,
        monitorId: fixture.monitor.id,
        state: "underway",
        startPoint: "Calgary",
        destination: "Red Deer",
        plannedDeparture: START,
        expectedArrival: new Date(START.getTime() + 180 * 60_000),
        handsFree: true,
        startedAt: START,
        lastInboundAt: START,
        createdAt: START,
        updatedAt: START,
      })
      .returning();
    const extension = await insertArrivalExtension(
      harness.db,
      {
        journeyId: underway!.id,
        seq: 1,
        requestedByUserId: "auth-monitor",
        previousArrival: new Date(START.getTime() + 180 * 60_000),
        newArrival: new Date(START.getTime() + 300 * 60_000),
        reason: "Traffic at Airdrie",
        riskScoreBefore: 5,
        riskScoreAfter: 6,
      },
      START,
    );
    const pending = await insertPendingApproval(
      harness.db,
      {
        companyId: fixture.company.id,
        journeyId: underway!.id,
        arrivalExtensionId: extension.id,
      },
      START,
    );
    const [entry] = await findList(harness.db, fixture.company.id, "approver");
    await askApprover(
      {
        exec: harness.db,
        jobs: [],
        now: START,
        config: harness.config,
        log: harness.log,
      },
      pending,
      entry!,
    );

    const yes = {
      MessageSid: "SM00000000000000000000000000000002",
      From: approverPhone,
      To: "+14035550100",
      Body: "YES",
    };
    const response = await inbound(
      request(INBOUND_URL, yes, sign(INBOUND_URL, yes)),
    );

    expect(response.status).toBe(204);
    expect((await findApprovalById(harness.db, pending.id))?.state).toBe(
      "approved",
    );
  });

  // protects: a text is checked against the token of the Company its number belongs to, so Company A's token cannot sign a text to Company B
  // fails_when: a text to Company B is accepted with Company A's token, or it declares a Journey
  // no_claim: does not cover the signature check itself (the tests above do)
  it("refuses a text signed with another Company's token", async () => {
    const other = await harness.db
      .insert(company)
      .values({
        name: "Other Co",
        timeZone: "America/Edmonton",
        smsNumber: "+14035550199",
      })
      .returning();
    await saveTwilioAccount(other[0]!.id, "other-company-token-not-a-real-one");
    const text = {
      MessageSid: "SM00000000000000000000000000000003",
      From: "+14035550101",
      To: "+14035550199",
      Body: "JOURNEY",
    };

    const response = await inbound(
      request(INBOUND_URL, text, sign(INBOUND_URL, text)),
    );

    expect(response.status).toBe(403);
    expect(await harness.db.select().from(journey)).toEqual([]);
  });

  // protects: a Company with no saved Twilio account cannot receive a text through this route at all
  // fails_when: a text to such a Company is processed, or the route answers anything but 403
  // no_claim: does not cover a Company whose saved token is corrupt (logged, same 403)
  it("refuses a text to a Company with no Twilio token saved", async () => {
    await harness.db.insert(company).values({
      name: "Unsaved Co",
      timeZone: "America/Edmonton",
      smsNumber: "+14035550198",
    });
    const text = {
      MessageSid: "SM00000000000000000000000000000004",
      From: "+14035550101",
      To: "+14035550198",
      Body: "JOURNEY",
    };

    const response = await inbound(
      request(INBOUND_URL, text, sign(INBOUND_URL, text)),
    );

    expect(response.status).toBe(403);
    expect(await harness.db.select().from(journey)).toEqual([]);
  });

  // protects: signatures are checked against PUBLIC_BASE_URL with the original query bytes, regardless of the local request URL
  // fails_when: an internal loopback URL decides the signed URL, or the query string is dropped
  // no_claim: does not cover a proxy that rewrites the query string before Waycheck sees it
  it("verifies against the configured public authority and keeps the query string", async () => {
    const signedUrl = `${BASE_URL}/api/sms?source=test`;

    const response = await inbound(
      request(
        "http://127.0.0.1:3000/api/sms?source=test",
        text,
        sign(signedUrl, text),
      ),
    );

    expect(response.status).toBe(204);
    expect(await harness.db.select().from(journey)).toHaveLength(1);
  });

  // protects: a bounded form exactly at the byte limit is accepted and processed
  // fails_when: a body at the cap is refused as too large
  // no_claim: does not prove the padding field is used by any route
  it("accepts a signed form padded to exactly the byte limit", async () => {
    const base = { ...text, Pad: "" };
    const padLength =
      TWILIO_WEBHOOK_MAX_BYTES - new URLSearchParams(base).toString().length;
    expect(padLength).toBeGreaterThan(0);
    const padded = { ...text, Pad: "a".repeat(padLength) };
    expect(new URLSearchParams(padded).toString().length).toBe(
      TWILIO_WEBHOOK_MAX_BYTES,
    );

    const response = await inbound(
      request(INBOUND_URL, padded, sign(INBOUND_URL, padded)),
    );

    expect(response.status).toBe(204);
    expect(await harness.db.select().from(journey)).toHaveLength(1);
  });

  // protects: oversize, non-form and unreadable bodies are refused before any state change
  // fails_when: a streamed excess, multipart, invalid UTF-8 or duplicate field reaches handleInbound
  // no_claim: does not cover a body so slow that the client times out before the cap
  it("refuses streamed excess, multipart, invalid UTF-8 and duplicate fields without changing state", async () => {
    const unchanged = async (): Promise<void> => {
      expect(await harness.db.select().from(journey)).toEqual([]);
      expect(await harness.db.select().from(messageLog)).toEqual([]);
    };

    const chunk = new Uint8Array(32 * 1024).fill(97);
    const excessBody = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
      },
    });
    const excess = await inbound(
      new Request(INBOUND_URL, {
        method: "POST",
        body: excessBody,
        duplex: "half",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": "present",
        },
      } as RequestInit),
    );
    expect(excess.status).toBe(413);
    await unchanged();

    const multipartBody = new FormData();
    multipartBody.append("MessageSid", "SM-multipart");
    multipartBody.append("From", "+14035550101");
    multipartBody.append("To", "+14035550100");
    multipartBody.append("Body", "JOURNEY");
    const multipart = await inbound(
      new Request(INBOUND_URL, {
        method: "POST",
        body: multipartBody,
        headers: { "x-twilio-signature": "present" },
      }),
    );
    expect(multipart.status).toBe(415);
    await unchanged();

    const invalidUtf8 = await inbound(
      new Request(INBOUND_URL, {
        method: "POST",
        body: new Uint8Array([0xff, 0xfe]),
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": "present",
        },
      }),
    );
    expect(invalidUtf8.status).toBe(400);
    await unchanged();

    const duplicate = await inbound(
      new Request(INBOUND_URL, {
        method: "POST",
        body: "MessageSid=SM-dup&From=%2B14035550101&To=%2B14035550100&Body=JOURNEY&Body=START",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": "present",
        },
      }),
    );
    expect(duplicate.status).toBe(400);
    await unchanged();
  });
});

describe("delivery receipts", () => {
  const PROVIDER_SID = "SM000000000000000000000000000000ff";

  /** An outbound row already sent, waiting on its receipt. */
  async function sentRow(): Promise<string> {
    const row = await insertOutbound(
      harness.db,
      {
        companyId: fixture.company.id,
        personId: fixture.monitor.id,
        purpose: "monitor_alert_missed_checkin",
        body: "Waycheck ALERT: a test alert.",
        dedupeKey: `monitor_alert_missed_checkin:${PROVIDER_SID}`,
      },
      START,
    );
    if (!row) throw new Error("fixture: the outbound insert returned no row");

    await harness.db
      .update(messageLog)
      .set({ status: "sent", providerSid: PROVIDER_SID })
      .where(eq(messageLog.id, row.id));

    return row.id;
  }

  async function statusOf(id: string): Promise<string> {
    const [row] = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.id, id));
    if (!row) throw new Error("the row vanished");
    return row.status;
  }

  async function post(
    params: Readonly<Record<string, string>>,
    signature?: string,
  ) {
    return receipt(
      request(RECEIPT_URL, params, signature ?? sign(RECEIPT_URL, params)),
    );
  }

  it("rejects an unsigned receipt and leaves the row alone", async () => {
    const id = await sentRow();

    const response = await receipt(
      request(
        RECEIPT_URL,
        { MessageSid: PROVIDER_SID, MessageStatus: "delivered" },
        null,
      ),
    );

    expect(response.status).toBe(403);
    expect(await statusOf(id)).toBe("sent");
  });

  it("records a delivered receipt", async () => {
    const id = await sentRow();

    const response = await post({
      MessageSid: PROVIDER_SID,
      MessageStatus: "delivered",
    });

    expect(response.status).toBe(204);
    expect(await statusOf(id)).toBe("delivered");
  });

  it("records an undelivered receipt with the provider error code", async () => {
    const id = await sentRow();

    await post({
      MessageSid: PROVIDER_SID,
      MessageStatus: "undelivered",
      ErrorCode: "30006",
    });

    const [row] = await harness.db
      .select()
      .from(messageLog)
      .where(eq(messageLog.id, id));
    expect(row?.status).toBe("undelivered");
    expect(row?.error).toBe("Twilio error 30006");
  });

  it("does not let a late sent receipt erase a delivered one", async () => {
    const id = await sentRow();

    await post({ MessageSid: PROVIDER_SID, MessageStatus: "delivered" });
    await post({ MessageSid: PROVIDER_SID, MessageStatus: "sent" });

    expect(await statusOf(id)).toBe("delivered");
  });

  it("ignores a status it does not recognise rather than guessing delivered", async () => {
    const id = await sentRow();

    const response = await post({
      MessageSid: PROVIDER_SID,
      MessageStatus: "partially_delivered",
    });

    expect(response.status).toBe(204);
    expect(await statusOf(id)).toBe("sent");
  });

  it("records a completed call as delivered, using the call status table", async () => {
    const id = await sentRow();

    // Twilio posts a call receipt to the same URL with different field names.
    const response = await post({
      CallSid: PROVIDER_SID,
      CallStatus: "completed",
    });

    expect(response.status).toBe(204);
    expect(await statusOf(id)).toBe("delivered");
  });

  it("records an unanswered call as undelivered, not as failed", async () => {
    const id = await sentRow();

    await post({ CallSid: PROVIDER_SID, CallStatus: "no-answer" });

    expect(await statusOf(id)).toBe("undelivered");
  });

  it("does not read a call status with the message table", async () => {
    const id = await sentRow();

    // `completed` is not a message status. Read with the wrong table it would be
    // unrecognised and the row would never reach `delivered`.
    await post({ MessageSid: PROVIDER_SID, MessageStatus: "completed" });

    expect(await statusOf(id)).toBe("sent");
  });

  /** The callback URL a send is given: it names the sending Company. */
  const callbackFor = (companyId: string) =>
    `${RECEIPT_URL}?companyId=${companyId}`;

  const postTo = (
    url: string,
    params: Readonly<Record<string, string>>,
    signature = sign(url, params),
  ) => receipt(request(url, params, signature));

  // protects: a request waits for a send to be recorded only after its signature is checked
  // fails_when: an unverified receipt for an unknown SID is held before it is refused
  // no_claim: does not measure response time
  it.each(["named", "unnamed"])(
    "refuses an unverified receipt without waiting, on a URL with the Company %s",
    async (kind) => {
      const url =
        kind === "named" ? callbackFor(fixture.company.id) : RECEIPT_URL;
      const timers = vi.spyOn(globalThis, "setTimeout");

      const response = await postTo(
        url,
        { MessageSid: "SM-unknown", MessageStatus: "delivered" },
        "not-a-signature",
      );

      expect(response.status).toBe(403);
      expect(
        timers.mock.calls.filter(([, ms]) => ms === RECEIPT_SID_RETRY_MS),
      ).toHaveLength(0);
      timers.mockRestore();
    },
  );

  it("records a receipt posted to the URL that names its Company", async () => {
    const id = await sentRow();

    const response = await postTo(callbackFor(fixture.company.id), {
      MessageSid: PROVIDER_SID,
      MessageStatus: "delivered",
    });

    expect(response.status).toBe(204);
    expect(await statusOf(id)).toBe("delivered");
  });

  it("refuses a URL naming a Company that does not exist", async () => {
    const id = await sentRow();

    const response = await postTo(callbackFor(crypto.randomUUID()), {
      MessageSid: PROVIDER_SID,
      MessageStatus: "delivered",
    });

    expect(response.status).toBe(403);
    expect(await statusOf(id)).toBe("sent");
  });

  it("does not let one Company's receipt move another Company's row", async () => {
    const id = await sentRow();
    const [other] = await harness.db
      .insert(company)
      .values({
        name: "Other Company",
        smsNumber: "+14035550999",
        timeZone: "America/Edmonton",
      })
      .returning();
    await saveTwilioAccount(other!.id, AUTH_TOKEN);

    await postTo(callbackFor(other!.id), {
      MessageSid: PROVIDER_SID,
      MessageStatus: "delivered",
    });

    expect(await statusOf(id)).toBe("sent");
  });

  // protects: a receipt that overtakes the record of its own send is still applied
  // fails_when: it is refused because the provider SID is written a moment later
  // no_claim: does not cover a send recorded after the wait ends; the delivery wait then treats the alert as unconfirmed
  it("waits a moment for a SID that is being recorded", async () => {
    const id = await sentRow();
    await harness.db
      .update(messageLog)
      .set({ status: "sending", providerSid: null })
      .where(eq(messageLog.id, id));

    const answering = postTo(callbackFor(fixture.company.id), {
      MessageSid: PROVIDER_SID,
      MessageStatus: "undelivered",
    });
    await new Promise((resolve) => setTimeout(resolve, RECEIPT_SID_RETRY_MS));
    await harness.db
      .update(messageLog)
      .set({ status: "sent", providerSid: PROVIDER_SID })
      .where(eq(messageLog.id, id));

    expect((await answering).status).toBe(204);
    expect(await statusOf(id)).toBe("undelivered");
  });

  // protects: a receipt for a SID Waycheck never sent is refused, so a forged receipt cannot move a row it does not belong to
  // fails_when: an unknown SID is accepted as a receipt
  // no_claim: does not cover a receipt for a SID that belongs to a Company whose token is missing
  it("refuses a receipt for a SID it has never seen", async () => {
    const response = await post({
      MessageSid: "SM-unknown",
      MessageStatus: "delivered",
    });

    expect(response.status).toBe(403);
  });

  // protects: a signed delivered receipt for a linked alert arms one persisted ACK deadline and one durable timeout job; replay and a late nonterminal status change neither
  // fails_when: a replay re-arms the deadline or enqueues a second job, or a late `sent` status rewrites it
  // no_claim: uses the signed route and the real pg-boss adapter on the test database; Twilio itself is not contacted
  it("arms one acknowledgement deadline for a linked alert, unchanged by replay or a late status", async () => {
    const [active] = await harness.db
      .insert(journey)
      .values({
        companyId: fixture.company.id,
        travellerId: fixture.traveller.id,
        monitorId: fixture.monitor.id,
        state: "underway",
        startPoint: "Calgary",
        destination: "Red Deer",
        plannedDeparture: new Date(START.getTime() - 30 * 60_000),
        expectedArrival: new Date(START.getTime() + 120 * 60_000),
        handsFree: true,
        startedAt: new Date(START.getTime() - 30 * 60_000),
      })
      .returning();
    const [alert] = await harness.db
      .insert(monitorAlert)
      .values({
        companyId: fixture.company.id,
        journeyId: active!.id,
        purpose: "monitor_alert_extension_denied",
        originKey: `monitor_alert_extension_denied:${PROVIDER_SID}`,
        subjectId: active!.id,
        arrivalRound: null,
      })
      .returning();
    const row = await insertOutbound(
      harness.db,
      {
        companyId: fixture.company.id,
        personId: fixture.monitor.id,
        journeyId: active!.id,
        purpose: "monitor_alert_extension_denied",
        body: "Waycheck ALERT: a linked test alert.",
        dedupeKey: `monitor_alert_extension_denied:${PROVIDER_SID}`,
        monitorAlert: { id: alert!.id, step: 1 },
      },
      START,
    );
    await harness.db
      .update(messageLog)
      .set({ status: "sent", providerSid: PROVIDER_SID })
      .where(eq(messageLog.id, row!.id));

    const first = await post({
      MessageSid: PROVIDER_SID,
      MessageStatus: "delivered",
    });
    expect(first.status).toBe(204);
    const [armed] = await harness.db
      .select()
      .from(monitorAlert)
      .where(eq(monitorAlert.id, alert!.id));
    expect(armed?.everDelivered).toBe(true);
    expect(armed?.ackDueAt).not.toBeNull();

    const jobsAt = async () =>
      harness.db.execute<{ data: unknown; start_after: Date }>(
        sql`select data, start_after from pgboss.job
            where name = 'alert.ack-timeout' and data->>'messageId' = ${row!.id}`,
      );
    const jobs = await jobsAt();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.data).toEqual({ alertId: alert!.id, messageId: row!.id });
    expect(new Date(jobs[0]!.start_after).getTime()).toBe(
      armed!.ackDueAt!.getTime(),
    );

    // Replay the same delivered receipt, then a late nonterminal status.
    expect(
      (await post({ MessageSid: PROVIDER_SID, MessageStatus: "delivered" }))
        .status,
    ).toBe(204);
    expect(
      (await post({ MessageSid: PROVIDER_SID, MessageStatus: "sent" })).status,
    ).toBe(204);

    const [after] = await harness.db
      .select()
      .from(monitorAlert)
      .where(eq(monitorAlert.id, alert!.id));
    expect(after?.ackDueAt).toEqual(armed!.ackDueAt);
    expect(await jobsAt()).toHaveLength(1);
  });
});
