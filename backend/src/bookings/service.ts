import { sql } from "drizzle-orm";
import type { Tx } from "../db/client.js";
import { allocations, shipments } from "../db/schema.js";
import { runTx, pgError, PG } from "../db/tx.js";
import { AppError } from "../http/errors.js";
import { auditSuccess } from "../audit.js";
import { departFullTrucks } from "../trucks/service.js";
import { planAllocation } from "./allocate.js";
import type { BookingRequest } from "./schema.js";

export type BookingResponse = {
  shipmentId: number;
  partnerId: string;
  shipmentRef: string;
  pallets: number;
  status: string;
  allocations: Array<{
    truckId: number;
    truckCode: string;
    zoneId: number;
    zoneCode: string;
    pallets: number;
  }>;
  departedTrucks: string[]; // trucks this booking filled up: they left right away
};

export type BookingResult =
  | { kind: "created"; status: 201; body: BookingResponse }
  | { kind: "replayed"; status: 200; body: unknown };

type CandidateZone = {
  id: number;
  truck_id: number;
  truck_code: string;
  zone_code: string;
  free: number;
};

/**
 * Book `req` atomically. Everything below runs in ONE transaction:
 * idempotency key, zone locks, truck check, reservation, shipment, allocations,
 * audit row and the stored response. Any throw rolls all of it back.
 */
export function createBooking(req: BookingRequest, key: string, hash: string): Promise<BookingResult> {
  return runTx(async (tx) => {
    // 1. Claim the idempotency key. If another transaction holds the same key
    //    uncommitted, this INSERT waits for it (unique index) and then either
    //    conflicts (it committed) or succeeds (it rolled back).
    const claimed = await tx.execute<{ id: number }>(sql`
      INSERT INTO idempotency_keys (key, partner_id, request_hash, response_status, response_body)
      VALUES (${key}, ${req.partnerId}, ${hash}, 0, '{}'::jsonb)
      ON CONFLICT (key) DO NOTHING
      RETURNING id`);

    if (claimed.rows.length === 0) {
      const existing = await tx.execute<{
        request_hash: string;
        response_status: number;
        response_body: unknown;
      }>(sql`SELECT request_hash, response_status, response_body
             FROM idempotency_keys WHERE key = ${key}`);
      const row = existing.rows[0];
      if (!row) {
        // Extremely unlikely (row vanished, e.g. demo reset in between): let the client retry.
        throw new AppError(503, "BUSY", "Please retry", undefined, { "Retry-After": "1" });
      }
      if (row.request_hash !== hash) {
        throw new AppError(
          422,
          "IDEMPOTENCY_KEY_REUSED",
          "This Idempotency-Key was already used with a different request body",
        );
      }
      return { kind: "replayed", status: 200, body: row.response_body };
    }
    const keyId = claimed.rows[0]!.id;

    // 2. Lock candidate zones (zones only, ascending id = global lock order).
    const candidates = await lockCandidateZones(tx, req);

    // 3. AFTER the zone locks, re-check truck status in a separate query (fresh snapshot).
    const truckIds = [...new Set(candidates.map((z) => z.truck_id))];
    const okTrucks = new Set<number>();
    if (truckIds.length > 0) {
      const trucks = await tx.execute<{ id: number; status: string; at_origin: boolean; in_time: boolean }>(sql`
        SELECT id, status, (current_hub_id IS NOT DISTINCT FROM origin_hub_id) AS at_origin,
               ${arrivesInTime(req)} AS in_time
        FROM trucks
        WHERE id IN (${sql.join(truckIds.map((i) => sql`${i}`), sql`, `)})
        ORDER BY id
        FOR NO KEY UPDATE`); // not FOR SHARE: step 5 may change the truck (it leaves when full)
      for (const t of trucks.rows) if (t.status === "ACTIVE" && t.at_origin && t.in_time) okTrucks.add(t.id);
    }
    const usable = candidates.filter((z) => okTrucks.has(z.truck_id));

    // 4. Decide the split. Not enough space -> reject everything (key is rolled back too).
    const plan = planAllocation(
      usable.map((z) => ({ id: z.id, free: Number(z.free) })),
      req.pallets,
    );
    if (!plan) {
      const available = usable.reduce((s, z) => s + Number(z.free), 0);
      throw await explainNoPlan(tx, req, available);
    }

    // 5. Reserve. The DB CHECK (reserved <= capacity) is the last safety net.
    for (const a of plan) {
      await tx.execute(sql`
        UPDATE truck_zones
        SET reserved_pallets = reserved_pallets + ${a.pallets}, updated_at = now()
        WHERE id = ${a.zoneId}`);
    }

    const zoneTruck = new Map(usable.map((z) => [z.id, z.truck_id]));
    const departed = await departFullTrucks(tx, [...new Set(plan.map((a) => zoneTruck.get(a.zoneId)!))]);

    // 6. Shipment (UNIQUE partner_id + shipment_ref) and its allocations.
    let shipmentId: number;
    try {
      const [s] = await tx
        .insert(shipments)
        .values({
          partnerId: req.partnerId,
          shipmentRef: req.shipmentRef,
          pallets: req.pallets,
          reqTempMin: req.reqTempMin,
          reqTempMax: req.reqTempMax,
          spoilageWindowMinutes: req.spoilageWindowMinutes,
          originHubId: req.originHubId,
          destinationHubId: req.destinationHubId,
        })
        .returning({ id: shipments.id });
      shipmentId = s!.id;
    } catch (err) {
      if (pgError(err).code === PG.UNIQUE_VIOLATION) {
        throw duplicateRef();
      }
      throw err;
    }

    await tx.insert(allocations).values(
      plan.map((a) => ({ shipmentId, truckZoneId: a.zoneId, pallets: a.pallets })),
    );

    const byId = new Map(usable.map((z) => [z.id, z]));
    const body: BookingResponse = {
      shipmentId,
      partnerId: req.partnerId,
      shipmentRef: req.shipmentRef,
      pallets: req.pallets,
      status: "BOOKED",
      allocations: plan.map((a) => {
        const z = byId.get(a.zoneId)!;
        return {
          truckId: z.truck_id,
          truckCode: z.truck_code,
          zoneId: z.id,
          zoneCode: z.zone_code,
          pallets: a.pallets,
        };
      }),
      departedTrucks: departed.map((t) => t.code),
    };

    // 7. Audit (same transaction) and the stored response for replays.
    await auditSuccess(tx, {
      actor: `partner:${req.partnerId}`,
      action: "booking.create",
      entityType: "shipment",
      entityId: String(shipmentId),
      details: { idempotencyKey: key, request: req, allocations: body.allocations },
    });
    await tx.execute(sql`
      UPDATE idempotency_keys
      SET response_status = 201, response_body = ${JSON.stringify(body)}::jsonb, shipment_id = ${shipmentId}
      WHERE id = ${keyId}`);

    return { kind: "created", status: 201, body };
  });
}

