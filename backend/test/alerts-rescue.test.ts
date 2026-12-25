import { beforeEach, describe, expect, it } from "vitest";
import { CHILLED, api, checkOf, hubIds, incidentsForTruck, invariants, reset, truck } from "./helpers.js";

let hub: Record<string, number>;

beforeEach(async () => {
  await reset();
  hub ??= await hubIds();
});

const FROZEN = { reqTempMin: -25, reqTempMax: -18 };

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

const book = async (overrides: Record<string, unknown> = {}) => {
  const r = await api("POST", "/bookings", booking(overrides));
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body;
};

const coolingFailure = (truckId: number, eventId = `evt-${Math.random().toString(36).slice(2)}`) =>
  api("POST", "/alerts", { eventId, truckId, type: "COOLING_FAILURE" });

/** Scenario B: cooling failure on T-B-SICK, returns its one incident. */
async function scenarioBIncident() {
  const sick = await truck("T-B-SICK");
  const a = await coolingFailure(sick.id, "scenario-b-1");
  expect(a.status).toBe(201);
  expect(a.body.createdIncidentIds).toHaveLength(1);
  return a.body.createdIncidentIds[0] as number;
}

describe("POST /alerts", () => {
  it("same eventId with a different body -> 422, the first alert is untouched", async () => {
    const sick = await truck("T-B-SICK");
    expect((await coolingFailure(sick.id, "reuse-1")).status).toBe(201);
    const r = await api("POST", "/alerts", { eventId: "reuse-1", truckId: sick.id, type: "DELAY", delayMinutes: 30 });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe("EVENT_ID_REUSED");
    expect((await coolingFailure(sick.id, "reuse-1")).status).toBe(200);
  });

  it("DELAY: a short delay is harmless, one past the spoilage window opens an incident", async () => {
    const sick = await truck("T-B-SICK");
    const delay = (eventId: string, delayMinutes: number) =>
      api("POST", "/alerts", { eventId, truckId: sick.id, type: "DELAY", delayMinutes });
    expect((await delay("d-1", 5)).body.createdIncidentIds).toEqual([]);
    const long = await delay("d-2", 90);
    expect(long.body.createdIncidentIds).toHaveLength(1);
    expect(long.body.truckStatus).toBe("ACTIVE");
  });

  it("the spoilage clock starts at the booking and does not restart when the rescue truck breaks too", async () => {
    const id = await scenarioBIncident();
    await api("POST", `/incidents/${id}/propose?planner=local`);
    const first = (await api("GET", `/incidents/${id}`)).body;
    const ok = await api("POST", `/incidents/${id}/plans/${first.plans[0].id}/approve`, { expectedVersion: first.version }, { "x-operator-id": "tester" });
    expect(ok.status).toBe(200);
    const again = (await coolingFailure((await truck("T-B-RESCUE")).id)).body.createdIncidentIds[0];
    const second = (await api("GET", `/incidents/${again}`)).body;
    expect(second.shipmentRef).toBe(first.shipmentRef);
    expect(second.deadlineAt).toBe(first.deadlineAt);
  });

  it("1. duplicate eventId sent 10x in parallel -> one alert, one incident", async () => {
    const sick = await truck("T-B-SICK");
    const results = await Promise.all(Array.from({ length: 10 }, () => coolingFailure(sick.id, "dup-evt-1")));

    const created = results.filter((r) => r.status === 201);
    const replayed = results.filter((r) => r.status === 200);
    console.log(`duplicate eventId: 201=${created.length} 200(replayed)=${replayed.length}`);

    expect(created).toHaveLength(1);
    expect(replayed).toHaveLength(9);
    for (const r of replayed) expect(r.headers.get("idempotent-replayed")).toBe("true");
    expect(new Set(results.map((r) => r.body.alertId)).size).toBe(1); // one alert row
    const incs = await incidentsForTruck(sick.id);
    expect(incs).toHaveLength(1);
    expect(incs[0].status).toBe("OPEN");
  });

  it("2. flood of different eventIds for one truck -> one OPEN incident per allocation", async () => {
    const t101 = await truck("T-101");
    // 3 allocations on T-101: two chilled (zone Z2) and one frozen (zone Z1).
    await book();
    await book();
    await book({ ...FROZEN });

    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        i % 2 === 0
          ? coolingFailure(t101.id, `flood-${i}`)
          : api("POST", "/alerts", { eventId: `flood-${i}`, truckId: t101.id, type: "DELAY", delayMinutes: 2000 }),
      ),
    );
    const statuses = results.map((r) => r.status);
    console.log(`flood: ${statuses.filter((s) => s === 201).length} x 201, others: ${statuses.filter((s) => s !== 201)}`);
    expect(statuses.every((s) => s === 201)).toBe(true);

    const incs = await incidentsForTruck(t101.id);
    const open = incs.filter((i) => i.status === "OPEN");
    expect(open).toHaveLength(3);
    expect(new Set(open.map((i) => i.allocationId)).size).toBe(3);
    expect(results.reduce((s, r) => s + r.body.createdIncidentIds.length, 0)).toBe(3);
  });

  it("3. COOLING_FAILURE -> truck DEGRADED, incidents for all its allocations", async () => {
    // 20 chilled pallets split T-102 (16) + T-101 (4); plus 1 frozen on T-101.
    const split = await book({ pallets: 20 });
    await book({ ...FROZEN });
    const t101 = await truck("T-101");
    const onT101 = split.allocations.filter((a: any) => a.truckId === t101.id).length + 1;

    const r = await coolingFailure(t101.id);
    expect(r.status).toBe(201);
    expect(r.body.truckStatus).toBe("DEGRADED");
    expect(r.body.createdIncidentIds).toHaveLength(onT101);

    expect((await truck("T-101")).status).toBe("DEGRADED");
    const incs = await incidentsForTruck(t101.id);
    expect(incs).toHaveLength(onT101);
    for (const i of incs) {
      expect(i.status).toBe("OPEN");
      expect(i.shipmentStatus).toBe("AT_RISK");
      expect(i.minutesRemaining).toBeGreaterThan(0);
    }
    // T-102 is not affected.
    expect(await incidentsForTruck((await truck("T-102")).id)).toHaveLength(0);

    // A DEGRADED truck takes no new bookings: T-101 Z1 is the only frozen DHK->CTG zone.
    const after = await api("POST", "/bookings", booking({ ...FROZEN }));
    expect(after.status).toBe(409);

    const inv = await invariants();
    expect(inv.ok, JSON.stringify(inv)).toBe(true);
  });

  it("4. race: alert + many bookings on the same truck, 20 rounds -> invariant (d) always holds", async () => {
    let bookedBefore = 0;
    let rejectedAfter = 0;
    for (let round = 0; round < 20; round++) {
      if (round > 0) await reset();
      const surge = await truck("T-SURGE");
      const alertAt = Math.floor(Math.random() * 11);
      const calls = Array.from({ length: 10 }, (_, i) =>
        () => api("POST", "/bookings", booking({ partnerId: "race", shipmentRef: `r${round}-${i}`, destinationHubId: hub.KHL })),
      );
      calls.splice(alertAt, 0, () => coolingFailure(surge.id, `race-${round}`));
      const results = await Promise.all(calls.map((c) => c()));

      const alert = results[alertAt]!;
      expect(alert.status).toBe(201);
      const bookings = results.filter((_, i) => i !== alertAt);
      const created = bookings.filter((r) => r.status === 201).length;
      expect(bookings.every((r) => r.status === 201 || r.status === 409)).toBe(true);
      bookedBefore += created;
      rejectedAfter += bookings.length - created;

      const inv = await invariants();
      expect(checkOf(inv, "degraded_truck_allocations_have_incident").ok, JSON.stringify(inv)).toBe(true);
      expect(inv.ok, JSON.stringify(inv)).toBe(true);
      // Every booking that got in before the alert has exactly one incident.
      expect(await incidentsForTruck(surge.id)).toHaveLength(created);
    }
    console.log(`race x20: bookings before alert=${bookedBefore}, rejected after alert=${rejectedAfter}`);
  });
});

