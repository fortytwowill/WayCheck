import { withdrawPendingApproval } from "../approval-flow";
import { declarationToken } from "../crypto/declaration-token";
import { authSecret } from "../crypto/session-token";
import {
  createDeclaring,
  findActiveByTraveller,
  transitionJourney,
  type JourneyPatch,
} from "../db/repo/journey";
import { upsertDeclaredCondition } from "../db/repo/declared-condition";
import { linkInboundToJourney } from "../db/repo/message-log";
import { findCompanyMonitor } from "../db/repo/person";
import type { Journey } from "../db/schema";
import { type DeclaredSoFar } from "../domain/declaration";
import {
  declarationLink,
  declarationSummary,
  idleHelp,
  notRecognized,
  journeyClosed,
} from "../domain/messages";
import { publicBase } from "../domain/enrolment";
import { classifyReply, type ReplyClass } from "../domain/reply";
import { riskScore } from "../domain/risk-score";
import { reply, type FlowContext } from "./flow-context";
import { addMinutes } from "../clock";
import { routeJourneyText } from "./journey-flow";

/**
 * What happens to a Traveller's text while they are declaring a Journey, plus
 * the router that sends every other state to `journey-flow.ts`. Split from
 * `handleInbound` so neither file grows past the size this project allows.
 *
 * Everything here runs inside the caller's transaction and only *collects* jobs;
 * `handleInbound` enqueues them after the commit (safety invariant 2).
 */

export function armIdleTimer(ctx: FlowContext, journeyId: string): void {
  ctx.jobs.push({
    queue: "declaration.expire",
    payload: { journeyId },
    options: {
      startAfter: addMinutes(ctx.now, ctx.deps.config.declarationIdleMin),
    },
  });
}

/** The answers already on the row, in the shape the domain function expects. */
export function declaredSoFar(row: Journey): DeclaredSoFar {
  return {
    startPoint: row.startPoint ?? undefined,
    destination: row.destination ?? undefined,
    departure: row.plannedDeparture ?? undefined,
    arrival: row.expectedArrival ?? undefined,
    routeChoice: row.routeChoice ?? undefined,
    declaredWeather: row.declaredWeather ?? undefined,
    declaredWeatherNote: row.declaredWeatherNote ?? undefined,
    declaredRoad: row.declaredRoad ?? undefined,
    declaredRoadNote: row.declaredRoadNote ?? undefined,
    nightTravel: row.nightTravel ?? undefined,
    phoneCoverage: row.phoneCoverage ?? undefined,
    handsFree: row.handsFree ?? undefined,
  };
}

export function patchFrom(declared: DeclaredSoFar): JourneyPatch {
  return {
    startPoint: declared.startPoint,
    destination: declared.destination,
    plannedDeparture: declared.departure,
    expectedArrival: declared.arrival,
    routeChoice: declared.routeChoice,
    declaredWeather: declared.declaredWeather,
    declaredWeatherNote: declared.declaredWeatherNote,
    declaredRoad: declared.declaredRoad,
    declaredRoadNote: declared.declaredRoadNote,
    nightTravel: declared.nightTravel,
    phoneCoverage: declared.phoneCoverage,
    handsFree: declared.handsFree,
  };
}

function declarationUrl(ctx: FlowContext, journeyId: string): string {
  const token = declarationToken(journeyId, authSecret(ctx.deps.config));
  return `${publicBase(ctx.deps.config.publicBaseUrl)}/journey/${token}`;
}

async function openDeclaration(ctx: FlowContext): Promise<void> {
  const monitor = await findCompanyMonitor(ctx.exec, ctx.company.id);
  const opened = await createDeclaring(
    ctx.exec,
    {
      companyId: ctx.company.id,
      travellerId: ctx.traveller.id,
      monitorId: monitor.id,
    },
    ctx.now,
  );
  await linkInboundToJourney(ctx.exec, ctx.inboundId, opened.id, ctx.now);

  await reply(
    ctx,
    "declaration_question",
    declarationLink(declarationUrl(ctx, opened.id)),
    opened.id,
  );
  armIdleTimer(ctx, opened.id);
}

