import { sql } from "drizzle-orm";
import type { Tx } from "../db/client.js";
import { runTx, pgError, PG } from "../db/tx.js";
import { AppError } from "../http/errors.js";
import { auditInTx, auditSuccess } from "../audit.js";
import { loadRescueContext } from "../rescue/context.js";
import { PlanProposal, TRANSFER_MINUTES, type ValidationResult } from "../rescue/types.js";
import { validatePlan } from "../rescue/validator.js";
import { APPROVE_FROM, DISMISS_FROM, OVERRIDE_FROM, type IncidentStatus } from "../incidents/state.js";
import { auditDepart, idList } from "../trucks/service.js";
import { approveHash, type OverrideBody } from "./schema.js";

type Move = PlanProposal["moves"][number];

export type RescueResponse = {
  incidentId: number;
  planId: number;
  source: "PLANNER" | "MANUAL";
  planStatus: "APPROVED";
  incidentStatus: "RESOLVED";
  incidentVersion: number;
  shipmentId: number;
  shipmentStatus: "RESCUED";
  releasedAllocationId: number;
  fromZoneId: number;
  newAllocations: Array<{ allocationId: number; truckId: number; zoneId: number; pallets: number }>;
  supersededPlanIds: number[];
  approvedBy: string;
};

export type ApproveResult =
  | { kind: "approved"; status: 200; body: RescueResponse }
  | { kind: "replayed"; status: 200; body: unknown };

export type OverrideResult =
  | { kind: "approved"; status: 200; body: RescueResponse }
  | { kind: "rejected"; status: 422; body: unknown };

type LockedIncident = { id: number; status: string; version: number; allocationId: number };
type LockedPlan = { id: number; status: string; source: "PLANNER" | "MANUAL"; moves: unknown };

const actorOf = (operator: string) => `operator:${operator}`;

// ---------- errors ----------

/** 409 REJECTED_CONFLICT carrying the incident's CURRENT state (read under our lock). */
async function conflict(tx: Tx, incidentId: number, message: string): Promise<AppError> {
  const cur = (
    await tx.execute<{ status: string; version: number; approved_plan_id: number | null }>(sql`
      SELECT i.status, i.version,
             (SELECT p.id FROM rescue_plans p WHERE p.incident_id = i.id AND p.status = 'APPROVED') AS approved_plan_id
      FROM incidents i WHERE i.id = ${incidentId}`)
  ).rows[0];
  return new AppError(409, "REJECTED_CONFLICT", message, {
    incidentId,
    currentVersion: cur?.version ?? null,
    currentStatus: cur?.status ?? null,
    approvedPlanId: cur?.approved_plan_id ?? null,
  });
}

function stale(incidentId: number, planId: number | null, v: ValidationResult): AppError {
  return new AppError(409, "PLAN_STALE", "Plan is no longer valid against the current state", {
    incidentId,
    planId,
    reasons: v.reasons,
    details: v.details,
  });
}

// ---------- locking (CLAUDE.md order: truck_zones -> trucks -> incidents -> rescue_plans) ----------

/**
 * 1. Unlocked read: which zones are involved (the at-risk allocation's zone + plan targets).
 * 2. Lock those zones (ascending id), then their trucks (ascending id, FOR NO KEY UPDATE:
 *    a status change such as an alert making a rescue truck DEGRADED must wait for us, and
 *    commitPlan sends the rescue trucks off),
 *    then the incident, then all plans of the incident.
 */
