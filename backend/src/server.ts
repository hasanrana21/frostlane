import Fastify from "fastify";
import { runMigrations } from "./db/migrate.js";
import { runSeed } from "./db/seed.js";
import { POOL_MAX } from "./db/client.js";
import { registerErrorHandler } from "./http/errors.js";
import { bookingRoutes } from "./bookings/routes.js";
import { adminRoutes } from "./admin/routes.js";
import { alertRoutes } from "./alerts/routes.js";
import { incidentRoutes } from "./incidents/routes.js";
import { approvalRoutes } from "./approvals/routes.js";
import { truckRoutes } from "./trucks/routes.js";
import { retryEscalated } from "./incidents/service.js";
import { demoRoutes } from "./demo/routes.js";

const app = Fastify({ logger: true });
registerErrorHandler(app);

app.get("/health", async () => ({ status: "ok" }));
await app.register(bookingRoutes);
await app.register(alertRoutes);
await app.register(incidentRoutes);
await app.register(approvalRoutes);
await app.register(truckRoutes);
await app.register(adminRoutes);

const demoMode = process.env.DEMO_MODE === "true";
if (demoMode) await app.register(demoRoutes);

const port = Number(process.env.PORT ?? 3000);
const RETRY_ESCALATED_MS = 30_000;
const seedOnStart = (process.env.SEED_ON_START ?? "true") !== "false";

try {
  await runMigrations();
  app.log.info("migrations applied");
  if (seedOnStart) {
    await runSeed();
    app.log.info("seed applied");
  }
  await app.listen({ host: "0.0.0.0", port });
  let retrying = false; // never two rounds at once
  setInterval(async () => {
    if (retrying) return;
    retrying = true;
    const warn = (err: unknown, incidentId?: number) => app.log.warn({ err, incidentId }, "retry of escalated incidents failed");
    await retryEscalated(warn).catch(warn);
    retrying = false;
  }, RETRY_ESCALATED_MS).unref();
  app.log.info({ demoMode, dbPoolMax: POOL_MAX }, "config");
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
