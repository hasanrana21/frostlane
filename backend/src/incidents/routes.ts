import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError, parseInput as parse } from "../http/errors.js";
import { dbIdParam } from "../http/ids.js";
import { auditFailure } from "../audit.js";
import { getIncident, listIncidents, proposeRescue } from "./service.js";

const IdParam = z.object({ id: dbIdParam });
const ProposeQuery = z.object({ planner: z.enum(["local", "unsafe-ai"]).default("local") });

export async function incidentRoutes(app: FastifyInstance): Promise<void> {
  app.get("/incidents", async () => ({ incidents: await listIncidents() }));

  app.get("/incidents/:id", async (req) => {
    const { id } = parse(IdParam, req.params, "incident id");
    const inc = await getIncident(id);
    if (!inc) throw new AppError(404, "INCIDENT_NOT_FOUND", `Incident ${id} not found`);
    return inc;
  });

  app.post("/incidents/:id/propose", async (req, reply) => {
    const params = req.params as Record<string, unknown>;
    const query = req.query as Record<string, unknown>;
    try {
      const { id } = parse(IdParam, params, "incident id");
      const { planner } = parse(ProposeQuery, query, "query");
      return reply.status(201).send(await proposeRescue(id, planner));
    } catch (err) {
      // Nothing was stored: log the failed attempt in a SEPARATE transaction.
      const appErr = err instanceof AppError ? err : null;
      await auditFailure(
        {
          actor: `planner:${String(query?.planner ?? "local")}`,
          action: "rescue_plan.propose",
          entityType: "incident",
          entityId: typeof params?.id === "string" ? params.id : null,
          outcome: appErr?.status === 409 ? "CONFLICT" : "FAILED",
          details: { reason: appErr?.code ?? "INTERNAL", status: appErr?.status ?? 500 },
        },
        req.log,
      );
      throw err;
    }
  });
}
