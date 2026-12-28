import { asc, eq } from "drizzle-orm";
import twilio from "twilio";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { resetConfigCache } from "@/server/config";
import { createScheduled, transitionCheckIn } from "@/server/db/repo/check-in";
import { insertOutbound } from "@/server/db/repo/message-log";
import { upsertCredential } from "@/server/db/repo/credential";
import { sealCredential } from "@/server/crypto/credentials";
import { transitionJourney } from "@/server/db/repo/journey";
import {
  checkIn,
  journey,
  type CheckIn,
  type Journey,
} from "@/server/db/schema";
import {
  voiceCheckInNoneDue,
  voiceCheckInThanks,
  voiceCheckInUnclear,
} from "@/server/domain/messages";

import { POST as keypress } from "../../app/api/voice/checkin/route";
import { GET as script } from "../../app/api/voice/script/route";
import {
  createHarness,
  seedFixture,
  testDbUrl,
  truncateAll,
  type Fixture,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: the Traveller's Voice Confirmation, `GLOSSARY.md`: a Check-in is
 *     answered by SMS reply **or** by keypress. Pressing 1 confirms the Check-in
 *     through the same function the `OK` path uses; any other key or none
 *     confirms nothing and leaves T2 to alert the Monitor. Both routes refuse an
 *     unsigned request, and the script is read from the row rather than the URL
 *   fails_when: a keypress confirms the wrong Journey's Check-in, an unsigned
 *     request is answered, a key other than 1 confirms, a keypress on an already
 *     answered Check-in invents a confirmation, or the gather action URL does not
 *     carry the message id
 *   no_claim: does not prove Twilio speaks the TwiML or dials anything, and does
 *     not cover T1 or T2, which are tests/integration/checkin.test.ts
 */

const NOW = new Date("2026-07-15T16:00:00.000Z");
const AUTH_TOKEN = "test-auth-token-not-a-real-one";
const BASE_URL = "https://waycheck.example.com";

const CREDENTIALS_KEY = "test-credentials-key-of-16-plus-chars";

const saved = {
  databaseUrl: process.env.DATABASE_URL,
  provider: process.env.SMS_PROVIDER,
  maps: process.env.MAPS_PROVIDER,
  base: process.env.PUBLIC_BASE_URL,
  credentialsKey: process.env.WAYCHECK_CREDENTIALS_KEY,
};

let harness: Harness;
let fixture: Fixture;

beforeEach(async () => {
  process.env.DATABASE_URL = testDbUrl();
  process.env.SMS_PROVIDER = "twilio";
  process.env.MAPS_PROVIDER = "google";
  process.env.PUBLIC_BASE_URL = BASE_URL;
  process.env.WAYCHECK_CREDENTIALS_KEY = CREDENTIALS_KEY;
  resetConfigCache();

  harness = createHarness(NOW, { WAYCHECK_CREDENTIALS_KEY: CREDENTIALS_KEY });
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
  await upsertCredential(
    harness.db,
    fixture.company.id,
    {
      twilioAccountSid: "AC00000000000000000000000000000000",
      twilioAuthTokenEncrypted: sealCredential(
        harness.config,
        fixture.company.id,
        AUTH_TOKEN,
      ),
      updatedBy: "test",
    },
    NOW,
  );
});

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

/** A Journey underway with one Check-in prompted and its Voice Confirmation placed. */
async function journeyAwaitingKeypress(): Promise<{
  readonly active: Journey;
  readonly checkIn: CheckIn;
  readonly messageId: string;
}> {
  const [declaring] = await harness.db
    .insert(journey)
    .values({
      companyId: fixture.company.id,
      travellerId: fixture.traveller.id,
      monitorId: fixture.monitor.id,
      state: "declaring",
      declarationStep: "start_point",
      startPoint: "Calgary",
      destination: "Red Deer",
      plannedDeparture: new Date(NOW.getTime() - 30 * 60_000),
      expectedArrival: new Date(NOW.getTime() + 120 * 60_000),
      handsFree: true,
    })
    .returning();
  if (!declaring)
    throw new Error("fixture: the Journey insert returned no row");

  const ready = await transitionJourney(
    harness.db,
    declaring,
    "ready",
    {},
    NOW,
  );
  const active = await transitionJourney(
    harness.db,
    ready,
    "underway",
    { startedAt: NOW },
    NOW,
  );

  const [scheduled] = await createScheduled(
    harness.db,
    active.id,
    [new Date(NOW.getTime() + 60 * 60_000)],
    NOW,
  );
  if (!scheduled) throw new Error("fixture: no Check-in was created");
  const prompted = await transitionCheckIn(
    harness.db,
    scheduled,
    "prompted",
    { promptSentAt: NOW },
    NOW,
  );

  const call = await insertOutbound(
    harness.db,
    {
      companyId: active.companyId,
      personId: active.travellerId,
      journeyId: active.id,
      purpose: "checkin_voice_prompt",
      body: "Voice Confirmation for check-in 1.",
      dedupeKey: `checkin_voice_prompt:${prompted.id}`,
      channel: "voice",
    },
    NOW,
  );
  if (!call) throw new Error("fixture: the voice row insert returned no row");

  return { active, checkIn: prompted, messageId: call.id };
}

function scriptRequest(messageId: string): Request {
  const url = `${BASE_URL}/api/voice/script?messageId=${messageId}`;
  return new Request(url, {
    headers: {
      "x-twilio-signature": twilio.getExpectedTwilioSignature(
        AUTH_TOKEN,
        url,
        {},
      ),
    },
  });
}

function keypressRequest(
  messageId: string,
  digits: string | null,
  signed = true,
): Request {
  const url = `${BASE_URL}/api/voice/checkin?messageId=${messageId}`;
  const params: Record<string, string> =
    digits === null ? {} : { Digits: digits };
  const body = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    body.append(key, value);
  }

  return new Request(url, {
    method: "POST",
    body,
    ...(signed
      ? {
          headers: {
            "x-twilio-signature": twilio.getExpectedTwilioSignature(
              AUTH_TOKEN,
              url,
              params,
            ),
          },
        }
      : {}),
  });
}

