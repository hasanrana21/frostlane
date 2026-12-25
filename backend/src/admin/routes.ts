import type { FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";
import { db } from "../db/client.js";

type Check = { name: string; ok: boolean; violations: unknown[] };

export async function adminRoutes(app: FastifyInstance): Promise<void> {
  // All checks run in one REPEATABLE READ snapshot, so they see the same moment.
  app.get("/admin/invariants", async () => {
    const checks = await db.transaction(
      async (tx) => {
        const a = await tx.execute(sql`
          SELECT id AS zone_id, capacity_pallets, reserved_pallets
          FROM truck_zones
          WHERE reserved_pallets < 0 OR reserved_pallets > capacity_pallets
          ORDER BY id`);
        const b = await tx.execute(sql`
          SELECT z.id AS zone_id, z.reserved_pallets,
                 COALESCE(SUM(a.pallets) FILTER (WHERE a.status = 'ACTIVE'), 0)::int AS allocated
          FROM truck_zones z
          LEFT JOIN allocations a ON a.truck_zone_id = z.id
          GROUP BY z.id
          HAVING z.reserved_pallets <> COALESCE(SUM(a.pallets) FILTER (WHERE a.status = 'ACTIVE'), 0)
          ORDER BY z.id`);
        // (c) every pallet is on a truck, or left the network when its incident was dismissed.
        const accounted = sql`COALESCE(SUM(a.pallets) FILTER (WHERE a.status = 'ACTIVE' OR EXISTS (
            SELECT 1 FROM incidents i WHERE i.allocation_id = a.id AND i.status = 'DISMISSED')), 0)::int`;
        const c = await tx.execute(sql`
          SELECT s.id AS shipment_id, s.pallets, ${accounted} AS allocated
          FROM shipments s
          LEFT JOIN allocations a ON a.shipment_id = s.id
          WHERE s.status IN ('BOOKED', 'AT_RISK', 'RESCUED')
          GROUP BY s.id
          HAVING s.pallets <> ${accounted}
          ORDER BY s.id`);
        // (d) every active allocation on a DEGRADED truck has an incident.
        const d = await tx.execute(sql`
          SELECT a.id AS allocation_id, z.truck_id
          FROM allocations a
          JOIN truck_zones z ON z.id = a.truck_zone_id
          JOIN trucks t ON t.id = z.truck_id
          WHERE t.status = 'DEGRADED' AND a.status = 'ACTIVE'
            AND NOT EXISTS (SELECT 1 FROM incidents i WHERE i.allocation_id = a.id)
          ORDER BY a.id`);
        // (e) every RESOLVED incident has exactly one APPROVED plan.
        const e = await tx.execute(sql`
          SELECT i.id AS incident_id,
                 (SELECT count(*)::int FROM rescue_plans p WHERE p.incident_id = i.id AND p.status = 'APPROVED') AS approved
          FROM incidents i
          WHERE i.status = 'RESOLVED'
            AND (SELECT count(*) FROM rescue_plans p WHERE p.incident_id = i.id AND p.status = 'APPROVED') <> 1
          ORDER BY i.id`);
        // (f) no incident has more than one APPROVED plan.
        const f = await tx.execute(sql`
          SELECT incident_id, count(*)::int AS approved
          FROM rescue_plans WHERE status = 'APPROVED'
          GROUP BY incident_id HAVING count(*) > 1
          ORDER BY incident_id`);
        const mk = (name: string, rows: unknown[]): Check => ({ name, ok: rows.length === 0, violations: rows });
        return [
          mk("zone_reserved_within_capacity", a.rows),
          mk("zone_reserved_equals_allocations", b.rows),
          mk("no_partially_allocated_shipment", c.rows),
          mk("degraded_truck_allocations_have_incident", d.rows),
          mk("resolved_incident_has_one_approved_plan", e.rows),
          mk("at_most_one_approved_plan_per_incident", f.rows),
        ];
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
    return { ok: checks.every((c) => c.ok), checks };
  });

  app.get("/admin/zones", async () => {
    const res = await db.execute(sql`
      SELECT z.id AS "zoneId", z.code AS "zoneCode", z.kind,
             z.temp_min AS "tempMin", z.temp_max AS "tempMax",
             z.capacity_pallets AS "capacity", z.reserved_pallets AS "reserved",
             z.capacity_pallets - z.reserved_pallets AS "free",
             t.id AS "truckId", t.code AS "truckCode", t.status AS "truckStatus",
             t.current_hub_id AS "currentHubId",
             GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (t.eta_at - now())) / 60))::int AS "minutesToArrival",
             o.id AS "originHubId", o.code AS "originCode", o.name AS "originName",
             d.id AS "destinationHubId", d.code AS "destinationCode", d.name AS "destinationName"
      FROM truck_zones z
      JOIN trucks t ON t.id = z.truck_id
      JOIN hubs o ON o.id = t.origin_hub_id
      JOIN hubs d ON d.id = t.destination_hub_id
      ORDER BY z.id`);
    return { zones: res.rows };
  });

  // Read-only: what is loaded on each truck right now (active allocations with the
  // shipment's partner and reference). Used by the console's truck details.
  app.get("/admin/allocations", async () => {
    const res = await db.execute(sql`
      SELECT a.id AS "allocationId", a.pallets,
             z.id AS "zoneId", z.code AS "zoneCode", z.truck_id AS "truckId",
             s.id AS "shipmentId", s.partner_id AS "partnerId", s.shipment_ref AS "shipmentRef",
             s.status AS "shipmentStatus", s.pallets AS "shipmentPallets"
      FROM allocations a
      JOIN truck_zones z ON z.id = a.truck_zone_id
      JOIN shipments s ON s.id = a.shipment_id
      WHERE a.status = 'ACTIVE'
      ORDER BY z.truck_id, z.id, a.id`);
    return { allocations: res.rows };
  });
}
