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
import { demoRoutes } from "./demo/routes.js";

const app = Fastify({ logger: true });
registerErrorHandler(app);

app.get("/health", async () => ({ status: "ok" }));
await app.register(bookingRoutes);
await app.register(alertRoutes);
await app.register(incidentRoutes);
await app.register(approvalRoutes);
await app.register(adminRoutes);

const demoMode = process.env.DEMO_MODE === "true";
if (demoMode) await app.register(demoRoutes);

const port = Number(process.env.PORT ?? 3000);
const seedOnStart = (process.env.SEED_ON_START ?? "true") !== "false";

try {
  await runMigrations();
  app.log.info("migrations applied");
  if (seedOnStart) {
    await runSeed();
    app.log.info("seed applied");
  }
  await app.listen({ host: "0.0.0.0", port });
  app.log.info({ demoMode, dbPoolMax: POOL_MAX }, "config");
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
