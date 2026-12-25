<div align="center">

# ❄️ Frostlane

**Cold cargo gets a place. If its truck breaks down, it gets a rescue.**

[Start it](#-start-it) · [See it work](#-see-it-work-in-5-minutes) · [How it works](#-how-it-works) · [For engineers](#-for-engineers) · [Limits](#-known-limitations)

</div>

---

## 📦 The story of four pallets

Four pallets of vaccine are on a refrigerated truck from Sylhet to Dhaka. They must stay between 2 and 8 °C. On the way, the cooling stops. **The vaccine has a few hours left.**

Someone now has to find another truck that is cold enough, has room, goes to Dhaka and can get there in time. By phone, that takes too long. A wrong guess ruins the vaccine.

Frostlane does the searching and the checking. A person makes the decision.

```mermaid
flowchart LR
    A["📦 Book<br/>pallet places"] --> B["🚚 Truck<br/>on the road"]
    B --> C["🌡️ Cooling<br/>fails"]
    C --> D["🔎 Frostlane finds<br/>a safe truck"]
    D --> E["👤 A person<br/>approves"]
    E --> F["✅ Cargo moves<br/>to the new truck"]
```

**In one paragraph:** Frostlane is a working prototype for companies that ship vaccines, seafood and fresh food. Instead of renting a whole refrigerated truck, they book only the pallet places they need. When a truck loses its cooling or runs late, Frostlane suggests a rescue that has passed fixed safety checks, and a dispatcher approves it.

## 🎯 Four problems, four promises

| | What goes wrong today | What Frostlane promises |
| :---: | --- | --- |
| **1** | Hundreds of customers grab the last places at once. Trucks are overbooked, or half an order is left behind. | **A place is sold once.** An order is booked completely or not at all. |
| **2** | A computer gets no quick answer and sends the same order again and again. | **One order, one booking,** no matter how often it is sent. |
| **3** | A truck's cooling fails. Finding a new truck by hand is slow, and trusting an AI blindly is dangerous. | **Fast suggestions, checked by fixed rules.** Nothing moves until a person says yes. |
| **4** | Two managers pick different rescue trucks in the same second. | **The first decision counts.** One truck is sent, and both attempts are recorded. |

You can watch all four happen in the [five-minute tour](#-see-it-work-in-5-minutes).

## 🚀 Start it

You need [Docker](https://docs.docker.com/get-started/get-docker/) and nothing else. In the project folder, run:

```bash
docker compose up --build
```

Then open **http://localhost:8080**. The demo trucks and cargo are already there, and the page works in English and Bangla.

| Address | What it is |
| --- | --- |
| http://localhost:8080 | The console: the pages you click through |
| http://localhost:3000/health | A quick check that the server is alive. It answers `{"status":"ok"}` |

<details>
<summary><b>Stopping it, port conflicts and old data</b></summary>

<br/>

Stop it and keep the data:

```bash
docker compose down
```

Stop it and delete the database too:

```bash
docker compose down -v
```

**A port is already in use?** Copy `.env.example` to `.env` and change `BACKEND_PORT` and `FRONTEND_PORT`. Without a conflict you do not need a `.env` file.

**A database is left over from an older version?** Press **Reset demo data** in the console. The start-up only adds missing demo rows; it does not change existing trucks.

</details>

## 👀 See it work in 5 minutes

Open http://localhost:8080 and go to the **Problem demos** page. If the page is in Bangla, press **English** at the top right first.

There is one card for each problem. Each button starts with fresh demo data, so press them in any order. The results are not fixed texts: every ✔ is worked out from what the system really did, and a broken promise would show ✘.

### 1️⃣ Everyone books at once

> 👉 Press **Run the rush**

50 customers want the last 10 places on one truck, all at the same moment. Then two large orders of 20 pallets arrive.

- ✔ 10 booked, 40 told "full". The truck is exactly full, never over.
- ✔ The first large order fits on no single truck, so two trucks share it: 16 + 4 pallets.
- ✔ The second large order does not fit, so none of it is booked. Nothing is left half-booked.

### 2️⃣ The same message, again and again

> 👉 Press **Send the copies**

One order arrives 20 times. Then a truck's sensor repeats one alarm 20 times and sends 20 new ones about the same failure.

- ✔ 1 booking made, 19 copies ignored.
- ✔ 1 alarm accepted, 19 copies ignored.
- ✔ The team sees 1 emergency, not 21.

### 3️⃣ The cooling fails

> 👉 Press **Break the cooling**, read the result, then press **Approve and move the cargo to T-B-RESCUE**

This is the story from the top of the page. A deliberately careless "AI" gives advice first, then the real planner.

- ✔ Both careless ideas are blocked, each with a reason: wrong temperature, too slow.
- ✔ The planner finds a safe truck: right destination, right temperature, enough space, in time.
- ✔ Nothing moves until you approve. Then all 4 pallets have a place on the new truck.

Your approval is saved under the name at the top of the page. A random nickname is filled in, and you can change it.

### 4️⃣ Two managers, one second

> 👉 Press **Let both approve**, then **See the history**

Two managers, `ops-A` and `ops-B`, approve two different rescue trucks for the same cargo.

- ✔ One gets the approval. The other is told it was already decided. Either one can win.
- ✔ Exactly 1 rescue truck is sent.
- ✔ The history shows both: one "Done", one "Too late, already decided".

### Want to look around?

| Page | What you can do there |
| --- | --- |
| **Trucks** | Search a route for free space, and see every truck and what it carries |
| **Book** | Book space for your own shipment |
| **Emergencies** | Report a broken truck, find a rescue, or choose a truck yourself |
| **History** | See everything that was done or refused. Nobody can edit it |
| **Stress tests** | Repeat the demos with your own numbers |

The green **✔ System checks OK** at the top is live. It keeps checking six rules, such as "no truck is overbooked".

## 💡 How it works

You can follow this part without a technical background.

**Booking is like buying cinema seats.** While your order is being checked, those places are held for a moment, so nobody else can take them. You get all the seats you asked for, or none.

**Every order carries a ticket number.** If the same number arrives again, Frostlane hands back the first answer instead of booking again.

**The planner advises, and the safety check decides.** Every rescue idea, whether from the planner, an AI or a person, must pass the same questions:

```mermaid
flowchart TD
    P["💭 A rescue idea<br/>from the planner, an AI or a person"] --> Q{"Safety check<br/>Right temperature?<br/>Enough free space?<br/>Right destination?<br/>In time for this cargo?<br/>In time for the truck's own cargo?"}
    Q -- "any answer is no" --> R["⛔ Blocked<br/>with the reason"]
    Q -- "all yes" --> S["👤 A person approves"]
    S --> T{"Checked again.<br/>Still safe?"}
    T -- "no" --> U["🔁 Nothing moves,<br/>find a new plan"]
    T -- "yes" --> V["✅ Cargo moves"]
```

**And if no truck can help?** Frostlane says so clearly, shows the time left and advises taking the cargo to a cold store nearby. It keeps searching every 30 seconds.

### Words used here

| Word | Meaning |
| --- | --- |
| **Pallet** | A loaded platform of goods. The unit in which space is booked |
| **Zone** | A part of a truck with its own temperature, chilled or frozen |
| **Hub** | A city where trucks start and end |
| **Spoilage deadline** | The moment after which the cargo is no longer good |
| **Incident** | One emergency for one piece of cargo. The console says "emergency" |
| **Standby truck** | An empty truck kept in each city, used only for rescues |

---

# 🔧 For engineers

TypeScript everywhere: Fastify, Zod, Drizzle ORM and PostgreSQL in the backend; Vue 3, Vite and Tailwind CSS in the console.

## Architecture

```mermaid
flowchart TB
    ERP["Partner ERP systems"] -- "POST /bookings" --> API
    IOT["IoT truck sensors"] -- "POST /alerts" --> API
    OPS["Dispatchers"] --> UI["Console<br/>Vue 3, nginx, port 8080"]
    UI -- "/api" --> API
    subgraph BE["Backend: Fastify, port 3000"]
        API["Routes<br/>Zod checks every input"] --> BOOK["Bookings"]
        API --> ALERT["Alerts"]
        API --> RESCUE["Rescue<br/>untrusted planner, then validator"]
        API --> APPROVE["Approvals<br/>version check, validate again"]
    end
    BOOK --> DB[("PostgreSQL<br/>row locks, constraints,<br/>append-only audit log")]
    ALERT --> DB
    RESCUE --> DB
    APPROVE --> DB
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

```mermaid
stateDiagram-v2
    direction LR
    [*] --> OPEN
    OPEN --> PLAN_PROPOSED: safe plan found
    OPEN --> ESCALATED: no truck can help
    ESCALATED --> PLAN_PROPOSED: later search works
    PLAN_PROPOSED --> RESOLVED: approved or chosen by hand
    OPEN --> RESOLVED: truck chosen by hand
    ESCALATED --> RESOLVED: truck chosen by hand
    PLAN_PROPOSED --> DISMISSED: cold store
    OPEN --> DISMISSED: cold store
    ESCALATED --> DISMISSED: cold store
```

- **Incident:** the diagram above. `RESOLVED` and `DISMISSED` are final.
- **Rescue plan:** `PROPOSED` becomes `APPROVED` or `SUPERSEDED`. Invalid plans are stored as `REJECTED`.
- **Shipment:** `BOOKED` → `AT_RISK` → `RESCUED`, or `CANCELLED` after a dismissal.

<details>
<summary><b>Where to look in the code</b></summary>

<br/>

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

</details>

## Key design decisions and trade-offs

| Decision | In plain words |
| --- | --- |
| Row locks in PostgreSQL | People wait in line for the same seat, for a moment |
| All-or-nothing booking | You get the whole order or a clear "no" |
| Database constraints | Even a bug in the code cannot sell a place twice |
| Two-layer idempotency | Both the ticket number and the order number stop copies |
| Version check | You cannot approve something that changed while you were reading |
| Planner proposes, validator decides | Advice is welcome from anyone, but it has to pass the check |
| No reservation for proposals | An idea does not block a place that a customer could use |
| Separate audit for failures | Refused attempts stay in the history too |

The reasons and the costs:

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

## 🤖 An honest note on the "AI"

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

<details>
<summary><b>All endpoints</b></summary>

<br/>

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

</details>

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

<details>
<summary><b>What each test file proves</b></summary>

<br/>

| File in `backend/test/` | Tests | What it proves |
| --- | --- | --- |
| `bookings.test.ts` | 8 | 50 parallel bookings on 10 places give exactly 10. Split bookings are atomic. Retries book once. A reused key with another body is refused |
| `alerts-rescue.test.ts` | 10 | Duplicate and flooding alerts open one incident per allocation. 20 rounds of alert against bookings leave no cargo without an incident. No rescue possible means `ESCALATED` |
| `approvals.test.ts` | 13 | 20 rounds of two dispatchers: always one winner and one `409`. Stale plans move nothing. Overrides are validated. Approve against dismiss has one winner. The audit log refuses changes |
| `trucks.test.ts` | 13 | Trucks leave when full, on command, or for a rescue. Accepted pallets are always on board. Shared and standby rescues work. A detour never spoils a truck's own cargo |
| `validator.test.ts` | 14 | Pure unit tests for all eight reason codes, malformed planner output, and planner order |
| `demo.test.ts` | 7 | The simulators behind the console report correct results |

</details>

After changing `backend/src/db/schema.ts`, create a migration with:

```bash
cd backend && npm run db:generate
```

## 🚧 Known limitations

This is a prototype. These are the gaps I know about.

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
