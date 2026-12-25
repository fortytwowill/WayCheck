import { AsyncLocalStorage } from "node:async_hooks";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

/**
 * Postgres client factory. Safety invariant: parameterised queries only, which
 * both the `postgres` tagged template and Drizzle give by construction.
 *
 * The application connects with the startup role `waycheck_app`, so Row-Level
 * Security applies. Every pooled connection for a Company also starts with
 * `app.company_id` set, which `app.current_company_id()` reads for its
 * policies. A Company's pool is selected from the current Company context.
 *
 * In development Next.js re-evaluates modules on every edit, so the client is
 * cached on globalThis. Without that cache each save opens a new pool and the
 * database runs out of connections within a few minutes.
 */

export type Sql = ReturnType<typeof postgres>;
export type Database = ReturnType<typeof drizzle<Record<string, never>>>;

/** The handle inside `db.transaction(...)`. */
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/**
 * Anything that can run a query. Repository functions take this so the same
 * function works standalone and inside the transaction that safety invariant 2
 * requires around a state change and the message it announces.
 */
export type Executor = Database | Tx;

export interface DbHandle {
  readonly sql: Sql;
  readonly db: Database;
  /** Closes the pool. Used by tests and by the worker's shutdown path. */
  close(): Promise<void>;
}

export type DbRole = "app" | "auth" | "owner";

export interface DbOptions {
  /**
   * `app` (default) uses `waycheck_app`; `auth` is Better Auth's own login, for
   * an AUTH_DATABASE_URL; `owner` bypasses RLS for setup and tests.
   */
  readonly role?: DbRole;
  /** Pin a specific Company context instead of the ambient one. */
  readonly companyId?: string;
}

/** Connection pool size. One pool per process and Company context. */
const MAX_POOL_CONNECTIONS = 10;

/**
 * Company contexts kept open at once. A Company pool is created on demand, so
 * without a bound a long-lived web process would open one pool per Company it
 * ever served and can exhaust Postgres' connection limit.
 */
const MAX_COMPANY_POOLS = 8;

/**
 * Connections per Company pool. Eight Company pools at two connections plus
 * the unscoped pool stay under Postgres' default 100-connection limit while
 * still allowing two concurrent queries for one Company.
 */
const MAX_COMPANY_POOL_CONNECTIONS = 2;

/** Delay before an evicted pool is closed, so a query already using it can finish. */
const EVICTED_POOL_CLOSE_MS = 60_000;

/** Seconds a pooled connection may sit idle before it is dropped. */
const IDLE_TIMEOUT_SECONDS = 30;

/**
 * Seconds to wait for a connection before giving up. Without this the health
 * check hangs on an unreachable host instead of reporting 503, and a hung
 * health check reads as healthy to anything with its own timeout.
 */
const CONNECT_TIMEOUT_SECONDS = 5;

const APP_ROLE = "waycheck_app";

/** A Company id goes into a startup option, so validate it before interpolation. */
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertCompanyId(companyId: string): string {
  if (!UUID_PATTERN.test(companyId)) {
    throw new Error("database Company context must be a UUID");
  }
  return companyId;
}

interface CompanyScope {
  companyId?: string;
}

const globalForDb = globalThis as typeof globalThis & {
  __waycheckDb?: Map<string, DbHandle>;
  __waycheckCompanyScope?: AsyncLocalStorage<CompanyScope>;
};

function handles(): Map<string, DbHandle> {
  globalForDb.__waycheckDb ??= new Map<string, DbHandle>();
  return globalForDb.__waycheckDb;
}

function companyScope(): AsyncLocalStorage<CompanyScope> {
  globalForDb.__waycheckCompanyScope ??= new AsyncLocalStorage<CompanyScope>();
  return globalForDb.__waycheckCompanyScope;
}

/**
 * Wraps a route handler so that each request starts with its own, empty Company
 * context: nothing an earlier or an enclosing call set can reach it. The gate
 * fills the Company in.
 */
export function withCompanyScope<Args extends unknown[], Result>(
  handler: (...args: Args) => Result,
): (...args: Args) => Result {
  return (...args) => companyScope().run({}, () => handler(...args));
}

/**
 * The same for a server page, which has nothing to wrap: call it first, before
 * any `await`, so that the caller's later queries see the context too.
 */
export function enterCompanyScope(): void {
  companyScope().enterWith({});
}

/** Sets the Company context of the current request or job. */
export function setCompanyContext(companyId: string): void {
  assertCompanyId(companyId);
  const store = companyScope().getStore();
  if (store) {
    store.companyId = companyId;
  } else {
    companyScope().enterWith({ companyId });
  }
}

