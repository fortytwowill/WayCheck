import { sql } from "drizzle-orm";
import {
  foreignKey,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgPolicy,
  pgRole,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

import { BUG_REPORT_RETENTION_DAYS_MIN } from "../config";

/**
 * Schema per docs/DATABASE.md. Table and column names are snake_case;
 * TypeScript fields are camelCase. Every timestamp is timestamptz holding UTC,
 * and the Company time zone is used only to parse and display times.
 *
 * Foreign keys restrict on delete: nothing in the slice deletes a row, and a
 * Journey that loses its Traveller mid-flight would leave nobody to alert.
 */

/** Shared column set. Every table has created_at; mutable ones add updated_at. */
const createdAt = timestamp("created_at", { withTimezone: true })
  .notNull()
  .defaultNow();
const updatedAt = timestamp("updated_at", { withTimezone: true })
  .notNull()
  .defaultNow();

export const personRole = pgEnum("person_role", [
  "traveller",
  "monitor",
  "approver",
]);

/** Which ladder a Fallback belongs to: the Monitor's, or the Approver's. */
export const fallbackLadder = pgEnum("fallback_ladder", [
  "monitor",
  "approver",
]);
export const aiProvider = pgEnum("ai_provider", ["anthropic", "openai_compatible"]);
export type AiProvider = (typeof aiProvider.enumValues)[number];
export const aiMessageRole = pgEnum("ai_message_role", ["user", "assistant"]);
export type FallbackLadder = (typeof fallbackLadder.enumValues)[number];

export const consentStatus = pgEnum("consent_status", [
  "pending",
  "granted",
  "revoked",
]);

export const journeyState = pgEnum("journey_state", [
  "declaring",
  "ready",
  "underway",
  "arrived",
  "cancelled",
  "expired",
]);

export const declarationStep = pgEnum("declaration_step", [
  "start_point",
  "destination",
  "departure",
  "route",
  "hours_slept",
  "physical_condition",
  "mental_condition",
  "weather",
  "road_conditions",
  "night_travel",
  "phone_coverage",
  "hands_free",
]);

/** Weather the Traveller reports. The order is the reply numbers 1–7 (ADR 0008). */
export const weatherCondition = pgEnum("weather_condition", [
  "clear",
  "rain",
  "snow",
  "fog_or_smoke",
  "ice",
  "wind",
  "other",
]);
export type WeatherCondition = (typeof weatherCondition.enumValues)[number];

export const phoneCoverage = pgEnum("phone_coverage", ["yes", "no", "unsure"]);
export type PhoneCoverage = (typeof phoneCoverage.enumValues)[number];

/** Road Conditions the Traveller reports. The order is the reply numbers 1–6. */
export const roadCondition = pgEnum("road_condition", [
  "dry",
  "wet",
  "snow",
  "ice",
  "closure",
  "other",
]);
export type RoadCondition = (typeof roadCondition.enumValues)[number];

export const nightTravelAnswer = pgEnum("night_travel_answer", [
  "yes",
  "no",
  "unsure",
]);
export type NightTravelAnswer = (typeof nightTravelAnswer.enumValues)[number];

export const checkInState = pgEnum("check_in_state", [
  "scheduled",
  "prompted",
  "confirmed",
  "flagged",
  "acknowledged",
  "skipped",
]);

export const messageDirection = pgEnum("message_direction", [
  "inbound",
  "outbound",
]);

/**
 * How a message travelled. `SPEC.md` Reliability 2 switches channel when SMS
 * fails, so a `message_log` row has to say which one it was: two rows for the
 * same alert are otherwise indistinguishable, and the escalation would not know
 * whether the voice step had already been tried.
 */
export const messageChannel = pgEnum("message_channel", ["sms", "voice"]);

/**
 * `sending` is the claim state, added by the spec decision on issue #2. It marks
 * a send genuinely in flight and nothing else: a failed gateway call returns the
 * row to `pending` so the retry can claim it, and only a crash leaves a row
 * stranded in `sending` for the sweep to recover.
 */
export const messageStatus = pgEnum("message_status", [
  "pending",
  "sending",
  "sent",
  "delivered",
  "undelivered",
  "failed",
  "cancelled",
  "received",
]);

/** Largest value a Postgres `integer` column can hold. Bounds every external ID. */
export const PG_INT_MAX = 2_147_483_647;

/** The four Monitor alert purposes. Kept in step with the `monitor_alert` check constraint. */
export const MONITOR_ALERT_PURPOSES = [
  "monitor_alert_missed_checkin",
  "monitor_alert_not_arrived",
  "monitor_alert_incident",
  "monitor_alert_extension_denied",
] as const;
export type MonitorAlertPurpose = (typeof MONITOR_ALERT_PURPOSES)[number];

/** Where one Monitor alert's current attempt is in its own ladder. */
export const monitorAlertStage = pgEnum("monitor_alert_stage", [
  "sms",
  "sms_retry",
  "voice",
]);

/** Application role. RLS policies apply to this role; the owner role bypasses RLS. */
export const appRole = pgRole("waycheck_app", { inherit: false });

/** Better Auth's own login. Migration `0042` creates it. */
export const authRole = pgRole("waycheck_auth").existing();

const appCompanyId = sql`app.current_company_id()`;

/** Policy for a table whose own `id` is the Company id. */
const companyRowPolicy = () =>
  pgPolicy("company_isolation", {
    for: "all",
    to: appRole,
    using: sql`id = app.current_company_id()`,
    withCheck: sql`id = app.current_company_id()`,
  });

/** Policy for a table with a direct `company_id` column. */
const tenantPolicy = () =>
  pgPolicy("company_isolation", {
    for: "all",
    to: appRole,
    using: sql`company_id = app.current_company_id()`,
    withCheck: sql`company_id = app.current_company_id()`,
  });

/** Policy for a table scoped through its `journey_id`. */
const journeyTenantPolicy = () =>
  pgPolicy("journey_company_isolation", {
    for: "all",
    to: appRole,
    using: sql`exists (select 1 from journey j where j.id = journey_id and j.company_id = ${appCompanyId})`,
    withCheck: sql`exists (select 1 from journey j where j.id = journey_id and j.company_id = ${appCompanyId})`,
  });

/** Policy for platform-wide tables: only the app role may touch them. */
const appAccessPolicy = () =>
  pgPolicy("waycheck_app_access", {
    for: "all",
    to: appRole,
    using: sql`true`,
    withCheck: sql`true`,
  });

/** The sign-in tables belong to Better Auth's login; the app role has no policy on them. */
const authAccessPolicy = () =>
  pgPolicy("waycheck_auth_access", {
    for: "all",
    to: authRole,
    using: sql`true`,
    withCheck: sql`true`,
  });

/** Policy for an auth table keyed by the Company UUID as text. */
const authOrganizationPolicy = () =>
  pgPolicy("company_isolation", {
    for: "all",
    to: appRole,
    using: sql`id = app.current_company_id()::text`,
    withCheck: sql`id = app.current_company_id()::text`,
  });

/** Policy for an auth table carrying `organization_id` as the Company UUID text. */
const authOrganizationIdPolicy = () =>
  pgPolicy("company_isolation", {
    for: "all",
    to: appRole,
    using: sql`organization_id = app.current_company_id()::text`,
    withCheck: sql`organization_id = app.current_company_id()::text`,
  });

export const company = pgTable(
  "company",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** IANA zone, for example 'America/Edmonton'. */
    timeZone: text("time_zone").notNull(),
    smsNumber: text("sms_number").notNull().unique(),
    /**
     * Minutes a Monitor has to acknowledge a delivered alert before it advances
     * (Issue C2a). Read when a receipt starts the window; a save changes future
     * windows only.
     */
    monitorAckTimeoutMin: integer("monitor_ack_timeout_min")
      .notNull()
      .default(5),
    createdAt,
  },
  (t) => [
    check(
      "company_monitor_ack_timeout_range",
      sql`${t.monitorAckTimeoutMin} between 1 and 60`,
    ),
    companyRowPolicy(),
  ],
).enableRLS();

