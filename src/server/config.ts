import { z } from "zod";

/**
 * Safety invariant 7: secrets come from the environment and are validated at
 * startup. This module throws on a bad value at import time, so a misconfigured
 * process fails before it can accept a Journey.
 *
 * Defaults are applied in code with `??` rather than through zod's `.default()`
 * so that the schema validates only what the operator actually supplied, and
 * the default for each constant is readable in one place below.
 */

/** Minutes. Every timing in the product is a whole number of minutes. */
const minutesSchema = z.coerce
  .number({ error: "must be a whole number of minutes" })
  .int({ error: "must be a whole number of minutes" })
  .positive({ error: "must be greater than zero" });

/**
 * The database refuses the app any bug report younger than this (`schema.ts`),
 * so changing it needs a migration.
 */
export const BUG_REPORT_RETENTION_DAYS_MIN = 30;

/** Days a record is kept. */
const daysSchema = z.coerce
  .number({ error: "must be a whole number of days" })
  .int({ error: "must be a whole number of days" })
  .positive({ error: "must be greater than zero" });

/** Shortest `WAYCHECK_CREDENTIALS_KEY`, for the app and for the migrate step alike. */
export const CREDENTIALS_KEY_MIN_LENGTH = 16;

/** Compose blanks the owner's variables in the app's containers: blank is unset. */
const blankAsUnset = z
  .string()
  .optional()
  .transform((value) => value || undefined);

/** Seconds. The Watchdog's cadence is finer than a minute by design. */
const secondsSchema = z.coerce
  .number({ error: "must be a whole number of seconds" })
  .int({ error: "must be a whole number of seconds" })
  .positive({ error: "must be greater than zero" });

