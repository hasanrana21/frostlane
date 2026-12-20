ALTER TYPE "public"."audit_outcome" ADD VALUE 'REJECTED_CONFLICT';--> statement-breakpoint
ALTER TYPE "public"."audit_outcome" ADD VALUE 'PLAN_STALE';--> statement-breakpoint
ALTER TYPE "public"."audit_outcome" ADD VALUE 'REJECTED';--> statement-breakpoint
ALTER TYPE "public"."shipment_status" ADD VALUE 'RESCUED';--> statement-breakpoint
CREATE TABLE "approval_idempotency_keys" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"incident_id" integer NOT NULL,
	"request_hash" text NOT NULL,
	"response_status" integer NOT NULL,
	"response_body" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "approval_idempotency_keys_key_unique" UNIQUE("key")
);
