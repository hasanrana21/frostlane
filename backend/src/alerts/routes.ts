import type { FastifyInstance } from "fastify";
import { AppError } from "../http/errors.js";
import { auditFailure } from "../audit.js";
import { AlertRequest } from "./schema.js";
import { ingestAlert } from "./service.js";

// POST /alerts: webhook for IoT truck alerts. Idempotent on eventId.
export async function alertRoutes(app: FastifyInstance): Promise<void> {
  app.post("/alerts", async (req, reply) => {
    const rawBody = req.body as Record<string, unknown> | undefined;
    try {
      const parsed = AlertRequest.safeParse(rawBody);
      if (!parsed.success) {
        throw new AppError(400, "VALIDATION_ERROR", "Invalid alert", {
          issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        });
      }
      const result = await ingestAlert(parsed.data);
      if (result.kind === "replayed") reply.header("Idempotent-Replayed", "true");
      return reply.status(result.status).send(result.body);
    } catch (err) {
      // The ingest transaction rolled back: log the failure in a SEPARATE transaction.
      const appErr = err instanceof AppError ? err : null;
      await auditFailure(
        {
          actor: "iot",
          action: "alert.ingest",
          entityType: "alert",
          entityId: null,
          outcome: appErr?.code === "EVENT_ID_REUSED" ? "CONFLICT" : "FAILED",
          details: { reason: appErr?.code ?? "INTERNAL", status: appErr?.status ?? 500, request: rawBody ?? null },
        },
        req.log,
      );
      throw err;
    }
  });
}