export const person = pgTable(
  "person",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    /** Nullable: rows enrolled before email was collected have none. */
    email: text("email"),
    /** E.164, normalised by src/server/domain/phone.ts on the way in. */
    phone: text("phone").notNull(),
    role: personRole("role").notNull(),
    consent: consentStatus("consent").notNull().default("pending"),
    /**
     * The Traveller's emergency contact, from their enrolment form. All three or
     * none; null for people enrolled before the form existed and for Monitors
     * and Approvers.
     */
    emergencyContactName: text("emergency_contact_name"),
    /** E.164. */
    emergencyContactPhone: text("emergency_contact_phone"),
    emergencyContactRelationship: text("emergency_contact_relationship"),
    createdAt,
    updatedAt,
  },
  (t) => [
    // The target of the foreign keys that carry the Company.
    unique("person_id_company_uniq").on(t.id, t.companyId),
    unique("person_company_phone_uniq").on(t.companyId, t.phone),
    index("person_company_role_idx").on(t.companyId, t.role),
    check(
      "person_emergency_contact_complete",
      sql`(${t.emergencyContactName} is null) = (${t.emergencyContactPhone} is null) and (${t.emergencyContactName} is null) = (${t.emergencyContactRelationship} is null)`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const journey = pgTable(
  "journey",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "restrict" }),
    travellerId: uuid("traveller_id")
      .notNull(),
    monitorId: uuid("monitor_id")
      .notNull(),
    /** Written only by src/server/domain/transitions.ts. */
    state: journeyState("state").notNull().default("declaring"),
    /** Non-null only while state = 'declaring'; enforced by a check constraint. */
    declarationStep: declarationStep("declaration_step"),
    badInputCount: integer("bad_input_count").notNull().default(0),
    startPoint: text("start_point"),
    destination: text("destination"),
    plannedDeparture: timestamp("planned_departure", { withTimezone: true }),
    expectedArrival: timestamp("expected_arrival", { withTimezone: true }),
    /** The numbered Routes offered for this Journey, stored once and never changed (docs/adr/0014). */
    routeOffer: jsonb("route_offer"),
    /** The Traveller's reply: the number of the Route they will take, into `route_offer.routes`. */
    routeChoice: smallint("route_choice"),
    handsFree: boolean("hands_free"),
    declaredWeather: weatherCondition("declared_weather"),
    /** The Traveller's words when they answered "other" (weather reply 7). */
    declaredWeatherNote: text("declared_weather_note"),
    declaredRoad: roadCondition("declared_road"),
    /** The Traveller's words when they answered "other" (road reply 6). */
    declaredRoadNote: text("declared_road_note"),
    nightTravel: nightTravelAnswer("night_travel"),
    phoneCoverage: phoneCoverage("phone_coverage"),
    /** Null for Journeys declared before the Risk Score counted only the Traveller's answers. */
    riskScore: integer("risk_score"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    arrivalPromptSentAt: timestamp("arrival_prompt_sent_at", {
      withTimezone: true,
    }),
    arrivalAlertSentAt: timestamp("arrival_alert_sent_at", {
      withTimezone: true,
    }),
    arrivedAt: timestamp("arrived_at", { withTimezone: true }),
    closeReason: text("close_reason"),
    /** Who closed the Journey from the Console. Set only with close_reason 'monitor_closed'. */
    closedByUserId: text("closed_by_user_id").references(() => authUser.id, {
      onDelete: "restrict",
    }),
    /** The Monitor's written reason for closing. */
    closeNote: text("close_note"),
    /** The arrival set by the latest Arrival Extension; null when never extended. */
    arrivalExtendedTo: timestamp("arrival_extended_to", { withTimezone: true }),
    /** Arrival Extensions so far. Names the arrival round in dedupe and job keys. */
    extensionCount: integer("extension_count").notNull().default(0),
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt,
    updatedAt,
  },
  (t) => [
    unique("journey_id_company_uniq").on(t.id, t.companyId),
    foreignKey({
      name: "journey_traveller_id_company_fk",
      columns: [t.travellerId, t.companyId],
      foreignColumns: [person.id, person.companyId],
    }).onDelete("restrict"),
    foreignKey({
      name: "journey_monitor_id_company_fk",
      columns: [t.monitorId, t.companyId],
      foreignColumns: [person.id, person.companyId],
    }).onDelete("restrict"),
    check(
      "journey_declaring_has_step",
      sql`(${t.state} = 'declaring') = (${t.declarationStep} is not null)`,
    ),
    check(
      "journey_arrival_after_departure",
      sql`${t.expectedArrival} is null or ${t.plannedDeparture} is null or ${t.expectedArrival} > ${t.plannedDeparture}`,
    ),
    check(
      "journey_route_choice_range",
      sql`${t.routeChoice} is null or ${t.routeChoice} between 1 and 3`,
    ),
    check(
      "journey_close_reason_values",
      sql`${t.closeReason} is null or ${t.closeReason} in ('no_hands_free', 'traveller_cancelled', 'idle_timeout', 'not_started', 'arrived', 'bad_input', 'monitor_closed', 'no_routes', 'approval_denied')`,
    ),
    check(
      "journey_monitor_close_recorded",
      sql`${t.closeReason} is distinct from 'monitor_closed' or (${t.closedByUserId} is not null and ${t.closeNote} is not null)`,
    ),
    check(
      "journey_closed_by_only_monitor_close",
      sql`${t.closedByUserId} is null or ${t.closeReason} = 'monitor_closed'`,
    ),
    check(
      "journey_close_note_length",
      sql`${t.closeNote} is null or char_length(${t.closeNote}) between 1 and 500`,
    ),
    check(
      "journey_risk_score_range",
      sql`${t.riskScore} is null or ${t.riskScore} between 0 and 16`,
    ),
    // One active Journey per Traveller. The partial unique index is the
    // guarantee; a second JOURNEY while one is live is refused by the database,
    // not by a check the handler might forget.
    uniqueIndex("journey_one_active_per_traveller")
      .on(t.travellerId)
      .where(sql`${t.state} in ('declaring', 'ready', 'underway')`),
    index("journey_company_state_idx").on(t.companyId, t.state),
    tenantPolicy(),
  ],
).enableRLS();