async function lockForRescue(
  tx: Tx,
  incidentId: number,
  moves: Move[],
): Promise<{ incident: LockedIncident; plans: LockedPlan[]; sourceZoneId: number }> {
  const head = (
    await tx.execute<{ zone_id: number }>(sql`
      SELECT a.truck_zone_id AS zone_id
      FROM incidents i JOIN allocations a ON a.id = i.allocation_id
      WHERE i.id = ${incidentId}`)
  ).rows[0];
  if (!head) throw new AppError(404, "INCIDENT_NOT_FOUND", `Incident ${incidentId} not found`);

  const zoneIds = [...new Set([head.zone_id, ...moves.map((m) => m.toZoneId)])].sort((a, b) => a - b);
  const zones = await tx.execute<{ id: number; truck_id: number }>(sql`
    SELECT id, truck_id FROM truck_zones
    WHERE id IN (${sql.join(zoneIds.map((z) => sql`${z}`), sql`, `)})
    ORDER BY id
    FOR UPDATE`);

  const truckIds = [...new Set(zones.rows.map((z) => z.truck_id))].sort((a, b) => a - b);
  if (truckIds.length > 0) {
    await tx.execute(sql`
      SELECT id FROM trucks
      WHERE id IN (${sql.join(truckIds.map((t) => sql`${t}`), sql`, `)})
      ORDER BY id
      FOR NO KEY UPDATE`);
  }

  const incident = (
    await tx.execute<LockedIncident>(sql`
      SELECT id, status, version, allocation_id AS "allocationId"
      FROM incidents WHERE id = ${incidentId}
      FOR NO KEY UPDATE`)
  ).rows[0];
  if (!incident) throw new AppError(404, "INCIDENT_NOT_FOUND", `Incident ${incidentId} not found`);

  const plans = (
    await tx.execute<LockedPlan>(sql`
      SELECT id, status, source, moves FROM rescue_plans
      WHERE incident_id = ${incidentId}
      ORDER BY id
      FOR UPDATE`)
  ).rows;

  return { incident, plans, sourceZoneId: head.zone_id };
}

/** Optimistic check under lock: the version/status the dispatcher saw must still be current. */
async function checkVersion(
  tx: Tx,
  incident: LockedIncident,
  expectedVersion: number,
  allowedFrom: readonly IncidentStatus[],
): Promise<void> {
  if (incident.version !== expectedVersion) {
    throw await conflict(tx, incident.id, `Incident changed: expected version ${expectedVersion}, it is ${incident.version}`);
  }
  if (!allowedFrom.includes(incident.status as IncidentStatus)) {
    throw await conflict(tx, incident.id, `Incident is ${incident.status}`);
  }
}

/** Re-validate a plan with the SAME validator against state read now, under our locks. */
async function revalidate(tx: Tx, incidentId: number, moves: unknown): Promise<{ plan: PlanProposal; v: ValidationResult }> {
  // Stored moves are planner output too: still untrusted, so Zod-parse them again.
  const parsed = PlanProposal.safeParse({ moves });
  if (!parsed.success) {
    throw new AppError(409, "PLAN_STALE", "Stored plan is malformed", { incidentId, reasons: ["MALFORMED_PLAN"] });
  }
  const fresh = await loadRescueContext(tx, incidentId);
  if (!fresh) throw new AppError(404, "INCIDENT_NOT_FOUND", `Incident ${incidentId} not found`);
  return { plan: parsed.data, v: validatePlan(parsed.data, fresh.ctx) };
}

/** Take the at-risk pallets off the broken truck: allocation RELEASED, zone space freed. */
async function releaseAtRisk(tx: Tx, incident: LockedIncident, sourceZoneId: number) {
  const released = (
    await tx.execute<{ shipment_id: number; pallets: number; truck_zone_id: number }>(sql`
      UPDATE allocations SET status = 'RELEASED', released_at = now()
      WHERE id = ${incident.allocationId} AND status = 'ACTIVE'
      RETURNING shipment_id, pallets, truck_zone_id`)
  ).rows[0];
  if (!released || released.truck_zone_id !== sourceZoneId) {
    throw await conflict(tx, incident.id, "At-risk allocation is no longer active");
  }
  await tx.execute(sql`
    UPDATE truck_zones SET reserved_pallets = reserved_pallets - ${released.pallets}, updated_at = now()
    WHERE id = ${released.truck_zone_id}`);
  return released;
}

// ---------- the shared approve logic ----------

/**
 * Commit one plan. Caller has already taken the locks (lockForRescue). Used by both
 * approve and override, so a manual plan goes through exactly the same steps.
 */
