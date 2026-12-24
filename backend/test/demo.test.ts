import { beforeEach, describe, expect, it } from "vitest";
import { api, hubIds, reset, truck } from "./helpers.js";

beforeEach(async () => {
  await reset();
});

describe("demo simulators (server-side, via app.inject)", () => {
  it("flash-surge: 30 parallel 1-pallet bookings on a 10-pallet zone -> exactly 10 succeed, no oversell", async () => {
    const r = await api("POST", "/demo/flash-surge", { count: 30, pallets: 1 });
    expect(r.status).toBe(200);
    expect(r.body.succeeded).toBe(10);
    expect(r.body.rejected).toBe(20);
    expect(r.body.errors).toEqual({});
    expect(r.body.zone).toEqual({ capacity: 10, reservedBefore: 0, reservedAfter: 10 });
    expect(r.body.oversold).toBe(false);
    expect(r.body.invariants.ok).toBe(true);
  });

  it("retry-storm: same key + same body 20x in parallel -> 1 booking, 19 replays, 1 distinct response", async () => {
    const r = await api("POST", "/demo/retry-storm", { count: 20 });
    expect(r.status).toBe(200);
    expect(r.body.requests).toBe(20);
    expect(r.body.bookingsCreated).toBe(1);
    expect(r.body.replays).toBe(19);
    expect(r.body.otherStatuses).toEqual({});
    expect(r.body.distinctResponses).toBe(1);
    expect(r.body.routeFreeBefore).toBeGreaterThan(0);
    expect(r.body.capacityRejected).toBe(0);
  });

  it("retry-storm on a full route: every request is rejected and routeFreeBefore is 0", async () => {
    // Fill DHK -> CTG chilled space first (T-101 Z2 12 + T-102 Z1 16 = 28 pallets).
    const hubs = await hubIds();
    const fill = await api("POST", "/bookings", {
      partnerId: "fill", shipmentRef: "fill-1", pallets: 28, reqTempMin: 2, reqTempMax: 8,
      spoilageWindowMinutes: 600, originHubId: hubs.DHK, destinationHubId: hubs.CTG,
    }, { "idempotency-key": "fill-1" });
    expect(fill.status).toBe(201);

    const r = await api("POST", "/demo/retry-storm", { count: 5 });
    expect(r.status).toBe(200);
    expect(r.body.routeFreeBefore).toBe(0);
    expect(r.body.bookingsCreated).toBe(0);
    expect(r.body.capacityRejected).toBe(5);
  });

  it("admin/allocations lists what is loaded on each truck", async () => {
    const sick = await truck("T-B-SICK");
    const r = await api<{ allocations: any[] }>("GET", "/admin/allocations");
    expect(r.status).toBe(200);
    const onSick = r.body.allocations.filter((a) => a.truckId === sick.id);
    expect(onSick.length).toBeGreaterThan(0);
    expect(onSick[0]).toMatchObject({ partnerId: expect.any(String), shipmentRef: expect.any(String), pallets: 4 });
  });

  it("alert-storm: one alert repeated 20x and 20 different alerts -> still one open incident", async () => {
    const r = await api("POST", "/demo/alert-storm", { count: 20 });
    expect(r.status).toBe(200);
    expect(r.body.sameAlert).toEqual({ sent: 20, stored: 1, replayed: 19, errors: {} });
    expect(r.body.differentAlerts).toEqual({ sent: 20, stored: 20, replayed: 0, errors: {} });
    expect(r.body.shipmentsOnTruck).toBe(1);
    expect(r.body.openIncidentsBefore).toBe(0);
    expect(r.body.openIncidentsAfter).toBe(1);
  });

  it("dual-approve: two operators, two different plans -> one 200, one 409, both audited", async () => {
    const sick = await truck("T-C-SICK");
    const list = (await api<{ incidents: any[] }>("GET", "/incidents")).body.incidents;
    const inc = list.find((i) => i.truckId === sick.id && i.status === "PLAN_PROPOSED");
    expect(inc, "scenario C incident").toBeTruthy();

    const r = await api("POST", "/demo/dual-approve", { incidentId: inc.id });
    expect(r.status).toBe(200);
    const statuses = r.body.attempts.map((a: any) => a.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(r.body.attempts[0].planId).not.toBe(r.body.attempts[1].planId);
    expect(r.body.winner).toBeTruthy();

    const outcomes = r.body.auditRows
      .filter((a: any) => a.action === "rescue_plan.approve")
      .map((a: any) => a.outcome)
      .sort();
    expect(outcomes).toEqual(["REJECTED_CONFLICT", "SUCCESS"]);

    // Second run: the incident is RESOLVED, so there are no two PROPOSED plans left.
    const again = await api("POST", "/demo/dual-approve", { incidentId: inc.id });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe("NEED_TWO_PROPOSED_PLANS");
  });

  it("rejects invalid simulator input with 400", async () => {
    const r = await api("POST", "/demo/flash-surge", { count: 0 });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("VALIDATION_ERROR");
  });
});