/** Runs one operation inside a fresh Company context. */
export async function runWithCompanyContext<T>(
  companyId: string,
  fn: () => Promise<T> | T,
): Promise<T> {
  assertCompanyId(companyId);
  return companyScope().run({ companyId }, async () => fn());
}

function currentCompanyId(): string | undefined {
  return companyScope().getStore()?.companyId;
}

function createHandle(
  connectionString: string,
  role: DbRole,
  companyId: string | undefined,
  maxConnections: number,
): DbHandle {
  const connection =
    role === "app"
      ? {
          role: APP_ROLE,
          ...(companyId
            ? { options: `-c app.company_id=${assertCompanyId(companyId)}` }
            : {}),
        }
      : undefined;

  const sql = postgres(connectionString, {
    max: maxConnections,
    idle_timeout: IDLE_TIMEOUT_SECONDS,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    // The driver's own notices are not structured and would bypass the logger.
    onnotice: () => {},
    ...(connection ? { connection } : {}),
  });

  return {
    sql,
    db: drizzle(sql),
    close: async () => {
      await sql.end({ timeout: 5 });
    },
  };
}

function rawHandle(
  connectionString: string,
  role: DbRole,
  companyId?: string,
): DbHandle {
  const key = `${connectionString}\u0000${role}\u0000${companyId ?? ""}`;
  const existing = handles().get(key);
  if (existing) {
    if (companyId !== undefined) {
      handles().delete(key); // refresh its place in the least-recently-used order
      handles().set(key, existing);
    }
    return existing;
  }
  const handle = createHandle(
    connectionString,
    role,
    companyId,
    companyId === undefined
      ? MAX_POOL_CONNECTIONS
      : MAX_COMPANY_POOL_CONNECTIONS,
  );
  handles().set(key, handle);
  if (companyId !== undefined) {
    evictCompanyHandles(connectionString);
  }
  return handle;
}

/** Evicts the oldest Company pools beyond the cap; their close is deferred. */
function evictCompanyHandles(connectionString: string): void {
  const prefix = `${connectionString}\u0000app\u0000`;
  const companyKeys = [...handles().keys()].filter(
    (key) => key.startsWith(prefix) && key.length > prefix.length,
  );
  for (const key of companyKeys.slice(
    0,
    Math.max(0, companyKeys.length - MAX_COMPANY_POOLS),
  )) {
    const handle = handles().get(key);
    handles().delete(key);
    if (handle) {
      setTimeout(() => void handle.close(), EVICTED_POOL_CLOSE_MS).unref();
    }
  }
}

/**
 * A Database whose pool follows the current Company context. Queries before a
 * gate has resolved the Company run on the unscoped `waycheck_app` pool, which
 * sees only the global tables (auth, health, settings).
 */
function contextAwareDb(connectionString: string): Database {
  return new Proxy({} as Database, {
    get(_target, property) {
      const target = rawHandle(connectionString, "app", currentCompanyId()).db;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function closeConnection(
  connectionString: string,
  role: DbRole,
  companyId?: string,
): Promise<void> {
  const prefix = `${connectionString}\u0000${role}\u0000`;
  const exact = companyId === undefined ? undefined : `${prefix}${companyId}`;
  const matching = [...handles().entries()].filter(([key]) =>
    exact === undefined ? key.startsWith(prefix) : key === exact,
  );
  await Promise.all(
    matching.map(async ([key, handle]) => {
      handles().delete(key);
      await handle.close();
    }),
  );
}

/**
 * Returns the pooled handle for a connection string, creating it once per
 * process. Pass the test database URL to get a separate pool.
 */
export function getDb(
  connectionString: string,
  options: DbOptions = {},
): DbHandle {
  const role = options.role ?? "app";
  if (options.companyId !== undefined) {
    const companyId = assertCompanyId(options.companyId);
    const handle = rawHandle(connectionString, role, companyId);
    return {
      ...handle,
      close: async () => {
        await closeConnection(connectionString, role, companyId);
      },
    };
  }
  if (role !== "app") {
    const handle = rawHandle(connectionString, role);
    return {
      ...handle,
      close: async () => {
        await closeConnection(connectionString, role);
      },
    };
  }
  const base = rawHandle(connectionString, role);
  return {
    sql: base.sql,
    db: contextAwareDb(connectionString),
    close: async () => {
      await closeConnection(connectionString, role);
    },
  };
}

/** Closes every pool this process opened. */
export async function closeAllDb(): Promise<void> {
  const all = [...handles().entries()];
  handles().clear();
  await Promise.all(all.map(async ([, handle]) => handle.close()));
}