/**
 * Sleep and condition answers are sensitive, so they live apart from the
 * Journey, sealed (`crypto/field-seal.ts`), with a delete-by date. The daily
 * `conditions.purge` job deletes the rows past `retain_until`.
 */
export const declaredCondition = pgTable(
  "declared_condition",
  {
    journeyId: uuid("journey_id")
      .primaryKey()
      .references(() => journey.id, { onDelete: "restrict" }),
    minutesSlept: text("minutes_slept"),
    physicalCondition: text("physical_condition"),
    mentalCondition: text("mental_condition"),
    retainUntil: timestamp("retain_until", { withTimezone: true }).notNull(),
    createdAt,
    updatedAt,
  },
  () => [journeyTenantPolicy()],
).enableRLS();

export type DeclaredCondition = typeof declaredCondition.$inferSelect;

/**
 * What the outside sources said about a declared Journey, stored for audit
 * (`docs/adr/0011`). Written once by the `sources.check` job and never read by
 * the Risk Score: a Monitor or Approver compares it with the Traveller's own
 * answers in the risk evaluation dialog.
 */
export const sourceCheck = pgTable(
  "source_check",
  {
    journeyId: uuid("journey_id")
      .primaryKey()
      .references(() => journey.id, { onDelete: "restrict" }),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
    /** Validated on read with SourceCheckResultSchema (src/server/domain/source-check.ts). */
    result: jsonb("result").notNull(),
    createdAt,
  },
  () => [journeyTenantPolicy()],
).enableRLS();

export const checkIn = pgTable(
  "check_in",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    journeyId: uuid("journey_id")
      .notNull()
      .references(() => journey.id, { onDelete: "restrict" }),
    /** 1-based. */
    seq: integer("seq").notNull(),
    /** Check-ins in this Journey, so a prompt can read "2 of 3". */
    total: integer("total").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    /** Written only by src/server/domain/transitions.ts. */
    state: checkInState("state").notNull().default("scheduled"),
    /** One re-prompt per Check-in, no more. */
    reprompted: boolean("reprompted").notNull().default(false),
    /**
     * When the Voice Confirmation was placed. The claim marker for the voice
     * rung of the Check-in ladder, so a job that runs twice places one call.
     *
     * A flag, not a state: a Check-in waiting for a keypress is still
     * `prompted`, so invariant 4 and the state tables are untouched.
     */
    voiceCalledAt: timestamp("voice_called_at", { withTimezone: true }),
    promptSentAt: timestamp("prompt_sent_at", { withTimezone: true }),
    repliedAt: timestamp("replied_at", { withTimezone: true }),
    flagAlertedAt: timestamp("flag_alerted_at", { withTimezone: true }),
    /** When a Monitor said they are calling. Kept for the record; set once. */
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    createdAt,
    updatedAt,
  },
  (t) => [
    unique("check_in_journey_seq_uniq").on(t.journeyId, t.seq),
    journeyTenantPolicy(),
  ],
).enableRLS();

/**
 * Each Arrival Extension set from the Console (SPEC.md Journey lifecycle 8).
 * Append-only: one row per extension, kept for the Report.
 */
export const arrivalExtension = pgTable(
  "arrival_extension",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    journeyId: uuid("journey_id")
      .notNull()
      .references(() => journey.id, { onDelete: "restrict" }),
    /** 1-based per Journey; equals journey.extension_count once written. */
    seq: integer("seq").notNull(),
    requestedByUserId: text("requested_by_user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "restrict" }),
    previousArrival: timestamp("previous_arrival", {
      withTimezone: true,
    }).notNull(),
    newArrival: timestamp("new_arrival", { withTimezone: true }).notNull(),
    reason: text("reason").notNull(),
    riskScoreBefore: integer("risk_score_before"),
    riskScoreAfter: integer("risk_score_after"),
    createdAt,
  },
  (t) => [
    unique("arrival_extension_id_journey_uniq").on(t.id, t.journeyId),
    unique("arrival_extension_journey_seq_uniq").on(t.journeyId, t.seq),
    check(
      "arrival_extension_later",
      sql`${t.newArrival} > ${t.previousArrival}`,
    ),
    check(
      "arrival_extension_reason_length",
      sql`char_length(${t.reason}) between 1 and 500`,
    ),
    journeyTenantPolicy(),
  ],
).enableRLS();

export const approvalState = pgEnum("approval_state", [
  "pending",
  "approved",
  "denied",
  "withdrawn",
]);

/**
 * An Approver's sign-off on an Arrival Extension that raised the Risk Score
 * above the threshold. Asked by text, top of the Approver list first; no
 * answer within APPROVAL_TIMEOUT_MIN asks the next person; nobody left denies it.
 */
