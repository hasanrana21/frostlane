import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { auditFailure } from "../audit.js";
import { AppError, parseInput } from "../http/errors.js";
import { dbIdParam } from "../http/ids.js";
import { operatorOf, rawOperator } from "../http/operator.js";
import { departTruck } from "./service.js";

const Params = z.object({ id: dbIdParam });

export async function truckRoutes(app: FastifyInstance): Promise<void> {
  // Send a truck that is not full yet (full trucks leave by themselves).
  app.post("/trucks/:id/depart", async (req) => {
    try {
      const operator = operatorOf(req);
      const { id } = parseInput(Params, req.params, "path");
      return await departTruck(id, operator);
    } catch (err) {
      await auditFailure(
        {
          actor: `operator:${rawOperator(req)?.trim().slice(0, 100) || "unknown"}`,
          action: "truck.depart",
          entityType: "truck",
          entityId: String((req.params as { id?: string }).id ?? ""),
          outcome: "FAILED",
          details: { reason: err instanceof AppError ? err.code : "INTERNAL" },
        },
        req.log,
      );
      throw err;
    }
  });
}
