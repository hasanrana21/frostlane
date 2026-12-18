import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema.js";

const connectionString =
  process.env.DATABASE_URL ?? "postgres://frostlane:frostlane@localhost:5432/frostlane";

export const pool = new pg.Pool({ connectionString });
export const db = drizzle(pool, { schema });
export type Db = typeof db;
