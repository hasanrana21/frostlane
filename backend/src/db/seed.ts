import { pathToFileURL } from "node:url";
import { inArray, sql } from "drizzle-orm";
import { db, pool, type Tx } from "./client.js";
import { allocations, hubs, shipments, travelTimes, truckZones, trucks } from "./schema.js";

// Seed is idempotent: every insert is ON CONFLICT DO NOTHING on a natural key,
// and all times are relative to the DB clock (now() + interval).

export const SEED_LOCK_ID = 7_401_001; // arbitrary constant for pg_advisory_xact_lock

const HUBS = [
  { code: "DHK", name: "Dhaka" },
  { code: "CTG", name: "Chattogram" },
  { code: "SYL", name: "Sylhet" },
  { code: "KHL", name: "Khulna" },
  { code: "RAJ", name: "Rajshahi" },
  { code: "RGP", name: "Rangpur" },
  { code: "BAR", name: "Barishal" },
  { code: "MYM", name: "Mymensingh" },
  { code: "CUM", name: "Cumilla" },
  { code: "CXB", name: "Cox's Bazar" },
];

// Travel minutes (rough estimates), one entry per unordered pair; both directions are seeded.
// Every pair of hubs needs one: without it a truck can never rescue between the two.
// Nothing new may be closer than 165 min to SYL, or it would join scenario B.
const TRAVEL: Array<[string, string, number]> = [
  ["DHK", "CTG", 300],
  ["DHK", "SYL", 240],
  ["DHK", "KHL", 270],
  ["CTG", "SYL", 420],
  ["CTG", "KHL", 540],
  ["SYL", "KHL", 480],
  ["DHK", "RAJ", 300], ["DHK", "RGP", 360], ["DHK", "BAR", 210],
  ["DHK", "MYM", 150], ["DHK", "CUM", 120], ["DHK", "CXB", 540],
  ["CTG", "RAJ", 600], ["CTG", "RGP", 660], ["CTG", "BAR", 360],
  ["CTG", "MYM", 450], ["CTG", "CUM", 180], ["CTG", "CXB", 210],
  ["SYL", "RAJ", 540], ["SYL", "RGP", 600], ["SYL", "BAR", 450],
  ["SYL", "MYM", 300], ["SYL", "CUM", 240], ["SYL", "CXB", 600],
  ["KHL", "RAJ", 300], ["KHL", "RGP", 480], ["KHL", "BAR", 180],
  ["KHL", "MYM", 420], ["KHL", "CUM", 390], ["KHL", "CXB", 750],
  ["RAJ", "RGP", 240], ["RAJ", "BAR", 420], ["RAJ", "MYM", 330], ["RAJ", "CUM", 420], ["RAJ", "CXB", 810],
  ["RGP", "BAR", 540], ["RGP", "MYM", 330], ["RGP", "CUM", 480], ["RGP", "CXB", 870],
  ["BAR", "MYM", 360], ["BAR", "CUM", 270], ["BAR", "CXB", 570],
  ["MYM", "CUM", 270], ["MYM", "CXB", 660],
  ["CUM", "CXB", 390],
];

const FROZEN = { kind: "FROZEN" as const, tempMin: -25, tempMax: -18 };
const CHILLED = { kind: "CHILLED" as const, tempMin: 2, tempMax: 8 };

type ZoneSeed = (typeof FROZEN | typeof CHILLED) & { code: string; capacity: number };
type TruckSeed = {
  code: string;
  status: "ACTIVE" | "DISABLED" | "MAINTENANCE" | "DEGRADED" | "STANDBY";
  origin: string;
  destination: string;
  atOrigin: boolean; // false = already in transit (current_hub_id null)
  etaInterval: string;
  zones: ZoneSeed[];
};

