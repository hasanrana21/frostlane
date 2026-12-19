import type { FastifyInstance } from "fastify";
import { AppError } from "../http/errors.js";
import { auditFailure } from "../audit.js";
import { BookingRequest, IdempotencyKeyHeader, effectiveKey, requestHash } from "./schema.js";
import { createBooking } from "./service.js";

const CONFLICT_CODES = new Set(["IDEMPOTENCY_KEY_REUSED", "DUPLICATE_SHIPMENT_REF"]);

export async function bookingRoutes(app: FastifyInstance): Promise<void> {
  app.post("/bookings", async (req, reply) => {
    const rawBody = req.body as Record<string, unknown> | undefined;
    let key: string | undefined;
    try {
      const header = IdempotencyKeyHeader.safeParse(req.headers["idempotency-key"]);
      if (!header.success) {
        throw new AppError(400, "VALIDATION_ERROR", "Invalid Idempotency-Key header");
      }
      const parsed = BookingRequest.safeParse(rawBody);
      if (!parsed.success) {
        throw new AppError(400, "VALIDATION_ERROR", "Invalid booking request", {
          issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        });
      }
      const body = parsed.data;
      key = effectiveKey(header.data, body);

      const result = await createBooking(body, key, requestHash(body));
      if (result.kind === "replayed") reply.header("Idempotent-Replayed", "true");
      return reply.status(result.status).send(result.body);
    } catch (err) {
      // Rejections are logged in a SEPARATE transaction (the booking tx already rolled back).
      const appErr = err instanceof AppError ? err : null;
      await auditFailure(
        {
          actor: typeof rawBody?.partnerId === "string" ? `partner:${rawBody.partnerId}` : "unknown",
          action: "booking.create",
          entityType: "shipment",
          entityId: null,
          outcome: appErr && CONFLICT_CODES.has(appErr.code) ? "CONFLICT" : "FAILED",
          details: {
            reason: appErr?.code ?? "INTERNAL",
            status: appErr?.status ?? 500,
            idempotencyKey: key ?? null,
            request: rawBody ?? null,
          },
        },
        req.log,
      );
      throw err;
    }
  });
}
