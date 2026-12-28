import type { Executor } from "./db/client";
import {
  findDepartureApproval,
  findPendingApprovalForJourney,
  insertPendingApproval,
  listAskedPersonIds,
  lockPendingApprovalsAsking,
  markAsked,
  StaleApprovalError,
  transitionApproval,
} from "./db/repo/approval";
import { findArrivalExtensionById } from "./db/repo/arrival-extension";
import {
  findById as findJourneyById,
  findJourneyParties,
  transitionJourney,
  type JourneyParties,
} from "./db/repo/journey";
import { findList, removeFromList, type ListEntry } from "./db/repo/person";
import { findSourceCheck } from "./db/repo/source-check";
import type {
  Approval,
  ArrivalExtension,
  DenialCause,
  Journey,
  JourneyState,
  Person,
} from "./db/schema";
import { findConsoleUserName } from "./console/access";
import { RISK_SCORE_THRESHOLD_DEFAULT, type Config } from "./config";
import {
  arrivalVerdict,
  daylightVerdict,
  daylightWindow,
  departureApprovalReasons,
  formatReasons,
  parseReasons,
  type ApprovalReason,
} from "./domain/departure-approval";
import {
  approvalRequest,
  departureApproved,
  departureApprovalRequest,
  departureApprovalRequested,
  departureDenied,
  monitorAlertExtensionDenied,
  monitorExtensionApproved,
  type ApprovalReasonsInput,
} from "./domain/messages";
import {
  SourceCheckResultSchema,
  type SourceCheckResult,
} from "./domain/source-check";
import type { PendingJob } from "./jobs/queues";
import type { Logger } from "./log";
import { queueMonitorAlert } from "./monitor-alerts";
import { queueText } from "./outbox";
import { addMinutes, MS_PER_MINUTE } from "./clock";

/**
 * Approval of an Arrival Extension that raised the Risk Score above the
 * threshold, or of a Journey whose drive falls outside daylight, raises a
 * reason, or has poor phone coverage (SPEC.md Journey lifecycle 4). An extension
 * has already applied, so monitoring never lapses; a departure Approval holds the
 * Journey at `ready` until it is decided.
 *
 * Every function runs inside the caller's transaction and only collects jobs
 * (safety invariant 2): the caller enqueues them after the commit.
 */

export interface ApprovalContext {
  readonly exec: Executor;
  readonly jobs: PendingJob[];
  readonly now: Date;
  readonly config: Config;
  readonly log: Logger;
}

export type ApprovalDecision =
  | { readonly approved: true; readonly by: Person }
  | {
      readonly approved: false;
      readonly by: Person | null;
      readonly cause: DenialCause;
    };

/** What an Approval is about: an Arrival Extension, or a departure with the reasons it needs one. */
export type ApprovalSubject =
  | { readonly kind: "extension"; readonly extension: ArrivalExtension }
  | {
      readonly kind: "departure";
      readonly departureAt: Date;
      readonly arrivalAt: Date;
      readonly reasons: readonly ApprovalReason[];
    };

export interface DepartureRequest {
  readonly departure: Date;
  readonly arrival: Date;
  readonly reasons: readonly ApprovalReason[];
}

export async function approvalSubject(
  exec: Executor,
  approval: Approval,
): Promise<ApprovalSubject> {
  if (approval.arrivalExtensionId) {
    const extension = await findArrivalExtensionById(
      exec,
      approval.arrivalExtensionId,
    );
    if (!extension)
      throw new Error(`approval ${approval.id} lost its extension`);
    return { kind: "extension", extension };
  }
  if (!approval.departureAt || !approval.arrivalAt || !approval.reasons) {
    throw new Error(
      `approval ${approval.id} is neither an extension nor a departure`,
    );
  }
  return {
    kind: "departure",
    departureAt: approval.departureAt,
    arrivalAt: approval.arrivalAt,
    reasons: parseReasons(approval.reasons),
  };
}

/** The Journey state in which an Approval is still wanted: `underway` for an extension, `ready` before departure. */
export function liveJourneyState(approval: Approval): JourneyState {
  return approval.arrivalExtensionId ? "underway" : "ready";
}

/** The sun times stored for the Journey, or undefined until its source check is saved. */
export async function daylightOf(
  exec: Executor,
  journeyId: string,
): Promise<SourceCheckResult["daylight"] | undefined> {
  const stored = await findSourceCheck(exec, journeyId);
  return stored
    ? SourceCheckResultSchema.parse(stored.result).daylight
    : undefined;
}