/** Mirrors the Sentry SDK's own DSN rule, so a value it would ignore fails here instead. */
const SENTRY_DSN_PATTERN = /^https?:\/\/\w+(:\w*)?@[\w.-]+(:\d+)?\/(.+\/)?\d+$/;

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).optional(),
  /** Better Auth signing secret. Required in production; dev gets a per-boot random. */
  BETTER_AUTH_SECRET: z.string().min(32).optional(),
  /** AES key material for per-Company credential storage (ADR 0001). */
  WAYCHECK_CREDENTIALS_KEY: z
    .string()
    .min(CREDENTIALS_KEY_MIN_LENGTH)
    .optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).optional(),
  DATABASE_URL: z
    .string({ error: "is required" })
    .min(1, { error: "is required" }),
  DATABASE_URL_TEST: z.string().min(1).optional(),
  /** Better Auth's login, `waycheck_auth`. Only the web process signs people in. */
  AUTH_DATABASE_URL: z.string().min(1).optional(),
  /** The login that runs the job queue, `waycheck_worker`. Only the worker needs it. */
  WORKER_DATABASE_URL: z.string().min(1).optional(),
  /** The database owner, for migrations and owner tools. The app never needs it in production. */
  MIGRATION_DATABASE_URL: blankAsUnset,
  MIGRATION_DATABASE_URL_TEST: blankAsUnset,
  DEV_TOOLS_ENABLED: z
    .enum(["true", "false"], { error: 'must be "true" or "false"' })
    .optional(),
  /**
   * Secret for the dev console unlock page. 64 lowercase hex characters, as
   * `openssl rand -hex 32` prints. Required when the dev tools are enabled.
   */
  DEV_TOOLS_TOKEN: z
    .string()
    .regex(/^[0-9a-f]{64}$/, { error: "must be 64 lowercase hex characters" })
    .optional(),
  CHECKIN_REPLY_WINDOW_MIN: minutesSchema.optional(),
  ARRIVAL_ALERT_WAIT_MIN: minutesSchema.optional(),
  APPROVAL_TIMEOUT_MIN: minutesSchema.optional(),
  DECLARATION_IDLE_MIN: minutesSchema.optional(),
  READY_EXPIRY_MIN: minutesSchema.optional(),
  SEND_CLAIM_TIMEOUT_MIN: minutesSchema.optional(),
  WORKER_HEARTBEAT_SEC: secondsSchema.optional(),
  HEARTBEAT_STALE_SEC: secondsSchema.optional(),
  JOB_OVERDUE_GRACE_MIN: minutesSchema.optional(),
  /**
   * The external dead-man URL. Optional, but a deployment without it has no
   * outside witness: if the whole host dies, including the Watchdog, nobody is
   * told. `src/watchdog.ts` warns at startup when it is unset.
   */
  DEADMAN_URL: z.url({ error: "must be an absolute http(s) URL" }).optional(),
  /**
   * Which gateway sends texts. `fake` only logs them. Defaults to `fake` whatever
   * `NODE_ENV` says: sending for real is an explicit act, not a side effect of
   * deploying (invariant 5).
   */
  SMS_PROVIDER: z
    .enum(["fake", "twilio"], { error: 'must be "fake" or "twilio"' })
    .optional(),
  /**
   * Which maps service answers Routes. `fake` gives one fixed made-up Route for tests
   * and local runs; a real Traveller needs `google`, and SMS_PROVIDER=twilio refuses
   * to start without it (docs/adr/0014).
   */
  MAPS_PROVIDER: z
    .enum(["fake", "google"], { error: 'must be "fake" or "google"' })
    .optional(),
  TWILIO_STATUS_CALLBACK_URL: z
    .url({ error: "must be an absolute http(s) URL" })
    .optional(),
  /**
   * The public origin Twilio was configured to call, for example
   * `https://waycheck.example.com`. Twilio signs that URL, and behind a tunnel
   * or a load balancer it is not the URL this process sees, so the signature
   * check uses this when it is set.
   */
  PUBLIC_BASE_URL: z
    .url({ error: "must be an absolute http(s) URL" })
    .optional(),
  /**
   * Shared secret set only by the trusted HTTPS proxy on /api/ requests.
   * Required in production so client-supplied X-Real-IP cannot set the bucket.
   */
  BUG_REPORT_PROXY_SECRET: z.string().min(32).optional(),
  /** Days a bug report is kept before the daily purge deletes it. */
  BUG_REPORT_RETENTION_DAYS: daysSchema
    .min(BUG_REPORT_RETENTION_DAYS_MIN, {
      error: `must be at least ${BUG_REPORT_RETENTION_DAYS_MIN}: the database deletes nothing newer`,
    })
    .optional(),
  /**
   * The delivery wait D from `SPEC.md` Reliability 1: how long an alert may go
   * without a `delivered` receipt before it counts as unconfirmed.
   */
  DELIVERY_WAIT_MIN: minutesSchema.optional(),
  /**
   * T2 in the Check-in ladder: how long a Traveller has to press a key on the
   * Voice Confirmation before the Monitor is alerted.
   */
  VOICE_REPLY_WINDOW_MIN: minutesSchema.optional(),
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce
    .number({ error: "must be a port number" })
    .int()
    .positive()
    .optional(),
  SMTP_SECURE: z
    .enum(["true", "false"], { error: 'must be "true" or "false"' })
    .optional(),
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  MAIL_FROM: z.string().min(1).optional(),
  /**
   * Where an Undelivered Alert goes. `SPEC.md` Reliability 2 wants all Admins
   * and the platform operator; until Admins are wired as recipients, this
   * single address is the only one that receives it.
   */
  OPERATOR_EMAIL: z
    .string()
    .trim()
    .pipe(
      z.email({
        error: "must be an email address with a domain, e.g. ops@example.com",
      }),
    )
    .optional(),
  /**
   * Optional Sentry DSN. Unset means the error reporter never starts and
   * nothing leaves the machine. See docs/adr/0013.
   */
  SENTRY_DSN: z
    .string()
    .regex(SENTRY_DSN_PATTERN, {
      error: "must look like https://<key>@<host>/<project-id>",
    })
    .optional(),
});

export const MAX_SEND_ATTEMPTS = 5;
export const MAX_JOURNEY_HOURS = 14;
export const DEPARTURE_PAST_TOLERANCE_MIN = 15;

/** Break time added to a drive: 10 minutes for every driving hour, in proportion (docs/adr/0014). */
export const BREAK_ALLOWANCE_MIN_PER_DRIVING_HOUR = 10;
/** Most Routes the Traveller is offered to choose from. */
export const MAX_ROUTE_OPTIONS = 3;

/** How long an enrolment link works. A resend issues a fresh link. */
export const ENROLMENT_LINK_TTL_DAYS = 7;

/** Complete sets of details one enrolment link takes in a day. */
export const ENROLMENT_TRIES_MAX = 5;

/**
 * A Journey scoring above this needs Approval (S3, not enforced yet). 5 because
 * answers are weighted: snow on snowy roads (4) stays yellow, ice on icy roads
 * (6) is red.
 */
export const RISK_SCORE_THRESHOLD_DEFAULT = 5;

/** Longest written reason a Monitor can give for closing a Journey or adding time. */
export const MONITOR_NOTE_MAX_CHARS = 500;
/** An Approver's text carries the reason cut to this length, so it stays one SMS segment or so. */
export const APPROVAL_REASON_SMS_MAX_CHARS = 100;
/**
 * How long after an Approval ended without their answer an Approver's YES or NO
 * needs its number, because it may be meant for that one.
 */
export const APPROVAL_LATE_ANSWER_HOURS = 24;