export const approval = pgTable(
  "approval",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** The number an Approver answers with, as in `YES 41`. Not a secret. */
    reference: integer("reference").notNull().generatedAlwaysAsIdentity(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "restrict" }),
    journeyId: uuid("journey_id")
      .notNull(),
    /** Null only on a departure Approval, which is asked about the planned times below. */
    arrivalExtensionId: uuid("arrival_extension_id"),
    departureAt: timestamp("departure_at", { withTimezone: true }),
    arrivalAt: timestamp("arrival_at", { withTimezone: true }),
    /** The reasons from departure-approval.ts, comma-joined. Set only with the departure times. */
    reasons: text("reasons"),
    /** Written only through transitionApproval. */
    state: approvalState("state").notNull().default("pending"),
    /** Who is being asked now; null only when the Approver list was empty. */
    askedPersonId: uuid("asked_person_id"),
    /** Which ask of this Approval this is, from 1. Not the list position, which can change. */
    askedPosition: integer("asked_position"),
    askedAt: timestamp("asked_at", { withTimezone: true }),
    decidedByPersonId: uuid("decided_by_person_id"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    denialCause: text("denial_cause"),
    createdAt,
    updatedAt,
  },
  (t) => [
    foreignKey({
      name: "approval_journey_id_company_fk",
      columns: [t.journeyId, t.companyId],
      foreignColumns: [journey.id, journey.companyId],
    }).onDelete("restrict"),
    foreignKey({
      name: "approval_arrival_extension_id_journey_fk",
      columns: [t.arrivalExtensionId, t.journeyId],
      foreignColumns: [arrivalExtension.id, arrivalExtension.journeyId],
    }).onDelete("restrict"),
    foreignKey({
      name: "approval_asked_person_id_company_fk",
      columns: [t.askedPersonId, t.companyId],
      foreignColumns: [person.id, person.companyId],
    }).onDelete("restrict"),
    foreignKey({
      name: "approval_decided_by_person_id_company_fk",
      columns: [t.decidedByPersonId, t.companyId],
      foreignColumns: [person.id, person.companyId],
    }).onDelete("restrict"),
    unique("approval_extension_uniq").on(t.arrivalExtensionId),
    check(
      "approval_denial_cause_values",
      sql`${t.denialCause} is null or ${t.denialCause} in ('approver_no', 'timeout', 'no_approver')`,
    ),
    check(
      "approval_denied_has_cause",
      sql`(${t.state} = 'denied') = (${t.denialCause} is not null)`,
    ),
    check(
      "approval_subject",
      sql`(${t.arrivalExtensionId} is null) = (${t.departureAt} is not null)
        and (${t.departureAt} is null) = (${t.arrivalAt} is null)
        and (${t.arrivalAt} is null) = (${t.reasons} is null)`,
    ),
    index("approval_pending_journey_idx")
      .on(t.journeyId)
      .where(sql`${t.state} = 'pending'`),
    uniqueIndex("approval_departure_uniq")
      .on(t.journeyId)
      .where(sql`${t.arrivalExtensionId} is null and ${t.state} = 'pending'`),
    tenantPolicy(),
  ],
).enableRLS();

/**
 * A Company's two ordered contact lists, one per `ladder`. On the `monitor`
 * list, position 1 is the Monitor every new Journey gets and positions 2 and up
 * are their Fallbacks, tried in order. The `approver` list works the same way
 * for Approvals.
 */
export const fallback = pgTable(
  "fallback",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "restrict" }),
    personId: uuid("person_id")
      .notNull(),
    /** 1-based. Position 1 is the Monitor (or Approver); positions 2 and up are Fallbacks. */
    position: integer("position").notNull(),
    ladder: fallbackLadder("ladder").notNull().default("monitor"),
    createdAt,
    updatedAt,
  },
  (t) => [
    foreignKey({
      name: "fallback_person_id_company_fk",
      columns: [t.personId, t.companyId],
      foreignColumns: [person.id, person.companyId],
    }).onDelete("restrict"),
    // One person per position, and nobody twice: a list with a gap or a repeat
    unique("fallback_company_ladder_position_uniq").on(
      t.companyId,
      t.ladder,
      t.position,
    ),
    unique("fallback_company_ladder_person_uniq").on(
      t.companyId,
      t.ladder,
      t.personId,
    ),
    check("fallback_position_positive", sql`${t.position} > 0`),
    tenantPolicy(),
  ],
).enableRLS();

export const enrolmentState = pgEnum("enrolment_state", [
  "invited",
  "submitted",
  "approved",
  "rejected",
  "cancelled",
]);

/**
 * One Monitor alert, from the first alert to acknowledgement or exhaustion
 * (Issue C2a). The row is the cursor of one alert's ladder: the current step,
 * which person and channel that step is, the acknowledgement deadline armed by
 * a delivery receipt, and who acknowledged. No copy of message text or phone
 * numbers lives here; the attempt rows in `message_log` carry those, linked by
 * `(monitor_alert_id, monitor_alert_step)`.
 */
