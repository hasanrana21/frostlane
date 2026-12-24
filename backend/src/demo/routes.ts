import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { runTx } from "../db/tx.js";
import { pool } from "../db/client.js";
import { SEED_LOCK_ID, seedInto } from "../db/seed.js";
import { auditSuccess } from "../audit.js";
import { AppError, parseInput } from "../http/errors.js";
import { dbId } from "../http/ids.js";

// ---- Simulator helpers -------------------------------------------------------------
// Every simulated request goes through app.inject(): the real route, Zod validation,
// error handler and transaction. There is no second code path for the demo.
// They run server-side because a browser opens only ~6 connections per host, so
// "50 parallel requests" from a browser would really arrive 6 at a time.

type Injected = { status: number; headers: Record<string, unknown>; body: any };

type ZoneRow = {
  zoneId: number; zoneCode: string; capacity: number; reserved: number; free: number;
  tempMin: number; tempMax: number; truckId: number; truckCode: string;
  truckStatus: string; currentHubId: number | null;
  originHubId: number; originCode: string; destinationHubId: number; destinationCode: string;
};

const SURGE_TRUCK = "T-SURGE";
const ALERT_TRUCK = "T-B-SICK";
const CHILLED = { reqTempMin: 2, reqTempMax: 8 };

const FlashSurgeBody = z
  .object({ count: z.number().int().min(1).max(100).default(20), pallets: z.number().int().min(1).max(10).default(1) })
  .strict();
const RetryStormBody = z.object({ count: z.number().int().min(2).max(100).default(20) }).strict();
const AlertStormBody = z.object({ count: z.number().int().min(2).max(100).default(20) }).strict();
const DualApproveBody = z.object({ incidentId: dbId }).strict();

/** JSON with object keys sorted: a replay comes back from jsonb with a different key order. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

const runId = () => randomUUID().slice(0, 8);

function countBy(items: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of items) out[i] = (out[i] ?? 0) + 1;
  return out;
}

/**
 * POST /demo/reset — only registered when DEMO_MODE=true.
 *
 * Restores the scenario: deletes all bookings / alerts / incidents / plans, sets every
 * zone back to reserved_pallets = 0, restores trucks to their seed state (status back
 * from DEGRADED, fresh relative ETA) and re-creates the seeded scenario-B shipment.
 *
 * Foreign keys: rows are deleted child-first
 *   rescue_plans -> incidents -> alerts -> idempotency_keys -> approval_idempotency_keys
 *   -> allocations -> shipments,
 * so no FK is ever violated. hubs / trucks / truck_zones are NOT deleted (ids stay stable),
 * only their values are restored. audit_log has no foreign keys (entity_id is plain text),
 * so it is never touched: old audit rows stay as history even if they mention deleted ids.
 */