/** Most waiting Approvals listed in one text to an Approver, oldest first. */
export const APPROVAL_CHOICE_MAX = 5;
/** Longest provider route description shown in the SMS route-choice prompt. */
export const ROUTE_DESCRIPTION_MAX_CHARS = 100;
/** Rows the Reports screen shows; the workbook always has every row. */
export const REPORT_TABLE_MAX_ROWS = 200;
/** Ask AI (`docs/adr/0017`). */
export const ASK_AI_DEFAULT_ANTHROPIC_MODEL = "claude-sonnet-5-6";
export const ANTHROPIC_API_URL = "https://api.anthropic.com/v1";
export const ASK_AI_MAX_MESSAGES = 20;
export const ASK_AI_MAX_REQUEST_BYTES = 400_000;
export const ASK_AI_MAX_MESSAGE_CHARS = 4_000;
export const ASK_AI_MAX_STEPS = 8;
export const ASK_AI_MAX_OUTPUT_TOKENS = 4_000;
export const ASK_AI_TIMEOUT_MS = 90_000;
export const ASK_AI_TEST_TIMEOUT_MS = 20_000;
export const ASK_AI_QUESTIONS_PER_WINDOW = 10;
export const ASK_AI_WINDOW_MS = 60_000;
export const ASK_AI_TOOL_TEXT_MAX_CHARS = 500;
export const ASK_AI_TIMELINE_MAX_ENTRIES = 150;
export const ASK_AI_JOURNEYS_MAX = 50;
export const ASK_AI_OUTAGES_MAX = 50;
export const ASK_AI_CONVERSATION_TITLE_MAX_CHARS = 100;
export const ASK_AI_CONVERSATION_SEARCH_MAX_CHARS = 100;
export const ASK_AI_CONVERSATION_PAGE_SIZE = 20;
export const ASK_AI_MESSAGE_PAGE_SIZE = 20;
export const AI_IDLE_TIMEOUT_MS = 60_000;
export const AI_RESPONSE_MAX_BYTES = 8 * 1024 * 1024;
/**
 * The largest Report built as a workbook. It is built in the memory of the web
 * process every Company shares: 50,000 texts take about 190 MB and 5 seconds. A
 * larger period is refused, because a workbook with rows missing would be wrong.
 */
export const REPORT_WORKBOOK_MAX_ROWS = 50_000;
export const REPORT_WORKBOOK_MAX_TEXT_BYTES = 16 * 1024 * 1024;
/** Workbooks one Company may build in the window below, one at a time. */
export const REPORT_WORKBOOK_RATE_LIMIT_MAX = 10;
export const REPORT_WORKBOOK_RATE_WINDOW_MIN = 10;
/** Texts and calls one Journey's Timeline shows, newest kept. */
export const TIMELINE_MESSAGES_MAX = 1_000;
/** Highest weight of every answer plus the long-Journey point: 2+2+2+3+3+1+2+1. */
export const RISK_SCORE_MAX = 16;
/** Under six hours of sleep adds a point. */
export const RISK_SLEEP_SHORT_MIN = 6 * 60;
/** Under four hours of sleep adds two. */
export const RISK_SLEEP_VERY_SHORT_MIN = 4 * 60;
/** A Journey longer than this adds a point. */
export const RISK_LONG_JOURNEY_HOURS = 4;
/** Sleep and condition answers are sensitive; this is their delete-by date. */
export const DECLARED_ANSWER_RETENTION_DAYS = 365;
/** A bug report holds what a person typed, a screenshot and their address. */
export const BUG_REPORT_RETENTION_DAYS_DEFAULT = 90;

/**
 * How long a Monitor has to acknowledge an alert before it advances, in
 * minutes. A Company setting in the database (`company.monitor_ack_timeout_min`)
 * with no environment override: the wait begins when a delivery receipt
 * confirms the attempt arrived, and changing the setting affects future
 * windows, not deadlines already armed.
 */
export const MONITOR_ACK_WAIT_MINUTES_DEFAULT = 5;
export const MONITOR_ACK_WAIT_MINUTES_MIN = 1;
export const MONITOR_ACK_WAIT_MINUTES_MAX = 60;

/**
 * The Watchdog's check interval is a platform setting kept in the database
 * (`platform_setting`), editable by the platform operator. SPEC.md Reliability 3:
 * the Watchdog checks every minute by default.
 */
export const WATCHDOG_INTERVAL_DEFAULT_SEC = 60;
export const WATCHDOG_INTERVAL_MIN_SEC = 15;
export const WATCHDOG_INTERVAL_MAX_SEC = 300;

/**
 * How long one outside-source call waits: the Settings "Test" button and the
 * source check that runs when a declaration completes.
 */
