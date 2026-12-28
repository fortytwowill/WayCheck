import { z } from "zod";

import { findCheckInOfCall } from "@/server/db/repo/check-in";
import { findJourneyParties } from "@/server/db/repo/journey";
import { findById } from "@/server/db/repo/message-log";
import {
  voiceAlertScript,
  voiceCheckInNoneDue,
  voiceCheckInScript,
} from "@/server/domain/messages";
import {
  alertCallTwiml,
  checkInCallTwiml,
  spokenReplyTwiml,
} from "@/server/domain/voice";
import {
  companyOfMessageId,
  twimlResponse,
  verifyTwilioWebhook,
} from "@/server/gateway/twilio-webhook";
import { webContext } from "@/server/web-context";
import { withCompanyScope } from "@/server/db/client";

/**
 * What the provider speaks when an alert call connects.
 *
 * The words come from the `message_log` row rather than from the query string,
 * so the URL cannot be edited into making Waycheck say something else. The
 * signature is still checked first: this URL names a message id, and without
 * the check anyone who guessed one could read an alert's contents aloud to
 * themselves.
 *
 * Twilio requests it with POST by default and GET when configured that way, and
 * signs both, so both are handled.
 */

export const dynamic = "force-dynamic";

const querySchema = z.object({ messageId: z.uuid() });

async function handle(request: Request): Promise<Response> {
  const context = webContext();
  const { db, log } = context;

  const verified = await verifyTwilioWebhook(
    request,
    context,
    "/api/voice/script",
    "voice script",
    companyOfMessageId(db),
  );
  if (verified instanceof Response) return verified;

  const parsed = querySchema.safeParse({
    messageId: new URL(request.url).searchParams.get("messageId"),
  });
  if (!parsed.success) {
    log.error("voice script rejected: no usable messageId");
    return new Response(null, { status: 400 });
  }

  const row = await findById(db, parsed.data.messageId);

  if (row?.purpose === "checkin_voice_prompt" && row.journeyId) {
    // The Traveller's Voice Confirmation: speak, then gather one digit about the
    // Check-in the call was placed for.
    const awaiting = await findCheckInOfCall(db, row);
    if (!awaiting) {
      log.info("voice Check-in script asked for with no Check-in awaiting", {
        messageId: row.id,
      });
      return twimlResponse(spokenReplyTwiml(voiceCheckInNoneDue()));
    }
    const script = voiceCheckInScript({ sequence: awaiting.seq });
    const actionUrl = new URL(
      `/api/voice/checkin?messageId=${row.id}`,
      verified.publicBaseUrl,
    ).toString();

    log.info("voice Check-in script served", {
      messageId: row.id,
      seq: awaiting.seq,
    });
    return twimlResponse(checkInCallTwiml({ script, actionUrl }));
  }

  if (!row || row.channel !== "voice") {
    // Invariant 1: the call is already connected, so silence would be a
    // Monitor's phone ringing and saying nothing. The log says why.
    log.error("voice script asked for a row that is not a voice message", {
      messageId: parsed.data.messageId,
      found: row !== undefined,
    });
    return new Response(null, { status: 404 });
  }

  log.info("voice script served", { messageId: row.id, purpose: row.purpose });
  const parties = row.journeyId
    ? await findJourneyParties(db, row.journeyId)
    : undefined;
  return twimlResponse(
    alertCallTwiml(
      voiceAlertScript({
        purpose: row.purpose,
        travellerName: parties?.traveller.name,
        body: row.body,
      }),
    ),
  );
}

const scoped = withCompanyScope(handle);
export { scoped as GET, scoped as POST };
