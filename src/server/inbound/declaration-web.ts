import { z } from "zod";

import {
  DECLARATION_PLAN_RATE_LIMIT_MAX,
  DECLARATION_PLAN_RATE_LIMIT_WINDOW_MS,
} from "../config";
import { journeyIdFromDeclarationToken } from "../crypto/declaration-token";
import { authSecret } from "../crypto/session-token";
import { setCompanyContext, type Executor } from "../db/client";
import { companyIdByJourneyId } from "../db/repo/company-scope";
import { findCredential } from "../db/repo/credential";
import {
  findJourneyParties,
  lockJourney,
  StaleJourneyError,
  transitionJourney,
  type JourneyParties,
} from "../db/repo/journey";
import type { Deps } from "../deps";
import {
  answerStep,
  type DeclarationContext,
  type DeclarationStep,
  type DeclaredSoFar,
  type RefusedStep,
} from "../domain/declaration";
import { declarationBlocked, routeLines } from "../domain/messages";
import { RouteOfferSchema } from "../domain/route";
import { fittingOffer, offerFor } from "../sources/route-offer";
import type { PendingJob } from "../jobs/queues";
import { enqueueAll } from "../outbox";
import { createRateLimiter } from "../rate-limit";
import type { FetchLike } from "../sources/http";
import {
  armIdleTimer,
  closeJourney,
  declaredSoFar,
  makeReady,
} from "./declaration-flow";
import type { FlowContext } from "./flow-context";

/**
 * The declaration answered on the web form instead of by text. The link's signed
 * token is the credential. Answers go through the same `answerStep` rules as a
 * text, and a declaration that completes ends the same way: one summary text
 * asking for START.
 */

type Refused = { readonly kind: "not_found" } | { readonly kind: "closed" };
type Invalid = { readonly kind: "invalid"; readonly message: string };

export type PlanOutcome =
  | Refused
  | Invalid
  | { readonly kind: "routes"; readonly routes: readonly string[] };

export type SubmitOutcome =
  | Refused
  | Invalid
  | { readonly kind: "declared" }
  | { readonly kind: "blocked"; readonly message: string }
  | { readonly kind: "disclosure_required" };

const field = z.string().max(200);
const PlanSchema = z.object({
  startPoint: field,
  destination: field,
  departure: field,
});
const AnswersSchema = z.object({
  route: field,
  aiDisclosureAcknowledged: z.boolean().optional(),
  hoursSlept: field,
  physical: field,
  mental: field,
  weather: field,
  weatherNote: field.optional(),
  road: field,
  roadNote: field.optional(),
  night: field,
  coverage: field,
  handsFree: field,
});

const FILL_IN = "Fill in every field.";
const NO_ROUTES =
  "Waycheck could not get Routes for those places. Check them and try again.";
const TOO_LONG =
  "That drive does not fit in one day. Check the places and the time.";

const planLimiter = createRateLimiter({
  max: DECLARATION_PLAN_RATE_LIMIT_MAX,
  windowMs: DECLARATION_PLAN_RATE_LIMIT_WINDOW_MS,
});

/** The open declaration a link points to, inside its Company's scope. */
export async function findWebDeclaration(
  deps: Pick<Deps, "db" | "config">,
  token: string,
): Promise<
  Refused | { readonly kind: "open"; readonly parties: JourneyParties }
> {
  const journeyId = journeyIdFromDeclarationToken(
    token,
    authSecret(deps.config),
  );
  if (!journeyId) return { kind: "not_found" };
  const companyId = await companyIdByJourneyId(deps.db, journeyId);
  if (!companyId) return { kind: "not_found" };
  setCompanyContext(companyId);
  return openParties(deps.db, journeyId);
}

async function openParties(
  exec: Executor,
  journeyId: string,
): Promise<
  Refused | { readonly kind: "open"; readonly parties: JourneyParties }
> {
  const parties = await findJourneyParties(exec, journeyId);
  if (!parties || parties.traveller.consent !== "granted")
    return { kind: "not_found" };
  if (parties.journey.state !== "declaring") return { kind: "closed" };
  return { kind: "open", parties };
}

function flowContext(
  deps: Deps,
  exec: Executor,
  parties: JourneyParties,
  jobs: PendingJob[],
): FlowContext {
  return {
    deps,
    exec,
    company: parties.company,
    traveller: parties.traveller,
    body: "",
    // There is no inbound text; the Journey id keeps each reply's dedupe key unique.
    inboundId: parties.journey.id,
    now: deps.clock.now(),
    jobs,
  };
}

/**
 * Runs `write` on the re-read declaration in one transaction, then enqueues what
 * it collected. The Journey is locked first, so two requests at once run one after
 * the other: a second submit is told the link is used, and a submit never writes
 * back places that a Route lookup has just replaced.
 */
async function writeDeclaration<T>(
  deps: Deps,
  journeyId: string,
  write: (ctx: FlowContext, parties: JourneyParties) => Promise<T>,
): Promise<T | Refused> {
  const jobs: PendingJob[] = [];
  try {
    const result = await deps.db.transaction(async (tx) => {
      await lockJourney(tx, journeyId);
      const latest = await openParties(tx, journeyId);
      if (latest.kind !== "open") return latest;
      return write(flowContext(deps, tx, latest.parties, jobs), latest.parties);
    });
    await enqueueAll(deps.enqueue, jobs);
    return result;
  } catch (error: unknown) {
    if (error instanceof StaleJourneyError) return { kind: "closed" };
    throw error;
  }
}