export const SOURCE_PROBE_TIMEOUT_MS = 10_000;

/** Largest response body the shared outside-source fetch will read. */
export const SOURCE_RESPONSE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * A receipt can arrive before the worker has recorded the SID of the send it is
 * about. The route looks again this many times, this far apart, before refusing it.
 */
export const RECEIPT_SID_RETRIES = 4;
export const RECEIPT_SID_RETRY_MS = 250;

/** Names the sending Company on the status callback URL Twilio is given. */
export const STATUS_CALLBACK_COMPANY_PARAM = "companyId";

/** A concatenated SMS tops out at 1600 characters; a signed request can hold more. */
export const SMS_BODY_MAX_CHARS = 1600;

/** Largest Twilio webhook form body accepted before signature verification. */
export const TWILIO_WEBHOOK_MAX_BYTES = 64 * 1024;

/** Largest JSON body a Console route reads. The longest field is a 500 character note. */
export const CONSOLE_JSON_MAX_BYTES = 256 * 1024;

/** Largest body the public Enrolment form, the sign-in routes and the dev simulator read. */
export const SMALL_FORM_MAX_BYTES = 16 * 1024;

/**
 * Invitations an Admin may send in an hour, resends included: to one number or
 * email, and by the whole Company. Each is a text or an email to someone who has
 * not agreed to anything yet.
 */
export const INVITATIONS_PER_PERSON_MAX = 5;
export const INVITATIONS_PER_COMPANY_MAX = 100;
export const INVITATIONS_WINDOW_MS = 60 * 60 * 1000;

/** Route lookups one Traveller may ask for in the window below; each one is a paid Google call. */
export const DECLARATION_PLAN_RATE_LIMIT_MAX = 10;
export const DECLARATION_PLAN_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

/**
 * A Watchdog check this many seconds past due is late: a cycle that texts every
 * Traveller in Degraded Mode can take this long.
 */
export const WATCHDOG_LATE_GRACE_SEC = 30;

/** Journeys the Watchdog texts about at once when Degraded Mode starts or ends. */
export const WATCHDOG_SEND_LANES = 8;

/** How often the Watchdog looks for a check request while it waits for the next due time. */
export const WATCHDOG_WAKE_POLL_SEC = 2;

/** How long a refresh waits for the Watchdog to answer a check request. */
export const WATCHDOG_CHECK_WAIT_SEC = 10;

/** How often a refresh looks for the Watchdog's answer, in milliseconds. */
export const WATCHDOG_CHECK_POLL_MS = 250;

/**
 * A refresh this soon after the last Watchdog check asks for nothing, so
 * button mashing cannot run a cycle on every click.
 */
export const WATCHDOG_CHECK_MIN_GAP_SEC = 5;

/**
 * Road events this close to the straight line from start to destination count
 * as on the Route.
 */
// ponytail: straight line; use the Routes polyline once Route choice exists
export const ROAD_EVENT_CORRIDOR_KM = 25;

/** Nearest road events kept per source check. */
export const ROAD_EVENT_LIMIT = 20;

/** Resend's SMTP relay: user is `resend`, password is the API key. */
export const RESEND_SMTP_HOST = "smtp.resend.com";
export const RESEND_SMTP_PORT = 465;
export const RESEND_SMTP_USER = "resend";
/**
 * How old a `pending` message_log row must be before the sweep enqueues it. The
 * send job is enqueued as soon as the row commits, so anything younger than this
 * is almost certainly already in flight and sweeping it would only duplicate work.
 */
export const SWEEP_PENDING_MIN_AGE_MIN = 1;

/**
 * Unsent texts at which an inbound text stops being answered, for one phone and
 * for one Company. A backlog goes out as fast as the provider takes it, but a job
 * five minutes late opens Degraded Mode for every Company. A whole declaration is
 * about 15 replies, so 30 is never met while texts go out. Alerts are never
 * held back.
 */
export const REPLY_BACKLOG_MAX_PER_PERSON = 30;
export const REPLY_BACKLOG_MAX_PER_COMPANY = 60;
/**
 * Texts from one phone that are answered in an hour. The backlog above empties as
 * texts go out, so it does not bound what one phone costs the Company.
 */
export const REPLY_HOURLY_MAX_PER_PERSON = 60;

/** Texts sent at once, so that one slow provider call does not hold up every Company. */
export const SEND_WORKERS = 4;

/**
 * Which waiting text is sent first, whatever its Company; higher goes first.
 * Texts with neither priority are at 0.
 */
export const SEND_PRIORITY_ALERT = 1;
export const SEND_PRIORITY_REPLY = -1;

/** How often the Live Board refreshes itself. `SPEC.md`: every 15 seconds. */
export const BOARD_REFRESH_SEC = 15;

