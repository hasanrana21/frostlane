import { describe, expect, it } from "vitest";
import { validatePlan } from "../src/rescue/validator.js";
import { LocalScorerPlanner, UnsafeAiSimulator } from "../src/rescue/planners.js";
import { PlannerOutput, type PlanProposal, type RescueContext } from "../src/rescue/types.js";

// Pure unit tests: no DB, no API. Hubs: 1 = distressed hub, 2 = 60 min away,
// 3 = the cargo's destination, 60 min from hub 1.
function ctx(over: Partial<RescueContext> = {}): RescueContext {
  return {
    incidentId: 1,
    minutesRemaining: 180,
    distressed: { truckId: 1, hubId: 1, destinationHubId: 3, allocationId: 1, zoneId: 10, pallets: 4, reqTempMin: 2, reqTempMax: 8 },
    fleet: [
      { truckId: 1, truckCode: "SICK", status: "DEGRADED", hubId: 1, destinationHubId: 3, ownCargoMinutesLeft: null, zones: [z(10, "CHILLED", 4)] },
      { truckId: 2, truckCode: "NEAR", status: "ACTIVE", hubId: 1, destinationHubId: 3, ownCargoMinutesLeft: null, zones: [z(20, "CHILLED", 6)] },
      { truckId: 3, truckCode: "FAR", status: "ACTIVE", hubId: 2, destinationHubId: 3, ownCargoMinutesLeft: null, zones: [z(30, "CHILLED", 10)] },
      { truckId: 4, truckCode: "ICE", status: "ACTIVE", hubId: 1, destinationHubId: 3, ownCargoMinutesLeft: null, zones: [z(40, "FROZEN", 12)] },
      { truckId: 5, truckCode: "SHOP", status: "MAINTENANCE", hubId: 1, destinationHubId: 3, ownCargoMinutesLeft: null, zones: [z(50, "CHILLED", 12)] },
    ],
    travel: [
      { fromHubId: 2, toHubId: 1, minutes: 60 },
      { fromHubId: 1, toHubId: 2, minutes: 60 },
      { fromHubId: 1, toHubId: 3, minutes: 60 },
    ],
    ...over,
  };
}

function z(zoneId: number, kind: "CHILLED" | "FROZEN", free: number) {
  const t = kind === "CHILLED" ? { tempMin: 2, tempMax: 8 } : { tempMin: -25, tempMax: -18 };
  return { zoneId, code: `Z${zoneId}`, kind, free, ...t };
}

const plan = (toTruckId: number, toZoneId: number, pallets = 4): PlanProposal => ({
  moves: [{ toTruckId, toZoneId, pallets }],
});

describe("validatePlan (pure)", () => {
  it("valid plan -> ok, no reason codes", () => {
    expect(validatePlan(plan(2, 20), ctx())).toEqual({ ok: true, reasons: [], details: [] });
  });

  it("TEMP_MISMATCH: chilled cargo into a frozen zone", () => {
    const r = validatePlan(plan(4, 40), ctx());
    expect(r.ok).toBe(false);
    expect(r.reasons).toEqual(["TEMP_MISMATCH"]);
  });

  it("INSUFFICIENT_CAPACITY: more pallets than the zone has free", () => {
    // 7 pallets at risk, zone 20 has only 6 free.
    const r = validatePlan(plan(2, 20, 7), ctx({ distressed: { ...ctx().distressed, pallets: 7 } }));
    expect(r.reasons).toEqual(["INSUFFICIENT_CAPACITY"]);
    // Two moves into the same zone are summed.
    const split = validatePlan(
      { moves: [{ toTruckId: 2, toZoneId: 20, pallets: 2 }, { toTruckId: 2, toZoneId: 20, pallets: 2 }] },
      ctx({ fleet: ctx().fleet.map((t) => (t.truckId === 2 ? { ...t, zones: [z(20, "CHILLED", 3)] } : t)) }),
    );
    expect(split.reasons).toEqual(["INSUFFICIENT_CAPACITY"]);
  });

  it("DEADLINE_MISSED: 60 to the broken truck + 15 transfer + 60 to the destination > minutes left", () => {
    expect(validatePlan(plan(3, 30), ctx({ minutesRemaining: 134 })).reasons).toEqual(["DEADLINE_MISSED"]);
    expect(validatePlan(plan(3, 30), ctx({ minutesRemaining: 135 })).ok).toBe(true); // boundary: <= is fine
  });

  it("DEADLINE_MISSED: no known way from the broken truck to the destination", () => {
    const c = ctx({ travel: ctx().travel.filter((t) => t.toHubId !== 3) });
    expect(validatePlan(plan(2, 20), c).reasons).toEqual(["DEADLINE_MISSED"]);
  });

  it("WRONG_DESTINATION: an ACTIVE truck must go where the cargo goes, a STANDBY truck may take over the route", () => {
    const goesTo2 = (status: string) =>
      ctx({ fleet: ctx().fleet.map((t) => (t.truckId === 2 ? { ...t, status, destinationHubId: 2 } : t)) });
    expect(validatePlan(plan(2, 20), goesTo2("ACTIVE")).reasons).toEqual(["WRONG_DESTINATION"]);
    expect(validatePlan(plan(2, 20), goesTo2("STANDBY")).ok).toBe(true);
  });

  it("OWN_CARGO_LATE: the detour must not spoil what the rescue truck already carries", async () => {
    // NEAR delivers in 15 + 60 = 75 min.
    const own = (ownCargoMinutesLeft: number) =>
      ctx({ fleet: ctx().fleet.map((t) => (t.truckId === 2 ? { ...t, ownCargoMinutesLeft } : t)) });
    expect(validatePlan(plan(2, 20), own(74)).reasons).toEqual(["OWN_CARGO_LATE"]);
    expect(validatePlan(plan(2, 20), own(75)).ok).toBe(true);
    const out = PlannerOutput.parse(await new LocalScorerPlanner().propose(own(74)));
    expect(out[0]!.moves[0]!.toTruckId).toBe(3); // the planner takes the next truck
  });

  it("TRUCK_INACTIVE: rescue truck in MAINTENANCE, or the distressed truck itself", () => {
    expect(validatePlan(plan(5, 50), ctx()).reasons).toEqual(["TRUCK_INACTIVE"]);
    expect(validatePlan(plan(1, 10), ctx()).reasons).toContain("TRUCK_INACTIVE");
  });

  it("extra safety codes: unknown zone, wrong pallet total", () => {
    expect(validatePlan(plan(2, 999), ctx()).reasons).toContain("UNKNOWN_ZONE");
    expect(validatePlan(plan(2, 20, 3), ctx()).reasons).toEqual(["PALLET_COUNT_MISMATCH"]);
  });
});

