import { sql } from "drizzle-orm";
import { db, type Tx } from "./client.js";
import { AppError } from "../http/errors.js";

export const LOCK_TIMEOUT = "5s";
const MAX_DEADLOCK_RETRIES = 3;

// Postgres error codes we react to.
export const PG = {
  DEADLOCK: "40P01",
  LOCK_NOT_AVAILABLE: "55P03", // raised when lock_timeout expires
  UNIQUE_VIOLATION: "23505",
  FOREIGN_KEY_VIOLATION: "23503",
  CHECK_VIOLATION: "23514",
} as const;

// Drizzle wraps driver errors in DrizzleQueryError; the pg error is in `cause`.
export function pgError(err: unknown): { code?: string; constraint?: string } {
  let e: unknown = err;
  for (let i = 0; i < 3 && e; i++) {
    const c = (e as { code?: unknown }).code;
    if (typeof c === "string" && /^[0-9A-Z]{5}$/.test(c)) {
      return { code: c, constraint: (e as { constraint?: string }).constraint };
    }
    e = (e as { cause?: unknown }).cause;
  }
  return {};
}

function isPoolTimeout(err: unknown): boolean {
  return err instanceof Error && /timeout exceeded when trying to connect/i.test(err.message);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type TxConfig = Parameters<typeof db.transaction>[1];

/**
 * Run `fn` in one transaction with lock_timeout set.
 * - Deadlock (40P01): the whole transaction is retried, up to 3 retries.
 * - Lock wait > lock_timeout, or no free pool connection: 503 + Retry-After.
 */
export async function runTx<T>(fn: (tx: Tx) => Promise<T>, config?: TxConfig): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`));
        return fn(tx);
      }, config);
    } catch (err) {
      const { code } = pgError(err);
      if (code === PG.DEADLOCK && attempt < MAX_DEADLOCK_RETRIES) {
        await sleep(20 * (attempt + 1) + Math.random() * 30);
        continue;
      }
      if (code === PG.LOCK_NOT_AVAILABLE || isPoolTimeout(err)) {
        throw new AppError(503, "BUSY", "Resource is busy, please retry", undefined, {
          "Retry-After": "2",
        });
      }
      throw err;
    }
  }
}