/**
 * How old the Live Board's data may be before it stops claiming to be live.
 * `SPEC.md`: more than 60 seconds, or a failed refresh, turns it grey.
 *
 * Four missed refreshes rather than one: a single slow response is not a reason
 * to tell a Monitor to start ringing people.
 */
export const BOARD_STALE_AFTER_SEC = 60;

/** How long one Live Board request may take before the board counts the refresh as failed. */
export const BOARD_FETCH_TIMEOUT_SEC = 10;

/**
 * How many times the job runner retries a handler that throws. Above
 * `MAX_SEND_ATTEMPTS` on purpose: the send handler counts its own attempts and
 * gives up by marking the row `failed`, so the runner's limit is the backstop
 * for an unexpected fault, not the send policy.
 */
export const JOB_RETRY_LIMIT = 10;

/** Seconds before the job runner's first retry. It backs off exponentially. */
export const JOB_RETRY_DELAY_SECONDS = 15;

/** The sweep runs every minute, which is the resolution the outbox needs. */
export const MESSAGE_SWEEP_CRON = "* * * * *";

/** The messaging health check runs at the top of every hour. Not editable per Company. */
export const MESSAGING_CHECK_CRON = "0 * * * *";

/**
 * Saving settings queues a check at once, but at most one now and one more for
 * the next window of this length per Company, so repeated saves cannot fill the
 * queue every Company shares.
 */
export const MESSAGING_CHECK_DEBOUNCE_SEC = 60;

/** Declared answers past their delete-by date are deleted once a day, at 09:20 UTC: night across Canada. */
export const CONDITIONS_PURGE_CRON = "20 9 * * *";

/** Defaults for the overridable timings. Minutes. */
const DEFAULTS = {
  // Owner's decision on issue #61 (was 15): the call follows five minutes after
  // the text, so a silent Traveller reaches the Monitor about ten minutes sooner.
  CHECKIN_REPLY_WINDOW_MIN: 5,
  // Amended from 30 by the same decision.
  ARRIVAL_ALERT_WAIT_MIN: 45,
  APPROVAL_TIMEOUT_MIN: 15,
  DECLARATION_IDLE_MIN: 30,
  READY_EXPIRY_MIN: 60,
  // How long a `sending` claim may stand before the sweep treats the sending
  // process as dead and recovers the row.
  SEND_CLAIM_TIMEOUT_MIN: 5,
} as const;

/** Defaults for the Watchdog's timings. Seconds, except where named otherwise. */
const WATCHDOG_DEFAULTS = {
  // SPEC.md Reliability 3: the worker beats every 30 seconds.
  WORKER_HEARTBEAT_SEC: 30,
  // Three missed beats, not one. A single slow beat under load is not an
  // outage, and a false Degraded Mode text teaches a Traveller to ignore the
  // real one.
  HEARTBEAT_STALE_SEC: 90,
  // Minutes. T2: long enough for someone to pull over and answer a call, short
  // enough that a Monitor still has time to act. Ten minutes.
  VOICE_REPLY_WINDOW_MIN: 10,
  // Minutes. The grace a scheduled job gets before it counts as overdue. Wide
  // enough to cover pg-boss's retry backoff on a transient database blip.
  JOB_OVERDUE_GRACE_MIN: 5,
} as const;

/**
 * Bug report flood control (`SPEC.md` UI): at most five reports per IP per
 * ten minutes, counted from the stored rows. The screenshot cap bounds the
 * decoded image a report may carry.
 */
export const BUG_REPORT_RATE_LIMIT_MAX = 5;
export const BUG_REPORT_RATE_WINDOW_MIN = 10;
/**
 * Reports a day from everybody together. Each may carry 2.7 MiB and sends one
 * email, so this bounds the shared database and the operator's inbox.
 */
export const BUG_REPORT_DAILY_LIMIT_MAX = 100;
export const BUG_REPORT_SCREENSHOT_MAX_BYTES = 2 * 1024 * 1024;
/** Longest description a bug report may carry; the form and the API both enforce it. */
export const BUG_REPORT_DESCRIPTION_MAX_CHARS = 2000;
/**
 * Largest bug report body. A screenshot at its cap is 2.7 MiB as base64; the
 * rest leaves room for one that is slightly over to get its own message.
 */
export const BUG_REPORT_BODY_MAX_BYTES = 4 * 1024 * 1024;

/**
 * Browser crash reports: at most ten a minute from one address, and sixty for the
 * whole web process, so a crash loop cannot flood the log or a Sentry quota.
 */
