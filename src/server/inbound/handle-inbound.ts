import { SMS_BODY_MAX_CHARS } from "../config";
import { setCompanyContext } from "../db/client";
import { companyIdBySmsNumber } from "../db/repo/company-scope";
import { insertInbound } from "../db/repo/message-log";
import { findCompanyById, findPersonByPhone } from "../db/repo/person";
import type { Deps } from "../deps";
import { approverNothingWaiting, monitorHelp } from "../domain/messages";
import type { PendingJob } from "../jobs/queues";
import { enqueueAll, queueReply } from "../outbox";
import { routeApproverText } from "./approver-flow";
import { routeTravellerText } from "./declaration-flow";
import { handleMonitorAck, isMonitorAck } from "./monitor-ack-flow";

/**
 * The only entry for an inbound text, whether it comes from `bun run sim` or, in a
 * later child issue, the Twilio webhook.
 *
 * One transaction covers recording the text, the transition it causes and the
 * reply it earns (safety invariant 2). Jobs are enqueued only after that commits.
 */

export interface InboundText {
  /** The Company's SMS number the text arrived at, E.164. */
  readonly to: string;
  /** The Company whose token signed the request. Omitted when nothing was signed: `to` names it. */
  readonly companyId?: string;
  /** The sender, E.164. */
  readonly from: string;
  readonly body: string;
  /** The provider's id for this text. The inbound idempotency key. */
  readonly providerSid: string;
}

export type InboundIgnoredReason =
  | "unknown_sender"
  | "duplicate"
  | "not_a_traveller"
  | "no_consent"
  | "no_pending_approval"
  | "no_pending_monitor_alert";

export interface InboundResult {
  readonly handled: boolean;
  readonly reason?: InboundIgnoredReason;
}

const IGNORED = (reason: InboundIgnoredReason): InboundResult => ({
  handled: false,
  reason,
});

export async function handleInbound(
  deps: Deps,
  received: InboundText,
): Promise<InboundResult> {
  const msg = { ...received, body: received.body.slice(0, SMS_BODY_MAX_CHARS) };
  const now = deps.clock.now();

  const companyId =
    msg.companyId ?? (await companyIdBySmsNumber(deps.db, msg.to));
  if (!companyId) {
    // Invariant 8: no reply to a number Waycheck does not serve. Invariant 1:
    // it is still visible, because a misrouted number is an operator problem.
    deps.log.info("inbound text to a number no Company owns", { to: msg.to });
    return IGNORED("unknown_sender");
  }
  setCompanyContext(companyId);
  const company = await findCompanyById(deps.db, companyId);
  if (!company) {
    deps.log.error("inbound text: Company lookup disappeared", { companyId });
    return IGNORED("unknown_sender");
  }

  const log = deps.log.child({ companyId: company.id });
  const sender = await findPersonByPhone(deps.db, company.id, msg.from);

  const jobs: PendingJob[] = [];
  const result = await deps.db.transaction(async (tx) => {
    const inbound = await insertInbound(
      tx,
      {
        companyId: company.id,
        personId: sender?.id ?? null,
        // A stranger's words are not Waycheck's to keep: the row records that a
        // text came, and its SID still stops a redelivery.
        body: sender ? msg.body : "",
        providerSid: msg.providerSid,
      },
      now,
    );

    if (!inbound) {
      // The provider SID is already on file, so this text has been acted on.
      log.info("inbound text already processed; ignoring the redelivery", {
        providerSid: msg.providerSid,
      });
      return IGNORED("duplicate");
    }

    if (!sender) {
      log.info("inbound text from a number that is not an enrolled person", {
        from: msg.from,
      });
      return IGNORED("unknown_sender");
    }

    const refuse = (body: string) =>
      queueReply(
        tx,
        jobs,
        {
          companyId: company.id,
          personId: sender.id,
          purpose: "not_recognized",
          body,
          dedupeKey: `not_recognized:${inbound.id}`,
        },
        now,
        log,
      );

    if (sender.role === "approver") {
      const handled = await routeApproverText({
        deps,
        exec: tx,
        company,
        approver: sender,
        body: msg.body,
        inboundId: inbound.id,
        now,
        jobs,
      });
      if (handled) return { handled: true } satisfies InboundResult;
      await refuse(approverNothingWaiting());
      log.info("inbound text from an Approver with no Approval waiting", {
        personId: sender.id,
      });
      return IGNORED("no_pending_approval");
    }

    if (sender.role === "monitor") {
      // Issue C2a: only an exact `ACK` acknowledges an alert.
      if (!isMonitorAck(msg.body)) {
        log.info(
          "inbound text from a Monitor that is not an alert acknowledgement",
          {
            personId: sender.id,
          },
        );
        await refuse(monitorHelp());
        return IGNORED("not_a_traveller");
      }
      return handleMonitorAck({
        deps,
        exec: tx,
        company,
        monitor: sender,
        inboundId: inbound.id,
        now,
        jobs,
      });
    }

    if (sender.role !== "traveller") {
      log.info(
        "inbound text from a role with no text flow, logged and ignored",
        {
          personId: sender.id,
        },
      );
      return IGNORED("not_a_traveller");
    }

    if (sender.consent !== "granted") {
      // Watching someone who has not consented is the one thing worse than not
      // watching them, so this is a warning rather than an ordinary event.
      log.warn("inbound text from a Traveller who has not granted consent", {
        personId: sender.id,
        consent: sender.consent,
      });
      return IGNORED("no_consent");
    }

    await routeTravellerText({
      deps,
      exec: tx,
      company,
      traveller: sender,
      body: msg.body,
      inboundId: inbound.id,
      now,
      jobs,
    });

    return { handled: true } satisfies InboundResult;
  });

  await enqueueAll(deps.enqueue, jobs);

  return result;
}
