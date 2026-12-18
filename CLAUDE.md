# Frostlane: Cold-Chain Pallet Booking & Emergency Re-allocation Platform

Assignment brief: docs/assignment.pdf (read it when you need requirements).
This is a prototype of core logic only. No authentication.

## Stack (all TypeScript)
- Backend: Node 22, Fastify, Zod, Drizzle ORM, PostgreSQL
- Frontend: Vue 3, Vite, Tailwind CSS
- Everything runs via: docker compose up --build (must work with no .env file)

## Core rules (non-negotiable)
- A booking is all-or-nothing: one DB transaction, never a partial booking.
- DB CHECK constraint: 0 <= reserved_pallets <= capacity_pallets.
- Lock order in EVERY transaction:
  truck_zones (ascending id) -> trucks -> incidents -> rescue_plans.
- Booking takes zone locks first, then checks truck status in a separate query.
- Alert ingest locks the truck's zones BEFORE reading its allocations.
- Temperature fit: zone.temp_min >= req_min AND zone.temp_max <= req_max.
- Idempotency: the Idempotency-Key insert and the booking happen in the SAME
  transaction. Same key + different body -> 422. Also UNIQUE (partner_id, shipment_ref).
  partner_id comes from the request body (no auth) - document as an assumption.
- Capacity-rejected bookings do not store the key (client may retry later).
- Status changes only via conditional UPDATE ... WHERE status = <expected>.
  Shipments, incidents and rescue_plans are explicit state machines.
- The rescue planner only PROPOSES. Planner output is untrusted: Zod parse, then a
  deterministic validator that returns reason codes (TEMP_MISMATCH,
  INSUFFICIENT_CAPACITY, DEADLINE_MISSED, TRUCK_INACTIVE). Never commit an
  unvalidated plan.
- Approve/override uses optimistic concurrency (version check). The loser gets 409.
- Audit: success rows are written in the same transaction as the change.
  Failed or conflicting attempts are logged in a SEPARATE transaction.
- All times are relative (DB now() + intervals). Never hardcode absolute
  timestamps in seed data.

## Working rules
- Do not add dependencies, Redis, queues, or auth without asking me first.
- Keep changes small and focused. Do one milestone at a time.
- Before using any non-trivial concept, explain it briefly in plain words.
- Never commit secrets. Provide .env.example only. Keep a .dockerignore
  (exclude node_modules) for backend and frontend.
- Verify by running commands; never claim tests passed unless you ran them.
- Reply to me in Bangla. Keep code, commands, file names, commit messages,
  README, and technical terms in English.