export const monitorAlert = pgTable(
  "monitor_alert",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "restrict" }),
    journeyId: uuid("journey_id")
      .notNull(),
    /** One of MONITOR_ALERT_PURPOSES. */
    purpose: text("purpose").notNull(),
    /** The producer's first-message key. Unique per Company, so an origin alerts once. */
    originKey: text("origin_key").notNull(),
    /** The Check-in, Journey, Incident or Approval the alert is about. */
    subjectId: uuid("subject_id").notNull(),
    /** Journey `extension_count` for a missed Arrival; null for the other purposes. */
    arrivalRound: integer("arrival_round"),
    /** 1-based cursor of the attempt now owed. */
    currentStep: integer("current_step").notNull().default(1),
    /** Where the current attempt is: first SMS, retry SMS, or voice call. */
    stage: monitorAlertStage("stage").notNull().default("sms"),
    /** Deadline for a human ACK on the current attempt; null until a receipt confirms delivery. */
    ackDueAt: timestamp("ack_due_at", { withTimezone: true }),
    /** True once any attempt was confirmed delivered. Distinguishes the two exhaustion reasons. */
    everDelivered: boolean("ever_delivered").notNull().default(false),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    /** Set instead of the user id when the Monitor acknowledged by SMS. */
    acknowledgedByPersonId: uuid("acknowledged_by_person_id"),
    /** Set instead of the person id when the Console acknowledged. */
    acknowledgedByUserId: text("acknowledged_by_user_id").references(
      () => authUser.id,
      {
        onDelete: "restrict",
      },
    ),
    exhaustedAt: timestamp("exhausted_at", { withTimezone: true }),
    /** `undelivered` when no attempt was confirmed delivered; else `unacknowledged`. */
    exhaustionReason: text("exhaustion_reason"),
    createdAt,
    updatedAt,
  },
  (t) => [
    unique("monitor_alert_id_company_uniq").on(t.id, t.companyId),
    foreignKey({
      name: "monitor_alert_journey_id_company_fk",
      columns: [t.journeyId, t.companyId],
      foreignColumns: [journey.id, journey.companyId],
    }).onDelete("restrict"),
    foreignKey({
      name: "monitor_alert_acknowledged_by_person_id_company_fk",
      columns: [t.acknowledgedByPersonId, t.companyId],
      foreignColumns: [person.id, person.companyId],
    }).onDelete("restrict"),
    unique("monitor_alert_company_origin_uniq").on(t.companyId, t.originKey),
    index("monitor_alert_company_journey_idx").on(t.companyId, t.journeyId),
    check("monitor_alert_id_range", sql`${t.id} between 1 and 2147483647`),
    check(
      "monitor_alert_purpose_values",
      sql`${t.purpose} in ('monitor_alert_missed_checkin', 'monitor_alert_not_arrived', 'monitor_alert_incident', 'monitor_alert_extension_denied')`,
    ),
    check(
      "monitor_alert_arrival_round",
      sql`(${t.arrivalRound} is null or ${t.purpose} = 'monitor_alert_not_arrived') and (${t.arrivalRound} is null or ${t.arrivalRound} >= 0)`,
    ),
    check("monitor_alert_step_positive", sql`${t.currentStep} > 0`),
    check(
      "monitor_alert_ack_actor",
      sql`(${t.acknowledgedAt} is null) = (${t.acknowledgedByPersonId} is null and ${t.acknowledgedByUserId} is null) and (${t.acknowledgedByPersonId} is null or ${t.acknowledgedByUserId} is null)`,
    ),
    check(
      "monitor_alert_exhaustion_recorded",
      sql`(${t.exhaustedAt} is null) = (${t.exhaustionReason} is null)`,
    ),
    check(
      "monitor_alert_exhaustion_reason_values",
      sql`${t.exhaustionReason} is null or ${t.exhaustionReason} in ('undelivered', 'unacknowledged')`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const messageLog = pgTable(
  "message_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "restrict" }),
    /** Null for an unknown sender, whose text is recorded with an empty body and ignored. */
    personId: uuid("person_id"),
    /** E.164 recipient for an outbound text to someone not enrolled yet (an enrolment invitation). Null when person_id names the recipient. */
    toPhone: text("to_phone"),
    journeyId: uuid("journey_id"),
    direction: messageDirection("direction").notNull(),
    /** Defaults to `sms`: every row written before voice existed was one. */
    channel: messageChannel("channel").notNull().default("sms"),
    /** See the message purposes in docs/BACKEND.md. */
    purpose: text("purpose").notNull(),
    body: text("body").notNull(),
    status: messageStatus("status").notNull(),
    /** The Monitor alert this row is an attempt for; null on unlinked and legacy rows. */
    monitorAlertId: integer("monitor_alert_id"),
    /** Which step of that alert's ladder this attempt is. Always paired with `monitorAlertId`. */
    monitorAlertStep: integer("monitor_alert_step"),
    /** Twilio SID, or a synthetic one from the simulator. */
    providerSid: text("provider_sid"),
    /** Outbound idempotency key: `<purpose>:<entity id>[:<seq>]`. */
    dedupeKey: text("dedupe_key"),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    createdAt,
    updatedAt,
  },
  (t) => [
    foreignKey({
      name: "message_log_person_id_company_fk",
      columns: [t.personId, t.companyId],
      foreignColumns: [person.id, person.companyId],
    }).onDelete("restrict"),
    foreignKey({
      name: "message_log_journey_id_company_fk",
      columns: [t.journeyId, t.companyId],
      foreignColumns: [journey.id, journey.companyId],
    }).onDelete("restrict"),
    foreignKey({
      name: "message_log_monitor_alert_id_company_fk",
      columns: [t.monitorAlertId, t.companyId],
      foreignColumns: [monitorAlert.id, monitorAlert.companyId],
    }).onDelete("restrict"),
    // Inbound dedupe: a repeat provider SID violates this, which the handler
    // reads as "already processed".
    uniqueIndex("message_log_provider_sid_uniq")
      .on(t.providerSid)
      .where(sql`${t.providerSid} is not null`),
    uniqueIndex("message_log_dedupe_key_uniq")
      .on(t.dedupeKey)
      .where(sql`${t.dedupeKey} is not null`),
    index("message_log_pending_idx")
      .on(t.createdAt)
      .where(sql`${t.status} = 'pending'`),
    // Added with the claim state so the sweep's stranded-claim clause reads an
    // index instead of scanning the table.
    index("message_log_sending_idx")
      .on(t.updatedAt)
      .where(sql`${t.status} = 'sending'`),
    // Journey-scoped reads: the Live Board's per-Journey aggregates
    // (`undelivered_alert_count`) and any console or report listing for one
    // Journey. Without it every board refresh scanned the whole table for
    // each row.
    index("message_log_journey_idx").on(t.journeyId),
    // Every reply counts what its phone sent in the last hour (`outbox.ts`).
    index("message_log_inbound_person_idx")
      .on(t.personId, t.createdAt)
      .where(sql`${t.direction} = 'inbound'`),
    check(
      "message_log_outbound_has_recipient",
      sql`${t.direction} = 'inbound' or ${t.personId} is not null or ${t.toPhone} is not null`,
    ),
    check(
      "message_log_monitor_alert_pair",
      sql`(${t.monitorAlertId} is null) = (${t.monitorAlertStep} is null)`,
    ),
    check(
      "message_log_monitor_alert_step_positive",
      sql`${t.monitorAlertStep} is null or ${t.monitorAlertStep} > 0`,
    ),
    uniqueIndex("message_log_monitor_alert_step_uniq")
      .on(t.monitorAlertId, t.monitorAlertStep)
      .where(sql`${t.monitorAlertId} is not null`),
    tenantPolicy(),
  ],
).enableRLS();

/**
 * An Admin's invitation to one would-be Traveller, Monitor or Approver, and what they sent back. The
 * link carries a random token; only its SHA-256 is stored. A person row is
 * created or re-granted only on approval.
 */
export const enrolment = pgTable(
  "enrolment",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "restrict" }),
    /** Who the invitation is for. The default fills rows written before Monitors and Approvers could be invited. */
    role: personRole("role").notNull().default("traveller"),
    /** E.164. */
    invitedPhone: text("invited_phone"),
    /** Lower-case. */
    invitedEmail: text("invited_email"),
    tokenHash: text("token_hash").notNull(),
    tokenExpiresAt: timestamp("token_expires_at", {
      withTimezone: true,
    }).notNull(),
    linkSentAt: timestamp("link_sent_at", { withTimezone: true }).notNull(),
    invitedByUserId: text("invited_by_user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "restrict" }),
    /** Written only through transitionEnrolment. */
    state: enrolmentState("state").notNull().default("invited"),
    name: text("name"),
    phone: text("phone"),
    email: text("email"),
    emergencyContactName: text("emergency_contact_name"),
    emergencyContactPhone: text("emergency_contact_phone"),
    emergencyContactRelationship: text("emergency_contact_relationship"),
    consentedAt: timestamp("consented_at", { withTimezone: true }),
    /** When a Monitor or Approver ticked that they accept the role's duties. Null for Travellers. */
    dutiesAcceptedAt: timestamp("duties_accepted_at", { withTimezone: true }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    decidedByUserId: text("decided_by_user_id").references(() => authUser.id, {
      onDelete: "restrict",
    }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    personId: uuid("person_id"),
    createdAt,
    updatedAt,
  },
  (t) => [
    foreignKey({
      name: "enrolment_person_id_company_fk",
      columns: [t.personId, t.companyId],
      foreignColumns: [person.id, person.companyId],
    }).onDelete("restrict"),
    unique("enrolment_token_uniq").on(t.tokenHash),
    check(
      "enrolment_has_contact",
      sql`${t.invitedPhone} is not null or ${t.invitedEmail} is not null`,
    ),
    check(
      "enrolment_submitted_complete",
      sql`${t.state} not in ('submitted', 'approved', 'rejected') or (${t.name} is not null and ${t.phone} is not null and ${t.email} is not null and ${t.consentedAt} is not null and ${t.submittedAt} is not null and (${t.role} <> 'traveller' or (${t.emergencyContactName} is not null and ${t.emergencyContactPhone} is not null and ${t.emergencyContactRelationship} is not null)) and (${t.role} = 'traveller' or ${t.dutiesAcceptedAt} is not null))`,
    ),
    check(
      "enrolment_approved_has_person",
      sql`(${t.state} = 'approved') = (${t.personId} is not null)`,
    ),
    uniqueIndex("enrolment_open_phone_uniq")
      .on(t.companyId, t.invitedPhone)
      .where(
        sql`${t.state} in ('invited', 'submitted') and ${t.invitedPhone} is not null`,
      ),
    uniqueIndex("enrolment_open_email_uniq")
      .on(t.companyId, t.invitedEmail)
      .where(
        sql`${t.state} in ('invited', 'submitted') and ${t.invitedEmail} is not null`,
      ),
    tenantPolicy(),
  ],
).enableRLS();

/**
 * What one process computed as a time-zone offset, so every other process can
 * check that it agrees.
 *
 * Each process converts a Traveller's declared wall-clock time to an instant
 * using the tzdata bundled with its own runtime. Two processes on different
 * builds therefore disagree about when a Check-in is due, by an hour, and
 * nothing else in Waycheck would notice. This table is the shared reference
 * that makes the disagreement fail closed at startup instead of becoming a
 * missed alert. See docs/TESTING.md.
 */
export const tzBaseline = pgTable(
  "tz_baseline",
  {
    /** IANA zone, as held on `company.time_zone`. */
    zone: text("zone").primaryKey(),
    /** Minutes from UTC at the probe instant. Negative west of Greenwich. */
    probeOffsetMin: integer("probe_offset_min").notNull(),
    /** The recording runtime's tzdata release, for the error message. */
    tzdata: text("tzdata").notNull(),
    /** Which process recorded it, for the same reason. */
    recordedBy: text("recorded_by").notNull(),
    createdAt,
    updatedAt,
  },
  () => [appAccessPolicy()],
).enableRLS();

/**
 * One row per long-running process, rewritten every `WORKER_HEARTBEAT_SEC`.
 * The Watchdog reads it to tell a working worker from a dead one: a stalled
 * queue and everybody being safe look identical from the outside
 * (docs/adr/0006-independent-watchdog-and-fail-closed.md).
 *
 * The process name is the primary key, so a restarted worker overwrites its own
 * beat and two replicas cannot be mistaken for one another.
 */
export const heartbeat = pgTable(
  "heartbeat",
  {
    /** 'worker' today. A second replica writes its own row under its own name. */
    process: text("process").primaryKey(),
    beatAt: timestamp("beat_at", { withTimezone: true }).notNull(),
    updatedAt,
  },
  () => [appAccessPolicy()],
).enableRLS();

/**
 * A period in which the Watchdog found Waycheck unhealthy: Degraded Mode.
 *
 * It is both the current state and the record. An open row (`ended_at is null`)
 * means Waycheck is degraded right now, which is what refuses a START
 * (`SPEC.md` Reliability 8), and a closed row is the outage period that
 * `SPEC.md` Reliability 5 and the Reports need afterwards.
 */
export const outage = pgTable(
  "outage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    /** Null while the outage is still open. */
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** The failing checks, comma-separated, as the Watchdog found them. */
    reasons: text("reasons").notNull(),
    /** When the Admins were emailed about this episode. Null until then, so the email goes out once. */
    adminsEmailedAt: timestamp("admins_emailed_at", { withTimezone: true }),
    createdAt,
    updatedAt,
  },
  (t) => [
    // At most one open outage. Two Watchdog cycles racing cannot open a second
    // episode, so the dedupe keys built from the outage id stay stable.
    //
    // The indexed value is the expression, not the column: Postgres treats two
    // NULLs as distinct, so a unique index on `ended_at` itself would let a
    // second open row through. Every open row indexes `true` and collides.
    uniqueIndex("outage_one_open")
      .on(sql`(${t.endedAt} is null)`)
      .where(sql`${t.endedAt} is null`),
    appAccessPolicy(),
  ],
).enableRLS();