export const CLIENT_ERROR_RATE_LIMIT_MAX = 10;
export const CLIENT_ERROR_PROCESS_LIMIT_MAX = 60;
export const CLIENT_ERROR_RATE_WINDOW_SEC = 60;
export const CLIENT_ERROR_MESSAGE_MAX = 500;
export const CLIENT_ERROR_STACK_MAX = 4000;
export const CLIENT_ERROR_BODY_MAX_BYTES = 16 * 1024;

/** Longest email address an enrolment or a sign-in request may name. */
export const EMAIL_MAX = 200;

/** How long an emailed sign-in link works. */
export const SIGN_IN_LINK_TTL_SEC = 5 * 60;
/**
 * Sign-in links one client may ask for one email address while the first is
 * still alive. A client over the limit therefore always has a working link in
 * that inbox.
 */
export const SIGN_IN_LINKS_PER_EMAIL_MAX = 3;
/**
 * The same for all clients together, which caps the mail one inbox gets. Higher,
 * so that one client's share never uses it up.
 */
export const SIGN_IN_LINKS_PER_EMAIL_TOTAL_MAX = 10;
/** Sign-in requests a minute from one address the trusted proxy names. */
export const SIGN_IN_RATE_LIMIT_MAX = 10;
/**
 * The same for all requests without such an address, which share one window. It
 * is higher because one busy visitor would otherwise lock everybody out.
 */
export const SIGN_IN_SHARED_RATE_LIMIT_MAX = 60;
export const SIGN_IN_RATE_WINDOW_SEC = 60;

/**
 * Keys derived for sealed Company credentials that one process keeps in memory.
 * A Company has at most six sealed values.
 */
export const DERIVED_KEYS_KEPT_MAX = 256;

/** Defaults for email and the delivery wait. */
const MAIL_DEFAULTS = {
  /**
   * Minutes. `SPEC.md` names D but sets no value. Five minutes: an SMS that is
   * going to arrive usually does so in seconds, so a longer wait only delays
   * the escalation, and a shorter one would escalate on a slow carrier.
   */
  DELIVERY_WAIT_MIN: 5,
  /** Mailpit's SMTP port, which is also the conventional local one. */
  SMTP_PORT: 1025,
  MAIL_FROM: "waycheck@localhost",
} as const;

export interface Config {
  readonly nodeEnv: "development" | "test" | "production";
  readonly betterAuthSecret: string | undefined;
  readonly logLevel: "debug" | "info" | "warn" | "error";
  readonly databaseUrl: string;
  readonly authDatabaseUrl: string | undefined;
  readonly workerDatabaseUrl: string | undefined;
  readonly migrationDatabaseUrl: string | undefined;
  readonly devToolsEnabled: boolean;
  readonly devToolsToken: string | undefined;
  readonly checkInReplyWindowMin: number;
  readonly arrivalAlertWaitMin: number;
  /** How long an Approver has to answer before the next one is asked. */
  readonly approvalTimeoutMin: number;
  readonly declarationIdleMin: number;
  readonly readyExpiryMin: number;
  readonly sendClaimTimeoutMin: number;
  readonly workerHeartbeatSec: number;
  readonly heartbeatStaleSec: number;
  readonly jobOverdueGraceMin: number;
  readonly deadmanUrl: string | undefined;
  readonly smsProvider: "fake" | "twilio";
  readonly mapsProvider: "fake" | "google";
  readonly twilioStatusCallbackUrl: string | undefined;
  readonly publicBaseUrl: string | undefined;
  readonly deliveryWaitMin: number;
  readonly voiceReplyWindowMin: number;
  readonly smtpHost: string | undefined;
  readonly smtpPort: number;
  readonly credentialsKey: string | undefined;
  readonly smtpSecure: boolean;
  readonly smtpUser: string | undefined;
  readonly smtpPassword: string | undefined;
  readonly mailFrom: string;
  readonly operatorEmail: string | undefined;
  readonly sentryDsn: string | undefined;
  readonly bugReportProxySecret: string | undefined;
  readonly bugReportRetentionDays: number;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

/**
 * An unvalidated environment. Deliberately not `NodeJS.ProcessEnv`: that type
 * asserts `NODE_ENV` is present and already one of three values, which is the
 * very thing this function exists to check.
 */
export type RawEnv = Readonly<Record<string, string | undefined>>;

/** The user a connection string signs in as; empty when it cannot be read. */
function databaseUser(url: string): string {
  return URL.canParse(url) ? decodeURIComponent(new URL(url).username) : "";
}

/** Database hosts that stay on this machine or the compose network: no wire to protect. */
const LOCAL_DATABASE_HOSTS: ReadonlySet<string> = new Set([
  "db",
  "localhost",
  "127.0.0.1",
  "[::1]",
  "::1",
]);

/**
 * Whether a connection string reaches another machine without either checking
 * the server's certificate (`verify-full`, or `verify-ca` with `sslrootcert`)
 * or saying that clear text is meant (`disable`). `require` and `prefer`
 * encrypt without checking it in the app's driver. A string that cannot be read
 * counts, so that it cannot slip past.
 */
export function unsafeRemoteDatabase(url: string): boolean {
  if (!URL.canParse(url)) return true;
  const { hostname, searchParams } = new URL(url);
  // Both drivers take the last value of a repeated parameter.
  const given = (name: string) => searchParams.getAll(name).at(-1);
  // `?host=` wins over the authority in both drivers; a path is a local socket.
  const host = given("host") ?? hostname;
  if (host.startsWith("/") || LOCAL_DATABASE_HOSTS.has(host)) return false;
  const mode = given("sslmode");
  return !(
    mode === "verify-full" ||
    mode === "disable" ||
    (mode === "verify-ca" && given("sslrootcert"))
  );
}

/** What to do about a connection string `unsafeRemoteDatabase` refuses. */
export const REMOTE_DATABASE_ADVICE =
  "reaches another machine: add ?sslmode=verify-full to it, or sslmode=disable to send it in clear text on purpose (docs/DEPLOYMENT.md).";

/**
 * Validates an environment and returns the config. Exported so a test can feed
 * it an environment without touching `process.env`.
 */
export function loadConfig(env: RawEnv): Config {
  const parsed = envSchema.safeParse(env);

  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"} ${issue.message}`)
      .join("; ");
    throw new ConfigError(`Invalid environment: ${problems}`);
  }