export async function demoRoutes(app: FastifyInstance): Promise<void> {
  const call = async (
    method: "GET" | "POST",
    url: string,
    payload?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Injected> => {
    const res = await app.inject({ method, url, payload: payload as never, headers });
    let body: unknown = undefined;
    try {
      body = res.body ? JSON.parse(res.body) : undefined;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, headers: res.headers, body };
  };

  const allZones = async (): Promise<ZoneRow[]> => {
    const r = await call("GET", "/admin/zones");
    if (r.status !== 200) throw new AppError(500, "INTERNAL", "Could not read zones");
    return r.body.zones as ZoneRow[];
  };

  const hubId = (zones: ZoneRow[], code: string): number => {
    for (const z of zones) {
      if (z.originCode === code) return z.originHubId;
      if (z.destinationCode === code) return z.destinationHubId;
    }
    throw new AppError(500, "INTERNAL", `Hub ${code} not found`);
  };

  /**
   * POST /demo/flash-surge: `count` parallel bookings for the scenario truck T-SURGE
   * (DHK->KHL, the only chilled truck on that route). Each has its own shipmentRef and key.
   */
  app.post("/demo/flash-surge", async (req) => {
    const { count, pallets } = parseInput(FlashSurgeBody, req.body ?? {}, "flash-surge request");
    const before = (await allZones()).filter((z) => z.truckCode === SURGE_TRUCK);
    const zone = before[0];
    if (!zone) throw new AppError(404, "SCENARIO_NOT_FOUND", `Truck ${SURGE_TRUCK} not found`);

    const run = runId();
    const results = await Promise.all(
      Array.from({ length: count }, (_, i) =>
        call(
          "POST",
          "/bookings",
          {
            partnerId: "demo-surge",
            shipmentRef: `surge-${run}-${i + 1}`,
            pallets,
            ...CHILLED,
            spoilageWindowMinutes: 600,
            originHubId: zone.originHubId,
            destinationHubId: zone.destinationHubId,
          },
          { "idempotency-key": `surge-${run}-${i + 1}` },
        ),
      ),
    );

    const after = (await allZones()).filter((z) => z.truckCode === SURGE_TRUCK);
    const succeeded = results.filter((r) => r.status === 201);
    const rejected = results.filter((r) => r.status === 409 && r.body?.error === "INSUFFICIENT_CAPACITY");
    const errors = results.filter((r) => r.status !== 201 && !rejected.includes(r));
    const capacity = after.reduce((s, z) => s + z.capacity, 0);
    const reservedAfter = after.reduce((s, z) => s + z.reserved, 0);
    const invariants = (await call("GET", "/admin/invariants")).body;

    return {
      runId: run,
      truckCode: SURGE_TRUCK,
      route: `${zone.originCode}->${zone.destinationCode}`,
      requests: count,
      palletsPerRequest: pallets,
      succeeded: succeeded.length,
      rejected: rejected.length,
      errors: countBy(errors.map((r) => `${r.status} ${r.body?.error ?? "UNKNOWN"}`)),
      palletsBooked: succeeded.reduce((s, r) => s + (r.body?.pallets ?? 0), 0),
      zone: {
        capacity,
        reservedBefore: before.reduce((s, z) => s + z.reserved, 0),
        reservedAfter,
      },
      oversold: reservedAfter > capacity,
      invariants,
    };
  });

  /**
   * POST /demo/retry-storm: the SAME booking (same body, same Idempotency-Key) sent `count`
   * times in parallel. Exactly one booking must be created; the rest are replays.
   */
  app.post("/demo/retry-storm", async (req) => {
    const { count } = parseInput(RetryStormBody, req.body ?? {}, "retry-storm request");
    const zones = await allZones();
    const run = runId();
    const key = `retry-${run}`;
    const payload = {
      partnerId: "demo-retry",
      shipmentRef: `retry-${run}`,
      pallets: 1,
      ...CHILLED,
      spoilageWindowMinutes: 600,
      originHubId: hubId(zones, "DHK"),
      destinationHubId: hubId(zones, "CTG"),
    };
    // Free chilled space a DHK -> CTG booking could use right now (same rules as booking:
    // truck ACTIVE, still at its origin hub, zone temperature fits). 0 means "route full".
    const routeFreeBefore = zones
      .filter(
        (z) =>
          z.originHubId === payload.originHubId &&
          z.destinationHubId === payload.destinationHubId &&
          z.truckStatus === "ACTIVE" &&
          z.currentHubId === z.originHubId &&
          z.tempMin >= CHILLED.reqTempMin &&
          z.tempMax <= CHILLED.reqTempMax,
      )
      .reduce((s, z) => s + z.free, 0);
    const results = await Promise.all(
      Array.from({ length: count }, () => call("POST", "/bookings", payload, { "idempotency-key": key })),
    );

    const ok = results.filter((r) => r.status === 200 || r.status === 201);
    const created = results.filter((r) => r.status === 201);
    const replays = results.filter((r) => r.status === 200 && r.headers["idempotent-replayed"] === "true");
    const others = results.filter((r) => r.status !== 200 && r.status !== 201);
    return {
      runId: run,
      idempotencyKey: key,
      requests: count,
      route: "DHK → CTG",
      routeFreeBefore,
      capacityRejected: others.filter((r) => r.status === 409 && r.body?.error === "INSUFFICIENT_CAPACITY").length,
      bookingsCreated: created.length,
      replays: replays.length,
      otherStatuses: countBy(others.map((r) => `${r.status} ${r.body?.error ?? "UNKNOWN"}`)),
      distinctResponses: new Set(ok.map((r) => canonical(r.body))).size,
      shipmentId: (created[0] ?? ok[0])?.body?.shipmentId ?? null,
    };
  });

  /**
   * POST /demo/alert-storm: a failing sensor on T-B-SICK, in two waves.
   *   1. the SAME alert (one eventId) `count` times in parallel  -> stored once, rest replayed
   *   2. `count` DIFFERENT alerts for the same failure in parallel -> all stored, but still
   *      only one open incident per shipment on the truck.
   */
  app.post("/demo/alert-storm", async (req) => {
    const { count } = parseInput(AlertStormBody, req.body ?? {}, "alert-storm request");
    const truckId = (await allZones()).find((z) => z.truckCode === ALERT_TRUCK)?.truckId;
    if (truckId === undefined) throw new AppError(404, "SCENARIO_NOT_FOUND", `Truck ${ALERT_TRUCK} not found`);

    const openIncidents = async () =>
      ((await call("GET", "/incidents")).body.incidents as Array<{ truckId: number; status: string }>).filter(
        (i) => i.truckId === truckId && i.status !== "RESOLVED" && i.status !== "DISMISSED",
      ).length;
    const wave = async (eventId: (i: number) => string) => {
      const rs = await Promise.all(
        Array.from({ length: count }, (_, i) =>
          call("POST", "/alerts", { eventId: eventId(i), truckId, type: "COOLING_FAILURE" }),
        ),
      );
      return {
        sent: count,
        stored: rs.filter((r) => r.status === 201).length,
        replayed: rs.filter((r) => r.status === 200 && r.headers["idempotent-replayed"] === "true").length,
        errors: countBy(rs.filter((r) => r.status >= 300).map((r) => `${r.status} ${r.body?.error ?? "UNKNOWN"}`)),
      };
    };

    const run = runId();
    const openIncidentsBefore = await openIncidents();
    const sameAlert = await wave(() => `storm-${run}`);
    const differentAlerts = await wave((i) => `storm-${run}-${i + 1}`);
    const loaded = (await call("GET", "/admin/allocations")).body.allocations as Array<{ truckId: number }>;
    return {
      runId: run,
      truckCode: ALERT_TRUCK,
      shipmentsOnTruck: loaded.filter((a) => a.truckId === truckId).length,
      sameAlert,
      differentAlerts,
      openIncidentsBefore,
      openIncidentsAfter: await openIncidents(),
    };
  });

  /**
   * POST /demo/dual-approve: two operators (ops-A, ops-B) approve two DIFFERENT valid plans
   * of the same incident at the same time, both with the version they saw. One must win,
   * the other gets 409.
   */
  app.post("/demo/dual-approve", async (req) => {
    const { incidentId } = parseInput(DualApproveBody, req.body ?? {}, "dual-approve request");
    const inc = await call("GET", `/incidents/${incidentId}`);
    if (inc.status !== 200) {
      throw new AppError(inc.status, inc.body?.error ?? "INCIDENT_NOT_FOUND", inc.body?.message ?? "Incident not found");
    }
    const plans = (inc.body.plans as Array<{ id: number; status: string }>).filter((p) => p.status === "PROPOSED");
    if (plans.length < 2) {
      throw new AppError(409, "NEED_TWO_PROPOSED_PLANS", "The incident needs at least two PROPOSED plans", {
        incidentId,
        proposedPlans: plans.length,
        incidentStatus: inc.body.status,
      });
    }
    const version = inc.body.version as number;
    const auditBefore = (await call("GET", `/audit?incidentId=${incidentId}`)).body.entries as Array<{ id: number }>;
    const lastId = auditBefore.reduce((m, e) => Math.max(m, Number(e.id)), 0);

    const run = runId();
    const contenders = [
      { operator: "ops-A", planId: plans[0]!.id },
      { operator: "ops-B", planId: plans[1]!.id },
    ];
    const attempts = await Promise.all(
      contenders.map(async (c) => {
        const r = await call(
          "POST",
          `/incidents/${incidentId}/plans/${c.planId}/approve`,
          { expectedVersion: version },
          { "x-operator-id": c.operator, "idempotency-key": `dual-${run}-${c.operator}` },
        );
        return { ...c, status: r.status, body: r.body };
      }),
    );

    const auditAfter = (await call("GET", `/audit?incidentId=${incidentId}`)).body.entries as Array<{ id: number }>;
    const win = attempts.find((a) => a.status === 200);
    return {
      incidentId,
      expectedVersion: version,
      attempts,
      winner: win ? { operator: win.operator, planId: win.planId } : null,
      auditRows: auditAfter.filter((e) => Number(e.id) > lastId).reverse(),
    };
  });

  app.post("/demo/reset", async () => {
    await runTx(async (tx) => {
      // Serialize with other resets / the startup seed.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${SEED_LOCK_ID})`);
      // Global lock order: truck_zones -> trucks -> incidents -> rescue_plans.
      await tx.execute(sql`SELECT id FROM truck_zones ORDER BY id FOR UPDATE`);
      // NO KEY UPDATE: we only change non-key columns, and it does not clash with the
      // KEY SHARE lock a concurrent alert insert holds on its truck (no deadlock).
      await tx.execute(sql`SELECT id FROM trucks ORDER BY id FOR NO KEY UPDATE`);
      await tx.execute(sql`SELECT id FROM incidents ORDER BY id FOR UPDATE`);
      await tx.execute(sql`SELECT id FROM rescue_plans ORDER BY id FOR UPDATE`);

      const deleted: Record<string, number> = {};
      for (const table of [
        "rescue_plans",
        "incidents",
        "alerts",
        "idempotency_keys",
        "approval_idempotency_keys",
        "allocations",
        "shipments",
      ]) {
        const r = await tx.execute(sql.raw(`DELETE FROM ${table}`));
        deleted[table] = r.rowCount ?? 0;
      }

      await tx.execute(sql`UPDATE truck_zones SET reserved_pallets = 0, updated_at = now()`);
      await seedInto(tx, { restore: true });

      await auditSuccess(tx, {
        actor: "demo",
        action: "demo.reset",
        entityType: "system",
        entityId: null,
        details: { deleted },
      });
    });
    return { ok: true };
  });

  /**
   * POST /demo/audit-guard-check: proves audit_log is still append-only.
   * Tries an UPDATE and a DELETE on the newest audit row (each inside a SAVEPOINT) and
   * reports whether the DB refused them. The whole transaction is ALWAYS rolled back,
   * so even if the guard were broken nothing would change.
   */
  app.post("/demo/audit-guard-check", async () => {
    const client = await pool.connect();
    const attempt = async (stmt: string) => {
      await client.query("SAVEPOINT guard");
      try {
        const r = await client.query(stmt);
        await client.query("ROLLBACK TO SAVEPOINT guard");
        return { blocked: false, rowCount: r.rowCount, error: null as string | null };
      } catch (err) {
        await client.query("ROLLBACK TO SAVEPOINT guard");
        const e = err as { code?: string; message?: string };
        return { blocked: true, rowCount: 0, error: `${e.code}: ${e.message}` };
      }
    };
    try {
      await client.query("BEGIN");
      const rows = Number((await client.query("SELECT count(*) AS n FROM audit_log")).rows[0].n);
      const target = "(SELECT max(id) FROM audit_log)";
      const update = await attempt(`UPDATE audit_log SET actor = 'tampered' WHERE id = ${target}`);
      const del = await attempt(`DELETE FROM audit_log WHERE id = ${target}`);
      return { auditRows: rows, update, delete: del, ok: rows > 0 && update.blocked && del.blocked };
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });
}
