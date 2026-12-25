import { createHash } from "node:crypto";
import { z } from "zod";
import { dbId, dbIdParam } from "../http/ids.js";

// No auth: the operator id is trusted from the header and used for attribution only.
export const OperatorHeader = z.string().trim().min(1).max(100);
export const IdempotencyKeyHeader = z.string().trim().min(1).max(200).optional();

export const ApproveParams = z.object({ id: dbIdParam, planId: dbIdParam });
export const IncidentParams = z.object({ id: dbIdParam });

export const ApproveBody = z.object({ expectedVersion: dbId }).strict();
export type ApproveBody = z.infer<typeof ApproveBody>;

export const DismissBody = ApproveBody; // the version the operator saw

export const OverrideBody = z
  .object({
    expectedVersion: dbId,
    targetTruckZoneId: dbId,
    pallets: z.number().int().min(1).max(1000),
  })
  .strict();
export type OverrideBody = z.infer<typeof OverrideBody>;

// `group` keeps one topic only, so a burst of bookings cannot push rescue decisions out of
// the newest 200 rows.
export const AuditQuery = z.object({
  incidentId: dbIdParam.optional(),
  group: z.enum(["bookings", "alerts", "rescues", "trucks"]).optional(),
});

// Hash of what the approve request means; the operator is NOT part of it (attribution only).
export function approveHash(incidentId: number, planId: number, expectedVersion: number): string {
  return createHash("sha256")
    .update(JSON.stringify({ op: "approve", incidentId, planId, expectedVersion }))
    .digest("hex");
}