/**
 * The hourly messaging health check's latest verdict for one Company. `failingSince`
 * is set while the check fails and marks when the current run of failures began, so
 * the recovery mail can say how long it lasted.
 */
export const messagingHealth = pgTable(
  "messaging_health",
  {
    companyId: uuid("company_id")
      .primaryKey()
      .references(() => company.id, { onDelete: "cascade" }),
    ok: boolean("ok").notNull(),
    detail: text("detail").notNull(),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull(),
    failingSince: timestamp("failing_since", { withTimezone: true }),
    updatedAt,
  },
  (t) => [
    check(
      "messaging_health_failing_since",
      sql`(${t.ok}) = (${t.failingSince} is null)`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const incidentState = pgEnum("incident_state", ["open", "resolved"]);

/**
 * A problem the Traveller reports on an underway Journey (`docs/adr/0015`). While
 * one is open the timer jobs do nothing for that Journey. At most one is open per
 * Journey, enforced by the partial unique index. The Monitor resolves it from the
 * Console with a note; the Journey's own arrival resolves it with no note.
 */
export const incident = pgTable(
  "incident",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "restrict" }),
    journeyId: uuid("journey_id")
      .notNull(),
    /** Written only by src/server/domain/transitions.ts. */
    state: incidentState("state").notNull().default("open"),
    /** What the Traveller said happened, chosen from a numbered list. Null until they answer. */
    type: text("type"),
    reportedAt: timestamp("reported_at", { withTimezone: true }).notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    /** How it was resolved: resumed, closed by a Monitor, or the Traveller arrived. */
    resolution: text("resolution"),
    resolvedByUserId: text("resolved_by_user_id").references(
      () => authUser.id,
      {
        onDelete: "restrict",
      },
    ),
    note: text("note"),
    createdAt,
    updatedAt,
  },
  (t) => [
    foreignKey({
      name: "incident_journey_id_company_fk",
      columns: [t.journeyId, t.companyId],
      foreignColumns: [journey.id, journey.companyId],
    }).onDelete("restrict"),
    uniqueIndex("incident_one_open_per_journey")
      .on(t.journeyId)
      .where(sql`${t.state} = 'open'`),
    check(
      "incident_type_values",
      sql`${t.type} is null or ${t.type} in ('breakdown', 'road_closure', 'accident', 'weather_change', 'other')`,
    ),
    check(
      "incident_resolution_values",
      sql`${t.resolution} is null or ${t.resolution} in ('resumed', 'closed', 'arrived')`,
    ),
    check(
      "incident_resolved_recorded",
      sql`(${t.state} = 'resolved') = (${t.resolvedAt} is not null and ${t.resolution} is not null)`,
    ),
    check(
      "incident_resolver_and_note",
      sql`${t.resolution} is null or ${t.resolution} = 'arrived' or (${t.resolvedByUserId} is not null and char_length(${t.note}) between 1 and 500)`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export type Incident = typeof incident.$inferSelect;
export type IncidentState = (typeof incidentState.enumValues)[number];

export type Company = typeof company.$inferSelect;
export type NewCompany = typeof company.$inferInsert;
export type Person = typeof person.$inferSelect;
export type NewPerson = typeof person.$inferInsert;
export type Journey = typeof journey.$inferSelect;
export type NewJourney = typeof journey.$inferInsert;
export type CheckIn = typeof checkIn.$inferSelect;
export type NewCheckIn = typeof checkIn.$inferInsert;
export type MessageLog = typeof messageLog.$inferSelect;
export type NewMessageLog = typeof messageLog.$inferInsert;
export type MonitorAlert = typeof monitorAlert.$inferSelect;
export type NewMonitorAlert = typeof monitorAlert.$inferInsert;
export type MonitorAlertStage = (typeof monitorAlertStage.enumValues)[number];
export type Heartbeat = typeof heartbeat.$inferSelect;
export type Outage = typeof outage.$inferSelect;
export type Fallback = typeof fallback.$inferSelect;
export type ArrivalExtension = typeof arrivalExtension.$inferSelect;
export type Approval = typeof approval.$inferSelect;
export type ApprovalState = (typeof approvalState.enumValues)[number];
export type Enrolment = typeof enrolment.$inferSelect;
export type EnrolmentState = (typeof enrolmentState.enumValues)[number];
/** Why an Approval was denied. Kept in step with the `approval_denial_cause_values` check. */
export type DenialCause = "approver_no" | "timeout" | "no_approver";

/**
 * Why a Journey closed. Kept in step with the `journey_close_reason_values`
 * check constraint above: Postgres refuses any other value, so this type and
 * that constraint must list the same set.
 */
export type CloseReason =
  | "no_hands_free"
  | "traveller_cancelled"
  | "idle_timeout"
  | "not_started"
  | "arrived"
  | "bad_input"
  | "monitor_closed"
  | "no_routes"
  | "approval_denied";

export type JourneyState = (typeof journeyState.enumValues)[number];
export type DeclarationStep = (typeof declarationStep.enumValues)[number];
export type CheckInState = (typeof checkInState.enumValues)[number];
export type MessageStatus = (typeof messageStatus.enumValues)[number];
export type MessageDirection = (typeof messageDirection.enumValues)[number];
export type MessageChannel = (typeof messageChannel.enumValues)[number];
export type PersonRole = (typeof personRole.enumValues)[number];
export type ConsentStatus = (typeof consentStatus.enumValues)[number];

/**
 * Console identity tables, managed by Better Auth (`docs/adr/0004`): each
 * Company is one Better Auth organization, and Admin, Monitor and Approver are
 * its member roles. Console users are separate from `person` rows — Travellers
 * have no login and never appear here. An organization's `id` is the Company's
 * UUID, which makes Company ↔ organization a deterministic one-to-one.
 */

/** A console user, created when they first sign in with a magic link. */
export const authUser = pgTable(
  "auth_user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("auth_user_email_uniq").on(t.email),
    authAccessPolicy(),
    // The Console shows names and addresses (column grants keep the rest away)
    // of the current Company's members, and of whoever its records name, a
    // person removed since included. Each subquery runs under that table's policy.
    pgPolicy("waycheck_app_read", {
      for: "select",
      to: appRole,
      using: sql`exists (select 1 from auth_member m where m.user_id = auth_user.id)
        or exists (select 1 from journey j where j.closed_by_user_id = auth_user.id)
        or exists (select 1 from arrival_extension e where e.requested_by_user_id = auth_user.id)
        or exists (select 1 from enrolment n where n.invited_by_user_id = auth_user.id)`,
    }),
  ],
).enableRLS();

export const authSession = pgTable(
  "auth_session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    /** SHA-256 of the token in the cookie (`src/server/crypto/session-token.ts`), never the token. */
    token: text("token").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    /** Set by the organization plugin's "switch active Company". */
    activeOrganizationId: text("active_organization_id"),
  },
  (t) => [
    uniqueIndex("auth_session_token_uniq").on(t.token),
    authAccessPolicy(),
  ],
).enableRLS();

export const authAccount = pgTable(
  "auth_account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      withTimezone: true,
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      withTimezone: true,
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("auth_account_provider_uniq").on(t.providerId, t.accountId),
    authAccessPolicy(),
  ],
).enableRLS();