async function states(): Promise<readonly string[]> {
  const rows = await harness.db
    .select()
    .from(checkIn)
    .orderBy(asc(checkIn.seq));
  return rows.map((row) => row.state);
}

describe("the spoken script", () => {
  it("gathers one digit and carries the message id in its action URL", async () => {
    const { messageId } = await journeyAwaitingKeypress();
    const response = await script(scriptRequest(messageId));

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/xml");

    const xml = await response.text();
    expect(xml).toContain('<Gather numDigits="1"');
    expect(xml).toContain(`/api/voice/checkin?messageId=${messageId}`);
    expect(xml).toContain("Press 1 if you are safe");
  });

  it("refuses an unsigned request", async () => {
    const { messageId } = await journeyAwaitingKeypress();

    const response = await script(
      new Request(`${BASE_URL}/api/voice/script?messageId=${messageId}`),
    );

    expect(response.status).toBe(403);
  });

  // protects: the signature and the Gather callback both use PUBLIC_BASE_URL even when the local request URL differs
  // fails_when: request.url decides either the signed URL or the callback authority
  // no_claim: does not prove Twilio accepts the callback URL; no call is placed
  it("verifies a bodyless GET over the configured authority and builds the callback from it", async () => {
    const { messageId } = await journeyAwaitingKeypress();
    const signedUrl = `${BASE_URL}/api/voice/script?messageId=${messageId}`;
    const localUrl = `http://127.0.0.1:3000/api/voice/script?messageId=${messageId}`;

    const response = await script(
      new Request(localUrl, {
        method: "GET",
        headers: {
          "x-twilio-signature": twilio.getExpectedTwilioSignature(
            AUTH_TOKEN,
            signedUrl,
            {},
          ),
        },
      }),
    );

    expect(response.status).toBe(200);
    const xml = await response.text();
    expect(xml).toContain(
      `action="${BASE_URL}/api/voice/checkin?messageId=${messageId}"`,
    );
  });
});

