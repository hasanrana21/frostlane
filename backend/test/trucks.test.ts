import { beforeEach, describe, expect, it } from "vitest";
import { CHILLED, api, hubIds, incidentsForTruck, invariants, reset, truck, zones } from "./helpers.js";

let hub: Record<string, number>;
const OP = { "x-operator-id": "tester" };

beforeEach(async () => {
  await reset();
  hub ??= await hubIds();
});

const book = (over: Record<string, unknown> = {}) =>
  api("POST", "/bookings", {
    partnerId: "acme",
    shipmentRef: `ref-${Math.random().toString(36).slice(2)}`,
    pallets: 1,
    ...CHILLED,
    spoilageWindowMinutes: 600,
    originHubId: hub.DHK,
    destinationHubId: hub.CTG,
    ...over,
  });
const onTheRoad = async (code: string) => (await truck(code)).zones[0]!.currentHubId === null;
const depart = (id: number) => api("POST", `/trucks/${id}/depart`, {}, OP);

/** Cooling failure on a truck, returns its first incident id. */
async function breakTruck(code: string): Promise<number> {
  const t = await truck(code);
  const r = await api("POST", "/alerts", { eventId: `brk-${Math.random()}`, truckId: t.id, type: "COOLING_FAILURE" });
  return r.body.createdIncidentIds[0];
}
const incident = async (id: number) => (await api("GET", `/incidents/${id}`)).body;
const propose = async (id: number) => (await api("POST", `/incidents/${id}/propose?planner=local`)).body;
async function approveFirst(id: number) {
  const inc = await incident(id);
  const plan = inc.plans.find((p: any) => p.status === "PROPOSED");
  return api("POST", `/incidents/${id}/plans/${plan.id}/approve`, { expectedVersion: inc.version }, OP);
}

