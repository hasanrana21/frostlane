import type { FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";
import { runTx } from "../db/tx.js";
import { pool } from "../db/client.js";
import { SEED_LOCK_ID, seedInto } from "../db/seed.js";
import { auditSuccess } from "../audit.js";

/**
 * POST /demo/reset — only registered when DEMO_MODE=true.
 *
 * Restores the scenario: deletes all bookings / alerts / incidents / plans, sets every
 * zone back to reserved_pallets = 0, restores trucks to their seed state (status back
 * from DEGRADED, fresh relative ETA) and re-creates the seeded scenario-B shipment.
 *
 * Foreign keys: rows are deleted child-first
 *   rescue_plans -> incidents -> alerts -> idempotency_keys -> approval_idempotency_keys
 *   -> allocations -> shipments,
 * so no FK is ever violated. hubs / trucks / truck_zones are NOT deleted (ids stay stable),
 * only their values are restored. audit_log has no foreign keys (entity_id is plain text),
 * so it is never touched: old audit rows stay as history even if they mention deleted ids.
 */
export async function demoRoutes(app: FastifyInstance): Promise<void> {
  app.post("/demo/reset", async () => {
    await runTx(async (tx) => {
      // Serialize with other resets / the startup seed.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${SEED_LOCK_ID})`);
      // Global lock order: truck_zones -> trucks -> incidents -> rescue_plans.
      await tx.execute(sql`SELECT id FROM truck_zones ORDER BY id FOR UPDATE`);
      // NO KEY UPDATE: we only change non-key columns, and it does not clash with the
      // KEY SHARE lock a concurrent alert insert holds on its truck (no deadlock).
      await tx.execute(sql`SELECT id FROM trucks ORDER BY id FOR NO KEY UPDATE`);
      await tx.execute(sql`SELECT id FROM incidents ORDER BY id FOR UPDATE`);
      await tx.execute(sql`SELECT id FROM rescue_plans ORDER BY id FOR UPDATE`);

      const deleted: Record<string, number> = {};
      for (const table of [
        "rescue_plans",
        "incidents",
        "alerts",
        "idempotency_keys",
        "approval_idempotency_keys",
        "allocations",
        "shipments",
      ]) {
        const r = await tx.execute(sql.raw(`DELETE FROM ${table}`));
        deleted[table] = r.rowCount ?? 0;
      }

      await tx.execute(sql`UPDATE truck_zones SET reserved_pallets = 0, updated_at = now()`);
      await seedInto(tx, { restore: true });

      await auditSuccess(tx, {
        actor: "demo",
        action: "demo.reset",
        entityType: "system",
        entityId: null,
        details: { deleted },
      });
    });
    return { ok: true };
  });

  /**
   * POST /demo/audit-guard-check: proves audit_log is still append-only.
   * Tries an UPDATE and a DELETE on the newest audit row (each inside a SAVEPOINT) and
   * reports whether the DB refused them. The whole transaction is ALWAYS rolled back,
   * so even if the guard were broken nothing would change.
   */
  app.post("/demo/audit-guard-check", async () => {
    const client = await pool.connect();
    const attempt = async (stmt: string) => {
      await client.query("SAVEPOINT guard");
      try {
        const r = await client.query(stmt);
        await client.query("ROLLBACK TO SAVEPOINT guard");
        return { blocked: false, rowCount: r.rowCount, error: null as string | null };
      } catch (err) {
        await client.query("ROLLBACK TO SAVEPOINT guard");
        const e = err as { code?: string; message?: string };
        return { blocked: true, rowCount: 0, error: `${e.code}: ${e.message}` };
      }
    };
    try {
      await client.query("BEGIN");
      const rows = Number((await client.query("SELECT count(*) AS n FROM audit_log")).rows[0].n);
      const target = "(SELECT max(id) FROM audit_log)";
      const update = await attempt(`UPDATE audit_log SET actor = 'tampered' WHERE id = ${target}`);
      const del = await attempt(`DELETE FROM audit_log WHERE id = ${target}`);
      return { auditRows: rows, update, delete: del, ok: rows > 0 && update.blocked && del.blocked };
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });
}
