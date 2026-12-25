import { sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { runTx } from "../db/tx.js";
import { AppError } from "../http/errors.js";
import { auditInTx } from "../audit.js";
import { loadRescueContext } from "../rescue/context.js";
import { PLANNERS } from "../rescue/planners.js";
import { PlannerOutput, TRANSFER_MINUTES, type PlanProposal, type ValidationResult } from "../rescue/types.js";
import { validatePlan } from "../rescue/validator.js";
import { CLOSED_INCIDENT, canTransition, transitionIncident, type IncidentStatus } from "./state.js";

export type StoredPlan = {
  planId: number;
  status: "PROPOSED" | "REJECTED";
  moves: PlanProposal["moves"];
  validation: ValidationResult;
};

export type ProposeResponse = {
  incidentId: number;
  planner: string;
  incidentStatus: string;
  escalationReason: string | null;
  plans: StoredPlan[];
};

/**
 * Run a planner for one incident and store what it proposes.
 *
 * 1. Read the incident context and run the planner OUTSIDE any transaction: a slow
 *    (AI) planner must never hold row locks.
 * 2. Zod-parse the planner output (shape). Malformed -> 502, nothing stored.
 * 3. In ONE transaction: lock the incident, re-read the context (fresh numbers), run the
 *    deterministic validator, store each plan as PROPOSED (valid) or REJECTED (with its
 *    reason codes), move the incident through its state machine, write audit rows.
 *
 * NOTE: a PROPOSED plan does NOT reserve capacity on the rescue truck. A proposal is only
 * a suggestion that may never be approved, and several competing plans may exist for one
 * incident; reserving for each would lock scarce cold space away from real bookings.
 * Capacity is taken only at approval time (M4), which must re-validate the plan under
 * truck_zones locks, exactly like a booking does.
 */
export async function proposeRescue(incidentId: number, plannerName: string): Promise<ProposeResponse> {
  const planner = PLANNERS[plannerName];
  if (!planner) {
    throw new AppError(400, "VALIDATION_ERROR", `Unknown planner '${plannerName}'`, {
      allowed: Object.keys(PLANNERS),
    });
  }

  const before = await loadRescueContext(db, incidentId);
  if (!before) throw new AppError(404, "INCIDENT_NOT_FOUND", `Incident ${incidentId} not found`);
  if (CLOSED_INCIDENT.includes(before.head.status)) {
    throw new AppError(409, "INCIDENT_CLOSED", `Incident is ${before.head.status}`);
  }

  // Untrusted: whatever the planner returned is checked for shape first.
  const raw = await planner.propose(before.ctx);
  const parsed = PlannerOutput.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(502, "PLANNER_OUTPUT_INVALID", "Planner returned a malformed plan", {
      issues: parsed.error.issues.slice(0, 5).map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  const proposals = parsed.data;

  return runTx(async (tx) => {
    // Lock order: truck_zones -> trucks -> incidents -> rescue_plans. We take no zone or
    // truck locks here (nothing is reserved), so the incident is our first lock.
    const locked = (
      await tx.execute<{ status: string }>(sql`
        SELECT status FROM incidents WHERE id = ${incidentId} FOR NO KEY UPDATE`)
    ).rows[0];
    if (!locked) throw new AppError(404, "INCIDENT_NOT_FOUND", `Incident ${incidentId} not found`);
    if (CLOSED_INCIDENT.includes(locked.status)) {
      throw new AppError(409, "INCIDENT_CLOSED", `Incident is ${locked.status}`);
    }

    // Validate against data read NOW, not against what the planner saw.
    const fresh = (await loadRescueContext(tx, incidentId))!;

    const plans: StoredPlan[] = [];
    for (const p of proposals) {
      const validation = validatePlan(p, fresh.ctx);
      const status = validation.ok ? "PROPOSED" : "REJECTED";
      const ins = await tx.execute<{ id: number }>(sql`
        INSERT INTO rescue_plans (incident_id, source, status, moves, validation, created_by)
        VALUES (${incidentId}, 'PLANNER', ${status}, ${JSON.stringify(p.moves)}::jsonb,
                ${JSON.stringify({ ...validation, planner: planner.name, score: p.score ?? null, rationale: p.rationale ?? null })}::jsonb,
                ${`planner:${planner.name}`})
        RETURNING id`);
      const planId = ins.rows[0]!.id;
      plans.push({ planId, status, moves: p.moves, validation });

      // The stored REJECTED plan is the committed fact, so its audit row (outcome FAILED)
      // belongs in the same transaction.
      await auditInTx(tx, {
        actor: `planner:${planner.name}`,
        action: validation.ok ? "rescue_plan.propose" : "rescue_plan.reject",
        entityType: "rescue_plan",
        entityId: String(planId),
        outcome: validation.ok ? "SUCCESS" : "FAILED",
        details: { incidentId, moves: p.moves, reasons: validation.reasons, details: validation.details },
      });
    }

    // Incident state machine.
    let next: IncidentStatus | null = null;
    let escalationReason: string | null = null;
    if (plans.some((p) => p.status === "PROPOSED")) {
      next = "PLAN_PROPOSED";
    } else if (planner.name === "local") {
      next = "ESCALATED";
      escalationReason =
        plans.length === 0
          ? `NO_FEASIBLE_RESCUE: ACTIVE and STANDBY trucks together have no fitting space for ${fresh.ctx.distressed.pallets} pallets ` +
            `that can deliver within ${fresh.ctx.minutesRemaining} min (travel + ${TRANSFER_MINUTES} min transfer + travel to the destination)`
          : `LOCAL_PLAN_REJECTED: ${[...new Set(plans.flatMap((p) => p.validation.reasons))].join(",")}`;
    }

    if (next && canTransition(locked.status, next)) {
      await transitionIncident(tx, incidentId, locked.status, next, escalationReason);
      await auditInTx(tx, {
        actor: `planner:${planner.name}`,
        action: next === "ESCALATED" ? "incident.escalate" : "incident.plan_proposed",
        entityType: "incident",
        entityId: String(incidentId),
        outcome: "SUCCESS",
        details: { from: locked.status, to: next, escalationReason },
      });
    } else {
      next = null;
    }

    return {
      incidentId,
      planner: planner.name,
      incidentStatus: next ?? locked.status,
      escalationReason: next === "ESCALATED" ? escalationReason : null,
      plans,
    };
  });
}

/**
 * Try again for every emergency that had no rescue: trucks get free space or come back into
 * service later. Finding nothing changes nothing (ESCALATED stays ESCALATED, no audit row);
 * finding a plan moves the incident to PLAN_PROPOSED, and a person still has to approve it.
 */
export async function retryEscalated(onError: (err: unknown, incidentId: number) => void): Promise<void> {
  const open = await db.execute<{ id: number }>(sql`
    SELECT id FROM incidents WHERE status = 'ESCALATED' AND deadline_at > now() ORDER BY deadline_at`);
  for (const i of open.rows) {
    // One failing incident (e.g. closed a moment ago) must not stop the others.
    await proposeRescue(i.id, "local").catch((err) => onError(err, i.id));
  }
}

const INCIDENT_SELECT = sql`
  SELECT i.id, i.status, i.version, i.deadline_at AS "deadlineAt",
         GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (i.deadline_at - now())) / 60))::int AS "minutesRemaining",
         i.escalation_reason AS "escalationReason", i.created_at AS "createdAt", i.updated_at AS "updatedAt",
         al.id AS "alertId", al.event_id AS "eventId", al.type AS "alertType",
         a.id AS "allocationId", a.pallets, a.status AS "allocationStatus",
         s.id AS "shipmentId", s.partner_id AS "partnerId", s.shipment_ref AS "shipmentRef",
         s.req_temp_min AS "reqTempMin", s.req_temp_max AS "reqTempMax", s.status AS "shipmentStatus",
         s.destination_hub_id AS "destinationHubId",
         z.id AS "zoneId", z.code AS "zoneCode", t.id AS "truckId", t.code AS "truckCode", t.status AS "truckStatus",
         h.name AS "hubName",
         (SELECT count(*)::int FROM rescue_plans p WHERE p.incident_id = i.id) AS "planCount"
  FROM incidents i
  JOIN alerts al ON al.id = i.alert_id
  JOIN allocations a ON a.id = i.allocation_id
  JOIN shipments s ON s.id = a.shipment_id
  JOIN truck_zones z ON z.id = a.truck_zone_id
  JOIN trucks t ON t.id = z.truck_id
  JOIN hubs h ON h.id = COALESCE(t.current_hub_id, t.origin_hub_id)`;

export async function listIncidents(): Promise<unknown[]> {
  return (await db.execute(sql`${INCIDENT_SELECT} ORDER BY i.id DESC`)).rows;
}

export async function getIncident(id: number): Promise<unknown | null> {
  const inc = (await db.execute(sql`${INCIDENT_SELECT} WHERE i.id = ${id}`)).rows[0];
  if (!inc) return null;
  const plans = await db.execute(sql`
    SELECT id, status, version, source, created_by AS "createdBy", moves,
           validation, validation->'reasons' AS "reasonCodes",
           decided_by AS "decidedBy", decided_at AS "decidedAt", created_at AS "createdAt"
    FROM rescue_plans WHERE incident_id = ${id} ORDER BY id`);
  return { ...inc, plans: plans.rows };
}