/** A declaration that reached the last answer. Nothing is watched until START. */
export async function makeReady(
  ctx: FlowContext,
  active: Journey,
  declared: DeclaredSoFar,
): Promise<void> {
  const {
    departure,
    arrival,
    minutesSlept,
    physicalCondition,
    mentalCondition,
    declaredWeather,
    declaredRoad,
    nightTravel,
    phoneCoverage,
  } = declared;
  if (
    !departure ||
    !arrival ||
    minutesSlept === undefined ||
    physicalCondition === undefined ||
    mentalCondition === undefined ||
    !declaredWeather ||
    !declaredRoad ||
    !nightTravel ||
    !phoneCoverage
  ) {
    throw new Error(
      `Journey ${active.id} reached ready without a complete declaration`,
    );
  }

  await upsertDeclaredCondition(
    ctx.exec,
    ctx.deps.config,
    ctx.company.id,
    active.id,
    { minutesSlept, physicalCondition, mentalCondition },
    ctx.now,
  );

  // Only what the Traveller texted scores (docs/adr/0011). The outside sources
  // are checked after this commits and stored for audit.
  const score = riskScore({
    minutesSlept,
    physicalCondition,
    mentalCondition,
    declaredWeather,
    declaredRoad,
    nightTravel,
    phoneCoverage,
    durationMs: arrival.getTime() - departure.getTime(),
  });
  const ready = await transitionJourney(
    ctx.exec,
    active,
    "ready",
    {
      ...patchFrom(declared),
      badInputCount: 0,
      lastInboundAt: ctx.now,
      riskScore: score,
    },
    ctx.now,
  );

  if (
    !ready.plannedDeparture ||
    !ready.expectedArrival ||
    !ready.startPoint ||
    !ready.destination
  ) {
    // The declaration cannot complete without all four; reaching here would mean
    // a step was skipped, and a Journey with a hole in it must not be watched.
    throw new Error(
      `Journey ${ready.id} reached ready without a complete declaration`,
    );
  }

  await reply(
    ctx,
    "declaration_summary",
    declarationSummary({
      startPoint: ready.startPoint,
      destination: ready.destination,
      departure: ready.plannedDeparture,
      arrival: ready.expectedArrival,
      zone: ctx.company.timeZone,
    }),
    ready.id,
  );

  ctx.jobs.push({
    queue: "ready.expire",
    payload: { journeyId: ready.id },
    options: {
      startAfter: addMinutes(
        ready.plannedDeparture,
        ctx.deps.config.readyExpiryMin,
      ),
    },
  });

  // After the commit, ask the outside sources and store what they say for audit.
  // This never changes the score or holds the Traveller up.
  ctx.jobs.push({
    queue: "sources.check",
    payload: { journeyId: ready.id },
  });
}

export async function closeJourney(
  ctx: FlowContext,
  active: Journey,
  purpose: "journey_cancelled" | "declaration_blocked",
  body: string,
  closeReason: "traveller_cancelled" | "no_hands_free",
): Promise<void> {
  await transitionJourney(
    ctx.exec,
    active,
    "cancelled",
    { closeReason, lastInboundAt: ctx.now },
    ctx.now,
  );
  await withdrawPendingApproval(ctx.exec, active.id, ctx.now);
  await reply(ctx, purpose, body, active.id);
}

/**
 * A text while the form is open. Answers are only taken on the form, so the link
 * is sent again; the idle clock restarts with the text.
 */
async function resendLink(
  ctx: FlowContext,
  active: Journey,
  replyClass: ReplyClass,
): Promise<void> {
  const updated = await transitionJourney(
    ctx.exec,
    active,
    "declaring",
    { lastInboundAt: ctx.now },
    ctx.now,
  );
  const link = declarationLink(declarationUrl(ctx, updated.id));
  await reply(
    ctx,
    "declaration_hint",
    replyClass === "JOURNEY" ? link : notRecognized(link),
    updated.id,
  );
  armIdleTimer(ctx, updated.id);
}

/**
 * Routes one text from a consenting Traveller. While they are declaring, only
 * ABORT does anything; every other text gets the form link again.
 */
export async function routeTravellerText(ctx: FlowContext): Promise<void> {
  const active = await findActiveByTraveller(ctx.exec, ctx.traveller.id);
  const replyClass = classifyReply(ctx.body);

  if (active)
    await linkInboundToJourney(ctx.exec, ctx.inboundId, active.id, ctx.now);

  if (!active) {
    if (replyClass === "JOURNEY") {
      await openDeclaration(ctx);
      return;
    }
    await reply(ctx, "idle_help", idleHelp());
    return;
  }

  if (
    replyClass === "ABORT" &&
    (active.state === "declaring" || active.state === "ready")
  ) {
    await closeJourney(
      ctx,
      active,
      "journey_cancelled",
      journeyClosed("traveller_cancelled"),
      "traveller_cancelled",
    );
    return;
  }

  if (active.state === "declaring") {
    await resendLink(ctx, active, replyClass);
    return;
  }

  // START, OK, YES, NO and ARRIVED belong to the Journey loop.
  await routeJourneyText(ctx, active, replyClass);
}