async function commitPlan(
  tx: Tx,
  args: {
    incident: LockedIncident;
    plan: LockedPlan;
    sourceZoneId: number;
    expectedVersion: number;
    allowedFrom: readonly IncidentStatus[];
    operator: string;
    action: string;
    idempotencyKey?: string | null;
  },
): Promise<RescueResponse> {
  const { incident, plan, operator } = args;

  // 1. Version + status, and the plan must still be open.
  await checkVersion(tx, incident, args.expectedVersion, args.allowedFrom);
  if (plan.status !== "PROPOSED") {
    throw await conflict(tx, incident.id, `Plan ${plan.id} is ${plan.status}`);
  }

  // 2. Re-validate on fresh, locked data. Invalid -> PLAN_STALE, nothing moves.
  const { plan: parsed, v } = await revalidate(tx, incident.id, plan.moves);
  if (!v.ok) throw stale(incident.id, plan.id, v);

  // 3. Claim the incident: conditional UPDATE. 0 rows -> someone else won.
  const claimed = await tx.execute<{ version: number }>(sql`
    UPDATE incidents
    SET status = 'RESOLVED', version = version + 1, closed_at = now(), updated_at = now(),
        escalation_reason = NULL
    WHERE id = ${incident.id} AND version = ${args.expectedVersion} AND status = ${incident.status}
    RETURNING version`);
  if (claimed.rows.length !== 1) throw await conflict(tx, incident.id, "Incident was changed by someone else");
  const newVersion = claimed.rows[0]!.version;

  // 4. Move the pallets: release the at-risk allocation, then reserve on the rescue zone(s).
  const released = await releaseAtRisk(tx, incident, args.sourceZoneId);

  const newAllocations: RescueResponse["newAllocations"] = [];
  for (const m of parsed.moves) {
    // The CHECK (reserved <= capacity) is the last safety net behind the validator.
    await tx.execute(sql`
      UPDATE truck_zones SET reserved_pallets = reserved_pallets + ${m.pallets}, updated_at = now()
      WHERE id = ${m.toZoneId}`);
    const a = await tx.execute<{ id: number }>(sql`
      INSERT INTO allocations (shipment_id, truck_zone_id, pallets)
      VALUES (${released.shipment_id}, ${m.toZoneId}, ${m.pallets})
      RETURNING id`);
    newAllocations.push({ allocationId: a.rows[0]!.id, truckId: m.toTruckId, zoneId: m.toZoneId, pallets: m.pallets });
  }

  await sendRescueTrucks(tx, operator, released.truck_zone_id, [...new Set(parsed.moves.map((m) => m.toTruckId))]);

  // 5. Plan state machine: this one PROPOSED -> APPROVED, the others PROPOSED -> SUPERSEDED.
  //    The partial UNIQUE index rescue_plans_one_approved_per_incident backs this up.
  const approved = await tx.execute(sql`
    UPDATE rescue_plans
    SET status = 'APPROVED', version = version + 1, decided_by = ${actorOf(operator)}, decided_at = now(), updated_at = now()
    WHERE id = ${plan.id} AND status = 'PROPOSED'`);
  if ((approved.rowCount ?? 0) !== 1) throw await conflict(tx, incident.id, `Plan ${plan.id} is no longer PROPOSED`);
  const superseded = await tx.execute<{ id: number }>(sql`
    UPDATE rescue_plans
    SET status = 'SUPERSEDED', version = version + 1, decided_by = ${actorOf(operator)}, decided_at = now(), updated_at = now()
    WHERE incident_id = ${incident.id} AND status = 'PROPOSED' AND id <> ${plan.id}
    RETURNING id`);
  const supersededPlanIds = superseded.rows.map((r) => r.id).sort((a, b) => a - b);

  // 6. Shipment state machine: AT_RISK -> RESCUED (already RESCUED by a sibling incident is fine).
  const ship = await tx.execute(sql`
    UPDATE shipments SET status = 'RESCUED', updated_at = now()
    WHERE id = ${released.shipment_id} AND status = 'AT_RISK'`);
  if ((ship.rowCount ?? 0) === 0) {
    const cur = (
      await tx.execute<{ status: string }>(sql`SELECT status FROM shipments WHERE id = ${released.shipment_id}`)
    ).rows[0];
    if (cur?.status !== "RESCUED") throw await conflict(tx, incident.id, `Shipment is ${cur?.status}`);
  }

  const body: RescueResponse = {
    incidentId: incident.id,
    planId: plan.id,
    source: plan.source,
    planStatus: "APPROVED",
    incidentStatus: "RESOLVED",
    incidentVersion: newVersion,
    shipmentId: released.shipment_id,
    shipmentStatus: "RESCUED",
    releasedAllocationId: incident.allocationId,
    fromZoneId: released.truck_zone_id,
    newAllocations,
    supersededPlanIds,
    approvedBy: operator,
  };

  // 7. Success audit row, SAME transaction as the change.
  await auditSuccess(tx, {
    actor: actorOf(operator),
    action: args.action,
    entityType: "incident",
    entityId: String(incident.id),
    details: {
      operatorId: operator,
      incidentId: incident.id,
      planId: plan.id,
      source: plan.source,
      fromVersion: args.expectedVersion,
      toVersion: newVersion,
      moves: parsed.moves,
      releasedAllocationId: incident.allocationId,
      newAllocations,
      supersededPlanIds,
      idempotencyKey: args.idempotencyKey ?? null,
    },
  });
  return body;
}