/** The reasons this Journey needs Approval, if it departed and arrived at these times under this daylight. */
export function reasonsToApprove(
  journey: Pick<Journey, "riskScore" | "phoneCoverage">,
  daylight: SourceCheckResult["daylight"],
  times: { readonly departure: Date; readonly arrival: Date },
): ApprovalReason[] {
  return departureApprovalReasons({
    riskScore: journey.riskScore,
    threshold: RISK_SCORE_THRESHOLD_DEFAULT,
    phoneCoverage: journey.phoneCoverage,
    daylight: daylightVerdict({ ...times, daylight }),
  });
}

/** The facts the reason wording names, read from the Journey as it stands. */
async function reasonsInput(
  exec: Executor,
  journey: Journey,
  zone: string,
  reasons: readonly ApprovalReason[],
): Promise<ApprovalReasonsInput> {
  const daylight = await daylightOf(exec, journey.id);
  return {
    reasons,
    riskScore: journey.riskScore,
    window: daylight ? daylightWindow(daylight) : null,
    zone,
  };
}

/** Opens an Approval for a fresh extension and asks the top Approver, or denies it when there is none. */
export async function requestApproval(
  ctx: ApprovalContext,
  extension: ArrivalExtension,
  companyId: string,
): Promise<Approval> {
  const approval = await insertPendingApproval(
    ctx.exec,
    {
      companyId,
      journeyId: extension.journeyId,
      arrivalExtensionId: extension.id,
    },
    ctx.now,
  );
  const [first] = await findList(ctx.exec, companyId, "approver");
  if (!first) {
    return decideApproval(ctx, approval, {
      approved: false,
      by: null,
      cause: "no_approver",
    });
  }
  return (await askApprover(ctx, approval, first)) ?? approval;
}

/**
 * Whether an approved departure Approval still answers for this drive: it gave
 * every reason the drive has now, and the departure is within the ready window of
 * the one the Approver was told about. That window is how far from its planned
 * departure a Journey may start at all, so an ordinary late START is covered.
 */
export function coversDeparture(
  approval: Approval,
  request: DepartureRequest,
  config: Config,
): boolean {
  if (approval.state !== "approved") return false;
  if (!approval.departureAt || !approval.reasons) return false;
  const given = new Set(parseReasons(approval.reasons));
  const movedMs = Math.abs(
    request.departure.getTime() - approval.departureAt.getTime(),
  );
  return (
    movedMs <= config.readyExpiryMin * MS_PER_MINUTE &&
    request.reasons.every((reason) => given.has(reason))
  );
}

/**
 * Opens a departure Approval, tells the Traveller, and asks the top Approver.
 * With no Approver it is denied at once. Returns the existing row when one is
 * waiting or already covers this drive, so a second source check cannot open
 * another. An approved row that does not cover it stays as the record of what
 * was approved.
 */
export async function requestDepartureApproval(
  ctx: ApprovalContext,
  journey: Journey,
  request: DepartureRequest,
): Promise<Approval> {
  const existing = await findDepartureApproval(ctx.exec, journey.id);
  if (
    existing &&
    (existing.state === "pending" ||
      coversDeparture(existing, request, ctx.config))
  )
    return existing;

  const approval = await insertPendingApproval(
    ctx.exec,
    {
      companyId: journey.companyId,
      journeyId: journey.id,
      departureAt: request.departure,
      arrivalAt: request.arrival,
      reasons: formatReasons(request.reasons),
    },
    ctx.now,
  );
  const [first] = await findList(ctx.exec, journey.companyId, "approver");
  if (!first) {
    return decideApproval(ctx, approval, {
      approved: false,
      by: null,
      cause: "no_approver",
    });
  }

  const zone = await journeyZone(ctx.exec, journey.id);
  await queueText(
    ctx.exec,
    ctx.jobs,
    {
      companyId: journey.companyId,
      personId: journey.travellerId,
      journeyId: journey.id,
      purpose: "departure_approval_requested",
      body: departureApprovalRequested({
        ...(await reasonsInput(ctx.exec, journey, zone, request.reasons)),
        approverName: first.name,
        approverPhone: first.phone,
      }),
      dedupeKey: `departure_approval_requested:${approval.id}`,
    },
    ctx.now,
  );
  return (await askApprover(ctx, approval, first)) ?? approval;
}

async function journeyZone(exec: Executor, journeyId: string): Promise<string> {
  const parties = await findJourneyParties(exec, journeyId);
  if (!parties) throw new Error(`Journey ${journeyId} does not exist`);
  return parties.company.timeZone;
}

