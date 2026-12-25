# frostlane

Cold-chain pallet booking and emergency re-allocation platform (prototype).

## Run

```bash
docker compose up --build
```

- Frontend: http://localhost:8080
- Backend health: http://localhost:3000/health

No setup needed. To change defaults, copy `.env.example` to `.env`.

### Try it in two minutes

Open http://localhost:8080. On the first page, **Trucks**, choose two cities and press Search to see the free pallets on that route; below it is every truck with its status. The page **Problem demos** has one button for each problem in the brief: everyone booking at once, repeated messages, a truck whose cooling fails, and two managers deciding at the same moment. Each button resets the demo data, runs the situation against the real API and says in plain words what happened. Every ✔ is computed from the API's answers.

## Database

- Schema: `backend/src/db/schema.ts` (Drizzle ORM). SQL migrations live in `backend/drizzle/`.
- On startup the backend applies pending migrations, then runs the seed (set `SEED_ON_START=false` to skip).
- The seed has 10 cities, an estimated travel time between every two of them, 27 trucks with a route and one standby truck per city. New seed rows are added to an existing database on the next start.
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
| Free space exists, but those trucks arrive after `spoilageWindowMinutes` | `409 ARRIVES_TOO_LATE` (with `available` and `availableButTooLate`) |
| Unknown hub id | `404 HUB_NOT_FOUND` |
| Lock wait > 5 s or no DB connection | `503` + `Retry-After` |
| Invalid body / header | `400 VALIDATION_ERROR` |

How a booking runs (one transaction, all-or-nothing):

1. Insert the idempotency key (`ON CONFLICT DO NOTHING`). If the key exists: replay or `422`.
2. Lock candidate zones: `SELECT ... FOR UPDATE OF truck_zones ORDER BY id` (route matches, truck `ACTIVE` and at its origin hub, `eta_at <= now() + spoilageWindowMinutes`, `zone.temp_min >= reqTempMin AND zone.temp_max <= reqTempMax`, free > 0).
3. After the locks, read truck status and ETA again in a separate query (`FOR NO KEY UPDATE`).
4. Allocate: the smallest single zone that fits everything; otherwise fill the largest free zones first.
5. Not enough space: roll back everything (`409`).
6. Update `reserved_pallets`, insert shipment + allocations + `audit_log` row, store the response, commit.

Rejections are written to `audit_log` in a separate transaction. Deadlocks (`40P01`) are retried up to 3 times. Every transaction sets `lock_timeout = 5s`. The DB pool size is `DB_POOL_MAX` (default 10).

**Lock order** (every transaction): `truck_zones` (ascending id) → `trucks` → `incidents` → `rescue_plans`. The idempotency key insert happens before any of these, and each transaction claims exactly one key, so a transaction waiting on a key never holds a zone lock (no deadlock cycle).

## Alerts & rescue planning (M3)

### `POST /alerts` (IoT webhook)

```json
{ "eventId": "evt-123", "truckId": 7, "type": "COOLING_FAILURE" }
{ "eventId": "evt-124", "truckId": 7, "type": "DELAY", "delayMinutes": 90 }
```

One transaction:

1. Insert the alert (`event_id` UNIQUE, `ON CONFLICT DO NOTHING`). A duplicate `eventId` returns the stored result (`200`, `Idempotent-Replayed: true`), not an error. The same `eventId` with a different body is `422 EVENT_ID_REUSED`, so a real alert is never silently swallowed.
2. Lock all of the truck's `truck_zones` (`FOR UPDATE`, ascending id), **then** the truck (`FOR NO KEY UPDATE`).
3. `COOLING_FAILURE`: `UPDATE trucks SET status = 'DEGRADED' WHERE id = ? AND status IN ('ACTIVE','STANDBY')` (a broken standby truck must not rescue anything). `DELAY`: `eta_at += delayMinutes`.
4. Read the active allocations **after** the locks. `COOLING_FAILURE`: all of them. `DELAY`: only those where the new `eta_at > booking time + spoilage_window_minutes`.
5. One incident per allocation: `INSERT ... ON CONFLICT DO NOTHING` on the partial unique index `incidents_one_active_per_allocation` (`WHERE status NOT IN ('RESOLVED','DISMISSED')`). `deadline_at = booking time + spoilage_window_minutes`: the clock never restarts, also not when the rescue truck breaks down too. Shipments go `BOOKED → AT_RISK`.
6. Audit row in the same transaction.

Why zones first: a booking locks zones first and only then reads the truck status. So a booking and an alert on the same truck queue up on the same rows. Either the booking commits first and the alert sees its allocation, or the alert commits first and the booking sees `DEGRADED` and is rejected.

