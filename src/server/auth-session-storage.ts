import type { drizzleAdapter } from "better-auth/adapters/drizzle";

import { hashSessionToken } from "./crypto/session-token";

/**
 * Keeps session tokens out of the database. Better Auth works with the raw token
 * from the cookie; `auth_session.token` holds only its hash. This sits between
 * the two, on the database adapter, which is the one way Better Auth reaches the
 * table: a token in a `where` or in written data is hashed on the way in, and a
 * returned row gets back the raw token the caller asked with.
 *
 * A row found some other way (by user, for example) keeps the hash, because the
 * raw token is not known. The endpoints that would need it are switched off in
 * `auth.ts` (`SESSION_PATHS_OFF`).
 */

type AdapterFactory = ReturnType<typeof drizzleAdapter>;
type Adapter = ReturnType<AdapterFactory>;
type TransactionAdapter = Omit<Adapter, "transaction">;
type Where = Parameters<Adapter["findOne"]>[0]["where"][number];
type Operations = Omit<TransactionAdapter, "id" | "options" | "createSchema">;

const SESSION_MODEL = "session";
const TOKEN_FIELD = "token";

/** Hashes the tokens of one call, and puts them back into the rows it returns. */
function tokenExchange() {
  const rawByHash = new Map<string, string>();

  const hash = (value: unknown): string => {
    if (typeof value !== "string") {
      throw new Error("A session token must be a string.");
    }
    const hashed = hashSessionToken(value);
    rawByHash.set(hashed, value);
    return hashed;
  };

  const clause = (where: Where): Where => {
    if (where.field !== TOKEN_FIELD) return where;
    const operator = where.operator ?? "eq";
    if (where.mode !== "insensitive") {
      if (operator === "eq" || operator === "ne") {
        return { ...where, value: hash(where.value) };
      }
      if (
        (operator === "in" || operator === "not_in") &&
        Array.isArray(where.value)
      ) {
        return { ...where, value: where.value.map(hash) };
      }
    }
    throw new Error(
      `A stored session token is a hash and cannot be compared with "${operator}".`,
    );
  };

  return {
    where: (where: Where[]): Where[] => where.map(clause),
    data: <T extends object>(data: T): T =>
      TOKEN_FIELD in data && data[TOKEN_FIELD] !== undefined
        ? { ...data, [TOKEN_FIELD]: hash(data[TOKEN_FIELD]) }
        : data,
    row: <T>(row: T): T => {
      if (typeof row !== "object" || row === null) return row;
      const stored = (row as Record<string, unknown>)[TOKEN_FIELD];
      const raw = typeof stored === "string" && rawByHash.get(stored);
      return raw ? { ...row, [TOKEN_FIELD]: raw } : row;
    },
  };
}

function hashingOperations(base: TransactionAdapter): Operations {
  const isSession = (query: { model: string }) => query.model === SESSION_MODEL;

  return {
    create: async (query) => {
      if (!isSession(query)) return base.create(query);
      const token = tokenExchange();
      return token.row(
        await base.create({ ...query, data: token.data(query.data) }),
      );
    },
    findOne: async (query) => {
      if (!isSession(query)) return base.findOne(query);
      const token = tokenExchange();
      return token.row(
        await base.findOne({ ...query, where: token.where(query.where) }),
      );
    },
    findMany: async <T>(query: Parameters<Adapter["findMany"]>[0]) => {
      if (!isSession(query)) return base.findMany<T>(query);
      const token = tokenExchange();
      const rows = await base.findMany<T>({
        ...query,
        where: query.where && token.where(query.where),
      });
      return rows.map(token.row);
    },
    count: (query) =>
      base.count(
        isSession(query) && query.where
          ? { ...query, where: tokenExchange().where(query.where) }
          : query,
      ),
    update: async (query) => {
      if (!isSession(query)) return base.update(query);
      const token = tokenExchange();
      return token.row(
        await base.update({
          ...query,
          where: token.where(query.where),
          update: token.data(query.update),
        }),
      );
    },
    updateMany: (query) => {
      if (!isSession(query)) return base.updateMany(query);
      const token = tokenExchange();
      return base.updateMany({
        ...query,
        where: token.where(query.where),
        update: token.data(query.update),
      });
    },
    delete: (query) =>
      base.delete(
        isSession(query)
          ? { ...query, where: tokenExchange().where(query.where) }
          : query,
      ),
    deleteMany: (query) =>
      base.deleteMany(
        isSession(query)
          ? { ...query, where: tokenExchange().where(query.where) }
          : query,
      ),
    consumeOne: async (query) => {
      if (!isSession(query)) return base.consumeOne(query);
      const token = tokenExchange();
      return token.row(
        await base.consumeOne({ ...query, where: token.where(query.where) }),
      );
    },
    incrementOne: async (query) => {
      if (!isSession(query)) return base.incrementOne(query);
      const token = tokenExchange();
      return token.row(
        await base.incrementOne({
          ...query,
          where: token.where(query.where),
          set: query.set && token.data(query.set),
        }),
      );
    },
  };
}

/**
 * Replaces the operations on the adapter object itself rather than on a copy:
 * Better Auth registers its schema check against that object, and a copy would
 * silently lose it.
 */
function install<A extends TransactionAdapter>(adapter: A): A {
  return Object.assign(adapter, hashingOperations({ ...adapter }));
}

export function withHashedSessionTokens(
  factory: AdapterFactory,
): AdapterFactory {
  return (options) => {
    const adapter = factory(options);
    const { transaction } = adapter;
    return Object.assign(install(adapter), {
      // Without real transactions Better Auth passes this same adapter on; with
      // them it passes a new one, which needs the same treatment.
      transaction: ((callback) =>
        transaction((trx) =>
          callback(trx === adapter ? trx : install(trx)),
        )) satisfies Adapter["transaction"],
    });
  };
}