  const value = parsed.data;
  const nodeEnv = value.NODE_ENV ?? "development";
  const devToolsEnabled = value.DEV_TOOLS_ENABLED === "true";

  // Safety invariant 9: development tools never reach production.
  if (nodeEnv === "production" && devToolsEnabled) {
    throw new ConfigError(
      "DEV_TOOLS_ENABLED must be false when NODE_ENV=production. Development tools never reach production.",
    );
  }

  // Row-Level Security does not limit a superuser: production signs in as the app's own role.
  if (
    nodeEnv === "production" &&
    databaseUser(value.DATABASE_URL) !== "waycheck_app"
  ) {
    throw new ConfigError(
      "DATABASE_URL must use the waycheck_app login when NODE_ENV=production. Give the owner to the migrate step only, as MIGRATION_DATABASE_URL.",
    );
  }

  for (const [variable, role] of [
    ["AUTH_DATABASE_URL", "waycheck_auth"],
    ["WORKER_DATABASE_URL", "waycheck_worker"],
  ] as const) {
    const url = value[variable];
    if (nodeEnv === "production" && url && databaseUser(url) !== role) {
      throw new ConfigError(
        `${variable} must use the ${role} login when NODE_ENV=production.`,
      );
    }
  }

  for (const variable of [
    "DATABASE_URL",
    "AUTH_DATABASE_URL",
    "WORKER_DATABASE_URL",
    "MIGRATION_DATABASE_URL",
  ] as const) {
    const url = value[variable];
    if (nodeEnv === "production" && url && unsafeRemoteDatabase(url)) {
      throw new ConfigError(`${variable} ${REMOTE_DATABASE_ADVICE}`);
    }
  }

  // Emergency contacts and condition answers are sealed with it at rest.
  if (nodeEnv === "production" && !value.WAYCHECK_CREDENTIALS_KEY) {
    throw new ConfigError(
      "WAYCHECK_CREDENTIALS_KEY is required in production: sensitive columns are sealed with it.",
    );
  }

  if (devToolsEnabled && !value.DEV_TOOLS_TOKEN) {
    throw new ConfigError("DEV_TOOLS_ENABLED=true requires DEV_TOOLS_TOKEN.");
  }

  if (nodeEnv === "production" && !value.BUG_REPORT_PROXY_SECRET) {
    throw new ConfigError(
      "BUG_REPORT_PROXY_SECRET is required in production to authenticate the trusted proxy.",
    );
  }

  const smsProvider = value.SMS_PROVIDER ?? "fake";

  // Invariant 5 and invariant 7. A process that asks to send real texts without
  // credentials must not start: starting it would print every alert to a log
  // while the Traveller believed a Monitor could be reached.
  if (smsProvider === "twilio" && !value.WAYCHECK_CREDENTIALS_KEY) {
    throw new ConfigError(
      "SMS_PROVIDER=twilio requires WAYCHECK_CREDENTIALS_KEY: each Company's Twilio token is stored sealed with it.",
    );
  }

