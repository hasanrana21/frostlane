import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema.js";

const connectionString =
  process.env.DATABASE_URL ?? "postgres://frostlane:frostlane@localhost:5432/frostlane";

// Explicit pool size: at most DB_POOL_MAX concurrent DB connections; extra requests
// wait in the pool queue. Waiting longer than connectionTimeoutMillis -> error (503).
export const POOL_MAX = Number(process.env.DB_POOL_MAX ?? 10);

export const pool = new pg.Pool({
  connectionString,
  max: POOL_MAX,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
});
export const db = drizzle(pool, { schema });
export type Db = typeof db;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