export const authVerification = pgTable(
  "auth_verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  () => [authAccessPolicy()],
).enableRLS();

/**
 * One per Company. The id equals the Company's UUID (`docs/adr/0004`), so the
 * role gate maps a member straight onto `readLiveBoard`'s Company scope.
 */
export const authOrganization = pgTable(
  "auth_organization",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    logo: text("logo"),
    metadata: text("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /** Nullable: Better Auth never writes it here. */
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("auth_organization_slug_uniq").on(t.slug),
    authOrganizationPolicy(),
  ],
).enableRLS();

/** Console roles live in `role` as Better Auth stores them: `admin`, `monitor`, `approver`, or `member`. */
export const authMember = pgTable(
  "auth_member",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => authOrganization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("auth_member_org_user_uniq").on(t.organizationId, t.userId),
    // One Company per login: the Console serves a person from one membership.
    uniqueIndex("auth_member_user_uniq").on(t.userId),
    authOrganizationIdPolicy(),
    // Admins are removed by the database owner, never by the app.
    pgPolicy("no_admin_delete", {
      as: "restrictive",
      for: "delete",
      to: appRole,
      using: sql`role <> 'admin'`,
    }),
  ],
).enableRLS();

export const authInvitation = pgTable(
  "auth_invitation",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => authOrganization.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role"),
    status: text("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    inviterId: text("inviter_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    /** Nullable: Better Auth never writes it here. */
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  () => [authOrganizationIdPolicy()],
).enableRLS();

export type AuthUser = typeof authUser.$inferSelect;
export type AuthSession = typeof authSession.$inferSelect;
export type AuthMember = typeof authMember.$inferSelect;

/**
 * A bug report from the Console footer (`SPEC.md` UI). Stored, then emailed to
 * the operator — the email is the notification, the row is the record, so a
 * report survives even when no operator address is configured.
 */
export const bugReport = pgTable(
  "bug_report",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    description: text("description").notNull(),
    /** The Console route the report was filed from. */
    route: text("route").notNull(),
    userAgent: text("user_agent"),
    /** Base64 PNG/JPEG, capped at `BUG_REPORT_SCREENSHOT_MAX_BYTES`. */
    screenshotBase64: text("screenshot_base64"),
    /** The Better Auth user, when the reporter was signed in. */
    reporterUserId: text("reporter_user_id").references(() => authUser.id, {
      onDelete: "set null",
    }),
    /** The client IP, or its /64 for IPv6, for the rate limit and for tracing a flood. */
    ipAddress: text("ip_address").notNull(),
    createdAt,
  },
  () => [
    appAccessPolicy(),
    // The purge needs DELETE; this keeps SQL run as the app from erasing new reports.
    pgPolicy("bug_report_delete_floor", {
      as: "restrictive",
      for: "delete",
      to: appRole,
      using: sql.raw(
        `created_at < now() - interval '${BUG_REPORT_RETENTION_DAYS_MIN} days'`,
      ),
    }),
  ],
).enableRLS();

