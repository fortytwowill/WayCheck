import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { magicLink } from "better-auth/plugins";

import { MS_PER_SECOND, systemClock, type Clock } from "./clock";
import {
  EMAIL_MAX,
  SIGN_IN_LINK_TTL_SEC,
  SIGN_IN_LINKS_PER_EMAIL_MAX,
  SIGN_IN_LINKS_PER_EMAIL_TOTAL_MAX,
  SIGN_IN_RATE_LIMIT_MAX,
  SIGN_IN_RATE_WINDOW_SEC,
  SIGN_IN_SHARED_RATE_LIMIT_MAX,
  type Config,
} from "./config";
import { withHashedSessionTokens } from "./auth-session-storage";
import { authSecret } from "./crypto/session-token";
import { getDb } from "./db/client";
import { consoleUserExists } from "./db/repo/console-member";
import * as schema from "./db/schema";
import { createMailer } from "./mail/create-mailer";
import type { Logger } from "./log";
import type { Mailer } from "./mail/mailer";
import { createRateLimiter } from "./rate-limit";

/**
 * Better Auth, per `docs/adr/0004`: each Company is one Better Auth
 * organization (the organization row shares the Company's UUID) and Admin,
 * Monitor and Approver are member roles. Sign-in is a magic link by email,
 * delivered through the same `Mailer` that carries the Undelivered Alert —
 * Mailpit in development, Resend in production.
 *
 * Nobody signs up here: a Console user is created when an Admin approves their
 * Enrolment. An address without one gets no email, and the answer is the same
 * either way, so the form does not tell a stranger who has access.
 *
 * The console user tables live in `schema.ts` next to the domain tables.
 * Nothing here runs at import: building the instance touches the database and
 * the signing secret, so `getAuth` is called lazily, per request, and cached
 * on `globalThis` across Next.js hot reloads.
 */

/**
 * Carries the client address the trusted proxy vouched for into Better Auth. The
 * auth route sets it and removes any value a client sent.
 */
export const AUTH_CLIENT_IP_HEADER = "x-waycheck-client-ip";

/**
 * Better Auth endpoints that read a person's sessions and then act on the raw
 * tokens in them. Only hashes are stored, so they would answer "done" and change
 * nothing. Waycheck has no screen for them; `/revoke-sessions`, which ends every
 * session of the person, works and stays.
 *
 * `/update-user` is off too: a Console user's name goes into texts to Approvers,
 * so it stays the one an Admin approved.
 */
const PATHS_OFF = [
  "/list-sessions",
  "/revoke-session",
  "/revoke-other-sessions",
  "/update-user",
] as const;

/** The configured Better Auth instance. Consumers import this name. */
export type WaycheckAuth = ReturnType<typeof createAuth>;

const globalForAuth = globalThis as typeof globalThis & {
  __waycheckAuth?: WaycheckAuth;
};

/** Per client address when the proxy names one, else one window for everybody. */
function signInRateRule(request: Request) {
  return {
    window: SIGN_IN_RATE_WINDOW_SEC,
    max: request.headers.has(AUTH_CLIENT_IP_HEADER)
      ? SIGN_IN_RATE_LIMIT_MAX
      : SIGN_IN_SHARED_RATE_LIMIT_MAX,
  };
}