describe("planner output is untrusted", () => {
  it("Zod rejects malformed shapes before the validator runs", () => {
    expect(PlannerOutput.safeParse([{ moves: [] }]).success).toBe(false); // no moves
    expect(PlannerOutput.safeParse([{ moves: [{ toTruckId: "2", toZoneId: 20, pallets: 4 }] }]).success).toBe(false);
    expect(PlannerOutput.safeParse([{ moves: [{ toTruckId: 2, toZoneId: 20, pallets: -1 }] }]).success).toBe(false);
    expect(PlannerOutput.safeParse({ moves: [] }).success).toBe(false); // not an array
    expect(PlannerOutput.safeParse([plan(2, 20)]).success).toBe(true);
  });

  it("LocalScorerPlanner picks the nearby compatible truck and passes the validator", async () => {
    const out = PlannerOutput.parse(await new LocalScorerPlanner().propose(ctx()));
    expect(out).toHaveLength(1);
    expect(out[0]!.moves).toEqual([{ toTruckId: 2, toZoneId: 20, pallets: 4 }]);
    expect(validatePlan(out[0]!, ctx()).ok).toBe(true);
    // Not enough time for anyone -> no plan.
    expect(await new LocalScorerPlanner().propose(ctx({ minutesRemaining: 10 }))).toEqual([]);
  });

  it("LocalScorerPlanner skips a nearer truck that goes to another city", async () => {
    const c = ctx({ fleet: ctx().fleet.map((t) => (t.truckId === 2 ? { ...t, destinationHubId: 2 } : t)) });
    const out = PlannerOutput.parse(await new LocalScorerPlanner().propose(c));
    expect(out[0]!.moves).toEqual([{ toTruckId: 3, toZoneId: 30, pallets: 4 }]);
    expect(validatePlan(out[0]!, c).ok).toBe(true);
  });

  it("LocalScorerPlanner: one truck, then a split, then standby", async () => {
    const need = (pallets: number, over: Partial<RescueContext> = {}) =>
      ctx({ distressed: { ...ctx().distressed, pallets }, ...over });
    const standby = { truckId: 6, truckCode: "SPARE", status: "STANDBY", hubId: 1, destinationHubId: 2, ownCargoMinutesLeft: null, zones: [z(60, "CHILLED", 20)] };
    const fleet = [...ctx().fleet, standby];
    const run = async (c: RescueContext) => {
      const [p] = PlannerOutput.parse(await new LocalScorerPlanner().propose(c));
      if (p) expect(validatePlan(p, c).ok).toBe(true);
      return p?.moves.map((m) => [m.toTruckId, m.pallets]);
    };
    expect(await run(need(9, { fleet }))).toEqual([[3, 9]]); // FAR alone, standby is not touched
    expect(await run(need(14, { fleet }))).toEqual([[3, 10], [2, 4]]); // FAR + NEAR
    expect(await run(need(18, { fleet }))).toEqual([[6, 18]]); // 16 on normal trucks: standby
    expect(await run(need(30, { fleet }))).toEqual([[6, 20], [3, 10]]); // everything together
    expect(await run(need(40, { fleet }))).toBeUndefined(); // 36 free in total
  });

  it("UnsafeAiSimulator plans are all rejected", async () => {
    const out = PlannerOutput.parse(await new UnsafeAiSimulator().propose(ctx()));
    expect(out.length).toBeGreaterThan(0);
    for (const p of out) expect(validatePlan(p, ctx()).ok).toBe(false);
  });
});
