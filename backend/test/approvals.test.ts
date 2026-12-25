import { beforeEach, describe, expect, it } from "vitest";
import { CHILLED, api, hubIds, incidentsForTruck, invariants, reset, truck, zones } from "./helpers.js";

let hub: Record<string, number>;

beforeEach(async () => {
  await reset();
  hub ??= await hubIds();
});

/** Scenario C (seeded): incident on T-C-SICK in PLAN_PROPOSED with two competing plans. */
async function scenarioC() {
  const sick = await truck("T-C-SICK");
  const list = (await api<{ incidents: any[] }>("GET", "/incidents")).body.incidents;
  const head = list.find((i) => i.truckId === sick.id && i.status === "PLAN_PROPOSED");
  expect(head, "scenario C incident").toBeTruthy();
  const inc = (await api("GET", `/incidents/${head.id}`)).body;
  const r1 = await truck("T-C-RESCUE-1");
  const r2 = await truck("T-C-RESCUE-2");
  const planA = inc.plans.find((p: any) => p.moves[0].toTruckId === r1.id);
  const planB = inc.plans.find((p: any) => p.moves[0].toTruckId === r2.id);
  expect(planA.status).toBe("PROPOSED");
  expect(planB.status).toBe("PROPOSED");
  return { inc, id: head.id as number, version: inc.version as number, planA, planB, sick, r1, r2 };
}

const approve = (incidentId: number, planId: number, expectedVersion: number, operator: string, key?: string) =>
  api("POST", `/incidents/${incidentId}/plans/${planId}/approve`, { expectedVersion }, {
    "x-operator-id": operator,
    ...(key ? { "idempotency-key": key } : {}),
  });

const override = (incidentId: number, body: Record<string, unknown>, operator = "op-manual") =>
  api("POST", `/incidents/${incidentId}/override`, body, { "x-operator-id": operator });

const auditOf = async (incidentId: number): Promise<any[]> =>
  (await api("GET", `/audit?incidentId=${incidentId}`)).body.entries;

const incident = async (id: number) => (await api("GET", `/incidents/${id}`)).body;

