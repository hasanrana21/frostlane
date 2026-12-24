import { sql } from "drizzle-orm";
import type { Tx } from "../db/client.js";
import { runTx } from "../db/tx.js";
import { AppError } from "../http/errors.js";
import { auditSuccess } from "../audit.js";

// A truck is "on the road" when current_hub_id is NULL. It leaves its origin hub when:
//   FULL    the booking that took its last free pallet commits (same transaction)
//   MANUAL  an operator sends it, POST /trucks/:id/depart
//   RESCUE  a rescue plan that uses it is approved (see approvals/service.ts)
// A truck on the road takes no bookings: the booking query wants current_hub = origin_hub.
export type DepartReason = "FULL" | "MANUAL" | "RESCUE";

type Departed = { id: number; code: string };

export const idList = (ids: number[]) => sql.join(ids.map((i) => sql`${i}`), sql`, `);

export async function auditDepart(tx: Tx, actor: string, reason: DepartReason, trucks: Departed[]): Promise<void> {
  for (const t of trucks) {
    await auditSuccess(tx, {
      actor,
      action: "truck.depart",
      entityType: "truck",
      entityId: String(t.id),
      details: { truckCode: t.code, reason },
    });
  }
}

/**
 * Send every truck in `truckIds` that has no free pallet left in any zone.
 * The caller must hold the trucks' row locks (FOR NO KEY UPDATE). That lock is what makes
 * "are ALL zones full?" safe: two bookings filling different zones of one truck run one
 * after the other, and the second one sees the first one's pallets.
 */
export async function departFullTrucks(tx: Tx, truckIds: number[]): Promise<Departed[]> {
  if (truckIds.length === 0) return [];
  const gone = await tx.execute<Departed>(sql`
    UPDATE trucks t SET current_hub_id = NULL, updated_at = now()
    WHERE t.id IN (${idList(truckIds)}) AND t.status = 'ACTIVE' AND t.current_hub_id = t.origin_hub_id
      AND NOT EXISTS (SELECT 1 FROM truck_zones z WHERE z.truck_id = t.id AND z.reserved_pallets < z.capacity_pallets)
    RETURNING t.id, t.code`);
  await auditDepart(tx, "system", "FULL", gone.rows);
  return gone.rows;
}

/** POST /trucks/:id/depart. Lock order: truck_zones -> trucks, like every transaction. */
export function departTruck(truckId: number, operator: string): Promise<{ truckId: number; truckCode: string }> {
  return runTx(async (tx) => {
    // Waits for bookings in progress on this truck, so they are on board or rejected.
    const zones = await tx.execute<{ reserved: number }>(sql`
      SELECT reserved_pallets AS reserved FROM truck_zones WHERE truck_id = ${truckId} ORDER BY id FOR UPDATE`);
    const truck = (
      await tx.execute<Departed>(sql`SELECT id, code FROM trucks WHERE id = ${truckId} FOR NO KEY UPDATE`)
    ).rows[0];
    if (!truck) throw new AppError(404, "TRUCK_NOT_FOUND", `Truck ${truckId} does not exist`);
    if (zones.rows.every((z) => z.reserved === 0)) {
      throw new AppError(409, "TRUCK_EMPTY", `Truck ${truck.code} has no cargo`);
    }
    const r = await tx.execute(sql`
      UPDATE trucks SET current_hub_id = NULL, updated_at = now()
      WHERE id = ${truckId} AND status = 'ACTIVE' AND current_hub_id = origin_hub_id`);
    if ((r.rowCount ?? 0) !== 1) {
      throw new AppError(409, "TRUCK_NOT_READY", `Truck ${truck.code} has already left or is not working`);
    }
    await auditDepart(tx, `operator:${operator}`, "MANUAL", [truck]);
    return { truckId, truckCode: truck.code };
  });
}
