import {
  approvalSubject,
  decideApproval,
  type ApprovalSubject,
} from "../approval-flow";
import { addMinutes } from "../clock";
import { APPROVAL_LATE_ANSWER_HOURS } from "../config";
import {
  listPendingApprovalsAskedOf,
  missedAnApproval,
} from "../db/repo/approval";
import { findJourneyParties, type JourneyParties } from "../db/repo/journey";
import type { Executor } from "../db/client";
import { linkInboundToJourney } from "../db/repo/message-log";
import type { Approval, Company, Person } from "../db/schema";
import type { Deps } from "../deps";
import type { MessagePurpose } from "../domain/report";
import {
  approvalAnswerAck,
  approvalChoice,
  approvalReprompt,
  departureApprovalAnswerAck,
  departureApprovalReprompt,
  notRecognized,
} from "../domain/messages";
import { parseApprovalAnswer } from "../domain/reply";
import type { PendingJob } from "../jobs/queues";
import { queueReply } from "../outbox";

interface ApproverText {
  readonly deps: Deps;
  readonly exec: Executor;
  readonly company: Company;
  readonly approver: Person;
  readonly body: string;
  readonly inboundId: string;
  readonly now: Date;
  readonly jobs: PendingJob[];
}

/**
 * An Approver's text. The only thing it can mean is YES or NO to an Approval
 * they were asked about; anything else earns one reminder of the question. With
 * several waiting, only an answer that names one by its number decides it.
 * Returns false when no Approval is waiting on this person.
 */
export async function routeApproverText(input: ApproverText): Promise<boolean> {
  const { deps, exec, company, approver, now, jobs } = input;
  const waiting = await listPendingApprovalsAskedOf(
    exec,
    company.id,
    approver.id,
  );
  if (waiting.length === 0) return false;

  const answer = parseApprovalAnswer(input.body);
  const named =
    answer && answer.reference !== null
      ? waiting.find((one) => one.reference === answer.reference)
      : undefined;
  const pending = named ?? (waiting.length === 1 ? waiting[0] : undefined);
  if (!pending) {
    await askWhichApproval(input, waiting);
    return true;
  }
  // A number that names nothing waiting decides nothing, even with one Approval left.
  // Nor does an answer without one that may be late, and meant for an Approval that has ended.
  const isBare = answer?.reference === null;
  const isClear =
    named !== undefined ||
    (isBare &&
      !(await missedAnApproval(
        exec,
        company.id,
        approver.id,
        addMinutes(now, -APPROVAL_LATE_ANSWER_HOURS * 60),
      )));
  const decision = isClear ? answer : undefined;

  await linkInboundToJourney(exec, input.inboundId, pending.journeyId, now);

  const parties = await findJourneyParties(exec, pending.journeyId);
  if (!parties) throw new Error(`approval ${pending.id} lost its Journey`);
  const subject = await approvalSubject(exec, pending);
  const ctx = { exec, jobs, now, config: deps.config, log: deps.log };
  const send = (purpose: MessagePurpose, body: string, dedupeKey: string) =>
    queueReply(
      exec,
      jobs,
      {
        companyId: company.id,
        personId: approver.id,
        journeyId: pending.journeyId,
        purpose,
        body,
        dedupeKey,
      },
      now,
      deps.log,
    );

  if (decision) {
    const { approved } = decision;
    await decideApproval(
      ctx,
      pending,
      approved
        ? { approved, by: approver }
        : { approved, by: approver, cause: "approver_no" },
    );
    await send(
      "approval_answer_ack",
      ackBody(subject, parties, company.timeZone, approved),
      `approval_answer_ack:${pending.id}`,
    );
  } else {
    const reminder = repromptBody(
      subject,
      parties,
      company.timeZone,
      pending.reference,
    );
    await send(
      "approval_reprompt",
      // A bare YES or NO was understood; it just does not say which one.
      isBare ? reminder : notRecognized(reminder),
      `approval_reprompt:${input.inboundId}`,
    );
  }
  return true;
}

/** Lists what is waiting, each with its number, and decides nothing. */
async function askWhichApproval(
  input: ApproverText,
  waiting: readonly Approval[],
): Promise<void> {
  const { exec, company, approver, jobs, now } = input;
  const choices = [];
  for (const one of waiting) {
    const parties = await findJourneyParties(exec, one.journeyId);
    if (!parties) throw new Error(`approval ${one.id} lost its Journey`);
    const subject = await approvalSubject(exec, one);
    choices.push({
      reference: one.reference,
      travellerName: parties.traveller.name,
      newArrival:
        subject.kind === "extension" ? subject.extension.newArrival : null,
      zone: company.timeZone,
    });
  }
  await queueReply(
    exec,
    jobs,
    {
      companyId: company.id,
      personId: approver.id,
      purpose: "approval_reprompt",
      // A bare YES or NO was understood; it just does not say which one.
      body:
        parseApprovalAnswer(input.body)?.reference === null
          ? approvalChoice({ waiting: choices })
          : notRecognized(approvalChoice({ waiting: choices })),
      dedupeKey: `approval_reprompt:${input.inboundId}`,
    },
    now,
    input.deps.log,
  );
}

function ackBody(
  subject: ApprovalSubject,
  parties: JourneyParties,
  zone: string,
  approved: boolean,
): string {
  if (subject.kind === "departure") {
    return departureApprovalAnswerAck({
      approved,
      travellerName: parties.traveller.name,
    });
  }
  return approvalAnswerAck({
    approved,
    travellerName: parties.traveller.name,
    newArrival: subject.extension.newArrival,
    zone,
    monitorName: parties.monitor.name,
  });
}

function repromptBody(
  subject: ApprovalSubject,
  parties: JourneyParties,
  zone: string,
  reference: number,
): string {
  if (subject.kind === "departure") {
    return departureApprovalReprompt({
      travellerName: parties.traveller.name,
      reference,
    });
  }
  return approvalReprompt({
    travellerName: parties.traveller.name,
    newArrival: subject.extension.newArrival,
    zone,
    reference,
  });
}