describe("approve / override", () => {
  it("1. two dispatchers approve DIFFERENT plans in parallel, 20 rounds -> one 200, one 409", async () => {
    for (let round = 0; round < 20; round++) {
      if (round > 0) await reset();
      const c = await scenarioC();
      const [a, b] = await Promise.all([
        approve(c.id, c.planA.id, c.version, "alice"),
        approve(c.id, c.planB.id, c.version, "bob"),
      ]);
      const statuses = [a.status, b.status].sort();
      expect(statuses, JSON.stringify([a.body, b.body])).toEqual([200, 409]);

      const [win, lose, loserOp] = a.status === 200 ? [a, b, "bob"] : [b, a, "alice"];
      expect(lose.body.error).toBe("REJECTED_CONFLICT");
      expect(lose.body.details.currentStatus).toBe("RESOLVED");
      expect(lose.body.details.currentVersion).toBe(c.version + 1);
      expect(lose.body.details.approvedPlanId).toBe(win.body.planId);

      const after = await incident(c.id);
      expect(after.status).toBe("RESOLVED");
      expect(after.plans.filter((p: any) => p.status === "APPROVED")).toHaveLength(1);
      expect(after.plans.filter((p: any) => p.status === "SUPERSEDED")).toHaveLength(1);

      const inv = await invariants();
      expect(inv.ok, JSON.stringify(inv)).toBe(true);

      const audit = await auditOf(c.id);
      expect(audit.map((r) => r.id)).toEqual([...audit.map((r) => r.id)].sort((x, y) => y - x)); // newest first
      expect(audit.some((r) => r.outcome === "REJECTED_CONFLICT" && r.operator === `operator:${loserOp}`)).toBe(true);
      expect(audit.filter((r) => r.action === "rescue_plan.approve" && r.outcome === "SUCCESS")).toHaveLength(1);
      if (round === 0) console.log("race winner:", JSON.stringify(win.body), "\nloser:", JSON.stringify(lose.body));
    }
  });

  it("2. five parallel approvals of the SAME plan -> one rescue, never a second one", async () => {
    // (a) no Idempotency-Key: one 200, the rest 409.
    let c = await scenarioC();
    let rs = await Promise.all(Array.from({ length: 5 }, (_, i) => approve(c.id, c.planA.id, c.version, `op-${i}`)));
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
    expect((await truck("T-C-RESCUE-1")).zones[0]!.reserved).toBe(4);
    expect((await invariants()).ok).toBe(true);

    // (b) same Idempotency-Key: one real approval, the rest replay the same result (or 409).
    await reset();
    c = await scenarioC();
    rs = await Promise.all(Array.from({ length: 5 }, (_, i) => approve(c.id, c.planA.id, c.version, `op-${i}`, "same-key-1")));
    console.log("same plan x5 (same key):", rs.map((r) => `${r.status}${r.headers.get("idempotent-replayed") ? "(replay)" : ""}`).join(" "));
    expect(rs.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    const ok = rs.filter((r) => r.status === 200);
    expect(ok.filter((r) => !r.headers.get("idempotent-replayed"))).toHaveLength(1);
    for (const r of ok) expect(r.body).toEqual(ok[0]!.body);

    expect((await truck("T-C-RESCUE-1")).zones[0]!.reserved).toBe(4); // moved once, not 5x
    expect((await truck("T-C-SICK")).zones[0]!.reserved).toBe(0);
    const audit = await auditOf(c.id);
    expect(audit.filter((r) => r.action === "rescue_plan.approve" && r.outcome === "SUCCESS")).toHaveLength(1);
    expect((await invariants()).ok).toBe(true);
  });

  it("3. stale expectedVersion -> 409 with the current version", async () => {
    const c = await scenarioC();
    const r = await approve(c.id, c.planA.id, c.version - 1, "carol");
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("REJECTED_CONFLICT");
    expect(r.body.details).toMatchObject({ currentVersion: c.version, currentStatus: "PLAN_PROPOSED", approvedPlanId: null });

    // Missing operator header -> 400 (attribution is mandatory).
    const noOp = await api("POST", `/incidents/${c.id}/plans/${c.planA.id}/approve`, { expectedVersion: c.version });
    expect(noOp.status).toBe(400);

    const after = await incident(c.id);
    expect(after.status).toBe("PLAN_PROPOSED");
    expect(after.version).toBe(c.version);
    const audit = await auditOf(c.id);
    expect(audit.some((x) => x.outcome === "REJECTED_CONFLICT" && x.operator === "operator:carol")).toBe(true);
  });

  it("4. a booking takes the target capacity between propose and approve -> 409 PLAN_STALE, nothing moves", async () => {
    const c = await scenarioC();
    // A small KHL->DHK booking goes to RESCUE-1 (same free space as RESCUE-2, lower zone id): 3 of its 6 pallets go to a booking.
    const b = await api("POST", "/bookings", {
      partnerId: "acme", shipmentRef: "steal-1", pallets: 3, ...CHILLED, spoilageWindowMinutes: 600,
      originHubId: hub.KHL, destinationHubId: hub.DHK,
    });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    expect(b.body.allocations[0].truckId).toBe(c.r1.id);

    const before = await zones();
    const r = await approve(c.id, c.planA.id, c.version, "dave");
    console.log("stale plan:", JSON.stringify(r.body));
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("PLAN_STALE");
    expect(r.body.details.reasons).toContain("INSUFFICIENT_CAPACITY");

    expect(await zones()).toEqual(before); // nothing moved
    const after = await incident(c.id);
    expect(after.status).toBe("PLAN_PROPOSED");
    expect(after.version).toBe(c.version);
    expect(after.allocationStatus).toBe("ACTIVE");
    expect(after.plans.every((p: any) => p.status === "PROPOSED")).toBe(true);
    expect((await auditOf(c.id)).some((x) => x.outcome === "PLAN_STALE" && x.operator === "operator:dave")).toBe(true);
    expect((await invariants()).ok).toBe(true);
  });

  it("5. override onto a wrong-temperature truck -> 422 TEMP_MISMATCH, stored REJECTED, audited", async () => {
    const c = await scenarioC();
    const frozen = await truck("T-C-FROZEN");
    const before = await zones();
    const r = await override(c.id, { expectedVersion: c.version, targetTruckZoneId: frozen.zones[0]!.zoneId, pallets: 4 }, "erin");
    console.log("bad override:", JSON.stringify(r.body));
    expect(r.status).toBe(422);
    expect(r.body.details.reasons).toContain("TEMP_MISMATCH");

    expect(await zones()).toEqual(before);
    const after = await incident(c.id);
    expect(after.status).toBe("PLAN_PROPOSED");
    const manual = after.plans.find((p: any) => p.id === r.body.details.planId);
    expect(manual).toMatchObject({ source: "MANUAL", status: "REJECTED" });
    expect(manual.reasonCodes).toContain("TEMP_MISMATCH");
    const audit = await auditOf(c.id);
    expect(audit.some((x) => x.action === "rescue_plan.override" && x.outcome === "REJECTED" && x.operator === "operator:erin")).toBe(true);
  });

  it("5b. override onto a truck that goes to another city -> 422 WRONG_DESTINATION, nothing moves", async () => {
    const c = await scenarioC();
    const other = await truck("T-208"); // chilled, CTG -> CXB
    const before = (await zones()).map((z) => [z.zoneId, z.reserved]);
    const r = await override(c.id, { expectedVersion: c.version, targetTruckZoneId: other.zones[0]!.zoneId, pallets: 4 });
    expect(r.status).toBe(422);
    expect(r.body.details.reasons).toContain("WRONG_DESTINATION");
    expect((await zones()).map((z) => [z.zoneId, z.reserved])).toEqual(before);
    expect((await incident(c.id)).status).toBe("PLAN_PROPOSED");
  });

  it("6. valid override -> incident RESOLVED, shipment RESCUED, audited with source MANUAL", async () => {
    const c = await scenarioC();
    const r = await override(c.id, { expectedVersion: c.version, targetTruckZoneId: c.r2.zones[0]!.zoneId, pallets: 4 }, "frank");
    console.log("good override:", JSON.stringify(r.body));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ source: "MANUAL", incidentStatus: "RESOLVED", shipmentStatus: "RESCUED", approvedBy: "frank" });
    expect(r.body.supersededPlanIds.sort()).toEqual([c.planA.id, c.planB.id].sort());

    const after = await incident(c.id);
    expect(after.status).toBe("RESOLVED");
    expect(after.shipmentStatus).toBe("RESCUED");
    expect(after.plans.find((p: any) => p.status === "APPROVED").source).toBe("MANUAL");
    expect((await truck("T-C-RESCUE-2")).zones[0]!.reserved).toBe(4);
    expect((await truck("T-C-SICK")).zones[0]!.reserved).toBe(0);

    const row = (await auditOf(c.id)).find((x) => x.action === "rescue_plan.override" && x.outcome === "SUCCESS");
    expect(row.operator).toBe("operator:frank");
    expect(row.details.source).toBe("MANUAL");
    const inv = await invariants();
    expect(inv.ok, JSON.stringify(inv)).toBe(true);
  });

  it("dismiss: cargo went to a cold store -> closed, space freed, and new alerts do not reopen it", async () => {
    const c = await scenarioC();
    const dismiss = (version: number) =>
      api("POST", `/incidents/${c.id}/dismiss`, { expectedVersion: version }, { "x-operator-id": "hana" });
    expect((await dismiss(c.version - 1)).body.error).toBe("REJECTED_CONFLICT");
    const r = await dismiss(c.version);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await dismiss(r.body.incidentVersion)).status).toBe(409); // already closed

    const after = await incident(c.id);
    expect(after).toMatchObject({ status: "DISMISSED", shipmentStatus: "CANCELLED", allocationStatus: "RELEASED" });
    expect(after.plans.every((p: any) => p.status === "SUPERSEDED")).toBe(true);
    expect((await truck("T-C-SICK")).zones[0]!.reserved).toBe(0);
    const alert = await api("POST", "/alerts", { eventId: `again-${Math.random()}`, truckId: c.sick.id, type: "COOLING_FAILURE" });
    expect(alert.body.createdIncidentIds).toEqual([]);

    const rows = (await auditOf(c.id)).filter((x) => x.action === "incident.dismiss").map((x) => x.outcome);
    expect(rows).toEqual(["REJECTED_CONFLICT", "SUCCESS", "REJECTED_CONFLICT"]);
    expect((await invariants()).ok).toBe(true);
  });

  it("dismiss against approve at the same moment, 10 rounds -> exactly one wins", async () => {
    for (let round = 0; round < 10; round++) {
      if (round > 0) await reset();
      const c = await scenarioC();
      const rs = await Promise.all([
        approve(c.id, c.planA.id, c.version, "alice"),
        api("POST", `/incidents/${c.id}/dismiss`, { expectedVersion: c.version }, { "x-operator-id": "bob" }),
      ]);
      expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
      const inv = await invariants();
      expect(inv.ok, JSON.stringify(inv)).toBe(true);
    }
  });

  it("dismiss both parts of a split shipment, one after the other and at once", async () => {
    for (const parallel of [false, true]) {
      await reset();
      const b = await api("POST", "/bookings", {
        partnerId: "acme", shipmentRef: "split-1", pallets: 20, ...CHILLED, spoilageWindowMinutes: 600,
        originHubId: hub.DHK, destinationHubId: hub.CTG,
      });
      expect(b.body.allocations).toHaveLength(2);
      const ids: number[] = [];
      for (const a of b.body.allocations) {
        const r = await api("POST", "/alerts", { eventId: `split-${Math.random()}`, truckId: a.truckId, type: "COOLING_FAILURE" });
        ids.push(...r.body.createdIncidentIds);
      }
      const close = (id: number) => api("POST", `/incidents/${id}/dismiss`, { expectedVersion: 1 }, { "x-operator-id": "ivy" });
      if (parallel) await Promise.all(ids.map(close));
      else {
        await close(ids[0]!);
        expect((await incident(ids[0]!)).shipmentStatus).toBe("AT_RISK"); // the other part is still on a truck
        expect((await invariants()).ok).toBe(true);
        await close(ids[1]!);
      }
      expect((await incident(ids[0]!)).shipmentStatus).toBe("CANCELLED");
      expect((await invariants()).ok).toBe(true);
    }
  });

  it("7. same Idempotency-Key replay on approve -> same response, no second effect", async () => {
    const c = await scenarioC();
    const first = await approve(c.id, c.planB.id, c.version, "gina", "approve-key-7");
    expect(first.status).toBe(200);
    const again = await approve(c.id, c.planB.id, c.version, "gina", "approve-key-7");
    expect(again.status).toBe(200);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(again.body).toEqual(first.body);

    // Same key, different request -> 422.
    const other = await approve(c.id, c.planA.id, c.version, "gina", "approve-key-7");
    expect(other.status).toBe(422);
    expect(other.body.error).toBe("IDEMPOTENCY_KEY_REUSED");

    expect((await truck("T-C-RESCUE-2")).zones[0]!.reserved).toBe(4);
    const audit = await auditOf(c.id);
    expect(audit.filter((x) => x.action === "rescue_plan.approve" && x.outcome === "SUCCESS")).toHaveLength(1);
    expect((await invariants()).ok).toBe(true);
  });

  it("8. audit_log still rejects UPDATE and DELETE", async () => {
    const r = await api("POST", "/demo/audit-guard-check");
    console.log("audit guard:", JSON.stringify(r.body));
    expect(r.status).toBe(200);
    expect(r.body.auditRows).toBeGreaterThan(0);
    expect(r.body.update.blocked).toBe(true);
    expect(r.body.delete.blocked).toBe(true);
    expect(r.body.ok).toBe(true);
  });

  it("operator name in Bangla (URL-encoded header) is stored readable; audit can be filtered by group", async () => {
    const sick = await truck("T-C-SICK");
    const inc = (await incidentsForTruck(sick.id))[0];
    const detail = (await api("GET", `/incidents/${inc.id}`)).body;
    const r = await api("POST", `/incidents/${inc.id}/plans/${detail.plans[0].id}/approve`,
      { expectedVersion: detail.version }, { "x-operator-id": encodeURIComponent("রানা") });
    expect(r.status).toBe(200);
    expect(r.body.approvedBy).toBe("রানা");

    const rescues = (await api("GET", `/audit?incidentId=${inc.id}&group=rescues`)).body.entries;
    expect(rescues[0].operator).toBe("operator:রানা");
    expect((await api("GET", `/audit?incidentId=${inc.id}&group=bookings`)).body.entries).toEqual([]);
  });
});
