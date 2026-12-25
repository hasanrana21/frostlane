import { sql } from "drizzle-orm";
import type { Db, Tx } from "../db/client.js";
import type { RescueContext } from "./types.js";

export type IncidentHead = { id: number; status: string; version: number };

/**
 * Build the planner / validator input for one incident from the DB (plain reads, no locks).
 * Hub of a truck = current_hub_id, or origin_hub_id while in transit (assumption: we only
 * know the last hub a truck left from).
 */
export async function loadRescueContext(
  exec: Db | Tx,
  incidentId: number,
): Promise<{ head: IncidentHead; ctx: RescueContext } | null> {
  const inc = (
    await exec.execute<{
      id: number;
      status: string;
      version: number;
      minutes_remaining: number;
      allocation_id: number;
      zone_id: number;
      pallets: number;
      truck_id: number;
      hub_id: number;
      destination_hub_id: number;
      req_temp_min: number;
      req_temp_max: number;
    }>(sql`
      SELECT i.id, i.status, i.version,
             GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (i.deadline_at - now())) / 60))::int AS minutes_remaining,
             a.id AS allocation_id, a.truck_zone_id AS zone_id, a.pallets,
             z.truck_id, COALESCE(t.current_hub_id, t.origin_hub_id) AS hub_id,
             s.destination_hub_id, s.req_temp_min, s.req_temp_max
      FROM incidents i
      JOIN allocations a ON a.id = i.allocation_id
      JOIN truck_zones z ON z.id = a.truck_zone_id
      JOIN trucks t ON t.id = z.truck_id
      JOIN shipments s ON s.id = a.shipment_id
      WHERE i.id = ${incidentId}`)
  ).rows[0];
  if (!inc) return null;

  const zoneRows = (
    await exec.execute<{
      truck_id: number;
      truck_code: string;
      status: string;
      hub_id: number;
      destination_hub_id: number;
      zone_id: number;
      code: string;
      kind: string;
      temp_min: number;
      temp_max: number;
      free: number;
      own_cargo_minutes: number | null;
    }>(sql`
      SELECT t.id AS truck_id, t.code AS truck_code, t.status,
             COALESCE(t.current_hub_id, t.origin_hub_id) AS hub_id, t.destination_hub_id,
             z.id AS zone_id, z.code, z.kind, z.temp_min, z.temp_max,
             z.capacity_pallets - z.reserved_pallets AS free, own.minutes AS own_cargo_minutes
      FROM trucks t
      JOIN truck_zones z ON z.truck_id = t.id
      LEFT JOIN (
        SELECT oz.truck_id,
               FLOOR(EXTRACT(EPOCH FROM (MIN(s.created_at + make_interval(mins => s.spoilage_window_minutes)) - now())) / 60)::int AS minutes
        FROM allocations a
        JOIN truck_zones oz ON oz.id = a.truck_zone_id
        JOIN shipments s ON s.id = a.shipment_id
        WHERE a.status = 'ACTIVE'
        GROUP BY oz.truck_id
      ) own ON own.truck_id = t.id
      ORDER BY t.id, z.id`)
  ).rows;

  const fleet = new Map<number, RescueContext["fleet"][number]>();
  for (const r of zoneRows) {
    let t = fleet.get(r.truck_id);
    if (!t) {
      t = {
        truckId: r.truck_id, truckCode: r.truck_code, status: r.status, hubId: r.hub_id,
        destinationHubId: r.destination_hub_id, ownCargoMinutesLeft: r.own_cargo_minutes, zones: [],
      };
      fleet.set(r.truck_id, t);
    }
    t.zones.push({
      zoneId: r.zone_id,
      code: r.code,
      kind: r.kind,
      tempMin: r.temp_min,
      tempMax: r.temp_max,
      free: Number(r.free),
    });
  }

  const travel = (
    await exec.execute<{ from_hub_id: number; to_hub_id: number; minutes: number }>(sql`
      SELECT from_hub_id, to_hub_id, minutes FROM travel_times`)
  ).rows.map((r) => ({ fromHubId: r.from_hub_id, toHubId: r.to_hub_id, minutes: r.minutes }));

  return {
    head: { id: inc.id, status: inc.status, version: inc.version },
    ctx: {
      incidentId: inc.id,
      minutesRemaining: inc.minutes_remaining,
      distressed: {
        truckId: inc.truck_id,
        hubId: inc.hub_id,
        destinationHubId: inc.destination_hub_id,
        allocationId: inc.allocation_id,
        zoneId: inc.zone_id,
        pallets: inc.pallets,
        reqTempMin: inc.req_temp_min,
        reqTempMax: inc.req_temp_max,
      },
      fleet: [...fleet.values()],
      travel,
    },
  };
}
