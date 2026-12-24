import { beforeEach, describe, expect, it, vi } from "vitest";

import { sealCredential } from "@/server/crypto/credentials";
import { upsertCredential } from "@/server/db/repo/credential";
import { SendFailedError } from "@/server/gateway/message-gateway";
import { TwilioGateway } from "@/server/gateway/twilio-gateway";

import {
  createHarness,
  seedFixture,
  truncateAll,
  type Fixture,
  type Harness,
} from "./support/harness";

/**
 * card:
 *   protects: the real gateway sends only through the sending Company's own saved
 *     Twilio account. A Company with no usable account is refused before any
 *     network call, with a reason a Monitor's Waycheck operator can act on
 *   fails_when: a send for a Company with no credential reaches Twilio, a
 *     refusal is reported without its reason, or an unreadable token is sent with
 *   no_claim: does not prove Twilio accepts a message: an accepted send needs a
 *     real account and is exercised by hand, as the README warns
 */

// No request may leave a test. The refusals below happen before a client exists.
const create = vi.hoisted(() => vi.fn());
vi.mock("twilio", () => ({
  default: () => ({ messages: { create }, calls: { create } }),
}));

const START = new Date("2026-07-15T16:00:00.000Z");
const CREDENTIALS_KEY = "test-credentials-key-of-16-plus-chars";

let harness: Harness;
let fixture: Fixture;
let gateway: TwilioGateway;

beforeEach(async () => {
  harness = createHarness(START, { WAYCHECK_CREDENTIALS_KEY: CREDENTIALS_KEY });
  await truncateAll(harness.db);
  fixture = await seedFixture(harness.db);
  gateway = new TwilioGateway({
    db: harness.db,
    config: harness.config,
    log: harness.log,
  });
});

const text = () => ({
  companyId: fixture.company.id,
  from: fixture.company.smsNumber,
  to: fixture.traveller.phone,
  body: "Waycheck: a test text.",
});

describe("a send through the real gateway", () => {
  // protects: a Company that never saved a Twilio account is refused for a text, with the reason
  // fails_when: the send is attempted, or the error names nothing
  // no_claim: does not cover the call path (placeCall is the same guard)
  it("refuses a text for a Company with no Twilio credentials saved", async () => {
    await expect(gateway.sendSms(text())).rejects.toThrow(SendFailedError);
    await expect(gateway.sendSms(text())).rejects.toThrow(
      "The Company has no Twilio credentials saved in Settings.",
    );
  });

  // protects: a call is refused the same way, so a voice alert never leaves for a Company without an account
  // fails_when: placeCall reaches Twilio for a Company with no account
  // no_claim: does not cover the TwiML URL, which the voice webhook tests cover
  it("refuses a call for a Company with no Twilio credentials saved", async () => {
    await expect(
      gateway.placeCall({
        ...text(),
        twimlUrl: "https://waycheck.example.com/api/voice/script",
      }),
    ).rejects.toThrow(
      "The Company has no Twilio credentials saved in Settings.",
    );
  });

  // protects: the status callback of a text and of a call names the sending Company
  // fails_when: the URL Twilio is given leaves the Company out, so its receipt cannot be checked until the send is recorded
  // no_claim: Twilio is not contacted; the client is a stand-in
  it("names the sending Company on the status callback URL", async () => {
    harness = createHarness(START, {
      WAYCHECK_CREDENTIALS_KEY: CREDENTIALS_KEY,
      TWILIO_STATUS_CALLBACK_URL: "https://waycheck.example.com/api/sms/status",
    });
    await upsertCredential(
      harness.db,
      fixture.company.id,
      {
        twilioAccountSid: "AC00000000000000000000000000000000",
        twilioAuthTokenEncrypted: sealCredential(
          harness.config,
          fixture.company.id,
          "a-test-token",
        ),
        updatedBy: "test",
      },
      START,
    );
    gateway = new TwilioGateway({
      db: harness.db,
      config: harness.config,
      log: harness.log,
    });
    create.mockResolvedValue({ sid: "SM-test", status: "queued" });

    await gateway.sendSms(text());
    await gateway.placeCall({
      ...text(),
      twimlUrl: "https://waycheck.example.com/api/voice/script",
    });

    const statusCallback = `https://waycheck.example.com/api/sms/status?companyId=${fixture.company.id}`;
    expect(create.mock.calls).toMatchObject([
      [{ statusCallback }],
      [{ statusCallback }],
    ]);
  });

  // protects: a token saved for one Company is not used for another, even when the row holds it
  // fails_when: the send goes ahead with the other Company's token
  // no_claim: does not cover a token stored before values were bound to a Company
  it("refuses a send with a token sealed for another Company", async () => {
    await upsertCredential(
      harness.db,
      fixture.company.id,
      {
        twilioAccountSid: "AC00000000000000000000000000000000",
        twilioAuthTokenEncrypted: sealCredential(
          harness.config,
          crypto.randomUUID(),
          "a-token-of-another-company",
        ),
        updatedBy: "test",
      },
      START,
    );

    await expect(gateway.sendSms(text())).rejects.toThrow(
      "The saved Twilio token could not be opened on this server.",
    );
  });

  // protects: a saved token that cannot be opened is reported as such, not sent with
  // fails_when: the unreadable token is used, or the refusal omits the reason
  // no_claim: does not cover a token sealed under another key that still decodes
  it("refuses a send when the saved token cannot be opened on this server", async () => {
    await upsertCredential(
      harness.db,
      fixture.company.id,
      {
        twilioAccountSid: "AC00000000000000000000000000000000",
        twilioAuthTokenEncrypted: "not-a-sealed-token",
        updatedBy: "test",
      },
      START,
    );

    await expect(gateway.sendSms(text())).rejects.toThrow(
      "The saved Twilio token could not be opened on this server.",
    );
  });
});