const TRUCKS: TruckSeed[] = [
  {
    code: "T-101", status: "ACTIVE", origin: "DHK", destination: "CTG", atOrigin: true,
    etaInterval: "6 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 12 }, { ...CHILLED, code: "Z2", capacity: 12 }],
  },
  {
    code: "T-102", status: "ACTIVE", origin: "DHK", destination: "CTG", atOrigin: true,
    etaInterval: "7 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 16 }],
  },
  {
    code: "T-103", status: "ACTIVE", origin: "CTG", destination: "DHK", atOrigin: false,
    etaInterval: "3 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 10 }, { ...CHILLED, code: "Z2", capacity: 10 }],
  },
  {
    code: "T-104", status: "ACTIVE", origin: "DHK", destination: "SYL", atOrigin: true,
    etaInterval: "5 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 14 }],
  },
  {
    code: "T-105", status: "MAINTENANCE", origin: "KHL", destination: "DHK", atOrigin: true,
    etaInterval: "8 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 12 }],
  },
  // Everyday trucks on more routes. They must stay off the scenario routes DHK->KHL, SYL->DHK
  // and KHL->DHK, which rely on having exactly the trucks listed for them.
  {
    code: "T-201", status: "ACTIVE", origin: "DHK", destination: "RAJ", atOrigin: true,
    etaInterval: "6 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 10 }, { ...CHILLED, code: "Z2", capacity: 14 }],
  },
  {
    code: "T-202", status: "ACTIVE", origin: "DHK", destination: "RGP", atOrigin: true,
    etaInterval: "7 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 18 }],
  },
  {
    code: "T-203", status: "ACTIVE", origin: "DHK", destination: "BAR", atOrigin: true,
    etaInterval: "4 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 8 }, { ...CHILLED, code: "Z2", capacity: 8 }],
  },
  {
    code: "T-204", status: "ACTIVE", origin: "DHK", destination: "MYM", atOrigin: true,
    etaInterval: "3 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 12 }],
  },
  {
    code: "T-205", status: "ACTIVE", origin: "DHK", destination: "CUM", atOrigin: true,
    etaInterval: "3 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 12 }, { ...CHILLED, code: "Z2", capacity: 8 }],
  },
  {
    code: "T-206", status: "ACTIVE", origin: "DHK", destination: "CXB", atOrigin: true,
    etaInterval: "10 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 16 }],
  },
  // Fish and shrimp from the coast.
  {
    code: "T-207", status: "ACTIVE", origin: "CXB", destination: "DHK", atOrigin: true,
    etaInterval: "10 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 14 }, { ...CHILLED, code: "Z2", capacity: 10 }],
  },
  {
    code: "T-208", status: "ACTIVE", origin: "CTG", destination: "CXB", atOrigin: true,
    etaInterval: "5 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 12 }],
  },
  {
    code: "T-209", status: "ACTIVE", origin: "CTG", destination: "CUM", atOrigin: true,
    etaInterval: "4 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 10 }, { ...CHILLED, code: "Z2", capacity: 10 }],
  },
  {
    code: "T-210", status: "ACTIVE", origin: "RAJ", destination: "DHK", atOrigin: true,
    etaInterval: "6 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 16 }],
  },
  {
    code: "T-211", status: "ACTIVE", origin: "RGP", destination: "DHK", atOrigin: true,
    etaInterval: "7 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 12 }, { ...CHILLED, code: "Z2", capacity: 12 }],
  },
  {
    code: "T-212", status: "ACTIVE", origin: "BAR", destination: "DHK", atOrigin: true,
    etaInterval: "5 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 10 }],
  },
  {
    code: "T-213", status: "ACTIVE", origin: "RGP", destination: "RAJ", atOrigin: true,
    etaInterval: "5 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 8 }],
  },
  {
    code: "T-214", status: "ACTIVE", origin: "MYM", destination: "SYL", atOrigin: true,
    etaInterval: "6 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 8 }, { ...CHILLED, code: "Z2", capacity: 8 }],
  },
  // Flash-surge scenario: the only chilled truck on DHK->KHL, exactly 10 free pallets.
  {
    code: "T-SURGE", status: "ACTIVE", origin: "DHK", destination: "KHL", atOrigin: true,
    etaInterval: "5 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 10 }],
  },
  // ---- Scenario B (rescue), all around Sylhet (SYL) ----
  // Distressed truck: in transit out of SYL, carries one chilled shipment (seeded below).
  // Send it a COOLING_FAILURE alert to start the scenario. The ETA (7 h) is inside the cargo's
  // 8 h spoilage window, so only a delay of more than 1 h puts the cargo at risk.
  {
    code: "T-B-SICK", status: "ACTIVE", origin: "SYL", destination: "DHK", atOrigin: false,
    etaInterval: "7 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 8 }],
  },
  // Nearby rescuer: same hub and destination, compatible chilled zone, plenty of free pallets.
  {
    code: "T-B-RESCUE", status: "ACTIVE", origin: "SYL", destination: "DHK", atOrigin: true,
    etaInterval: "7 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 10 }],
  },
  // Frozen-only truck at the same hub: wrong temperature, the validator must reject it.
  {
    code: "T-B-FROZEN", status: "ACTIVE", origin: "SYL", destination: "DHK", atOrigin: true,
    etaInterval: "8 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 12 }],
  },
  // ---- Scenario C (approve race), all around Khulna (KHL) ----
  // Seeded already DEGRADED with an incident in PLAN_PROPOSED and TWO valid competing plans
  // (one per rescue truck), so two dispatchers can race to approve different plans.
  {
    code: "T-C-SICK", status: "DEGRADED", origin: "KHL", destination: "DHK", atOrigin: false,
    etaInterval: "3 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 8 }],
  },
  // Two compatible rescuers at KHL, each with 6 free chilled pallets.
  // Both go to DHK like the cargo. A small KHL->DHK booking takes space on RESCUE-1 (lowest zone id).
  {
    code: "T-C-RESCUE-1", status: "ACTIVE", origin: "KHL", destination: "DHK", atOrigin: true,
    etaInterval: "9 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 6 }],
  },
  {
    code: "T-C-RESCUE-2", status: "ACTIVE", origin: "KHL", destination: "DHK", atOrigin: true,
    etaInterval: "8 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 6 }],
  },
  // Frozen-only truck at KHL: a manual override onto it must fail with TEMP_MISMATCH.
  {
    code: "T-C-FROZEN", status: "ACTIVE", origin: "KHL", destination: "DHK", atOrigin: true,
    etaInterval: "8 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 12 }],
  },
  // ---- One empty standby truck per hub: the last resort when no normal truck can rescue ----
  // The destination is only a placeholder; approving a rescue replaces it.
  ...HUBS.map(({ code: hub }): TruckSeed => ({
    code: `T-STANDBY-${hub}`, status: "STANDBY", origin: hub, destination: hub === "DHK" ? "CTG" : "DHK", atOrigin: true,
    etaInterval: "8 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 10 }, { ...CHILLED, code: "Z2", capacity: 10 }],
  })),
];

