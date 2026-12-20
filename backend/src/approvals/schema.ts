import { createHash } from "node:crypto";
import { z } from "zod";

const id = z.coerce.number().int().positive();

// No auth: the operator id is trusted from the header and used for attribution only.
export const OperatorHeader = z.string().trim().min(1).max(100);
export const IdempotencyKeyHeader = z.string().trim().min(1).max(200).optional();

export const ApproveParams = z.object({ id, planId: id });
export const IncidentParams = z.object({ id });

export const ApproveBody = z.object({ expectedVersion: z.number().int().positive() }).strict();
export type ApproveBody = z.infer<typeof ApproveBody>;

export const OverrideBody = z
  .object({
    expectedVersion: z.number().int().positive(),
    targetTruckZoneId: z.number().int().positive(),
    pallets: z.number().int().min(1).max(1000),
  })
  .strict();
export type OverrideBody = z.infer<typeof OverrideBody>;

export const AuditQuery = z.object({ incidentId: id.optional() });

// Hash of what the approve request means; the operator is NOT part of it (attribution only).
export function approveHash(incidentId: number, planId: number, expectedVersion: number): string {
  return createHash("sha256")
    .update(JSON.stringify({ op: "approve", incidentId, planId, expectedVersion }))
    .digest("hex");
}