/**
 * The rescue trucks leave at once. Their new ETA is the time the validator checked: drive to
 * the broken truck + transfer + drive on. A STANDBY truck becomes a normal ACTIVE one and
 * takes over the broken truck's route.
 */
async function sendRescueTrucks(tx: Tx, operator: string, fromZoneId: number, truckIds: number[]): Promise<void> {
  const sick = sql`(
    SELECT COALESCE(t.current_hub_id, t.origin_hub_id) AS hub_id, t.destination_hub_id
    FROM truck_zones z JOIN trucks t ON t.id = z.truck_id WHERE z.id = ${fromZoneId}) sick`;
  await tx.execute(sql`
    UPDATE trucks r
    SET updated_at = now(),
        eta_at = now() + make_interval(mins => ${TRANSFER_MINUTES}
          + COALESCE((SELECT minutes FROM travel_times
                      WHERE from_hub_id = COALESCE(r.current_hub_id, r.origin_hub_id) AND to_hub_id = sick.hub_id), 0)
          + COALESCE((SELECT minutes FROM travel_times WHERE from_hub_id = sick.hub_id AND to_hub_id = sick.destination_hub_id), 0))
    FROM ${sick}
    WHERE r.id IN (${idList(truckIds)})`);
  // After the ETA: that one needs the hub where the STANDBY truck was waiting.
  await tx.execute(sql`
    UPDATE trucks r
    SET status = 'ACTIVE', origin_hub_id = sick.hub_id, destination_hub_id = sick.destination_hub_id, updated_at = now()
    FROM ${sick}
    WHERE r.id IN (${idList(truckIds)}) AND r.status = 'STANDBY'`);
  const gone = await tx.execute<{ id: number; code: string }>(sql`
    UPDATE trucks SET current_hub_id = NULL, updated_at = now()
    WHERE id IN (${idList(truckIds)}) AND status = 'ACTIVE' AND current_hub_id IS NOT NULL
    RETURNING id, code`);
  await auditDepart(tx, actorOf(operator), "RESCUE", gone.rows);
}

/** Map a unique-index hit (second APPROVED plan) to a normal conflict. Defense in depth. */
async function guardUnique<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    const { code, constraint } = pgError(err);
    if (code === PG.UNIQUE_VIOLATION && constraint === "rescue_plans_one_approved_per_incident") {
      throw new AppError(409, "REJECTED_CONFLICT", "Incident already has an APPROVED plan");
    }
    throw err;
  }
}

