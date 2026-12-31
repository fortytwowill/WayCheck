import { z } from "zod";

import { systemClock } from "@/server/clock";
import {
  MESSAGING_CHECK_DEBOUNCE_SEC,
  MONITOR_ACK_WAIT_MINUTES_DEFAULT,
  MONITOR_ACK_WAIT_MINUTES_MAX,
  MONITOR_ACK_WAIT_MINUTES_MIN,
  WATCHDOG_INTERVAL_DEFAULT_SEC,
  WATCHDOG_INTERVAL_MAX_SEC,
  WATCHDOG_INTERVAL_MIN_SEC,
  type Config,
} from "@/server/config";
import { isPlatformOperator } from "@/server/console/access";
import {
  aiSummary,
  emailSummary,
  sourcesSummary,
} from "@/server/console/settings-summary";
import { ADMIN_ONLY, consoleGate, readJson } from "@/server/console/api";
import { E164 } from "@/server/domain/phone";
import { noStoreJson } from "@/server/web-response";
import { sealCredential } from "@/server/crypto/credentials";
import { webContext } from "@/server/web-context";
import { webDeps } from "@/server/web-deps";
import { findCredential, upsertCredential } from "@/server/db/repo/credential";
import { readWatchdogIntervalSec } from "@/server/db/repo/platform-setting";
import { companyIdBySmsNumber } from "@/server/db/repo/company-scope";
import {
  findCompanyById,
  findList,
  setCompanySmsNumber,
} from "@/server/db/repo/person";
import { withCompanyScope, type Database } from "@/server/db/client";
import { assessMessaging } from "@/server/domain/messaging-health";
import { probeTwilioAccount } from "@/server/gateway/twilio-gateway";

/**
 * Admin-only Company configuration (`docs/adr/0001` + `SPEC.md` Company
 * configuration): the Twilio account is sealed at rest with
 * `WAYCHECK_CREDENTIALS_KEY` and never rendered back after saving. The number
 * is the Company's one sending number, the same number texts are routed by, so
 * saving it here moves the Company's number. The contact lists have their own
 * route. Monitors are refused: configuration is an Admin-only surface.
 */

export const dynamic = "force-dynamic";

const CredentialsBody = z.object({
  twilioAccountSid: z
    .string()
    .regex(/^AC[0-9a-zA-Z]{32}$/, "must be a Twilio Account SID (AC…)"),
  twilioAuthToken: z.string().min(16).max(64),
  twilioFromNumber: z.string().regex(E164, "must be E.164 (+15551234567)"),
});

async function handleGet(request: Request): Promise<Response> {
  const { config, db } = webContext();
  const access = await consoleGate(request, db, systemClock.now(), ADMIN_ONLY);
  if (access instanceof Response) return access;

  const credential = await findCredential(db, access.companyId);
  const company = await findCompanyById(db, access.companyId);

  return noStoreJson({
    credentials:
      credential?.twilioAccountSid &&
      credential.twilioAuthTokenEncrypted &&
      company
        ? {
            configured: true,
            twilioAccountSid: credential.twilioAccountSid,
            twilioFromNumber: company.smsNumber,
            updatedAt: credential.updatedAt,
          }
        : { configured: false },
    watchdog: {
      intervalSec:
        (await readWatchdogIntervalSec(db)) ?? WATCHDOG_INTERVAL_DEFAULT_SEC,
      minSec: WATCHDOG_INTERVAL_MIN_SEC,
      maxSec: WATCHDOG_INTERVAL_MAX_SEC,
      editable: await isPlatformOperator(
        db,
        access.userId,
        config.operatorEmail,
      ),
    },
    monitorAcknowledgement: {
      timeoutMin:
        company?.monitorAckTimeoutMin ?? MONITOR_ACK_WAIT_MINUTES_DEFAULT,
      minMinutes: MONITOR_ACK_WAIT_MINUTES_MIN,
      maxMinutes: MONITOR_ACK_WAIT_MINUTES_MAX,
    },
    sources: sourcesSummary(credential),
    email: emailSummary(credential),
    ai: aiSummary(credential),
    monitorList: await findList(db, access.companyId, "monitor"),
    approverList: await findList(db, access.companyId, "approver"),
  });
}

/**
 * Why the Company may not take this sending number, or undefined when it may. A
 * number belongs to one Company, so it must be in the Twilio account being saved:
 * otherwise an Admin could take one that another Company needs.
 */
async function numberRefusal(
  db: Database,
  config: Config,
  companyId: string,
  body: z.infer<typeof CredentialsBody>,
): Promise<string | undefined> {
  if (config.smsProvider !== "twilio") return undefined;
  const company = await findCompanyById(db, companyId);
  if (company?.smsNumber === body.twilioFromNumber) return undefined;
  const probe = await probeTwilioAccount({
    accountSid: body.twilioAccountSid,
    authToken: body.twilioAuthToken,
    from: body.twilioFromNumber,
  });
  // Any other fault, such as a suspended account, is the messaging check's to report.
  return probe.kind === "answered" && probe.numberFound
    ? undefined
    : assessMessaging(probe).detail;
}

async function handlePut(request: Request): Promise<Response> {
  const { config, db } = webContext();
  const access = await consoleGate(request, db, systemClock.now(), ADMIN_ONLY);
  if (access instanceof Response) return access;

  const body = await readJson(request, CredentialsBody);
  if (body instanceof Response) return body;

  const notOwned = await numberRefusal(db, config, access.companyId, body);
  if (notOwned) return noStoreJson({ error: notOwned }, 400);

  const now = systemClock.now();
  // One transaction, so a number taken by another Company between the check
  // and the write cannot both win: the unique sms_number index refuses the second.
  const outcome = await db.transaction(async (tx) => {
    const holder = await companyIdBySmsNumber(tx, body.twilioFromNumber);
    if (holder && holder !== access.companyId) return "taken" as const;

    await upsertCredential(
      tx,
      access.companyId,
      {
        twilioAccountSid: body.twilioAccountSid,
        // Sealed before it touches a row; the plaintext never persists.
        twilioAuthTokenEncrypted: sealCredential(
          config,
          access.companyId,
          body.twilioAuthToken,
        ),
        updatedBy: access.userId,
      },
      now,
    );
    await setCompanySmsNumber(tx, access.companyId, body.twilioFromNumber);
    return "saved" as const;
  });

  if (outcome === "taken") {
    return noStoreJson(
      { error: "That number already belongs to another Company." },
      409,
    );
  }

  // Checked now rather than at the next hour, so a corrected token clears START at once.
  const deps = await webDeps();
  await deps.enqueue(
    "messaging.check",
    { companyId: access.companyId },
    {
      singletonKey: access.companyId,
      debounceSeconds: MESSAGING_CHECK_DEBOUNCE_SEC,
    },
  );

  return noStoreJson(
    {
      configured: true,
      twilioAccountSid: body.twilioAccountSid,
      twilioFromNumber: body.twilioFromNumber,
    },
    200,
  );
}

export const GET = withCompanyScope(handleGet);
export const PUT = withCompanyScope(handlePut);
