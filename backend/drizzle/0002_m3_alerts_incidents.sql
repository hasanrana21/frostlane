ALTER TYPE "public"."incident_status" ADD VALUE 'PLAN_PROPOSED';--> statement-breakpoint
ALTER TYPE "public"."incident_status" ADD VALUE 'ESCALATED';--> statement-breakpoint
ALTER TYPE "public"."truck_status" ADD VALUE 'DEGRADED';--> statement-breakpoint
DROP INDEX "incidents_one_open_per_allocation";--> statement-breakpoint
ALTER TABLE "alerts" ADD COLUMN "result" jsonb;--> statement-breakpoint
ALTER TABLE "incidents" ADD COLUMN "escalation_reason" text;--> statement-breakpoint
CREATE UNIQUE INDEX "incidents_one_active_per_allocation" ON "incidents" USING btree ("allocation_id") WHERE status NOT IN ('RESOLVED', 'DISMISSED');