describe("the keypress", () => {
  it("confirms the Check-in when 1 is pressed", async () => {
    const { messageId, checkIn: prompted } = await journeyAwaitingKeypress();

    const response = await keypress(keypressRequest(messageId, "1"));

    expect(response.status).toBe(200);
    expect(await response.text()).toContain(voiceCheckInThanks());
    expect(await states()).toEqual(["confirmed"]);

    const [after] = await harness.db
      .select()
      .from(checkIn)
      .where(eq(checkIn.id, prompted.id));
    expect(after?.repliedAt).not.toBeNull();
  });

  it("confirms nothing when another key is pressed", async () => {
    const { messageId } = await journeyAwaitingKeypress();

    const response = await keypress(keypressRequest(messageId, "7"));

    expect(await response.text()).toContain(voiceCheckInUnclear());
    // Still awaiting: T2 is what decides whether the Monitor is alerted.
    expect(await states()).toEqual(["prompted"]);
  });

  it("confirms nothing when the gather timed out with no digits", async () => {
    const { messageId } = await journeyAwaitingKeypress();

    await keypress(keypressRequest(messageId, null));

    expect(await states()).toEqual(["prompted"]);
  });

  it("refuses an unsigned keypress and confirms nothing", async () => {
    const { messageId } = await journeyAwaitingKeypress();

    const response = await keypress(keypressRequest(messageId, "1", false));

    expect(response.status).toBe(403);
    expect(await states()).toEqual(["prompted"]);
  });

  it("says the Check-in is already recorded when the Traveller texted OK first", async () => {
    const { messageId, checkIn: prompted } = await journeyAwaitingKeypress();
    await transitionCheckIn(
      harness.db,
      prompted,
      "confirmed",
      { repliedAt: NOW },
      NOW,
    );

    const response = await keypress(keypressRequest(messageId, "1"));

    expect(response.status).toBe(200);
    expect(await response.text()).toContain(voiceCheckInNoneDue());
    expect(await states()).toEqual(["confirmed"]);
  });

  // protects: a keypress answers only the Check-in its call was placed for
  // fails_when: the same signed keypress, sent again, confirms the next Check-in nobody answered
  // no_claim: does not cover how a signed request could be captured
  it("does not confirm a later Check-in when a keypress is sent again", async () => {
    const { active, messageId } = await journeyAwaitingKeypress();
    await keypress(keypressRequest(messageId, "1"));
    const [later] = await createScheduled(
      harness.db,
      active.id,
      [new Date(NOW.getTime() + 90 * 60_000)],
      NOW,
      { firstSeq: 2, total: 2 },
    );
    await transitionCheckIn(
      harness.db,
      later!,
      "prompted",
      { promptSentAt: NOW },
      NOW,
    );

    const response = await keypress(keypressRequest(messageId, "1"));

    expect(await response.text()).toContain(voiceCheckInNoneDue());
    expect(await states()).toEqual(["confirmed", "prompted"]);
    expect(await (await script(scriptRequest(messageId))).text()).toContain(
      voiceCheckInNoneDue(),
    );
  });

  // protects: a Check-in is answered only while the Journey is underway
  // fails_when: a call that rings after arrival records a Check-in on the finished Journey
  // no_claim: does not stop the call itself from ringing
  it("confirms nothing once the Journey has arrived", async () => {
    const { active, messageId } = await journeyAwaitingKeypress();
    await transitionJourney(
      harness.db,
      active,
      "arrived",
      { arrivedAt: NOW, closeReason: "arrived" },
      NOW,
    );

    const response = await keypress(keypressRequest(messageId, "1"));

    expect(await response.text()).toContain(voiceCheckInNoneDue());
    expect(await states()).toEqual(["prompted"]);
  });
});
