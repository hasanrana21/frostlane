CREATE TYPE "public"."alert_type" AS ENUM('COOLING_FAILURE', 'DELAY');--> statement-breakpoint
CREATE TYPE "public"."allocation_status" AS ENUM('ACTIVE', 'RELEASED');--> statement-breakpoint
CREATE TYPE "public"."audit_outcome" AS ENUM('SUCCESS', 'FAILED', 'CONFLICT');--> statement-breakpoint
CREATE TYPE "public"."incident_status" AS ENUM('OPEN', 'RESOLVED', 'DISMISSED');--> statement-breakpoint
CREATE TYPE "public"."plan_source" AS ENUM('PLANNER', 'MANUAL');--> statement-breakpoint
CREATE TYPE "public"."plan_status" AS ENUM('PROPOSED', 'APPROVED', 'REJECTED', 'SUPERSEDED');--> statement-breakpoint
CREATE TYPE "public"."shipment_status" AS ENUM('BOOKED', 'AT_RISK', 'DELIVERED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."truck_status" AS ENUM('ACTIVE', 'DISABLED', 'MAINTENANCE');--> statement-breakpoint
CREATE TYPE "public"."zone_kind" AS ENUM('FROZEN', 'CHILLED');--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" serial PRIMARY KEY NOT NULL,
	"event_id" text NOT NULL,
	"truck_id" integer NOT NULL,
	"type" "alert_type" NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alerts_event_id_unique" UNIQUE("event_id")
);
--> statement-breakpoint
CREATE TABLE "allocations" (
	"id" serial PRIMARY KEY NOT NULL,
	"shipment_id" integer NOT NULL,
	"truck_zone_id" integer NOT NULL,
	"pallets" integer NOT NULL,
	"status" "allocation_status" DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "allocations_pallets_positive" CHECK ("allocations"."pallets" > 0)
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text,
	"outcome" "audit_outcome" NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hubs" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hubs_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"partner_id" text NOT NULL,
	"request_hash" text NOT NULL,
	"response_status" integer NOT NULL,
	"response_body" jsonb NOT NULL,
	"shipment_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "incidents" (
	"id" serial PRIMARY KEY NOT NULL,
	"alert_id" integer NOT NULL,
	"allocation_id" integer NOT NULL,
	"status" "incident_status" DEFAULT 'OPEN' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"deadline_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "rescue_plans" (
	"id" serial PRIMARY KEY NOT NULL,
	"incident_id" integer NOT NULL,
	"source" "plan_source" NOT NULL,
	"status" "plan_status" DEFAULT 'PROPOSED' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"moves" jsonb NOT NULL,
	"validation" jsonb,
	"created_by" text NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shipments" (
	"id" serial PRIMARY KEY NOT NULL,
	"partner_id" text NOT NULL,
	"shipment_ref" text NOT NULL,
	"pallets" integer NOT NULL,
	"req_temp_min" integer NOT NULL,
	"req_temp_max" integer NOT NULL,
	"spoilage_window_minutes" integer NOT NULL,
	"origin_hub_id" integer NOT NULL,
	"destination_hub_id" integer NOT NULL,
	"status" "shipment_status" DEFAULT 'BOOKED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipments_partner_ref_uq" UNIQUE("partner_id","shipment_ref"),
	CONSTRAINT "shipments_pallets_positive" CHECK ("shipments"."pallets" > 0),
	CONSTRAINT "shipments_temp_range" CHECK ("shipments"."req_temp_min" <= "shipments"."req_temp_max"),
	CONSTRAINT "shipments_spoilage_positive" CHECK ("shipments"."spoilage_window_minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "travel_times" (
	"from_hub_id" integer NOT NULL,
	"to_hub_id" integer NOT NULL,
	"minutes" integer NOT NULL,
	CONSTRAINT "travel_times_from_hub_id_to_hub_id_pk" PRIMARY KEY("from_hub_id","to_hub_id"),
	CONSTRAINT "travel_times_distinct_hubs" CHECK ("travel_times"."from_hub_id" <> "travel_times"."to_hub_id"),
	CONSTRAINT "travel_times_minutes_positive" CHECK ("travel_times"."minutes" > 0)
);
--> statement-breakpoint
CREATE TABLE "truck_zones" (
	"id" serial PRIMARY KEY NOT NULL,
	"truck_id" integer NOT NULL,
	"code" text NOT NULL,
	"kind" "zone_kind" NOT NULL,
	"temp_min" integer NOT NULL,
	"temp_max" integer NOT NULL,
	"capacity_pallets" integer NOT NULL,
	"reserved_pallets" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "truck_zones_truck_code_uq" UNIQUE("truck_id","code"),
	CONSTRAINT "truck_zones_reserved_within_capacity" CHECK ("truck_zones"."reserved_pallets" >= 0 AND "truck_zones"."reserved_pallets" <= "truck_zones"."capacity_pallets"),
	CONSTRAINT "truck_zones_capacity_positive" CHECK ("truck_zones"."capacity_pallets" > 0),
	CONSTRAINT "truck_zones_temp_range" CHECK ("truck_zones"."temp_min" <= "truck_zones"."temp_max")
);
--> statement-breakpoint
CREATE TABLE "trucks" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"status" "truck_status" DEFAULT 'ACTIVE' NOT NULL,
	"current_hub_id" integer,
	"origin_hub_id" integer NOT NULL,
	"destination_hub_id" integer NOT NULL,
	"eta_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trucks_code_unique" UNIQUE("code"),
	CONSTRAINT "trucks_route_distinct" CHECK ("trucks"."origin_hub_id" <> "trucks"."destination_hub_id")
);
--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_truck_id_trucks_id_fk" FOREIGN KEY ("truck_id") REFERENCES "public"."trucks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocations" ADD CONSTRAINT "allocations_truck_zone_id_truck_zones_id_fk" FOREIGN KEY ("truck_zone_id") REFERENCES "public"."truck_zones"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_alert_id_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alerts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incidents" ADD CONSTRAINT "incidents_allocation_id_allocations_id_fk" FOREIGN KEY ("allocation_id") REFERENCES "public"."allocations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rescue_plans" ADD CONSTRAINT "rescue_plans_incident_id_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_origin_hub_id_hubs_id_fk" FOREIGN KEY ("origin_hub_id") REFERENCES "public"."hubs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_destination_hub_id_hubs_id_fk" FOREIGN KEY ("destination_hub_id") REFERENCES "public"."hubs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_times" ADD CONSTRAINT "travel_times_from_hub_id_hubs_id_fk" FOREIGN KEY ("from_hub_id") REFERENCES "public"."hubs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "travel_times" ADD CONSTRAINT "travel_times_to_hub_id_hubs_id_fk" FOREIGN KEY ("to_hub_id") REFERENCES "public"."hubs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "truck_zones" ADD CONSTRAINT "truck_zones_truck_id_trucks_id_fk" FOREIGN KEY ("truck_id") REFERENCES "public"."trucks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trucks" ADD CONSTRAINT "trucks_current_hub_id_hubs_id_fk" FOREIGN KEY ("current_hub_id") REFERENCES "public"."hubs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trucks" ADD CONSTRAINT "trucks_origin_hub_id_hubs_id_fk" FOREIGN KEY ("origin_hub_id") REFERENCES "public"."hubs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trucks" ADD CONSTRAINT "trucks_destination_hub_id_hubs_id_fk" FOREIGN KEY ("destination_hub_id") REFERENCES "public"."hubs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "allocations_shipment_idx" ON "allocations" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "allocations_zone_idx" ON "allocations" USING btree ("truck_zone_id");--> statement-breakpoint
CREATE INDEX "audit_log_entity_idx" ON "audit_log" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "incidents_one_open_per_allocation" ON "incidents" USING btree ("allocation_id") WHERE status = 'OPEN';--> statement-breakpoint
CREATE INDEX "rescue_plans_incident_idx" ON "rescue_plans" USING btree ("incident_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rescue_plans_one_approved_per_incident" ON "rescue_plans" USING btree ("incident_id") WHERE status = 'APPROVED';