/** The text an Approver is asked: the extension, or the departure with its reasons. */
async function requestBody(
  ctx: ApprovalContext,
  parties: JourneyParties,
  subject: ApprovalSubject,
  reference: number,
): Promise<string> {
  if (subject.kind === "departure") {
    return departureApprovalRequest({
      ...(await reasonsInput(
        ctx.exec,
        parties.journey,
        parties.company.timeZone,
        subject.reasons,
      )),
      travellerName: parties.traveller.name,
      startPoint: parties.journey.startPoint ?? "their start",
      destination: parties.journey.destination ?? "their destination",
      departure: subject.departureAt,
      arrival: subject.arrivalAt,
      reference,
    });
  }
  const requesterName = await findConsoleUserName(
    ctx.exec,
    subject.extension.requestedByUserId,
  );
  const { newArrival, riskScoreAfter } = subject.extension;
  const daylight = await daylightOf(ctx.exec, parties.journey.id);
  return approvalRequest({
    reasons: departureApprovalReasons({
      riskScore: riskScoreAfter,
      threshold: RISK_SCORE_THRESHOLD_DEFAULT,
      phoneCoverage: null, // accepted before START; more time does not change it
      daylight: arrivalVerdict(newArrival, daylight),
    }),
    window: daylight ? daylightWindow(daylight) : null,
    requesterName,
    travellerName: parties.traveller.name,
    destination: parties.journey.destination ?? "their destination",
    newArrival,
    riskScore: riskScoreAfter,
    reason: subject.extension.reason,
    zone: parties.company.timeZone,
    reference,
  });
}

/**
 * Leaves an Approver who did not answer, or is no longer on the list: asks the
 * first Approver on the list who has not been asked yet, or denies when nobody is
 * left. The list may have changed since the last ask, so who was asked is read
 * from the texts and not from a position.
 */
export async function askNextApprover(
  ctx: ApprovalContext,
  approval: Approval,
): Promise<void> {
  const journey = await findJourneyById(ctx.exec, approval.journeyId);
  if (journey?.state !== liveJourneyState(approval)) {
    await withdrawPendingApproval(ctx.exec, approval.journeyId, ctx.now);
    return;
  }
  const list = await findList(ctx.exec, approval.companyId, "approver");
  const asked = new Set(await listAskedPersonIds(ctx.exec, approval.id));
  const next = list.find((entry) => !asked.has(entry.personId));
  if (next) await askApprover(ctx, approval, next);
  else
    await decideApproval(ctx, approval, {
      approved: false,
      by: null,
      cause: list.length === 0 ? "no_approver" : "timeout",
    });
}

/**
 * Takes a person off the Approver list. Their answers stop counting with the
 * list row (`listPendingApprovalsAskedOf`), so an Approval waiting on them moves
 * on in the same transaction instead of waiting out their timeout.
 */
export async function removeApprover(
  ctx: ApprovalContext,
  companyId: string,
  personId: string,
): Promise<void> {
  await removeFromList(ctx.exec, companyId, "approver", personId);
  for (const approval of await lockPendingApprovalsAsking(
    ctx.exec,
    companyId,
    personId,
  )) {
    await askNextApprover(ctx, approval);
  }
}

/** Texts one Approver and arms the timeout that moves on to the next. */
export async function askApprover(
  ctx: ApprovalContext,
  approval: Approval,
  entry: ListEntry,
): Promise<Approval | undefined> {
  const parties = await findJourneyParties(ctx.exec, approval.journeyId);
  if (!parties) throw new Error(`approval ${approval.id} lost its Journey`);
  const subject = await approvalSubject(ctx.exec, approval);
  // Counts the asks of this Approval. The list position is no use here: it can
  // belong to someone else after a removal, and the keys below must not repeat.
  const position = (approval.askedPosition ?? 0) + 1;
  const asked = await markAsked(
    ctx.exec,
    approval,
    { personId: entry.personId, position },
    ctx.now,
  );
  if (!asked) return undefined;

  await queueText(
    ctx.exec,
    ctx.jobs,
    {
      companyId: approval.companyId,
      personId: entry.personId,
      journeyId: approval.journeyId,
      purpose: "approval_request",
      body: await requestBody(ctx, parties, subject, approval.reference),
      dedupeKey: `approval_request:${approval.id}:p${position}`,
    },
    ctx.now,
  );
  ctx.jobs.push({
    queue: "approval.timeout",
    payload: { approvalId: approval.id, position },
    options: {
      startAfter: addMinutes(ctx.now, ctx.config.approvalTimeoutMin),
    },
  });
  return asked;
}

/** Records the outcome and tells the people it concerns. */
export async function decideApproval(
  ctx: ApprovalContext,
  approval: Approval,
  decision: ApprovalDecision,
): Promise<Approval> {
  const parties = await findJourneyParties(ctx.exec, approval.journeyId);
  if (!parties) throw new Error(`approval ${approval.id} lost its Journey`);
  const subject = await approvalSubject(ctx.exec, approval);

  const decided = decision.approved
    ? await transitionApproval(
        ctx.exec,
        approval,
        "approved",
        { decidedByPersonId: decision.by.id },
        ctx.now,
      )
    : await transitionApproval(
        ctx.exec,
        approval,
        "denied",
        {
          decidedByPersonId: decision.by?.id ?? null,
          denialCause: decision.cause,
        },
        ctx.now,
      );

  if (subject.kind === "extension") {
    await tellMonitorOfExtension(
      ctx,
      decided,
      parties,
      subject.extension,
      decision,
    );
  } else {
    await tellTravellerOfDeparture(
      ctx,
      decided,
      parties,
      subject.reasons,
      decision,
    );
  }
  return decided;
}

