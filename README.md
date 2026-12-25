# Frostlane

**Cold-chain pallet booking and emergency re-allocation (prototype).** Frostlane lets pharma, seafood and food suppliers book individual temperature-controlled pallet places on refrigerated trucks, instead of renting whole trucks. When a truck loses its cooling or runs late, it finds other trucks that can still deliver the cargo in time, checks every suggestion with fixed rules, and lets a person approve the rescue. The focus is the core logic: no overselling, no half-booked shipments, no double bookings from retries, no unsafe rescue plans, and no double dispatch when two managers decide at once.

Stack: TypeScript everywhere. Fastify, Zod, Drizzle ORM and PostgreSQL in the backend; Vue 3, Vite and Tailwind CSS in the console.

- [Run it](#run-it)
- [Try it in 5 minutes](#try-it-in-5-minutes)
- [Architecture](#architecture)
- [Key design decisions and trade-offs](#key-design-decisions-and-trade-offs)
- [An honest note on the "AI"](#an-honest-note-on-the-ai)
- [Assumptions](#assumptions)
- [API summary](#api-summary)
- [Tests](#tests)
- [Known limitations](#known-limitations)
- [What I would change at larger scale](#what-i-would-change-at-larger-scale)
- [AI usage](#ai-usage)

## Run it

You need Docker with Compose. Nothing else: no `.env` file and no manual setup.

```bash
docker compose up --build
```

| Open | What it is |
| --- | --- |
| http://localhost:8080 | Operations console |
| http://localhost:3000/health | Backend health, answers `{"status":"ok"}` |

On start, the backend applies the database migrations and then loads the demo data. All seeded times are relative to the database clock, so the demo does not expire.

Stop it and keep the data:

```bash
docker compose down
```

Stop it and delete the database too:

```bash
docker compose down -v
```

**Ports already in use?** Copy `.env.example` to `.env` and change `BACKEND_PORT` and `FRONTEND_PORT`.

**Database left over from an older version?** Press **Reset demo data** in the console. The startup seed only adds missing rows; it does not change existing trucks.

## Try it in 5 minutes

Open http://localhost:8080. If the page is in Bangla, press **English** at the top right. Then open the **Problem demos** page. It has one card for each problem in the brief.

Each button first resets the demo data, so you can press them in any order. The buttons call the real API, and every ✔ is computed from the API's answers: a broken guarantee shows as ✘.

### 1. Flash-surge overselling and split shipments

**Click:** **Run the rush** on card 1.

**What happens:** 50 customers book the last 10 places on truck `T-SURGE` at the same moment. Then two orders of 20 pallets, too big for any single truck on the route, are sent one after the other.

**You should see:**
- 10 booked, 40 told "full". The truck holds 10 pallets and has 10.
- The first big order is shared by two trucks: 16 pallets on `T-102` and 4 on `T-101`.
- The second big order does not fit, so none of it is booked.

### 2. Duplicate webhooks and retry storms

**Click:** **Send the copies** on card 2.

**What happens:** one order arrives 20 times in parallel. Then a truck sensor sends the same alarm 20 times, followed by 20 new alarms about the same failure.

**You should see:**
- 1 booking made, 19 copies ignored.
- 1 alarm accepted, 19 copies ignored.
- After the 20 new alarms the team still sees 1 emergency, not 21.

### 3. Cooling failure and rescue

**Click:** **Break the cooling** on card 3. Read the result, then click **Approve and move the cargo to T-B-RESCUE**.

**What happens:** truck `T-B-SICK` loses its cooling with 4 pallets of vaccine on board. A deliberately careless "AI" and the real planner both suggest rescue trucks.

**You should see:**
- Both careless suggestions are blocked, each with a reason (wrong temperature; too slow).
- The planner suggests `T-B-RESCUE`: right destination and temperature, enough space, delivers in time.
- Nothing moves until you approve. After that, the 4 pallets have a place on `T-B-RESCUE`.

The approval is recorded under the name at the top of the page. It is filled with a random nickname, which you can change.

### 4. Two dispatchers deciding at once

**Click:** **Let both approve** on card 4, then **See the history**.

**What happens:** two managers, `ops-A` and `ops-B`, approve two different rescue plans for the same cargo in the same second.

**You should see:**
- One of them gets the approval. The other is told that the decision was already made. Either one can win.
- Exactly 1 rescue truck is sent.
- The history has both attempts: one "Done" and one "Too late, already decided".

### More to try

- **✔ System checks OK** at the top opens six live consistency checks, computed in SQL.
- **Stress tests** runs the same situations with your own numbers.
- **Trucks**, **Book**, **Emergencies** and **History** are the daily-work pages. In **Emergencies** you can report a failure on any truck, choose a rescue truck yourself, or close an emergency because the cargo went to a cold store.

## Architecture

```text
  Partner ERP systems      IoT truck sensors        Dispatchers
          |                        |                     |
          |                        |            +--------v---------+
          |                        |            | Console: Vue 3   |
          |                        |            | served by nginx  |  :8080
          |                        |            +--------+---------+
          | POST /bookings         | POST /alerts        | /api/*
          v                        v                     v
  +------------------------------------------------------------------+
  | Backend: Fastify, Zod on every input                       :3000 |
  |                                                                  |
  |  bookings      alerts      incidents + rescue      approvals     |
  |  allocate,     dedupe,     planner (untrusted)     version check,|
  |  idempotency   open        -> Zod -> validator     re-validate,  |
  |                incidents   -> stored plan          move cargo    |
  +--------------------------------+---------------------------------+
                                   | short transactions, row locks
                                   v
  +------------------------------------------------------------------+
  | PostgreSQL: the only source of truth                             |
  | row locks, CHECK and UNIQUE constraints, append-only audit_log   |
  +------------------------------------------------------------------+
```

There are three containers: `postgres`, `backend` and `frontend`. There is no cache and no queue. The backend keeps no business state in memory.

**Booking** (one transaction):

1. Insert the idempotency key. If it already exists, return the stored answer, or `422` if the body is different.
2. Lock the zones that fit the route, temperature and arrival time (`FOR UPDATE`, ascending id).
3. Read the truck status again in a separate query, now that the locks are held.
4. Choose the places: the smallest single zone that fits everything, otherwise the largest free zones first.
5. Not enough space: roll back everything. Otherwise update the zones, insert the shipment, its allocations and the audit row, store the answer, and commit.

**Emergency:**

1. An alert locks the truck's zones, marks the truck `DEGRADED` (cooling failure) or moves its ETA (delay), and opens one incident for each allocation at risk.
2. A planner proposes. Its output is parsed with Zod, checked by the validator, and stored as `PROPOSED` or `REJECTED` with reason codes.
3. A dispatcher approves a plan, or picks a truck by hand. Under locks, the version is checked and the plan is validated again on fresh data. Then the cargo moves, and the truck leaves.
4. If no truck can help, the incident becomes `ESCALATED`. The backend searches again every 30 seconds until the spoilage deadline.

**State machines.** Every status change is a conditional `UPDATE ... WHERE status = <expected>`.

```text
Incident:     OPEN -> PLAN_PROPOSED | ESCALATED      ESCALATED -> PLAN_PROPOSED
              any open state -> RESOLVED (rescued) | DISMISSED (closed by hand)
Rescue plan:  PROPOSED -> APPROVED | SUPERSEDED      (invalid plans are stored as REJECTED)
Shipment:     BOOKED -> AT_RISK -> RESCUED           AT_RISK | RESCUED -> CANCELLED (dismissed)
```

**Where to look in the code**

| Path | Content |
| --- | --- |
| `backend/src/bookings/` | Allocation, idempotency, booking transaction |
| `backend/src/alerts/` | Alert ingest |
| `backend/src/rescue/` | Planners, validator, reason codes |
| `backend/src/incidents/` | Incident state machine, propose |
| `backend/src/approvals/` | Approve, override, dismiss, audit query |
| `backend/src/db/` | Schema, seed, transaction helper |
| `backend/drizzle/` | SQL migrations |
| `frontend/src/components/` | Console pages |

## Key design decisions and trade-offs

### PostgreSQL row locks instead of Redis or queues

The scarce resource is a number in a database row, so the lock lives on that same row. `SELECT ... FOR UPDATE` makes competing bookings wait in line, and the lock and the data can never disagree. A Redis lock would add a second system that can expire or fail separately. A queue would make the answer asynchronous, while partners want a yes or no.

Every transaction takes its business locks in one order, so two transactions cannot wait for each other in a circle:

```text
truck_zones (ascending id) -> trucks -> incidents -> rescue_plans
```

A booking and an alert on the same truck both lock the zones first. Either the booking commits first and the alert sees its cargo, or the alert commits first and the booking sees a broken truck.

*Cost:* bookings for the same zones run one after another, so one very popular route is limited by a single row. A lock wait over 5 seconds returns `503` with `Retry-After`. A deadlock, if one ever happens, is retried up to 3 times.

### All-or-nothing booking

A shipment that needs several trucks is booked in one transaction. If the last pallet does not fit, nothing is booked.

*Cost:* the customer gets no partial offer. The `409` answer says how many pallets are available, so they can order less.

### Database constraints as the last safety net

The application code should never break these rules. If it has a bug, PostgreSQL still refuses:

| Constraint | Prevents |
| --- | --- |
| `CHECK (0 <= reserved_pallets <= capacity_pallets)` | Overselling a zone |
| `UNIQUE (partner_id, shipment_ref)` | Booking one shipment twice |
| `UNIQUE` on idempotency keys and alert `event_id` | Processing one message twice |
| Partial `UNIQUE`: one open incident per allocation | A flood of emergencies for the same cargo |
| Partial `UNIQUE`: one `APPROVED` plan per incident | Sending two rescue trucks |
| Trigger on `audit_log` | Changing or deleting history |

### Two-layer idempotency

1. **The key.** `Idempotency-Key` is inserted in the same transaction as the booking, so one cannot exist without the other. The same key and body replay the stored answer. The same key with a different body gets `422`. Without a header, the key is `partnerId:shipmentRef`.
2. **The business key.** If a partner retries the same shipment with a *new* key, `UNIQUE (partner_id, shipment_ref)` still stops the second booking.

A booking rejected for lack of space does not store its key, so the partner can retry it later.

*Cost:* one extra insert per booking, and a table that keeps growing.

### Optimistic concurrency for dispatchers

People think for minutes, so no lock is held while they decide. Each incident has a `version`, and an approval sends the version the dispatcher saw. If it has changed, the answer is `409` with the current state. The first valid decision wins.

*Cost:* the slower dispatcher has to look again. That is intended.

### The planner proposes, the validator decides

A planner returns `unknown`, and the code treats it as untrusted input. It must pass a Zod parse and then a deterministic validator. The validator is a pure function, so the same input always gives the same answer. Plans chosen by a person go through the same validator. A plan is validated when it is proposed and again when it is approved, because the world may have changed in between.

The planner runs outside any transaction, so a slow one (such as an LLM) never holds a lock.

### A proposed plan does not reserve capacity

A proposal may never be approved, and one incident can have several. Reserving space for each would keep real customers out of scarce cold space.

*Cost:* the space can be gone by the time someone approves. Then the approval returns `409 PLAN_STALE`, nothing moves, and the dispatcher asks for a new plan.

### Failed attempts are audited in a separate transaction

A success row is written in the same transaction as the change, so both exist or neither does. A failed or conflicting attempt rolls back, and a row written inside it would disappear too. It is therefore logged in its own transaction afterwards.

*Cost:* if the process crashes between the rollback and the log, that one failure row is lost. A successful change is never missing from the history.

## An honest note on the "AI"

**The default planner is not an LLM.** `LocalScorerPlanner` is a deterministic scoring heuristic. It needs no API key and no network. It keeps only trucks that go to the cargo's destination, have the right temperature, and can deliver in time without spoiling their own cargo. It then tries, in order:

1. one active truck
2. several active trucks sharing the cargo
3. one standby truck
4. active and standby trucks together

Within a step, the score is based on travel time and spare space.

**An LLM can be added behind the same interface.** `RescuePlanner` has one method, `propose(context): Promise<unknown>`. An adapter would implement it, be added to `PLANNERS`, and be allowed in the `planner` query parameter. No LLM adapter is included. The validator would treat its output like any other.

**`UnsafeAiSimulator` exists to prove the validator.** It gives bad advice on purpose: a nearby truck with the wrong temperature, and a zone filled beyond its free space. It is not a real model.

Reasons the validator can give:

| Code | Meaning |
| --- | --- |
| `TEMP_MISMATCH` | The zone's range is not inside the range the cargo needs |
| `INSUFFICIENT_CAPACITY` | Not enough free pallets in the zone |
| `DEADLINE_MISSED` | Drive to the broken truck + 15 min transfer + drive to the destination takes too long |
| `TRUCK_INACTIVE` | The truck is not `ACTIVE` or `STANDBY`, or is the broken truck itself |
| `WRONG_DESTINATION` | An active truck that does not go to the cargo's destination |
| `OWN_CARGO_LATE` | The detour would spoil cargo already on the rescue truck |
| `UNKNOWN_ZONE` | The zone does not exist on that truck |
| `PALLET_COUNT_MISMATCH` | The plan does not move exactly the pallets at risk |

## Assumptions

- **No authentication**, as the brief asks. `partnerId` comes from the request body and is trusted.
- **`X-Operator-Id` is attribution only.** It names who decided in the audit log and gives no permissions. It may be URL-encoded, so names in any script work.
- **Routes are simplified.** A truck goes from one hub to another without stops. Travel times between the 10 cities are fixed estimates, without traffic.
- **Truck position is simplified.** On the road, a truck counts as being at the last hub it left. There is no GPS.
- **The spoilage clock starts at booking and never restarts**, not even after a rescue.
- **Temperature fit is strict:** `zone.temp_min >= required_min` and `zone.temp_max <= required_max`.
- **Moving cargo between trucks takes 15 minutes.** Normal loading takes no time.
- **Trucks leave when they are full**, when an operator sends them, or when they go on a rescue. Only trucks still at their origin take bookings.
- **Each hub has one standby truck** for rescues. It takes no bookings.

## API summary

The backend listens on http://localhost:3000. The console reaches it through `/api`. Errors look like `{ "error": "CODE", "message": "..." }`, sometimes with `details`. Invalid input is `400`, and a busy database is `503` with `Retry-After`.

| Method and path | Purpose | Main answers |
| --- | --- | --- |
| `GET /health` | Liveness | `200` |
| `POST /bookings` | Book a shipment. Optional `Idempotency-Key` | `201` booked, `200` replay, `404` unknown hub, `409` `INSUFFICIENT_CAPACITY`, `ARRIVES_TOO_LATE` or `DUPLICATE_SHIPMENT_REF`, `422` key reused |
| `POST /alerts` | IoT alert, `COOLING_FAILURE` or `DELAY`. Idempotent on `eventId` | `201` stored, `200` replay, `404` unknown truck, `422` `eventId` reused |
| `GET /incidents` | List emergencies | `200` |
| `GET /incidents/:id` | One emergency with its plans and reason codes | `200`, `404` |
| `POST /incidents/:id/propose?planner=local` | Ask a planner (`local` or `unsafe-ai`) | `201`, `409` already closed, `502` malformed planner output |
| `POST /incidents/:id/plans/:planId/approve` * | Approve a plan. Optional `Idempotency-Key` | `200`, `409` `REJECTED_CONFLICT` or `PLAN_STALE`, `422` key reused |
| `POST /incidents/:id/override` * | Choose a truck by hand | `200`, `409` conflict, `422` failed validation |
| `POST /incidents/:id/dismiss` * | Close without a rescue: the cargo went to a cold store | `200`, `409` conflict |
| `POST /trucks/:id/depart` * | Send a truck that is not full | `200`, `409` `TRUCK_EMPTY` or `TRUCK_NOT_READY` |
| `GET /audit?incidentId=&group=` | Newest 200 history rows. `group`: `bookings`, `alerts`, `rescues`, `trucks` | `200` |
| `GET /admin/zones` | All zones with truck, route and free space | `200` |
| `GET /admin/allocations` | What is on each truck now | `200` |
| `GET /admin/invariants` | Six consistency checks in one snapshot | `200` with `ok: true` or `false` |

\* needs the `X-Operator-Id` header. Approve, override and dismiss also need `expectedVersion` in the body.

Only when `DEMO_MODE=true`, which is the default in Compose:

| Method and path | Purpose |
| --- | --- |
| `POST /demo/reset` | Restore the demo data. The audit log is kept |
| `POST /demo/flash-surge` | Many parallel bookings on one truck |
| `POST /demo/retry-storm` | One booking sent many times in parallel |
| `POST /demo/alert-storm` | One alert repeated, then many different ones |
| `POST /demo/dual-approve` | Two operators approve different plans at once |
| `POST /demo/audit-guard-check` | Try to change the audit log; always rolled back |

The simulators run inside the server because a browser opens only about six connections per host. Fifty requests from a browser would not really arrive together. They still go through the normal routes, validation and transactions.

## Tests

The tests need Node 22 and the running stack. They call the real API on port 3000 with a real PostgreSQL.

**They reset the demo data before each API test**, so do not point them at data you want to keep.

```bash
docker compose up --build -d
```

```bash
cd backend && npm install && npm test
```

Set `API_URL` to test another address. Last run: 65 of 65 passed.

| File in `backend/test/` | Tests | What it proves |
| --- | --- | --- |
| `bookings.test.ts` | 8 | 50 parallel bookings on 10 places give exactly 10. Split bookings are atomic. Retries book once. A reused key with another body is refused |
| `alerts-rescue.test.ts` | 10 | Duplicate and flooding alerts open one incident per allocation. 20 rounds of alert against bookings leave no cargo without an incident. No rescue possible means `ESCALATED` |
| `approvals.test.ts` | 13 | 20 rounds of two dispatchers: always one winner and one `409`. Stale plans move nothing. Overrides are validated. Approve against dismiss has one winner. The audit log refuses changes |
| `trucks.test.ts` | 13 | Trucks leave when full, on command, or for a rescue. Accepted pallets are always on board. Shared and standby rescues work. A detour never spoils a truck's own cargo |
| `validator.test.ts` | 14 | Pure unit tests for all eight reason codes, malformed planner output, and planner order |
| `demo.test.ts` | 7 | The simulators behind the console report correct results |

After changing `backend/src/db/schema.ts`, create a migration with:

```bash
cd backend && npm run db:generate
```

## Known limitations

**Behaviour to know about**

- **Shipment status is too coarse for split shipments.** When one part is rescued, the whole shipment shows `RESCUED`, even if another part is still at risk. It also stays `RESCUED` if the rescue truck breaks down later. The incidents themselves are correct, so nothing is lost from the emergency list.
- **Idempotency keys are shared by all partners.** If two partners send the same `Idempotency-Key`, the second gets `422`. The key should be unique per partner.
- **Idempotency keys never expire.** They need a cleanup job.

**Not built**

- There is no arrival or delivery step, and no way to cancel a normal booking. A truck stays on the road until the demo data is reset.
- There is no live position. A rescue by a truck already on the road is judged from the last hub it left, so its travel time can be wrong.
- The search for escalated incidents is a timer inside the backend. With several backend instances, each would run it. That is safe because of the locks, but wasteful.
- Demo endpoints, including reset, are on by default for evaluation. Set `DEMO_MODE=false` anywhere else.

**Not measured**

- The tests show that the results are correct under concurrency. They do not measure throughput or latency. There are no load tests.
- There are no automated tests for the console.

## What I would change at larger scale

1. **Measure first.** Run load tests with realistic booking peaks to find where row locks become the limit.
2. **Partition by route.** Bookings on different routes do not compete, so zones and shipments can be split by lane.
3. **Single-writer queue per lane.** For the hottest lanes, one worker takes bookings in order and in batches, instead of many transactions waiting for the same rows. The API then has to answer asynchronously or wait for the worker. The database constraints stay as the safety net.
4. **Real LLM adapter.** Add it behind `RescuePlanner` with a timeout and a fallback to the local planner. The validator stays the gate.
5. **Operations.** Move the retry timer to a job runner with leader election, push updates to the console instead of polling, and archive old audit rows and keys.

## AI usage

- Planning and design review were discussed in a separate chat assistant.
- All code was written with Claude Code. Its logs are in [git-log.md](git-log.md).