export type BugReport = typeof bugReport.$inferSelect;

/**
 * Settings that belong to the whole platform, not one Company. One row, `id = 1`.
 * Today that is the Watchdog's check interval; one Watchdog process serves every
 * Company, so the value cannot be per Company.
 */
export const platformSetting = pgTable(
  "platform_setting",
  {
    id: smallint("id").primaryKey().default(1),
    watchdogIntervalSec: integer("watchdog_interval_sec").notNull(),
    updatedBy: text("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
    /**
     * Set when a Monitor presses refresh or the operator saves an interval; the
     * Watchdog clears it when it wakes.
     */
    watchdogCheckRequestedAt: timestamp("watchdog_check_requested_at", {
      withTimezone: true,
    }),
  },
  (t) => [
    check("platform_setting_single_row", sql`${t.id} = 1`),
    check(
      "platform_setting_watchdog_interval_range",
      sql`${t.watchdogIntervalSec} between 15 and 300`,
    ),
    appAccessPolicy(),
  ],
).enableRLS();

/**
 * Per-Company messaging credentials (`docs/adr/0001`): the Company supplies its
 * own Twilio account, stored encrypted at rest and never rendered back after
 * saving. Every secret is sealed with AES-256-GCM under a key derived from
 * `WAYCHECK_CREDENTIALS_KEY` before it touches this table
 * (`src/server/crypto/credentials.ts`).
 */
export const companyCredential = pgTable(
  "company_credential",
  {
    companyId: uuid("company_id")
      .primaryKey()
      .references(() => company.id, { onDelete: "cascade" }),
    // The Twilio trio is all-or-nothing in practice; nullable because a Company
    // may save outside-service keys before it saves Twilio.
    twilioAccountSid: text("twilio_account_sid"),
    twilioAuthTokenEncrypted: text("twilio_auth_token_encrypted"),
    /** Sealed like the Twilio token. One key serves Routes, Geocoding and Weather. */
    googleMapsKeyEncrypted: text("google_maps_key_encrypted"),
    roadAlbertaKeyEncrypted: text("road_alberta_key_encrypted"),
    roadSaskatchewanKeyEncrypted: text("road_saskatchewan_key_encrypted"),
    roadManitobaKeyEncrypted: text("road_manitoba_key_encrypted"),
    /** DriveBC (British Columbia) is open data: a switch, not a key. */
    roadBcEnabled: boolean("road_bc_enabled").notNull().default(false),
    /** Company-owned Resend key for mail sent on the Company's behalf (ADR 0010). */
    resendApiKeyEncrypted: text("resend_api_key_encrypted"),
    resendFrom: text("resend_from"),
    /** Ask AI (`docs/adr/0017`): Company's own model and key. Off until an Admin turns it on. */
    aiEnabled: boolean("ai_enabled").notNull().default(false),
    aiProvider: aiProvider("ai_provider"),
    aiModel: text("ai_model"),
    aiBaseUrl: text("ai_base_url"),
    aiApiKeyEncrypted: text("ai_api_key_encrypted"),
    updatedBy: text("updated_by"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  () => [tenantPolicy()],
).enableRLS();

export type CompanyCredential = typeof companyCredential.$inferSelect;

/**
 * Ask AI conversations (`docs/adr/0017`). Private to the Console user who
 * started them inside one Company.
 */
export const aiConversation = pgTable(
  "ai_conversation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => authUser.id, { onDelete: "cascade" }),
    title: text("title").notNull().default("New chat"),
    createdAt,
    updatedAt,
  },
  (t) => [
    uniqueIndex("ai_conversation_company_id_id_uniq").on(t.companyId, t.id),
    index("ai_conversation_company_user_updated_idx").on(
      t.companyId,
      t.userId,
      t.updatedAt,
      t.id,
    ),
    tenantPolicy(),
  ],
).enableRLS();
export type AiConversation = typeof aiConversation.$inferSelect;

/** One stored message of an Ask AI conversation. */
export const aiMessage = pgTable(
  "ai_message",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id").notNull(),
    role: aiMessageRole("role").notNull(),
    content: text("content").notNull(),
    parts: jsonb("parts").$type<readonly unknown[]>().notNull(),
    createdAt,
  },
  (t) => [
    foreignKey({
      name: "ai_message_conversation_fk",
      columns: [t.companyId, t.conversationId],
      foreignColumns: [aiConversation.companyId, aiConversation.id],
    }).onDelete("cascade"),
    index("ai_message_conversation_created_idx").on(
      t.conversationId,
      t.createdAt,
      t.id,
    ),
    index("ai_message_company_idx").on(t.companyId),
    tenantPolicy(),
  ],
).enableRLS();
export type AiMessage = typeof aiMessage.$inferSelect;

/** Every table, for the truncate helper tests use between cases. */
export const allTables = [
  monitorAlert,
  messageLog,
  enrolment,
  approval,
  arrivalExtension,
  checkIn,
  declaredCondition,
  sourceCheck,
  journey,
  fallback,
  person,
  company,
  outage,
  messagingHealth,
  incident,
  heartbeat,
  bugReport,
  tzBaseline,
  platformSetting,
  aiMessage,
  aiConversation,
  authSession,
  authAccount,
  authVerification,
  authMember,
  authOrganization,
  authInvitation,
  authUser,
] as const;