async function tellMonitorOfExtension(
  ctx: ApprovalContext,
  approval: Approval,
  parties: JourneyParties,
  extension: ArrivalExtension,
  decision: ApprovalDecision,
): Promise<void> {
  const zone = parties.company.timeZone;
  if (decision.approved) {
    await queueText(
      ctx.exec,
      ctx.jobs,
      {
        companyId: approval.companyId,
        personId: parties.journey.monitorId,
        journeyId: approval.journeyId,
        purpose: "monitor_extension_approved",
        body: monitorExtensionApproved({
          approverName: decision.by.name,
          travellerName: parties.traveller.name,
          newArrival: extension.newArrival,
          zone,
        }),
        dedupeKey: `monitor_extension_approved:${approval.id}`,
      },
      ctx.now,
    );
    ctx.log.info("arrival extension approved", {
      approvalId: approval.id,
      journeyId: approval.journeyId,
    });
  } else {
    await queueMonitorAlert(
      ctx.exec,
      ctx.jobs,
      {
        companyId: approval.companyId,
        journeyId: approval.journeyId,
        personId: parties.journey.monitorId,
        purpose: "monitor_alert_extension_denied",
        originKey: `monitor_alert_extension_denied:${approval.id}`,
        subjectId: approval.id,
        arrivalRound: null,
        body: monitorAlertExtensionDenied({
          cause: decision.cause,
          approverName: decision.by?.name ?? null,
          travellerName: parties.traveller.name,
          travellerPhone: parties.traveller.phone,
          newArrival: extension.newArrival,
          zone,
        }),
      },
      ctx.now,
    );
    ctx.log.warn("arrival extension not approved", {
      approvalId: approval.id,
      journeyId: approval.journeyId,
      cause: decision.cause,
    });
  }
}

/**
 * A departure Approval is decided by the Traveller's own text, so the Traveller is
 * told. A denial cancels the Journey; the Monitor is not texted about it.
 */
async function tellTravellerOfDeparture(
  ctx: ApprovalContext,
  approval: Approval,
  parties: JourneyParties,
  reasons: readonly ApprovalReason[],
  decision: ApprovalDecision,
): Promise<void> {
  const { journey } = parties;
  const input = await reasonsInput(
    ctx.exec,
    journey,
    parties.company.timeZone,
    reasons,
  );
  if (decision.approved) {
    await queueText(
      ctx.exec,
      ctx.jobs,
      {
        companyId: approval.companyId,
        personId: journey.travellerId,
        journeyId: journey.id,
        purpose: "departure_approved",
        body: departureApproved({
          approverName: decision.by.name,
          destination: journey.destination ?? "your destination",
        }),
        dedupeKey: `departure_approved:${approval.id}`,
      },
      ctx.now,
    );
    ctx.log.info("departure approved", {
      approvalId: approval.id,
      journeyId: journey.id,
    });
    return;
  }

  // Whoever refused; after silence, the first Approver on the list.
  const approver =
    decision.by ??
    (await findList(ctx.exec, approval.companyId, "approver"))[0];
  await transitionJourney(
    ctx.exec,
    journey,
    "cancelled",
    { closeReason: "approval_denied" },
    ctx.now,
  );
  await queueText(
    ctx.exec,
    ctx.jobs,
    {
      companyId: approval.companyId,
      personId: journey.travellerId,
      journeyId: journey.id,
      purpose: "journey_cancelled",
      body: departureDenied({ ...input, monitor: parties.monitor, approver }),
      dedupeKey: `departure_denied:${approval.id}`,
    },
    ctx.now,
  );
  ctx.log.warn("departure not approved", {
    approvalId: approval.id,
    journeyId: journey.id,
    cause: decision.cause,
  });
}

/** A Journey that closes while an Approval is open has nothing left to approve. */
export async function withdrawPendingApproval(
  exec: Executor,
  journeyId: string,
  now: Date,
): Promise<void> {
  const pending = await findPendingApprovalForJourney(exec, journeyId);
  if (!pending) return;
  try {
    await transitionApproval(exec, pending, "withdrawn", {}, now);
  } catch (error: unknown) {
    // The Approver's answer committed a moment ago: it stands, nothing is left to withdraw.
    if (!(error instanceof StaleApprovalError)) throw error;
  }
}
