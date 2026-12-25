import { sql } from "drizzle-orm";
import type { Tx } from "../db/client.js";

export type IncidentStatus = "OPEN" | "PLAN_PROPOSED" | "ESCALATED" | "RESOLVED" | "DISMISSED";

/**
 * Incident state machine. Any status change not listed here is refused.
 *   OPEN          -> PLAN_PROPOSED (a valid plan was stored) | ESCALATED (no feasible rescue)
 *                    | RESOLVED (manual override only)
 *   PLAN_PROPOSED -> PLAN_PROPOSED (another valid plan)      | RESOLVED (approve / override) | DISMISSED
 *   ESCALATED     -> PLAN_PROPOSED (a later proposal worked) | RESOLVED (manual override only) | DISMISSED
 *   RESOLVED, DISMISSED: closed, final.
 */
export const INCIDENT_TRANSITIONS: Record<IncidentStatus, readonly IncidentStatus[]> = {
  OPEN: ["PLAN_PROPOSED", "ESCALATED", "RESOLVED", "DISMISSED"],
  PLAN_PROPOSED: ["PLAN_PROPOSED", "RESOLVED", "DISMISSED"],
  ESCALATED: ["PLAN_PROPOSED", "RESOLVED", "DISMISSED"],
  RESOLVED: [],
  DISMISSED: [],
};

export const CLOSED_INCIDENT: readonly string[] = ["RESOLVED", "DISMISSED"];

export function canTransition(from: string, to: IncidentStatus): boolean {
  return (INCIDENT_TRANSITIONS[from as IncidentStatus] ?? []).includes(to);
}

/**
 * Conditional UPDATE ... WHERE status = <expected>. Bumps version (used by M4's
 * optimistic approve/override). Returns false if the incident was not in `from`.
 */
export async function transitionIncident(
  tx: Tx,
  id: number,
  from: string,
  to: IncidentStatus,
  escalationReason: string | null = null,
): Promise<boolean> {
  if (!canTransition(from, to)) return false;
  const r = await tx.execute(sql`
    UPDATE incidents
    SET status = ${to}, version = version + 1, updated_at = now(),
        escalation_reason = ${to === "ESCALATED" ? escalationReason : null}
    WHERE id = ${id} AND status = ${from}`);
  return (r.rowCount ?? 0) === 1;
}

/** Which incident statuses each action may resolve from. */
export const APPROVE_FROM: readonly IncidentStatus[] = ["PLAN_PROPOSED"];
export const OVERRIDE_FROM: readonly IncidentStatus[] = ["OPEN", "PLAN_PROPOSED", "ESCALATED"];
export const DISMISS_FROM: readonly IncidentStatus[] = ["OPEN", "PLAN_PROPOSED", "ESCALATED"];

/**
 * Rescue plan state machine (M4):
 *   PROPOSED -> APPROVED (approve / override) | SUPERSEDED (another plan of the incident was approved)
 *   REJECTED, APPROVED, SUPERSEDED: final.
 * Shipment (M4): AT_RISK -> RESCUED when its at-risk pallets moved to a rescue truck.
 *   AT_RISK / RESCUED -> CANCELLED when its last pallets left the network (incident DISMISSED).
 */
