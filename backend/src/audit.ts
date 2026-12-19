import { db, type Tx } from "./db/client.js";
import { auditLog } from "./db/schema.js";

export type AuditRow = {
  actor: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  outcome: "SUCCESS" | "FAILED" | "CONFLICT";
  details?: Record<string, unknown>;
};

// Success rows: written inside the same transaction as the change they describe.
export async function auditSuccess(tx: Tx, row: Omit<AuditRow, "outcome">): Promise<void> {
  await tx.insert(auditLog).values({ ...row, outcome: "SUCCESS", details: row.details ?? {} });
}

// Failed / conflicting attempts: the business transaction was rolled back, so this
// runs as its own separate (auto-commit) statement. Never throws.
export async function auditFailure(row: AuditRow, log?: { error: (o: unknown) => void }): Promise<void> {
  try {
    await db.insert(auditLog).values({ ...row, details: row.details ?? {} });
  } catch (err) {
    log?.error({ err, msg: "audit failure write failed" });
  }
}