// ---------- POST /incidents/:id/plans/:planId/approve ----------

export function approvePlan(
  incidentId: number,
  planId: number,
  expectedVersion: number,
  operator: string,
  idempotencyKey: string | undefined,
): Promise<ApproveResult> {
  return guardUnique(() =>
    runTx(async (tx) => {
      // Idempotency key claim, same transaction. A parallel request with the same key waits
      // here until we finish; if we roll back (409) the key is not stored.
      let keyId: number | null = null;
      if (idempotencyKey) {
        const hash = approveHash(incidentId, planId, expectedVersion);
        const ins = await tx.execute<{ id: number }>(sql`
          INSERT INTO approval_idempotency_keys (key, incident_id, request_hash, response_status, response_body)
          VALUES (${idempotencyKey}, ${incidentId}, ${hash}, 0, '{}'::jsonb)
          ON CONFLICT (key) DO NOTHING
          RETURNING id`);
        if (ins.rows.length === 0) {
          const row = (
            await tx.execute<{ request_hash: string; response_status: number; response_body: unknown }>(sql`
              SELECT request_hash, response_status, response_body FROM approval_idempotency_keys
              WHERE key = ${idempotencyKey}`)
          ).rows[0];
          if (!row || row.response_status === 0) {
            throw new AppError(503, "BUSY", "Please retry", undefined, { "Retry-After": "1" });
          }
          if (row.request_hash !== hash) {
            throw new AppError(422, "IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used with a different request");
          }
          return { kind: "replayed", status: 200, body: row.response_body };
        }
        keyId = ins.rows[0]!.id;
      }

      // Which zones does this plan touch? (unlocked read; re-read under lock below)
      const pre = (
        await tx.execute<{ moves: unknown }>(sql`
          SELECT moves FROM rescue_plans WHERE id = ${planId} AND incident_id = ${incidentId}`)
      ).rows[0];
      if (!pre) throw new AppError(404, "PLAN_NOT_FOUND", `Plan ${planId} not found for incident ${incidentId}`);
      const preMoves = PlanProposal.safeParse({ moves: pre.moves });

      const locked = await lockForRescue(tx, incidentId, preMoves.success ? preMoves.data.moves : []);
      const plan = locked.plans.find((p) => p.id === planId)!;

      const body = await commitPlan(tx, {
        ...locked,
        plan,
        expectedVersion,
        allowedFrom: APPROVE_FROM,
        operator,
        action: "rescue_plan.approve",
        idempotencyKey: idempotencyKey ?? null,
      });

      if (keyId !== null) {
        await tx.execute(sql`
          UPDATE approval_idempotency_keys SET response_status = 200, response_body = ${JSON.stringify(body)}::jsonb
          WHERE id = ${keyId}`);
      }
      return { kind: "approved", status: 200, body };
    }),
  );
}

// ---------- POST /incidents/:id/override ----------

