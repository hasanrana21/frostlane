# frostlane

Cold-chain pallet booking and emergency re-allocation platform (prototype).

## Run

```bash
docker compose up --build
```

- Frontend: http://localhost:8080
- Backend health: http://localhost:3000/health

No setup needed. To change defaults, copy `.env.example` to `.env`.

## Database

- Schema: `backend/src/db/schema.ts` (Drizzle ORM). SQL migrations live in `backend/drizzle/`.
- On startup the backend applies pending migrations, then runs the seed (set `SEED_ON_START=false` to skip).
- The seed is idempotent (`ON CONFLICT DO NOTHING` on natural keys) and uses only relative times (`now() + interval`).
- `audit_log` is append-only: a DB trigger blocks `UPDATE`, `DELETE` and `TRUNCATE`.

After changing the schema, generate a new migration:

```bash
cd backend && npm run db:generate
```

Run the seed again manually (safe to repeat):

```bash
docker compose exec backend node dist/db/seed.js
```