describe("a truck leaves its hub", () => {
  it("when the last free pallet is booked, not before, and then takes no bookings", async () => {
    const first = await book({ destinationHubId: hub.KHL, pallets: 9 });
    expect(first.body.departedTrucks).toEqual([]);
    expect(await onTheRoad("T-SURGE")).toBe(false);

    const last = await book({ destinationHubId: hub.KHL, pallets: 1 });
    expect(last.body.departedTrucks).toEqual(["T-SURGE"]);
    expect(await onTheRoad("T-SURGE")).toBe(true);
  });

  it("only when ALL its zones are full, also when both are filled at the same moment", async () => {
    const FROZEN = { reqTempMin: -25, reqTempMax: -18 };
    // 28 chilled fills T-102 and the chilled zone of T-101; T-101 still has frozen space.
    expect((await book({ pallets: 28 })).body.departedTrucks).toEqual(["T-102"]);
    expect(await onTheRoad("T-101")).toBe(false);

    for (let round = 0; round < 10; round++) {
      await reset();
      await book({ pallets: 16 }); // T-102 full, so only T-101 is left on the route
      const [a, b] = await Promise.all([book({ pallets: 12 }), book({ pallets: 12, ...FROZEN })]);
      expect([a.status, b.status]).toEqual([201, 201]);
      expect([...a.body.departedTrucks, ...b.body.departedTrucks]).toEqual(["T-101"]);
      expect(await onTheRoad("T-101")).toBe(true);
    }
    expect((await invariants()).ok).toBe(true);
  });

  it("when an operator sends it: once, with cargo only, and it is audited", async () => {
    const t = await truck("T-SURGE");
    expect((await depart(t.id)).body.error).toBe("TRUCK_EMPTY");
    await book({ destinationHubId: hub.KHL, pallets: 3 });

    const both = await Promise.all([depart(t.id), depart(t.id)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.error).toBe("TRUCK_NOT_READY");
    expect(await onTheRoad("T-SURGE")).toBe(true);
    // 7 pallets are free, but the truck is gone.
    expect((await book({ destinationHubId: hub.KHL })).body.error).toBe("INSUFFICIENT_CAPACITY");

    const rows = (await api("GET", "/audit?group=trucks")).body.entries.slice(0, 3);
    expect(rows.map((r: any) => r.outcome).sort()).toEqual(["FAILED", "FAILED", "SUCCESS"]);
    expect((await depart(999999)).status).toBe(404);
    expect((await api("POST", `/trucks/${t.id}/depart`, {})).status).toBe(400); // no operator
  });

  it("race: bookings against a departure -> every accepted pallet is on board", async () => {
    for (let round = 0; round < 10; round++) {
      await reset();
      const t = await truck("T-SURGE");
      await book({ destinationHubId: hub.KHL });
      const rs = await Promise.all([
        ...Array.from({ length: 5 }, () => book({ destinationHubId: hub.KHL })),
        depart(t.id),
      ]);
      expect(rs[5]!.status).toBe(200);
      const accepted = rs.slice(0, 5).filter((r) => r.status === 201).length;
      expect((await truck("T-SURGE")).zones[0]!.reserved).toBe(1 + accepted);
      expect(await onTheRoad("T-SURGE")).toBe(true);
    }
  });

  it("when it is sent on a rescue", async () => {
    const id = await breakTruck("T-B-SICK");
    await propose(id);
    expect(await onTheRoad("T-B-RESCUE")).toBe(false); // a proposal moves nothing
    expect((await approveFirst(id)).status).toBe(200);
    const after = (await truck("T-B-RESCUE")).zones[0]!;
    expect(after.currentHubId).toBeNull();
    expect(after.destinationCode).toBe("DHK"); // where the vaccines have to go
    // Arrives as promised by the validator: 15 transfer + 240 to Dhaka, inside the 480 min window.
    expect(after.minutesToArrival).toBeGreaterThanOrEqual(253);
    expect(after.minutesToArrival).toBeLessThanOrEqual(255);
  });
});

describe("rescue when no single normal truck fits", () => {
  it("shares the cargo between several trucks", async () => {
    // 800 min: enough for the trucks at Khulna to come to Sylhet and drive on to Dhaka (735).
    const r = await book({ originHubId: hub.SYL, destinationHubId: hub.DHK, pallets: 10, spoilageWindowMinutes: 800 });
    expect(r.status).toBe(201);
    // Break every other truck that could take all 10 alone, so the cargo has to be shared.
    const big = (await zones()).filter((z) => z.kind === "CHILLED" && z.truckStatus === "ACTIVE" && z.free >= 10);
    for (const code of new Set(big.map((z) => z.truckCode))) await breakTruck(code);
    const id = await breakTruck("T-B-RESCUE");

    const p = await propose(id);
    expect(p.incidentStatus).toBe("PLAN_PROPOSED");
    const moves = p.plans[0].moves;
    expect(moves.length).toBeGreaterThan(1);
    expect(moves.reduce((s: number, m: any) => s + m.pallets, 0)).toBe(10);
    expect((await approveFirst(id)).status).toBe(200);
    expect((await invariants()).ok).toBe(true);
  });

  it("uses the standby truck last; approving makes it a normal truck on the road", async () => {
    await book({ originHubId: hub.SYL, destinationHubId: hub.DHK, pallets: 10 }); // T-B-RESCUE full
    const standby = await truck("T-STANDBY-SYL");
    const id = await breakTruck("T-B-SICK");
    expect((await propose(id)).plans[0].moves).toEqual([
      { toTruckId: standby.id, toZoneId: standby.zones.find((z) => z.kind === "CHILLED")!.zoneId, pallets: 4 },
    ]);
    expect((await approveFirst(id)).status).toBe(200);
    const after = await truck("T-STANDBY-SYL");
    expect(after.status).toBe("ACTIVE");
    expect(after.zones[0]!.currentHubId).toBeNull();
    expect(after.zones[0]!.originCode).toBe("SYL");
    expect(after.zones[0]!.destinationCode).toBe("DHK");
    expect((await invariants()).ok).toBe(true);
  });

  it("a standby truck waiting in the cargo's destination city still brings the cargo there", async () => {
    const b = await book({ destinationHubId: hub.CUM, pallets: 8 });
    expect(b.status).toBe(201);
    const id = await breakTruck("T-205");
    const zone = (await truck("T-STANDBY-CUM")).zones.find((z) => z.kind === "CHILLED")!.zoneId;
    const o = await api("POST", `/incidents/${id}/override`, { expectedVersion: 1, targetTruckZoneId: zone, pallets: 8 }, OP);
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    const after = (await truck("T-STANDBY-CUM")).zones[0]!;
    expect([after.originCode, after.destinationCode]).toEqual(["DHK", "CUM"]);
    // 120 to Dhaka + 15 transfer + 120 back.
    expect(after.minutesToArrival).toBeGreaterThanOrEqual(253);
    expect(after.minutesToArrival).toBeLessThanOrEqual(255);
  });

  it("a standby truck whose cooling failed is not used", async () => {
    await book({ originHubId: hub.SYL, destinationHubId: hub.DHK, pallets: 10 }); // T-B-RESCUE full
    const id = await breakTruck("T-B-SICK");
    expect((await propose(id)).incidentStatus).toBe("PLAN_PROPOSED"); // on the standby truck
    await breakTruck("T-STANDBY-SYL");
    expect((await truck("T-STANDBY-SYL")).status).toBe("DEGRADED");
    const late = await approveFirst(id); // the plan was made before it broke
    expect(late.body.error).toBe("PLAN_STALE");
    expect(late.body.details.reasons).toEqual(["TRUCK_INACTIVE"]);
    expect((await propose(id)).plans).toEqual([]);
  });

  it("a truck is not sent on a detour that spoils its own cargo", async () => {
    // T-212 arrives in 300 min, its own cargo stays good for 310.
    const own = await book({ originHubId: hub.BAR, destinationHubId: hub.DHK, pallets: 2, spoilageWindowMinutes: 310 });
    expect(own.status).toBe(201);
    await book({ originHubId: hub.KHL, destinationHubId: hub.DHK, pallets: 6 }); // on T-C-RESCUE-1
    const id = await breakTruck("T-C-RESCUE-1");
    const zone = (await truck("T-212")).zones[0]!; // BAR -> DHK: 180 + 15 + 270 = 465 min
    const o = await api("POST", `/incidents/${id}/override`, { expectedVersion: 1, targetTruckZoneId: zone.zoneId, pallets: 6 }, OP);
    expect(o.status).toBe(422);
    expect(o.body.details.reasons).toEqual(["OWN_CARGO_LATE"]);
    expect((await truck("T-212")).zones[0]).toMatchObject({ reserved: 2, currentHubId: zone.originHubId });
  });

  it("every hub has a standby truck", async () => {
    const zs = await zones();
    const hubs = Object.keys(await hubIds());
    expect(hubs.length).toBe(10);
    for (const h of hubs) expect(zs.some((z) => z.truckStatus === "STANDBY" && z.originCode === h), h).toBe(true);
  });

  it("standby trucks take no bookings", async () => {
    // CTG -> DHK: only T-STANDBY-CTG and T-103, which is already on the road.
    const r = await book({ originHubId: hub.CTG, destinationHubId: hub.DHK });
    expect(r.body.error).toBe("INSUFFICIENT_CAPACITY");
  });

  it("two emergencies want the last standby space -> one gets it, the other plan is stale", async () => {
    await book({ originHubId: hub.SYL, destinationHubId: hub.DHK, pallets: 10 }); // leaves full
    const big = await breakTruck("T-B-RESCUE"); // 10 pallets
    const small = await breakTruck("T-B-SICK"); // 4 pallets
    await propose(small);
    const zone = (await truck("T-STANDBY-SYL")).zones.find((z) => z.kind === "CHILLED")!.zoneId;
    const inc = await incident(big);
    const o = await api("POST", `/incidents/${big}/override`, { expectedVersion: inc.version, targetTruckZoneId: zone, pallets: 10 }, OP);
    expect(o.status).toBe(200);
    const late = await approveFirst(small);
    expect(late.status).toBe(409);
    expect(late.body.error).toBe("PLAN_STALE");
    expect((await incidentsForTruck((await truck("T-B-SICK")).id))[0].shipmentStatus).toBe("AT_RISK");
  });
});