export function overridePlan(incidentId: number, req: OverrideBody, operator: string): Promise<OverrideResult> {
  return guardUnique(() =>
    runTx(async (tx) => {
      const zone = (
        await tx.execute<{ truck_id: number }>(sql`SELECT truck_id FROM truck_zones WHERE id = ${req.targetTruckZoneId}`)
      ).rows[0];
      if (!zone) throw new AppError(404, "ZONE_NOT_FOUND", `Truck zone ${req.targetTruckZoneId} not found`);
      const moves: Move[] = [{ toTruckId: zone.truck_id, toZoneId: req.targetTruckZoneId, pallets: req.pallets }];

      const locked = await lockForRescue(tx, incidentId, moves);
      await checkVersion(tx, locked.incident, req.expectedVersion, OVERRIDE_FROM);

      // Same validator as the planner path.
      const { v } = await revalidate(tx, incidentId, moves);
      const status = v.ok ? "PROPOSED" : "REJECTED";
      const ins = await tx.execute<{ id: number }>(sql`
        INSERT INTO rescue_plans (incident_id, source, status, moves, validation, created_by, decided_by, decided_at)
        VALUES (${incidentId}, 'MANUAL', ${status}, ${JSON.stringify(moves)}::jsonb, ${JSON.stringify(v)}::jsonb,
                ${actorOf(operator)},
                ${v.ok ? null : actorOf(operator)}, ${v.ok ? null : sql`now()`})
        RETURNING id`);
      const planId = ins.rows[0]!.id;

      if (!v.ok) {
        // The REJECTED plan is the committed fact, so its audit row goes in this transaction.
        await auditInTx(tx, {
          actor: actorOf(operator),
          action: "rescue_plan.override",
          entityType: "incident",
          entityId: String(incidentId),
          outcome: "REJECTED",
          details: { operatorId: operator, incidentId, planId, source: "MANUAL", moves, reasons: v.reasons, details: v.details },
        });
        return {
          kind: "rejected",
          status: 422,
          body: {
            error: "PLAN_INVALID",
            message: "Manual plan failed validation",
            details: { incidentId, planId, planStatus: "REJECTED", reasons: v.reasons, details: v.details },
          },
        };
      }

      const body = await commitPlan(tx, {
        ...locked,
        plan: { id: planId, status: "PROPOSED", source: "MANUAL", moves },
        expectedVersion: req.expectedVersion,
        allowedFrom: OVERRIDE_FROM,
        operator,
        action: "rescue_plan.override",
      });
      return { kind: "approved", status: 200, body };
    }),
  );
}

// ---------- POST /incidents/:id/dismiss ----------

/**
 * No truck can help and the cargo was taken to a cold store: close the emergency by hand.
 * The pallets leave the network, so their space is freed; otherwise the next alert of the
 * broken truck would open the same emergency again. Same locks and version check as approve,
 * so a dismiss and an approve of one incident can never both win.
 */
export function dismissIncident(incidentId: number, expectedVersion: number, operator: string) {
  return runTx(async (tx) => {
    const { incident, sourceZoneId } = await lockForRescue(tx, incidentId, []);
    await checkVersion(tx, incident, expectedVersion, DISMISS_FROM);

    const closed = await tx.execute<{ version: number }>(sql`
      UPDATE incidents
      SET status = 'DISMISSED', version = version + 1, closed_at = now(), updated_at = now()
      WHERE id = ${incidentId} AND version = ${expectedVersion} AND status = ${incident.status}
      RETURNING version`);
    if (closed.rows.length !== 1) throw await conflict(tx, incidentId, "Incident was changed by someone else");

    const released = await releaseAtRisk(tx, incident, sourceZoneId);
    await tx.execute(sql`
      UPDATE rescue_plans
      SET status = 'SUPERSEDED', version = version + 1, decided_by = ${actorOf(operator)}, decided_at = now(), updated_at = now()
      WHERE incident_id = ${incidentId} AND status = 'PROPOSED'`);

    // Lock the shipment first: two parts of one split shipment may be closed at the same time,
    // and the second one has to see that nothing is left on any truck.
    await tx.execute(sql`SELECT id FROM shipments WHERE id = ${released.shipment_id} FOR NO KEY UPDATE`);
    await tx.execute(sql`
      UPDATE shipments SET status = 'CANCELLED', updated_at = now()
      WHERE id = ${released.shipment_id} AND status IN ('AT_RISK', 'RESCUED')
        AND NOT EXISTS (SELECT 1 FROM allocations a WHERE a.shipment_id = ${released.shipment_id} AND a.status = 'ACTIVE')`);

    const body = {
      incidentId,
      incidentStatus: "DISMISSED" as const,
      incidentVersion: closed.rows[0]!.version,
      shipmentId: released.shipment_id,
      pallets: released.pallets,
      dismissedBy: operator,
    };
    await auditSuccess(tx, {
      actor: actorOf(operator),
      action: "incident.dismiss",
      entityType: "incident",
      entityId: String(incidentId),
      details: { ...body, operatorId: operator, from: incident.status, releasedAllocationId: incident.allocationId },
    });
    return body;
  });
}
