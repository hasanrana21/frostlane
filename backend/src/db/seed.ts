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
];

// Travel minutes, one entry per unordered pair; both directions are seeded.
const TRAVEL: Array<[string, string, number]> = [
  ["DHK", "CTG", 300],
  ["DHK", "SYL", 240],
  ["DHK", "KHL", 270],
  ["CTG", "SYL", 420],
  ["CTG", "KHL", 540],
  ["SYL", "KHL", 480],
];

const FROZEN = { kind: "FROZEN" as const, tempMin: -25, tempMax: -18 };
const CHILLED = { kind: "CHILLED" as const, tempMin: 2, tempMax: 8 };

type ZoneSeed = (typeof FROZEN | typeof CHILLED) & { code: string; capacity: number };
type TruckSeed = {
  code: string;
  status: "ACTIVE" | "DISABLED" | "MAINTENANCE" | "DEGRADED";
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
  // Flash-surge scenario: the only chilled truck on DHK->KHL, exactly 10 free pallets.
  {
    code: "T-SURGE", status: "ACTIVE", origin: "DHK", destination: "KHL", atOrigin: true,
    etaInterval: "5 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 10 }],
  },
  // ---- Scenario B (rescue), all around Sylhet (SYL) ----
  // Distressed truck: in transit out of SYL, carries one chilled shipment (seeded below).
  // Send it a COOLING_FAILURE alert to start the scenario.
  {
    code: "T-B-SICK", status: "ACTIVE", origin: "SYL", destination: "DHK", atOrigin: false,
    etaInterval: "4 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 8 }],
  },
  // Nearby rescuer: same hub, compatible chilled zone, plenty of free pallets.
  {
    code: "T-B-RESCUE", status: "ACTIVE", origin: "SYL", destination: "CTG", atOrigin: true,
    etaInterval: "7 hours",
    zones: [{ ...CHILLED, code: "Z1", capacity: 10 }],
  },
  // Frozen-only truck at the same hub: wrong temperature, the validator must reject it.
  {
    code: "T-B-FROZEN", status: "ACTIVE", origin: "SYL", destination: "KHL", atOrigin: true,
    etaInterval: "8 hours",
    zones: [{ ...FROZEN, code: "Z1", capacity: 12 }],
  },
];

// Pre-booked shipments (seeded straight into a zone, the zone's reserved_pallets is raised
// by the same amount so the invariants hold).
const SHIPMENTS = [
  {
    partnerId: "scenario-b", shipmentRef: "B-VACCINE-1", truck: "T-B-SICK", zone: "Z1",
    pallets: 4, reqTempMin: 2, reqTempMax: 8, spoilageWindowMinutes: 180,
    origin: "SYL", destination: "DHK",
  },
];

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
      })
      .onConflictDoNothing({ target: [shipments.partnerId, shipments.shipmentRef] })
      .returning({ id: shipments.id });
    if (inserted.length === 0 || !zone) continue;
    await tx.insert(allocations).values({ shipmentId: inserted[0]!.id, truckZoneId: zone.id, pallets: sh.pallets });
    await tx.execute(sql`
      UPDATE truck_zones SET reserved_pallets = reserved_pallets + ${sh.pallets}, updated_at = now()
      WHERE id = ${zone.id}`);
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
