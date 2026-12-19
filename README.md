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

## Booking API (M2)

### `POST /bookings`

```json
{
  "partnerId": "acme", "shipmentRef": "PO-1001", "pallets": 20,
  "reqTempMin": 2, "reqTempMax": 8, "spoilageWindowMinutes": 600,
  "originHubId": 1, "destinationHubId": 2
}
```

Optional header `Idempotency-Key`. The effective key is the header value, or `partnerId:shipmentRef` when the header is missing.

| Result | Status |
| --- | --- |
| Booked | `201` + allocations (truck, zone, pallets) |
| Same key + same body again | `200` + header `Idempotent-Replayed: true`, the stored response |
| Same key + different body | `422 IDEMPOTENCY_KEY_REUSED` |
| Not enough compatible free pallets | `409 INSUFFICIENT_CAPACITY` (key is **not** stored, client may retry later) |
| Same `partnerId` + `shipmentRef` under another key | `409 DUPLICATE_SHIPMENT_REF` |
| Lock wait > 5 s or no DB connection | `503` + `Retry-After` |
| Invalid body / header | `400 VALIDATION_ERROR` |

How a booking runs (one transaction, all-or-nothing):

1. Insert the idempotency key (`ON CONFLICT DO NOTHING`). If the key exists: replay or `422`.
2. Lock candidate zones: `SELECT ... FOR UPDATE OF truck_zones ORDER BY id` (route matches, truck `ACTIVE` and at its origin hub, `zone.temp_min >= reqTempMin AND zone.temp_max <= reqTempMax`, free > 0).
3. After the locks, read truck status again in a separate query (`FOR SHARE`).
4. Allocate: the smallest single zone that fits everything; otherwise fill the largest free zones first.
5. Not enough space: roll back everything (`409`).
6. Update `reserved_pallets`, insert shipment + allocations + `audit_log` row, store the response, commit.

Rejections are written to `audit_log` in a separate transaction. Deadlocks (`40P01`) are retried up to 3 times. Every transaction sets `lock_timeout = 5s`. The DB pool size is `DB_POOL_MAX` (default 10).

**Lock order** (every transaction): `truck_zones` (ascending id) → `trucks` → `incidents` → `rescue_plans`. The idempotency key insert happens before any of these, and each transaction claims exactly one key, so a transaction waiting on a key never holds a zone lock (no deadlock cycle).

### Admin / demo

- `GET /admin/invariants`: three SQL checks in one snapshot: no zone over capacity, each zone's `reserved_pallets` equals the sum of its active allocations, no partially allocated shipment.
- `GET /admin/zones`: every zone with truck, route, capacity, reserved and free pallets.
- `POST /demo/reset` (only when `DEMO_MODE=true`, the compose default): deletes bookings, keys, alerts, incidents and plans child-first (`rescue_plans → incidents → alerts → idempotency_keys → allocations → shipments`) so no foreign key is violated, then restores trucks and zones to their seed values. Hubs, trucks and zones are never deleted, so their ids stay stable. `audit_log` has no foreign keys and is never touched.

### Assumptions

- No auth: `partnerId` is taken from the request body.
- Only trucks still at their origin hub can take new bookings (in-transit trucks are skipped).

## Tests

Integration tests (Vitest) run against the running API and start every test with `POST /demo/reset`:

```bash
docker compose up --build -d
cd backend && npm install && npm test
```

Set `API_URL` to test another address (default `http://localhost:3000`).
