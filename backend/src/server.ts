import Fastify from "fastify";
import { runMigrations } from "./db/migrate.js";
import { runSeed } from "./db/seed.js";

const app = Fastify({ logger: true });

app.get("/health", async () => ({ status: "ok" }));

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
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