// Pre-booked shipments (seeded straight into a zone, the zone's reserved_pallets is raised
// by the same amount so the invariants hold).
type ShipmentSeed = {
  partnerId: string; shipmentRef: string; truck: string; zone: string;
  pallets: number; reqTempMin: number; reqTempMax: number; spoilageWindowMinutes: number;
  origin: string; destination: string; status?: "BOOKED" | "AT_RISK";
};
const SHIPMENTS: ShipmentSeed[] = [
  {
    partnerId: "scenario-b", shipmentRef: "B-VACCINE-1", truck: "T-B-SICK", zone: "Z1",
    pallets: 4, reqTempMin: 2, reqTempMax: 8, // Rescue from SYL takes 15 + 240 min; the clock runs from the seed / reset, so leave time to
    // try the demo. Below 495, or trucks from Dhaka and Cumilla could rescue it too.
    spoilageWindowMinutes: 480,
    origin: "SYL", destination: "DHK",
  },
  {
    partnerId: "scenario-c", shipmentRef: "C-INSULIN-1", truck: "T-C-SICK", zone: "Z1",
    pallets: 4, reqTempMin: 2, reqTempMax: 8, spoilageWindowMinutes: 450, // rescue from KHL: 15 + 270 min, plus time to try the demo
    origin: "KHL", destination: "DHK", status: "AT_RISK",
  },
];