### Planners and validator

- `RescuePlanner.propose(context) → unknown`. The output is **untrusted**.
- `LocalScorerPlanner` (`?planner=local`): no external API. It looks at trucks that go to the cargo's destination, have a zone that fits the temperature rule and can deliver in time without spoiling their own cargo, and proposes the first step that works: (1) one `ACTIVE` truck, (2) the cargo split over several `ACTIVE` trucks, (3) one `STANDBY` truck, (4) `ACTIVE` and `STANDBY` trucks together. Score = travel of the slowest truck + 15 min transfer + 60 per extra truck − min(spare pallets, 10); lower is better.
- **When no truck can help** the incident is `ESCALATED`: the console says so, gives the time left and tells the operator to take the cargo to a cold store nearby. The backend searches again every 30 s for each `ESCALATED` incident whose deadline has not passed. A plan it finds still needs a person's approval.
- `UnsafeAiSimulator` (`?planner=unsafe-ai`): deliberately returns bad plans (a nearby wrong-temperature zone, and an overfilled zone) to prove that the validator catches them.
- Validator (pure, deterministic): the output is first Zod-parsed for shape (malformed → `502 PLANNER_OUTPUT_INVALID`), then each plan is checked. Reason codes: `TEMP_MISMATCH`, `INSUFFICIENT_CAPACITY`, `DEADLINE_MISSED` (travel(rescue hub → distressed hub) + 15 + travel(distressed hub → cargo destination) > minutes left), `TRUCK_INACTIVE` (neither `ACTIVE` nor `STANDBY`), `WRONG_DESTINATION` (an `ACTIVE` truck that does not go to the shipment's destination; a `STANDBY` truck takes over the route, so it is exempt), `OWN_CARGO_LATE` (cargo already on the rescue truck would spoil because of the detour), plus two safety codes, `UNKNOWN_ZONE` and `PALLET_COUNT_MISMATCH`.

### When a truck leaves

A truck is on the road when `current_hub_id` is `NULL`; it then takes no bookings. It leaves:

- **when it is full**: the booking that takes the last free pallet of its last zone sends it, in the same transaction (`departedTrucks` in the response);
- **when an operator sends it**: `POST /trucks/:id/depart` (header `X-Operator-Id`). `409 TRUCK_EMPTY` without cargo, `409 TRUCK_NOT_READY` if it has left or is not working;
- **when a rescue plan that uses it is approved**. Its ETA becomes the delivery time the validator checked. A `STANDBY` truck becomes `ACTIVE` and takes over the broken truck's route.

Every departure is a `truck.depart` audit row. Bookings and approvals lock the truck row `FOR NO KEY UPDATE`, so two bookings that fill different zones of one truck cannot both miss that it is full. There is one empty `STANDBY` truck per hub (10 chilled + 10 frozen pallets); standby trucks take no bookings.

### Incident endpoints

- `POST /incidents/:id/propose?planner=local|unsafe-ai`: runs the planner outside any transaction. Then, in one transaction, it locks the incident, re-reads fresh data, validates, and stores each plan as `PROPOSED` or `REJECTED` (with reason codes). A valid plan moves the incident to `PLAN_PROPOSED`. If the local planner finds no valid plan, the incident becomes `ESCALATED` with an `escalationReason`. **A proposed plan reserves no capacity**; that happens at approval time (M4), under zone locks.
- `GET /incidents`, `GET /incidents/:id` (with plans and `reasonCodes`).

Incident states: `OPEN → PLAN_PROPOSED | ESCALATED`, `ESCALATED → PLAN_PROPOSED`, then `RESOLVED` (approve: from `PLAN_PROPOSED`; manual override: from `OPEN`, `ESCALATED` or `PLAN_PROPOSED`) or `DISMISSED` (closed by hand, from any open state). Every change is a conditional `UPDATE ... WHERE status = <expected>` that bumps `version`.

### Demo scenario B (seeded, relative times)

Around Sylhet (SYL): `T-B-SICK` (in transit, chilled, carries shipment `scenario-b/B-VACCINE-1`, 4 pallets for Dhaka, arrives in 7 h, 480 min spoilage window), `T-B-RESCUE` (same hub and destination, chilled, 10 free) and `T-B-FROZEN` (same hub, frozen only). Send a `COOLING_FAILURE` for `T-B-SICK`, then propose with `local` (valid) or `unsafe-ai` (rejected).

## Approve / override (M4)

Header `X-Operator-Id` is required (no auth, attribution only). HTTP headers only carry Latin characters, so the value may be URL-encoded (the console does this, so a Bangla name works). It goes into every audit row as `operator:<id>`.

### `POST /incidents/:id/plans/:planId/approve`

Body `{ "expectedVersion": <incident version the dispatcher saw> }`, optional `Idempotency-Key` header. One transaction:

1. Claim the `Idempotency-Key` (table `approval_idempotency_keys`). Same key + same request → the stored 200 response with `Idempotent-Replayed: true`. Same key + different request → 422. A rolled-back attempt stores no key.
2. Lock in the global order: the involved `truck_zones` (the at-risk zone and the plan's targets, ascending id) → their `trucks` → the incident → the incident's `rescue_plans`.
3. Optimistic check: version and status (`PLAN_PROPOSED`) must still match → else **409 `REJECTED_CONFLICT`** with `currentVersion`, `currentStatus`, `approvedPlanId`.
4. Re-run the **same validator** on fresh, locked data → if invalid, **409 `PLAN_STALE`** with reason codes; nothing moves.
5. Claim: `UPDATE incidents SET status='RESOLVED', version=version+1 WHERE id=? AND version=? AND status=?` (0 rows → 409).
6. Release the at-risk allocation and its zone's pallets, reserve on the rescue zone(s) with new allocations, plan → `APPROVED`, other proposed plans → `SUPERSEDED`, shipment `AT_RISK → RESCUED`, success audit row. All in the same transaction.

Failed attempts (`REJECTED_CONFLICT`, `PLAN_STALE`, others `FAILED`) are audited in a **separate** transaction, so the record survives the rollback.

### `POST /incidents/:id/override`

Body `{ expectedVersion, targetTruckZoneId, pallets }`: a manual plan (`source = MANUAL`). Same locks and version check, same validator. Invalid → stored as `REJECTED` with an audit row (outcome `REJECTED`) and **422** with reason codes. Valid → approved by exactly the same code as above.

### `POST /incidents/:id/dismiss`

Body `{ expectedVersion }`: no truck could help and the cargo was taken to a cold store. Same locks and version check as approve, so only one of the two can win. The incident becomes `DISMISSED`, the pallets leave the truck (space freed, so new alerts do not open the emergency again), open plans become `SUPERSEDED`, and the shipment becomes `CANCELLED` once none of its pallets is on a truck.

### `GET /audit?incidentId=&group=`

Both filters are optional; `group` is `bookings`, `alerts`, `rescues` or `trucks`. Newest first (max 200): `operator`, `action`, `outcome`, `entityType`, `entityId`, `details`, `occurredAt`.

The partial UNIQUE index `rescue_plans_one_approved_per_incident` (`rescue_plans(incident_id) WHERE status = 'APPROVED'`) is the DB safety net: even if application code had a bug, Postgres refuses a second `APPROVED` plan for the same incident.

### Demo scenario C (seeded, relative times)

Around Khulna (KHL): `T-C-SICK` is already `DEGRADED` and carries `scenario-c/C-INSULIN-1` (4 chilled pallets for Dhaka, 450 min window). Its incident is `PLAN_PROPOSED` with **two valid competing plans**: to `T-C-RESCUE-1` and to `T-C-RESCUE-2` (both KHL→DHK, 6 free). Two dispatchers can race to approve different plans. `T-C-FROZEN` (frozen only) is there to show a rejected override.

### Admin / demo

- `GET /admin/invariants`: SQL checks in one snapshot: (a) no zone over capacity, (b) each zone's `reserved_pallets` equals the sum of its active allocations (also after rescues), (c) no partially allocated shipment (`BOOKED`, `AT_RISK`, `RESCUED`; pallets of a dismissed incident count as handled), (d) every active allocation on a `DEGRADED` truck has an incident, (e) every `RESOLVED` incident has exactly one `APPROVED` plan, (f) no incident has more than one `APPROVED` plan.
- `POST /demo/audit-guard-check` (demo only): tries an `UPDATE` and a `DELETE` on `audit_log` inside a transaction that is always rolled back, and reports whether the DB blocked them.
- `GET /admin/zones`: every zone with truck, route, capacity, reserved and free pallets.
- `GET /admin/allocations`: read-only list of what is loaded right now (active allocations with partner, shipment ref, zone and pallets). The Trucks page uses it for each truck's "On board" list.
- `POST /demo/reset` (only when `DEMO_MODE=true`, the compose default): deletes bookings, keys, alerts, incidents and plans child-first (`rescue_plans → incidents → alerts → idempotency_keys → approval_idempotency_keys → allocations → shipments`) so no foreign key is violated, then restores trucks (status, position, ETA) and zones to their seed values and re-creates the seeded scenario-B shipment and scenario C (shipment, alert, incident, two plans). Hubs, trucks and zones are never deleted, so their ids stay stable. `audit_log` has no foreign keys and is never touched.

### Demo simulators (M5, only when `DEMO_MODE=true`)

Each simulator fires its requests with Fastify `app.inject()`, so they go through the real routes, Zod validation, error handler and transactions (no separate code path).

- `POST /demo/flash-surge` `{ count: 1..100, pallets: 1..10 }`: `count` parallel bookings, each with its own `shipmentRef` and key, on the `T-SURGE` route (DHK→KHL, one chilled 10-pallet zone). Returns `succeeded`, `rejected`, `errors`, `palletsBooked`, the zone's `capacity / reservedBefore / reservedAfter`, `oversold` and the `/admin/invariants` result.
- `POST /demo/retry-storm` `{ count: 2..100 }`: the same booking body with the same `Idempotency-Key`, `count` times in parallel (DHK→CTG, 1 chilled pallet). Returns `requests`, `bookingsCreated` (expect 1), `replays`, `otherStatuses`, `distinctResponses` (expect 1; compared with sorted keys because `jsonb` reorders them), plus `routeFreeBefore` and `capacityRejected`. If the route is already full, every request is a correct 409 `INSUFFICIENT_CAPACITY` and no key is stored, so there are no replays; reset first to see the race.
- `POST /demo/alert-storm` `{ count: 2..100 }`: a failing sensor on `T-B-SICK`. First the same alert (one `eventId`) `count` times in parallel, then `count` different alerts in parallel. Returns `sameAlert` and `differentAlerts` (`sent`, `stored`, `replayed`, `errors`), `shipmentsOnTruck`, `openIncidentsBefore` and `openIncidentsAfter` (expect one open incident per shipment).
- `POST /demo/dual-approve` `{ incidentId }`: operators `ops-A` and `ops-B` approve two DIFFERENT `PROPOSED` plans of the incident in parallel with the same `expectedVersion`. Returns both attempts (status + body), the `winner` and the new audit rows. Fewer than two proposed plans → `409 NEED_TWO_PROPOSED_PLANS`. Scenario C is the ready-made target.

**Why server-side:** a browser opens only about 6 HTTP/1.1 connections per host, so "50 parallel requests" from the browser would actually arrive 6 at a time and never race. Inside the server all of them hit the DB pool at the same moment.

## Operations console (M5)

Vue 3 single page at http://localhost:8080 (pages: Trucks, Book, Emergencies, History for daily work; Problem demos and Stress tests for checking the system), written for people without a technical background. All wording for backend codes lives in `frontend/src/utils/words.ts`; the raw codes, ids and versions are under "Technical details". It calls the API through the relative path `/api` (nginx proxies it in Docker, Vite proxies it in `npm run dev`). Lists poll every 2 s and pause while the browser tab is hidden. The name of the person deciding is sent as `X-Operator-Id`; each time the page opens it is filled with a different nickname (Yeti, Igloo, ...), which can be edited. Hubs have no endpoint of their own; the booking form builds its hub list from `/admin/zones`. It reuses the same `Idempotency-Key` while the form is unchanged, so pressing Book twice is safe.

The console is in English and Bangla. The switch at the top is remembered in `localStorage`; the first visit follows the browser's language. Both texts sit side by side in the code, `tr("Book", "বুক করুন")`, so there is no i18n dependency and the compiler rejects a text that has only one language. Order numbers, customer names and "Technical details" are not translated.

### Assumptions

- No auth: `partnerId` is taken from the request body; `X-Operator-Id` is trusted as given.
- A shipment becomes `RESCUED` when its at-risk pallets were moved to a rescue truck (it still has active allocations, on the rescue truck).
- Override takes no `Idempotency-Key`; approve does.
- A booking must arrive before it spoils: truck ETA ≤ now + `spoilageWindowMinutes`. The spoilage clock starts when the booking is made.
- Loading takes no time: a full truck leaves at once. There is no arrival step yet, so a truck stays on the road until the demo data is reset.
- Only trucks still at their origin hub can take new bookings (in-transit trucks are skipped).
- A truck's position for rescue planning is `current_hub_id`, or its origin hub while in transit (we only know the last hub it left).
- Rescued cargo keeps its spoilage deadline (booking time + `spoilageWindowMinutes`): it must be delivered before it, also when it travels on in a cold truck.

## Tests

Integration tests (Vitest) run against the running API and start every test with `POST /demo/reset`:

```bash
docker compose up --build -d
cd backend && npm install && npm test
```

Set `API_URL` to test another address (default `http://localhost:3000`).