/** Runs the text rules over the answers in order, stopping at the first refusal. */
function answerAll(
  steps: readonly (readonly [DeclarationStep, string])[],
  ctx: DeclarationContext,
):
  | { readonly kind: "accepted"; readonly declared: DeclaredSoFar }
  | RefusedStep {
  let declared = ctx.declared;
  for (const [step, answer] of steps) {
    const outcome = answerStep(step, answer, { ...ctx, declared });
    if (outcome.kind !== "accepted") return outcome;
    declared = outcome.declared;
  }
  return { kind: "accepted", declared };
}

/** Step one of the form: two places and a departure, answered with the Routes. */
export async function planWebDeclaration(
  deps: Deps,
  token: string,
  raw: unknown,
  fetchImpl: FetchLike = fetch,
): Promise<PlanOutcome> {
  const found = await findWebDeclaration(deps, token);
  if (found.kind !== "open") return found;
  const input = PlanSchema.safeParse(raw);
  if (!input.success) return { kind: "invalid", message: FILL_IN };

  const { journey, company } = found.parties;
  const now = deps.clock.now();
  const places = answerAll(
    [
      ["start_point", input.data.startPoint],
      ["destination", input.data.destination],
      ["departure", input.data.departure],
    ],
    { now, zone: company.timeZone, declared: {} },
  );
  if (places.kind !== "accepted") {
    return {
      kind: "invalid",
      message: places.kind === "invalid" ? places.hint : FILL_IN,
    };
  }
  const { startPoint, destination, departure } = places.declared;
  if (!startPoint || !destination || !departure)
    throw new Error(`Journey ${journey.id}: the plan lost an answer`);

  if (!planLimiter.take(journey.travellerId, now)) {
    return {
      kind: "invalid",
      message: "Too many tries. Wait a few minutes, then try again.",
    };
  }
  const offered = await offerFor(
    deps,
    company.id,
    startPoint,
    destination,
    fetchImpl,
  );
  if (!offered.ok) {
    deps.log.warn("declaration form: no Routes", {
      journeyId: journey.id,
      detail: offered.detail,
    });
    return { kind: "invalid", message: NO_ROUTES };
  }
  const offer = fittingOffer(offered.offer, departure, company.timeZone);
  if (!offer) return { kind: "invalid", message: TOO_LONG };

  return writeDeclaration<PlanOutcome>(
    deps,
    journey.id,
    async (ctx, latest) => {
      await transitionJourney(
        ctx.exec,
        latest.journey,
        "declaring",
        {
          declarationStep: "route",
          startPoint,
          destination,
          plannedDeparture: departure,
          routeOffer: offer,
          badInputCount: 0,
          lastInboundAt: ctx.now,
        },
        ctx.now,
      );
      armIdleTimer(ctx, journey.id);
      return {
        kind: "routes",
        routes: routeLines({
          departure,
          routes: offer.routes,
          zone: company.timeZone,
        }),
      };
    },
  );
}

/** Step two of the form: the Route and every remaining answer, all or nothing. */
export async function submitWebDeclaration(
  deps: Deps,
  token: string,
  raw: unknown,
): Promise<SubmitOutcome> {
  const found = await findWebDeclaration(deps, token);
  if (found.kind !== "open") return found;
  const input = AnswersSchema.safeParse(raw);
  if (!input.success) return { kind: "invalid", message: FILL_IN };
  const answers = input.data;

  return writeDeclaration<SubmitOutcome>(
    deps,
    found.parties.journey.id,
    async (ctx, { journey, company }) => {
      if (!journey.routeOffer) {
        return { kind: "invalid", message: "Show the Routes first." };
      }
      const credential = await findCredential(ctx.exec, company.id);
      if (credential?.aiEnabled && !answers.aiDisclosureAcknowledged) {
        return { kind: "disclosure_required" };
      }
      const outcome = answerAll(
        [
          ["route", answers.route],
          ["hours_slept", answers.hoursSlept],
          ["physical_condition", answers.physical],
          ["mental_condition", answers.mental],
          ["weather", `${answers.weather} ${answers.weatherNote ?? ""}`],
          ["road_conditions", `${answers.road} ${answers.roadNote ?? ""}`],
          ["night_travel", answers.night],
          ["phone_coverage", answers.coverage],
          ["hands_free", answers.handsFree],
        ],
        {
          now: ctx.now,
          zone: company.timeZone,
          declared: declaredSoFar(journey),
          routes: RouteOfferSchema.parse(journey.routeOffer).routes,
        },
      );
      if (outcome.kind === "invalid")
        return { kind: "invalid", message: outcome.hint };
      if (outcome.kind === "blocked") {
        const message = declarationBlocked(outcome.reason);
        await closeJourney(
          ctx,
          journey,
          "declaration_blocked",
          message,
          outcome.reason,
        );
        return { kind: "blocked", message };
      }

      await makeReady(ctx, journey, outcome.declared);
      return { kind: "declared" };
    },
  );
}
