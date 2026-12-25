import type { FastifyInstance, FastifyRequest } from "fastify";
import { sql } from "drizzle-orm";
import { db } from "../db/client.js";
import { AppError, parseInput } from "../http/errors.js";
import { auditFailure } from "../audit.js";
import { operatorOf, rawOperator } from "../http/operator.js";
import {
  ApproveBody,
  ApproveParams,
  AuditQuery,
  DismissBody,
  IdempotencyKeyHeader,
  IncidentParams,
  OverrideBody,
} from "./schema.js";
import { approvePlan, dismissIncident, overridePlan } from "./service.js";

/** Outcome of a failed attempt, for the audit row written in a SEPARATE transaction. */
function failureOutcome(err: unknown): "REJECTED_CONFLICT" | "PLAN_STALE" | "CONFLICT" | "FAILED" {
  if (!(err instanceof AppError)) return "FAILED";
  if (err.code === "REJECTED_CONFLICT") return "REJECTED_CONFLICT";
  if (err.code === "PLAN_STALE") return "PLAN_STALE";
  if (err.code === "IDEMPOTENCY_KEY_REUSED") return "CONFLICT";
  return "FAILED";
}

async function auditAttemptFailure(
  req: FastifyRequest,
  action: string,
  source: "PLANNER" | "MANUAL" | null,
  err: unknown,
  extra: Record<string, unknown>,
): Promise<void> {
  const params = req.params as Record<string, unknown>;
  const operator = rawOperator(req)?.trim().slice(0, 100) || null;
  const appErr = err instanceof AppError ? err : null;
  const incidentId = Number(params?.id);
  await auditFailure(
    {
      actor: operator ? `operator:${operator}` : "operator:unknown",
      action,
      entityType: "incident",
      entityId: typeof params?.id === "string" ? params.id : null,
      outcome: failureOutcome(err),
      details: {
        operatorId: operator,
        incidentId: Number.isFinite(incidentId) ? incidentId : null,
        source,
        reason: appErr?.code ?? "INTERNAL",
        status: appErr?.status ?? 500,
        ...extra,
        ...(appErr?.details ? { error: appErr.details } : {}),
      },
    },
    req.log,
  );
}

export async function approvalRoutes(app: FastifyInstance): Promise<void> {
  app.post("/incidents/:id/plans/:planId/approve", async (req, reply) => {
    const raw = req.body as Record<string, unknown> | undefined;
    const rawParams = req.params as Record<string, unknown>;
    try {
      const operator = operatorOf(req);
      const key = parseInput(IdempotencyKeyHeader, req.headers["idempotency-key"], "Idempotency-Key header");
      const { id, planId } = parseInput(ApproveParams, req.params, "path");
      const { expectedVersion } = parseInput(ApproveBody, raw, "approve request");

      const result = await approvePlan(id, planId, expectedVersion, operator, key);
      if (result.kind === "replayed") reply.header("Idempotent-Replayed", "true");
      return reply.status(result.status).send(result.body);
    } catch (err) {
      await auditAttemptFailure(req, "rescue_plan.approve", "PLANNER", err, {
        planId: Number(rawParams?.planId) || null,
        expectedVersion: raw?.expectedVersion ?? null,
        idempotencyKey: req.headers["idempotency-key"] ?? null,
      });
      throw err;
    }
  });

  app.post("/incidents/:id/override", async (req, reply) => {
    const raw = req.body as Record<string, unknown> | undefined;
    try {
      const operator = operatorOf(req);
      const { id } = parseInput(IncidentParams, req.params, "path");
      const body = parseInput(OverrideBody, raw, "override request");

      const result = await overridePlan(id, body, operator);
      return reply.status(result.status).send(result.body);
    } catch (err) {
      await auditAttemptFailure(req, "rescue_plan.override", "MANUAL", err, { request: raw ?? null });
      throw err;
    }
  });

  // The cargo was taken to a cold store: close the emergency without a rescue truck.
  app.post("/incidents/:id/dismiss", async (req) => {
    const raw = req.body as Record<string, unknown> | undefined;
    try {
      const operator = operatorOf(req);
      const { id } = parseInput(IncidentParams, req.params, "path");
      const { expectedVersion } = parseInput(DismissBody, raw, "dismiss request");
      return await dismissIncident(id, expectedVersion, operator);
    } catch (err) {
      await auditAttemptFailure(req, "incident.dismiss", null, err, { request: raw ?? null });
      throw err;
    }
  });

  // Newest first. With incidentId: rows about that incident or naming it in details.
  app.get("/audit", async (req) => {
    const { incidentId, group } = parseInput(AuditQuery, req.query, "query");
    const byIncident =
      incidentId === undefined
        ? sql`TRUE`
        : sql`((entity_type = 'incident' AND entity_id = ${String(incidentId)})
                 OR details->>'incidentId' = ${String(incidentId)})`;
    const byGroup = {
      all: sql`TRUE`,
      bookings: sql`action LIKE 'booking.%'`,
      alerts: sql`action LIKE 'alert.%'`,
      trucks: sql`action LIKE 'truck.%'`,
      rescues: sql`(action LIKE 'rescue_plan.%' OR action LIKE 'incident.%')`,
    }[group ?? "all"];
    const rows = await db.execute(sql`
      SELECT id, occurred_at AS "occurredAt", actor AS operator, action, outcome,
             entity_type AS "entityType", entity_id AS "entityId", details
      FROM audit_log
      WHERE ${byIncident} AND ${byGroup}
      ORDER BY id DESC
      LIMIT 200`);
    return { entries: rows.rows };
  });
}
