import pg from "pg";
import { env } from "../config/env";
import { logger } from "../lib/logger";

/**
 * Database access has exactly two entry points:
 *
 *  - withUser(userId, fn)  for everything user-owned. Runs in a transaction with
 *                          app.user_id set, so Postgres RLS limits every statement to that user.
 *  - withSystem(fn)        for auth tables (users, sessions) that are looked up before we know
 *                          who the user is. RLS-protected tables return ZERO rows here.
 *
 * Repositories accept a `UserTx` or `SystemTx`, never the pool, so a user-data query that
 * forgot its user context does not compile — and if it somehow ran, RLS returns nothing.
 */

// Return BIGINT/NUMERIC as JS numbers where safe; our sizes and counts fit in 2^53.
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => Number(v));

export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

pool.on("error", (err) => logger.error({ err }, "idle postgres client error"));

type QueryFn = <R extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  values?: unknown[],
) => Promise<pg.QueryResult<R>>;

export interface UserTx {
  readonly kind: "user";
  readonly userId: string;
  readonly query: QueryFn;
}

export interface SystemTx {
  readonly kind: "system";
  readonly query: QueryFn;
}

async function inTransaction<T>(setup: (c: pg.PoolClient) => Promise<void>, run: (c: pg.PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await setup(client);
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function withUser<T>(userId: string, fn: (tx: UserTx) => Promise<T>): Promise<T> {
  if (!UUID_RE.test(userId)) throw new Error("withUser: invalid user id");
  return inTransaction(
    // set_config(..., true) == SET LOCAL: scoped to this transaction, gone at COMMIT/ROLLBACK,
    // so a pooled connection can never carry one user's context into another user's request.
    (c) => c.query("SELECT set_config('app.user_id', $1, true)", [userId]).then(() => undefined),
    (c) => fn({ kind: "user", userId, query: c.query.bind(c) as QueryFn }),
  );
}

export function withSystem<T>(fn: (tx: SystemTx) => Promise<T>): Promise<T> {
  return inTransaction(
    async () => undefined,
    (c) => fn({ kind: "system", query: c.query.bind(c) as QueryFn }),
  );
}

/** pgvector literal for a parameterized query: `$1::vector`. */
export function toVectorLiteral(v: readonly number[]): string {
  return `[${v.join(",")}]`;
}

export async function pingDatabase(): Promise<boolean> {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}