export function createAuth(
  config: Config,
  mailer: Mailer,
  log: Logger,
  clock: Clock = systemClock,
) {
  if (!config.authDatabaseUrl) {
    throw new Error("AUTH_DATABASE_URL is required to sign people in.");
  }
  const { db } = getDb(config.authDatabaseUrl, { role: "auth" });
  const windowMs = SIGN_IN_LINK_TTL_SEC * MS_PER_SECOND;
  const linksPerClient = createRateLimiter({
    max: SIGN_IN_LINKS_PER_EMAIL_MAX,
    windowMs,
  });
  const linksPerEmail = createRateLimiter({
    max: SIGN_IN_LINKS_PER_EMAIL_TOTAL_MAX,
    windowMs,
  });

  const emailLink = async (email: string, url: string): Promise<void> => {
    try {
      // The link is the credential, so the mail carries no other content.
      await mailer.send({
        to: email,
        subject: "Waycheck sign-in link",
        text: `Sign in to Waycheck:\n\n${url}\n\nThis link works once and expires shortly.`,
      });
      log.info("sign-in link emailed", { email });
    } catch (error: unknown) {
      log.error("the sign-in link email failed to send", { email, error });
    }
  };

  return betterAuth({
    secret: authSecret(config),
    baseURL: config.publicBaseUrl ?? "http://localhost:3000",
    database: withHashedSessionTokens(
      drizzleAdapter(db, {
        provider: "pg",
        // The adapter looks its models up by key; they map onto the
        // auth_-prefixed tables the schema declares.
        schema: {
          user: schema.authUser,
          session: schema.authSession,
          account: schema.authAccount,
          verification: schema.authVerification,
        },
      }),
    ),
    disabledPaths: [...PATHS_OFF],
    // Its default logger writes straight to the console, past the redaction.
    // `level` is left unset on purpose: naming one makes Better Auth log every
    // refused request as an error too.
    logger: {
      log: (level, message, ...details) => {
        const error = details.find((detail) => detail instanceof Error);
        log[level](`auth: ${message}`, error ? { error } : {});
      },
    },
    // Without this the router prints an unexpected error to the console itself.
    // The route logs it instead (`app/api/auth/[...all]/route.ts`).
    onAPIError: { throw: true },
    rateLimit: {
      enabled: true,
      customRules: {
        "/sign-in/magic-link": signInRateRule,
        "/magic-link/verify": signInRateRule,
      },
    },
    advanced: { ipAddress: { ipAddressHeaders: [AUTH_CLIENT_IP_HEADER] } },
    hooks: {
      // Counted before anything looks the address up, so the refusal says
      // nothing about whether it has access.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-in/magic-link") return;
        const body = ctx.body as
          { email?: unknown; name?: unknown } | undefined;
        const email = body?.email;
        if (typeof email !== "string") return;
        // Both are stored before anybody is looked up, and Waycheck never sends a name.
        if (email.length > EMAIL_MAX || body?.name !== undefined) {
          throw new APIError("BAD_REQUEST", {
            message: "Enter a valid email address.",
          });
        }
        const address = email.toLowerCase();
        // Without a vouched-for client address, everybody is one client.
        const client = ctx.headers?.get(AUTH_CLIENT_IP_HEADER) ?? "";
        const now = clock.now();
        // In this order: a request over its client's share does not count
        // towards the total.
        if (
          !linksPerClient.take(`${client} ${address}`, now) ||
          !linksPerEmail.take(address, now)
        ) {
          throw new APIError("TOO_MANY_REQUESTS", {
            message:
              "Too many sign-in links were requested for this address. Use the newest one, or try again in a few minutes.",
          });
        }
      }),
    },
    emailVerification: {
      // The magic link itself proves control of the inbox; asking for a second
      // verified email would double the round trip for no gain.
      autoSignInAfterVerification: true,
    },
    plugins: [
      magicLink({
        expiresIn: SIGN_IN_LINK_TTL_SEC,
        disableSignUp: true,
        storeToken: "hashed",
        sendMagicLink: async ({ email, url }) => {
          if (!(await consoleUserExists(db, email))) {
            log.info("no sign-in link sent: no Console user has this address", {
              email,
            });
            return;
          }
          // Not awaited: a slow or failed delivery would answer differently from
          // an address nobody has. A failure is logged as an error.
          void emailLink(email, url);
        },
      }),
    ],
  });
}

/** The web process's singleton. Lazy: call it inside the request, not at module scope. */
export function getAuth(config: Config, log: Logger): WaycheckAuth {
  globalForAuth.__waycheckAuth ??= createAuth(
    config,
    createMailer(config, log),
    log,
  );
  return globalForAuth.__waycheckAuth;
}
