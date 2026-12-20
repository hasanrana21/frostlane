import type { FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";
import { runTx } from "../db/tx.js";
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
 *   rescue_plans -> incidents -> alerts -> idempotency_keys -> allocations -> shipments,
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
}
