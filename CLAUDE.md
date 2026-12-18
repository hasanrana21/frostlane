# Frostlane: Cold-Chain Pallet Booking & Emergency Re-allocation Platform

Assignment brief: docs/assignment.pdf (read it when you need requirements).
This is a prototype of core logic only. No authentication.

## Stack (all TypeScript)
- Backend: Node 22, Fastify, Zod, Drizzle ORM, PostgreSQL
- Frontend: Vue 3, Vite, Tailwind CSS
- Everything runs via: docker compose up --build

## Non-negotiable rules
- A booking is all-or-nothing: one DB transaction, never a partial booking.
- Always lock truck_zone rows in ascending id order (prevents deadlocks).
- Add a DB CHECK constraint so reserved pallets can never exceed capacity.
- Booking requests use an Idempotency-Key; the same key returns the original result.
- The rescue planner only PROPOSES a plan. A deterministic validator decides.
  Never commit an unvalidated plan.
- Dispatcher approvals use optimistic concurrency (version check); the loser gets 409.
- Every booking/incident change writes an audit_log row in the same transaction.

## Working rules
- Do not add dependencies, Redis, queues, or auth without asking me first.
- Keep changes small and focused. Do one milestone at a time.
- Before using any non-trivial concept, explain it briefly in plain words.
- Never commit secrets. Provide .env.example only.
- Verify by running commands; never claim tests passed unless you ran them.
- Reply to me in Bangla. Keep code, commands, file names, commit messages,
  README, and technical terms in English.