/**
 * The cargo must arrive before it spoils: truck ETA <= now + spoilage window.
 * Expects the trucks columns to be in scope (eta_at is unique to that table).
 */
const arrivesInTime = (req: BookingRequest) =>
  sql`(eta_at <= now() + make_interval(mins => ${req.spoilageWindowMinutes}))`;

/**
 * Nothing could be allocated: find the most useful reason. Only runs on the failure path
 * and after the zone locks, so a competing booking of the same shipment is already visible.
 * "No space, retry later" would be wrong advice for the first three.
 */
async function explainNoPlan(tx: Tx, req: BookingRequest, available: number): Promise<AppError> {
  const dup = await tx.execute(sql`
    SELECT 1 FROM shipments WHERE partner_id = ${req.partnerId} AND shipment_ref = ${req.shipmentRef}`);
  if (dup.rows.length > 0) return duplicateRef();

  const found = await tx.execute<{ id: number }>(sql`
    SELECT id FROM hubs WHERE id IN (${req.originHubId}, ${req.destinationHubId})`);
  const known = new Set(found.rows.map((h) => h.id));
  const unknown = [req.originHubId, req.destinationHubId].filter((h) => !known.has(h));
  if (unknown.length > 0) {
    return new AppError(404, "HUB_NOT_FOUND", `Hub ${unknown.join(", ")} does not exist`);
  }

  // Free space on trucks that fit in every way except the arrival time.
  const late = await tx.execute<{ free: number }>(sql`
    SELECT COALESCE(SUM(z.capacity_pallets - z.reserved_pallets), 0)::int AS free
    FROM truck_zones z JOIN trucks t ON t.id = z.truck_id
    WHERE ${fits(req)} AND NOT ${arrivesInTime(req)}`);
  const tooLate = late.rows[0]!.free;
  if (available + tooLate >= req.pallets) {
    return new AppError(409, "ARRIVES_TOO_LATE", "Trucks with free space would arrive after the cargo spoils", {
      requested: req.pallets,
      available,
      availableButTooLate: tooLate,
    });
  }
  return new AppError(409, "INSUFFICIENT_CAPACITY", "Not enough compatible free pallets", {
    requested: req.pallets,
    available,
  });
}

const duplicateRef = () =>
  new AppError(409, "DUPLICATE_SHIPMENT_REF", "This partner already has a shipment with this shipmentRef");

/** Route, truck and temperature rules shared by the lock query and explainNoPlan. */
const fits = (req: BookingRequest) => sql`
  t.origin_hub_id = ${req.originHubId}
  AND t.destination_hub_id = ${req.destinationHubId}
  AND t.current_hub_id = t.origin_hub_id
  AND t.status = 'ACTIVE'
  AND z.temp_min >= ${req.reqTempMin}
  AND z.temp_max <= ${req.reqTempMax}`;

async function lockCandidateZones(tx: Tx, req: BookingRequest): Promise<CandidateZone[]> {
  const res = await tx.execute<CandidateZone>(sql`
    SELECT z.id, z.truck_id, t.code AS truck_code, z.code AS zone_code,
           z.capacity_pallets - z.reserved_pallets AS free
    FROM truck_zones z
    JOIN trucks t ON t.id = z.truck_id
    WHERE ${fits(req)}
      AND ${arrivesInTime(req)}
      AND z.capacity_pallets - z.reserved_pallets > 0
    ORDER BY z.id ASC
    FOR UPDATE OF z`);
  return res.rows;
}