describe("rescue planning", () => {
  it("5. LocalScorerPlanner on scenario B -> a valid PROPOSED plan", async () => {
    const incidentId = await scenarioBIncident();
    const rescue = await truck("T-B-RESCUE");
    const freeBefore = rescue.zones[0]!.free;

    const r = await api("POST", `/incidents/${incidentId}/propose?planner=local`);
    console.log("local plan:", JSON.stringify(r.body.plans));
    expect(r.status).toBe(201);
    expect(r.body.incidentStatus).toBe("PLAN_PROPOSED");
    expect(r.body.plans).toHaveLength(1);
    const plan = r.body.plans[0];
    expect(plan.status).toBe("PROPOSED");
    expect(plan.validation.ok).toBe(true);
    expect(plan.moves).toEqual([{ toTruckId: rescue.id, toZoneId: rescue.zones[0]!.zoneId, pallets: 4 }]);

    const inc = (await api("GET", `/incidents/${incidentId}`)).body;
    expect(inc.status).toBe("PLAN_PROPOSED");
    expect(inc.plans[0].reasonCodes).toEqual([]);
    // A proposal reserves nothing.
    expect((await truck("T-B-RESCUE")).zones[0]!.free).toBe(freeBefore);
    expect((await invariants()).ok).toBe(true);
  });

  it("6. UnsafeAiSimulator -> REJECTED with TEMP_MISMATCH or INSUFFICIENT_CAPACITY", async () => {
    const incidentId = await scenarioBIncident();
    const frozen = await truck("T-B-FROZEN");

    const r = await api("POST", `/incidents/${incidentId}/propose?planner=unsafe-ai`);
    console.log(
      "unsafe-ai plans:",
      JSON.stringify(r.body.plans.map((p: any) => ({ status: p.status, moves: p.moves, reasons: p.validation.reasons }))),
    );
    expect(r.status).toBe(201);
    expect(r.body.plans.length).toBeGreaterThan(0);
    for (const p of r.body.plans) {
      expect(p.status).toBe("REJECTED");
      expect(p.validation.reasons.some((c: string) => c === "TEMP_MISMATCH" || c === "INSUFFICIENT_CAPACITY")).toBe(true);
    }
    // The "wrong zone" plan picks the nearby frozen-only truck.
    const wrong = r.body.plans.find((p: any) => p.validation.reasons.includes("TEMP_MISMATCH"));
    expect(wrong.moves[0].toTruckId).toBe(frozen.id);
    // Rejected plans never move the incident forward.
    expect(r.body.incidentStatus).toBe("OPEN");

    const inc = (await api("GET", `/incidents/${incidentId}`)).body;
    expect(inc.status).toBe("OPEN");
    expect(inc.plans.every((p: any) => p.status === "REJECTED" && p.reasonCodes.length > 0)).toBe(true);
  });

  it("7. no feasible rescue -> incident ESCALATED", async () => {
    // Fill T-B-RESCUE, the only chilled truck close enough: every other one needs 4 h or
    // more just to reach Sylhet, then 4 h to Dhaka, and the cargo has 8 h left.
    await book({ originHubId: hub.SYL, destinationHubId: hub.DHK, pallets: 10 });
    // It breaks too, and its cargo takes the whole standby truck at Sylhet.
    const first = (await coolingFailure((await truck("T-B-RESCUE")).id)).body.createdIncidentIds[0];
    const standby = (await truck("T-STANDBY-SYL")).zones.find((z) => z.kind === "CHILLED")!;
    const o = await api("POST", `/incidents/${first}/override`,
      { expectedVersion: 1, targetTruckZoneId: standby.zoneId, pallets: 10 }, { "x-operator-id": "tester" });
    expect(o.status, JSON.stringify(o.body)).toBe(200);
    const incidentId = await scenarioBIncident();

    const r = await api("POST", `/incidents/${incidentId}/propose?planner=local`);
    console.log("escalation:", r.body.incidentStatus, "-", r.body.escalationReason);
    expect(r.status).toBe(201);
    expect(r.body.plans).toEqual([]);
    expect(r.body.incidentStatus).toBe("ESCALATED");
    expect(r.body.escalationReason).toMatch(/^NO_FEASIBLE_RESCUE/);

    const inc = (await api("GET", `/incidents/${incidentId}`)).body;
    expect(inc.status).toBe("ESCALATED");
    expect(inc.escalationReason).toMatch(/^NO_FEASIBLE_RESCUE/);
  });
});