// Scenario C incident: alert + incident (PLAN_PROPOSED) + two PROPOSED plans.
const SCENARIO_C = {
  eventId: "seed-scenario-c-cooling",
  shipmentRef: "C-INSULIN-1",
  sickTruck: "T-C-SICK",
  rescueTrucks: ["T-C-RESCUE-1", "T-C-RESCUE-2"],
};

export async function runSeed(): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${SEED_LOCK_ID})`);
    await seedInto(tx, { restore: false });
  });
}

/**
 * Insert the seed data inside the caller's transaction.
 * restore=false: insert missing rows only (startup).
 * restore=true: also put existing trucks/zones back to their seed values
 *               (status, position, fresh relative ETA, capacity, reserved = 0). Used by demo reset.
 */
export async function seedInto(tx: Tx, { restore }: { restore: boolean }): Promise<void> {
  await tx.insert(hubs).values(HUBS).onConflictDoNothing({ target: hubs.code });
  const hubRows = await tx
    .select({ id: hubs.id, code: hubs.code })
    .from(hubs)
    .where(inArray(hubs.code, HUBS.map((h) => h.code)));
  const hubId = new Map(hubRows.map((h) => [h.code, h.id]));
  const hid = (code: string) => {
    const id = hubId.get(code);
    if (id === undefined) throw new Error(`seed: unknown hub ${code}`);
    return id;
  };

  await tx
    .insert(travelTimes)
    .values(
      TRAVEL.flatMap(([a, b, minutes]) => [
        { fromHubId: hid(a), toHubId: hid(b), minutes },
        { fromHubId: hid(b), toHubId: hid(a), minutes },
      ]),
    )
    .onConflictDoNothing();

  const truckInsert = tx
    .insert(trucks)
    .values(
      TRUCKS.map((t) => ({
        code: t.code,
        status: t.status,
        originHubId: hid(t.origin),
        destinationHubId: hid(t.destination),
        currentHubId: t.atOrigin ? hid(t.origin) : null,
        etaAt: sql`now() + ${t.etaInterval}::interval`,
      })),
    );
  await (restore
    ? truckInsert.onConflictDoUpdate({
      target: trucks.code,
      set: {
        status: sql`excluded.status`,
        originHubId: sql`excluded.origin_hub_id`,
        destinationHubId: sql`excluded.destination_hub_id`,
        currentHubId: sql`excluded.current_hub_id`,
        etaAt: sql`excluded.eta_at`,
        updatedAt: sql`now()`,
      },
    })
    : truckInsert.onConflictDoNothing({ target: trucks.code }));
  const truckRows = await tx
    .select({ id: trucks.id, code: trucks.code })
    .from(trucks)
    .where(inArray(trucks.code, TRUCKS.map((t) => t.code)));
  const truckId = new Map(truckRows.map((t) => [t.code, t.id]));

  const zoneInsert = tx
    .insert(truckZones)
    .values(
      TRUCKS.flatMap((t) =>
        t.zones.map((z) => ({
          truckId: truckId.get(t.code)!,
          code: z.code,
          kind: z.kind,
          tempMin: z.tempMin,
          tempMax: z.tempMax,
          capacityPallets: z.capacity,
          reservedPallets: 0,
        })),
      ),
    );
  await (restore
    ? zoneInsert.onConflictDoUpdate({
      target: [truckZones.truckId, truckZones.code],
      set: {
        kind: sql`excluded.kind`,
        tempMin: sql`excluded.temp_min`,
        tempMax: sql`excluded.temp_max`,
        capacityPallets: sql`excluded.capacity_pallets`,
        reservedPallets: sql`excluded.reserved_pallets`,
        updatedAt: sql`now()`,
      },
    })
    : zoneInsert.onConflictDoNothing({ target: [truckZones.truckId, truckZones.code] }));

  // Seeded shipments: only allocate when the shipment row is new, so re-running is a no-op.
  for (const sh of SHIPMENTS) {
    const [zone] = await tx
      .select({ id: truckZones.id })
      .from(truckZones)
      .where(sql`${truckZones.truckId} = ${truckId.get(sh.truck)!} AND ${truckZones.code} = ${sh.zone}`);
    const inserted = await tx
      .insert(shipments)
      .values({
        partnerId: sh.partnerId,
        shipmentRef: sh.shipmentRef,
        pallets: sh.pallets,
        reqTempMin: sh.reqTempMin,
        reqTempMax: sh.reqTempMax,
        spoilageWindowMinutes: sh.spoilageWindowMinutes,
        originHubId: hid(sh.origin),
        destinationHubId: hid(sh.destination),
        status: sh.status ?? "BOOKED",
      })
      .onConflictDoNothing({ target: [shipments.partnerId, shipments.shipmentRef] })
      .returning({ id: shipments.id });
    if (inserted.length === 0 || !zone) continue;
    const [alloc] = await tx
      .insert(allocations)
      .values({ shipmentId: inserted[0]!.id, truckZoneId: zone.id, pallets: sh.pallets })
      .returning({ id: allocations.id });
    await tx.execute(sql`
      UPDATE truck_zones SET reserved_pallets = reserved_pallets + ${sh.pallets}, updated_at = now()
      WHERE id = ${zone.id}`);
    if (sh.shipmentRef === SCENARIO_C.shipmentRef) {
      await seedScenarioCIncident(tx, alloc!.id, sh.pallets, sh.spoilageWindowMinutes, truckId);
    }
  }
}

/** Only runs right after the scenario-C shipment was (re)created, so it is idempotent too. */
async function seedScenarioCIncident(
  tx: Tx,
  allocationId: number,
  pallets: number,
  spoilageWindowMinutes: number,
  truckId: Map<string, number>,
): Promise<void> {
  const sickId = truckId.get(SCENARIO_C.sickTruck)!;
  const alert = await tx.execute<{ id: number }>(sql`
    INSERT INTO alerts (event_id, truck_id, type, payload)
    VALUES (${SCENARIO_C.eventId}, ${sickId}, 'COOLING_FAILURE', ${JSON.stringify({ seeded: true })}::jsonb)
    ON CONFLICT (event_id) DO NOTHING
    RETURNING id`);
  if (alert.rows.length === 0) return;
  // Deadline = booking time + spoilage window; alert and booking are seeded at the same now().
  const inc = await tx.execute<{ id: number }>(sql`
    INSERT INTO incidents (alert_id, allocation_id, status, version, deadline_at)
    SELECT ${alert.rows[0]!.id}, ${allocationId}, 'PLAN_PROPOSED', 2,
           al.received_at + make_interval(mins => ${spoilageWindowMinutes})
    FROM alerts al WHERE al.id = ${alert.rows[0]!.id}
    RETURNING id`);
  const incidentId = inc.rows[0]!.id;
  for (const code of SCENARIO_C.rescueTrucks) {
    const tId = truckId.get(code)!;
    const zone = (
      await tx.execute<{ id: number }>(sql`SELECT id FROM truck_zones WHERE truck_id = ${tId} AND code = 'Z1'`)
    ).rows[0]!;
    const moves = [{ toTruckId: tId, toZoneId: zone.id, pallets }];
    await tx.execute(sql`
      INSERT INTO rescue_plans (incident_id, source, status, moves, validation, created_by)
      VALUES (${incidentId}, 'PLANNER', 'PROPOSED', ${JSON.stringify(moves)}::jsonb,
              ${JSON.stringify({ ok: true, reasons: [], details: [], planner: "seed" })}::jsonb, 'planner:seed')`);
  }
}

// CLI: node dist/db/seed.js
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runSeed();
    console.log("seed: done");
  } finally {
    await pool.end();
  }
}