  // The inbound webhook and the delivery receipts are both signed with the auth
  // token, so a Twilio deployment with no token could not verify either.
  if (smsProvider === "twilio" && !value.PUBLIC_BASE_URL) {
    throw new ConfigError(
      "SMS_PROVIDER=twilio requires PUBLIC_BASE_URL: Twilio signs the URL it calls, " +
        "and the signature cannot be checked against the URL this process sees behind a proxy.",
    );
  }

  const mapsProvider = value.MAPS_PROVIDER ?? "fake";
  // Routes set the arrival a Journey is held to. A made-up Route for a real
  // Traveller would promise an arrival nobody computed.
  if (smsProvider === "twilio" && mapsProvider !== "google") {
    throw new ConfigError(
      "SMS_PROVIDER=twilio requires MAPS_PROVIDER=google: a real Traveller must never be offered a made-up Route.",
    );
  }

  return {
    nodeEnv,
    logLevel: value.LOG_LEVEL ?? "info",
    databaseUrl: value.DATABASE_URL,
    authDatabaseUrl: value.AUTH_DATABASE_URL,
    workerDatabaseUrl: value.WORKER_DATABASE_URL,
    migrationDatabaseUrl: value.MIGRATION_DATABASE_URL,
    devToolsEnabled,
    devToolsToken: value.DEV_TOOLS_TOKEN,
    checkInReplyWindowMin:
      value.CHECKIN_REPLY_WINDOW_MIN ?? DEFAULTS.CHECKIN_REPLY_WINDOW_MIN,
    arrivalAlertWaitMin:
      value.ARRIVAL_ALERT_WAIT_MIN ?? DEFAULTS.ARRIVAL_ALERT_WAIT_MIN,
    approvalTimeoutMin:
      value.APPROVAL_TIMEOUT_MIN ?? DEFAULTS.APPROVAL_TIMEOUT_MIN,
    declarationIdleMin:
      value.DECLARATION_IDLE_MIN ?? DEFAULTS.DECLARATION_IDLE_MIN,
    readyExpiryMin: value.READY_EXPIRY_MIN ?? DEFAULTS.READY_EXPIRY_MIN,
    sendClaimTimeoutMin:
      value.SEND_CLAIM_TIMEOUT_MIN ?? DEFAULTS.SEND_CLAIM_TIMEOUT_MIN,
    workerHeartbeatSec:
      value.WORKER_HEARTBEAT_SEC ?? WATCHDOG_DEFAULTS.WORKER_HEARTBEAT_SEC,
    heartbeatStaleSec:
      value.HEARTBEAT_STALE_SEC ?? WATCHDOG_DEFAULTS.HEARTBEAT_STALE_SEC,
    jobOverdueGraceMin:
      value.JOB_OVERDUE_GRACE_MIN ?? WATCHDOG_DEFAULTS.JOB_OVERDUE_GRACE_MIN,
    deadmanUrl: value.DEADMAN_URL,
    smsProvider,
    mapsProvider,
    twilioStatusCallbackUrl: value.TWILIO_STATUS_CALLBACK_URL,
    publicBaseUrl: value.PUBLIC_BASE_URL,
    deliveryWaitMin: value.DELIVERY_WAIT_MIN ?? MAIL_DEFAULTS.DELIVERY_WAIT_MIN,
    voiceReplyWindowMin:
      value.VOICE_REPLY_WINDOW_MIN ?? WATCHDOG_DEFAULTS.VOICE_REPLY_WINDOW_MIN,
    smtpHost: value.SMTP_HOST,
    smtpPort: value.SMTP_PORT ?? MAIL_DEFAULTS.SMTP_PORT,
    smtpSecure: value.SMTP_SECURE === "true",
    smtpUser: value.SMTP_USER,
    smtpPassword: value.SMTP_PASSWORD,
    mailFrom: value.MAIL_FROM ?? MAIL_DEFAULTS.MAIL_FROM,
    operatorEmail: value.OPERATOR_EMAIL,
    sentryDsn: value.SENTRY_DSN,
    betterAuthSecret: value.BETTER_AUTH_SECRET,
    bugReportProxySecret: value.BUG_REPORT_PROXY_SECRET,
    bugReportRetentionDays:
      value.BUG_REPORT_RETENTION_DAYS ?? BUG_REPORT_RETENTION_DAYS_DEFAULT,
    credentialsKey: value.WAYCHECK_CREDENTIALS_KEY,
  };
}

let cached: Config | undefined;

/**
 * The process config. Read lazily and then cached, so importing a module that
 * mentions config does not throw inside a unit test that never needs an
 * environment.
 */
export function getConfig(): Config {
  cached ??= loadConfig(process.env);
  return cached;
}

/** Test seam: forgets the cached config so the next read re-validates. */
export function resetConfigCache(): void {
  cached = undefined;
}
