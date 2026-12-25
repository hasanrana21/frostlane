import { sql } from "drizzle-orm";
import { runTx, pgError, PG } from "../db/tx.js";
import { AppError } from "../http/errors.js";
import { auditSuccess } from "../audit.js";
import type { AlertRequest } from "./schema.js";

export type AlertResponse = {
  alertId: number;
  eventId: string;
  truckId: number;
  type: AlertRequest["type"];
  truckStatus: string;
  etaAt: string;
  affectedAllocationIds: number[];
  createdIncidentIds: number[];
};

export type AlertResult =
  | { kind: "created"; status: 201; body: AlertResponse }
  | { kind: "replayed"; status: 200; body: unknown };

/**
 * Ingest one IoT alert in ONE transaction.
 *
 * Lock order (same as every other transaction): truck_zones (ascending id) -> trucks.
 * The zone locks come FIRST: a booking also locks zones first and only then reads the
 * truck status. So a booking and an alert on the same truck queue up on the zone rows:
 *   - booking first: its allocation is committed before we read allocations -> incident.
 *   - alert first: the truck is DEGRADED when the booking reads its status -> rejected.
 * Either way no allocation on a DEGRADED truck is left without an incident.
 */
export function ingestAlert(req: AlertRequest): Promise<AlertResult> {
  return runTx(async (tx) => {
    // 1. Claim the eventId (UNIQUE). A concurrent duplicate waits here until the first
    //    transaction finishes, then sees the conflict and replays the stored result.
    let alertId: number;
    try {
      const ins = await tx.execute<{ id: number }>(sql`
        INSERT INTO alerts (event_id, truck_id, type, payload)
        VALUES (${req.eventId}, ${req.truckId}, ${req.type}, ${JSON.stringify(req)}::jsonb)
        ON CONFLICT (event_id) DO NOTHING
        RETURNING id`);
      if (ins.rows.length === 0) {
        const prev = await tx.execute<{ result: unknown; same_body: boolean }>(sql`
          SELECT result, payload = ${JSON.stringify(req)}::jsonb AS same_body
          FROM alerts WHERE event_id = ${req.eventId}`);
        const row = prev.rows[0];
        // Same id but another truck / type / delay is not a retry: replaying the old answer
        // would silently hide a real alert.
        if (row && !row.same_body) {
          throw new AppError(422, "EVENT_ID_REUSED", "This eventId was already used for a different alert");
        }
        if (!row || row.result === null) {
          throw new AppError(503, "BUSY", "Please retry", undefined, { "Retry-After": "1" });
        }
        return { kind: "replayed", status: 200, body: row.result };
      }
      alertId = ins.rows[0]!.id;
    } catch (err) {
      if (pgError(err).code === PG.FOREIGN_KEY_VIOLATION) {
        throw new AppError(404, "TRUCK_NOT_FOUND", `Truck ${req.truckId} does not exist`);
      }
      throw err;
    }

    // 2. Lock ALL zones of the truck, ascending id. Blocks bookings on this truck.
    await tx.execute(sql`
      SELECT id FROM truck_zones WHERE truck_id = ${req.truckId} ORDER BY id FOR UPDATE`);

    // 3. Lock the truck. FOR NO KEY UPDATE (not FOR UPDATE): we only change non-key
    //    columns, and this lock does not conflict with the KEY SHARE lock that the
    //    alerts foreign key took in step 1 of a parallel alert (that would deadlock).
    await tx.execute(sql`SELECT id FROM trucks WHERE id = ${req.truckId} FOR NO KEY UPDATE`);

    // 4. Change the truck. Status only via conditional UPDATE (ACTIVE or STANDBY ->
    //    DEGRADED: a broken standby truck must not be used for a rescue either).
    if (req.type === "COOLING_FAILURE") {
      await tx.execute(sql`
        UPDATE trucks SET status = 'DEGRADED', updated_at = now()
        WHERE id = ${req.truckId} AND status IN ('ACTIVE', 'STANDBY')`);
    } else {
      await tx.execute(sql`
        UPDATE trucks SET eta_at = eta_at + make_interval(mins => ${req.delayMinutes}), updated_at = now()
        WHERE id = ${req.truckId}`);
    }

    // 5. Read allocations AFTER the locks (new statement = fresh snapshot in READ COMMITTED).
    //    COOLING_FAILURE: every active allocation is at risk.
    //    DELAY: only those whose shipment would spoil before the new ETA.
    //    The spoilage clock starts at the booking and never restarts.
    const truck = (
      await tx.execute<{ status: string; eta_at: string }>(sql`
        SELECT status, eta_at FROM trucks WHERE id = ${req.truckId}`)
    ).rows[0]!;

    const affected = await tx.execute<{ allocation_id: number; shipment_id: number }>(sql`
      SELECT a.id AS allocation_id, a.shipment_id
      FROM allocations a
      JOIN truck_zones z ON z.id = a.truck_zone_id
      JOIN shipments s ON s.id = a.shipment_id
      JOIN trucks t ON t.id = z.truck_id
      WHERE z.truck_id = ${req.truckId}
        AND a.status = 'ACTIVE'
        AND (${req.type} = 'COOLING_FAILURE'
             OR t.eta_at > s.created_at + make_interval(mins => s.spoilage_window_minutes))
      ORDER BY a.id`);
    const allocationIds = affected.rows.map((r) => r.allocation_id);

    // 6. One incident per allocation. The partial unique index
    //    incidents_one_active_per_allocation turns a second one into a no-op, so a flood of
    //    alerts with different eventIds still leaves one not-closed incident per allocation.
    //    Spoilage deadline = booking time + shipment window, all on the DB clock.
    let createdIncidentIds: number[] = [];
    if (allocationIds.length > 0) {
      const created = await tx.execute<{ id: number }>(sql`
        INSERT INTO incidents (alert_id, allocation_id, deadline_at)
        SELECT ${alertId}, a.id, s.created_at + make_interval(mins => s.spoilage_window_minutes)
        FROM allocations a
        JOIN shipments s ON s.id = a.shipment_id
        WHERE a.id IN (${sql.join(allocationIds.map((i) => sql`${i}`), sql`, `)})
        ORDER BY a.id
        ON CONFLICT (allocation_id) WHERE status NOT IN ('RESOLVED', 'DISMISSED') DO NOTHING
        RETURNING id`);
      createdIncidentIds = created.rows.map((r) => r.id).sort((a, b) => a - b);

      // Shipment state machine: BOOKED -> AT_RISK (conditional, idempotent).
      const shipmentIds = [...new Set(affected.rows.map((r) => r.shipment_id))];
      await tx.execute(sql`
        UPDATE shipments SET status = 'AT_RISK', updated_at = now()
        WHERE id IN (${sql.join(shipmentIds.map((i) => sql`${i}`), sql`, `)}) AND status = 'BOOKED'`);
    }

    const body: AlertResponse = {
      alertId,
      eventId: req.eventId,
      truckId: req.truckId,
      type: req.type,
      truckStatus: truck.status,
      etaAt: new Date(truck.eta_at).toISOString(),
      affectedAllocationIds: allocationIds,
      createdIncidentIds,
    };

    // 7. Audit row + stored result for replays, same transaction.
    await auditSuccess(tx, {
      actor: "iot",
      action: "alert.ingest",
      entityType: "alert",
      entityId: String(alertId),
      details: { request: req, ...body },
    });
    await tx.execute(sql`
      UPDATE alerts SET result = ${JSON.stringify(body)}::jsonb WHERE id = ${alertId}`);

    return { kind: "created", status: 201, body };
  });
}
