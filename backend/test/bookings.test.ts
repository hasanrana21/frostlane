import { beforeEach, describe, expect, it } from "vitest";
import { CHILLED, api, hubIds, invariants, reset, zones } from "./helpers.js";

let hub: Record<string, number>;

beforeEach(async () => {
  await reset();
  hub ??= await hubIds();
});

const routeReserved = async (from: string, to: string) =>
  (await zones())
    .filter((z) => z.originCode === from && z.destinationCode === to && z.kind === "CHILLED")
    .reduce((s, z) => s + z.reserved, 0);

function booking(overrides: Record<string, unknown> = {}) {
  return {
    partnerId: "acme",
    shipmentRef: `ref-${Math.random().toString(36).slice(2)}`,
    pallets: 1,
    ...CHILLED,
    spoilageWindowMinutes: 600,
    originHubId: hub.DHK,
    destinationHubId: hub.CTG,
    ...overrides,
  };
}

describe("POST /bookings", () => {
  it("flash surge: 50 parallel 1-pallet bookings on a 10-free zone -> exactly 10 succeed", async () => {
    const surge = (await zones()).find((z) => z.truckCode === "T-SURGE")!;
    expect(surge.free).toBe(10);

    const results = await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        api(
          "POST",
          "/bookings",
          booking({ partnerId: "surge", shipmentRef: `surge-${i}`, destinationHubId: hub.KHL }),
        ),
      ),
    );
    const created = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 409);
    console.log(
      `flash surge: 201=${created.length} 409=${rejected.length} other=${50 - created.length - rejected.length}`,
    );

    expect(created).toHaveLength(10);
    expect(rejected).toHaveLength(40);
    for (const r of rejected) expect(r.body.error).toBe("INSUFFICIENT_CAPACITY");
    for (const r of created) expect(r.body.allocations[0].zoneId).toBe(surge.zoneId);

    const after = (await zones()).find((z) => z.zoneId === surge.zoneId)!;
    expect(after.reserved).toBe(10);
    const inv = await invariants();
    expect(inv.ok, JSON.stringify(inv)).toBe(true);
  });

  it("split booking: more than any single zone but within total -> 2 zones, atomically", async () => {
    // DHK->CTG chilled: T-102 Z1 = 16 free, T-101 Z2 = 12 free (total 28).
    const r = await api("POST", "/bookings", booking({ pallets: 20 }));
    console.log("split booking allocations:", JSON.stringify(r.body.allocations));

    expect(r.status).toBe(201);
    expect(r.body.allocations).toHaveLength(2);
    const parts = r.body.allocations.map((a: any) => a.pallets).sort((a: number, b: number) => b - a);
    expect(parts).toEqual([16, 4]);
    expect(new Set(r.body.allocations.map((a: any) => a.zoneId)).size).toBe(2);
    expect(await routeReserved("DHK", "CTG")).toBe(20);
    expect((await invariants()).ok).toBe(true);
  });

  it("atomic rollback: larger than total free -> 409 and nothing is reserved", async () => {
    const body = booking({ pallets: 29 });
    const r = await api("POST", "/bookings", body);

    expect(r.status).toBe(409);
    expect(r.body.error).toBe("INSUFFICIENT_CAPACITY");
    expect(r.body.details).toEqual({ requested: 29, available: 28 });
    expect(await routeReserved("DHK", "CTG")).toBe(0);
    const inv = await invariants();
    expect(inv.ok, JSON.stringify(inv)).toBe(true);

    // The key was not stored: the same request is evaluated again (not replayed).
    const again = await api("POST", "/bookings", body);
    expect(again.status).toBe(409);
    expect(again.headers.get("idempotent-replayed")).toBeNull();
  });

  it("retry storm: 10 parallel requests with one Idempotency-Key -> exactly one booking", async () => {
    const body = booking({ pallets: 2, shipmentRef: "storm-1" });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => api("POST", "/bookings", body, { "Idempotency-Key": "storm-key-1" })),
    );
    const created = results.filter((r) => r.status === 201);
    const replayed = results.filter((r) => r.status === 200);
    console.log(`retry storm: 201=${created.length} 200(replayed)=${replayed.length}`);

    expect(created).toHaveLength(1);
    expect(replayed).toHaveLength(9);
    for (const r of replayed) {
      expect(r.headers.get("idempotent-replayed")).toBe("true");
      expect(r.body).toEqual(created[0]!.body);
    }
    expect(await routeReserved("DHK", "CTG")).toBe(2);
    expect((await invariants()).ok).toBe(true);
  });

  it("same Idempotency-Key with a different body -> 422", async () => {
    const first = await api("POST", "/bookings", booking({ pallets: 2, shipmentRef: "k-1" }), {
      "Idempotency-Key": "reuse-key-1",
    });
    expect(first.status).toBe(201);

    const second = await api("POST", "/bookings", booking({ pallets: 3, shipmentRef: "k-1" }), {
      "Idempotency-Key": "reuse-key-1",
    });
    expect(second.status).toBe(422);
    expect(second.body.error).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(await routeReserved("DHK", "CTG")).toBe(2);
  });

  it("same shipment under a new key on a FULL route -> DUPLICATE_SHIPMENT_REF, not 'retry later'", async () => {
    const body = booking({ shipmentRef: "full-dup", pallets: 28 });
    expect((await api("POST", "/bookings", body, { "idempotency-key": "fd-1" })).status).toBe(201);
    const r = await api("POST", "/bookings", body, { "idempotency-key": "fd-2" });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("DUPLICATE_SHIPMENT_REF");
  });

  it("cargo that would spoil before the truck arrives -> 409 ARRIVES_TOO_LATE, nothing reserved", async () => {
    // T-101 arrives in 6 h and T-102 in 7 h.
    const r = await api("POST", "/bookings", booking({ spoilageWindowMinutes: 60 }));
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("ARRIVES_TOO_LATE");
    expect(await routeReserved("DHK", "CTG")).toBe(0);
    // 6.5 h: only T-101 (12 pallets) is fast enough.
    const ok = await api("POST", "/bookings", booking({ spoilageWindowMinutes: 390 }));
    expect(ok.status).toBe(201);
    expect(ok.body.allocations.map((a: any) => a.truckCode)).toEqual(["T-101"]);
    const tooMany = await api("POST", "/bookings", booking({ spoilageWindowMinutes: 390, pallets: 20 }));
    expect(tooMany.body.error).toBe("ARRIVES_TOO_LATE");
  });

  it("unknown hub -> 404; ids beyond a Postgres integer -> 400, never 500", async () => {
    const r = await api("POST", "/bookings", booking({ destinationHubId: 999 }));
    expect(r.status).toBe(404);
    expect(r.body.error).toBe("HUB_NOT_FOUND");
    const big = 2 ** 31;
    expect((await api("POST", "/bookings", booking({ originHubId: big }))).status).toBe(400);
    expect((await api("POST", "/alerts", { eventId: "big", truckId: big, type: "COOLING_FAILURE" })).status).toBe(400);
    expect((await api("GET", `/incidents/${big}`)).status).toBe(400);
  });
});
