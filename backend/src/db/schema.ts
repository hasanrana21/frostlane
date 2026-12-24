import { sql } from "drizzle-orm";
import {
  bigserial,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

// ---------- Enums ----------

// DEGRADED = cooling failed; the truck takes no new bookings and is not a rescue candidate.
// STANDBY = an empty truck kept at a hub for emergencies. It takes no bookings and is used
// for a rescue only when no ACTIVE truck can help; approving such a plan makes it ACTIVE.
export const truckStatus = pgEnum("truck_status", ["ACTIVE", "DISABLED", "MAINTENANCE", "DEGRADED", "STANDBY"]);
export const zoneKind = pgEnum("zone_kind", ["FROZEN", "CHILLED"]);
export const shipmentStatus = pgEnum("shipment_status", [
  "BOOKED",
  "AT_RISK",
  "DELIVERED",
  "CANCELLED",
  "RESCUED", // M4: the at-risk pallets were moved to a rescue truck
]);
export const allocationStatus = pgEnum("allocation_status", ["ACTIVE", "RELEASED"]);
export const alertType = pgEnum("alert_type", ["COOLING_FAILURE", "DELAY"]);
// State machine (see src/incidents/state.ts):
//   OPEN -> PLAN_PROPOSED | ESCALATED, ESCALATED -> PLAN_PROPOSED, ... -> RESOLVED | DISMISSED (M4).
export const incidentStatus = pgEnum("incident_status", [
  "OPEN",
  "RESOLVED",
  "DISMISSED",
  "PLAN_PROPOSED",
  "ESCALATED",
]);
export const planSource = pgEnum("plan_source", ["PLANNER", "MANUAL"]);
export const planStatus = pgEnum("plan_status", [
  "PROPOSED",
  "APPROVED",
  "REJECTED",
  "SUPERSEDED",
]);
// M4 adds: REJECTED_CONFLICT (lost an approve race / stale version), PLAN_STALE (plan no
// longer valid at approve time), REJECTED (manual override failed the validator).
export const auditOutcome = pgEnum("audit_outcome", [
  "SUCCESS",
  "FAILED",
  "CONFLICT",
  "REJECTED_CONFLICT",
  "PLAN_STALE",
  "REJECTED",
]);

const tsz = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => tsz("created_at").notNull().defaultNow();
const updatedAt = () => tsz("updated_at").notNull().defaultNow();

// ---------- Network ----------

export const hubs = pgTable("hubs", {
  id: serial("id").primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  createdAt: createdAt(),
});

export const travelTimes = pgTable(
  "travel_times",
  {
    fromHubId: integer("from_hub_id")
      .notNull()
      .references(() => hubs.id),
    toHubId: integer("to_hub_id")
      .notNull()
      .references(() => hubs.id),
    minutes: integer("minutes").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.fromHubId, t.toHubId] }),
    check("travel_times_distinct_hubs", sql`${t.fromHubId} <> ${t.toHubId}`),
    check("travel_times_minutes_positive", sql`${t.minutes} > 0`),
  ],
);

// ---------- Fleet ----------

export const trucks = pgTable(
  "trucks",
  {
    id: serial("id").primaryKey(),
    code: text("code").notNull().unique(),
    status: truckStatus("status").notNull().default("ACTIVE"),
    currentHubId: integer("current_hub_id").references(() => hubs.id), // null = in transit
    originHubId: integer("origin_hub_id")
      .notNull()
      .references(() => hubs.id),
    destinationHubId: integer("destination_hub_id")
      .notNull()
      .references(() => hubs.id),
    etaAt: tsz("eta_at").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [check("trucks_route_distinct", sql`${t.originHubId} <> ${t.destinationHubId}`)],
);

export const truckZones = pgTable(
  "truck_zones",
  {
    id: serial("id").primaryKey(),
    truckId: integer("truck_id")
      .notNull()
      .references(() => trucks.id),
    code: text("code").notNull(),
    kind: zoneKind("kind").notNull(),
    tempMin: integer("temp_min").notNull(),
    tempMax: integer("temp_max").notNull(),
    capacityPallets: integer("capacity_pallets").notNull(),
    reservedPallets: integer("reserved_pallets").notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("truck_zones_truck_code_uq").on(t.truckId, t.code),
    // Core guarantee: a zone can never be oversold, even if app code has a bug.
    check(
      "truck_zones_reserved_within_capacity",
      sql`${t.reservedPallets} >= 0 AND ${t.reservedPallets} <= ${t.capacityPallets}`,
    ),
    check("truck_zones_capacity_positive", sql`${t.capacityPallets} > 0`),
    check("truck_zones_temp_range", sql`${t.tempMin} <= ${t.tempMax}`),
  ],
);

// ---------- Bookings ----------

export const shipments = pgTable(
  "shipments",
  {
    id: serial("id").primaryKey(),
    partnerId: text("partner_id").notNull(),
    shipmentRef: text("shipment_ref").notNull(),
    pallets: integer("pallets").notNull(),
    reqTempMin: integer("req_temp_min").notNull(),
    reqTempMax: integer("req_temp_max").notNull(),
    spoilageWindowMinutes: integer("spoilage_window_minutes").notNull(),
    originHubId: integer("origin_hub_id")
      .notNull()
      .references(() => hubs.id),
    destinationHubId: integer("destination_hub_id")
      .notNull()
      .references(() => hubs.id),
    status: shipmentStatus("status").notNull().default("BOOKED"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique("shipments_partner_ref_uq").on(t.partnerId, t.shipmentRef),
    check("shipments_pallets_positive", sql`${t.pallets} > 0`),
    check("shipments_temp_range", sql`${t.reqTempMin} <= ${t.reqTempMax}`),
    check("shipments_spoilage_positive", sql`${t.spoilageWindowMinutes} > 0`),
  ],
);

export const allocations = pgTable(
  "allocations",
  {
    id: serial("id").primaryKey(),
    shipmentId: integer("shipment_id")
      .notNull()
      .references(() => shipments.id),
    truckZoneId: integer("truck_zone_id")
      .notNull()
      .references(() => truckZones.id),
    pallets: integer("pallets").notNull(),
    status: allocationStatus("status").notNull().default("ACTIVE"),
    createdAt: createdAt(),
    releasedAt: tsz("released_at"),
  },
  (t) => [
    check("allocations_pallets_positive", sql`${t.pallets} > 0`),
    index("allocations_shipment_idx").on(t.shipmentId),
    index("allocations_zone_idx").on(t.truckZoneId),
  ],
);

export const idempotencyKeys = pgTable("idempotency_keys", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  partnerId: text("partner_id").notNull(),
  requestHash: text("request_hash").notNull(),
  responseStatus: integer("response_status").notNull(),
  responseBody: jsonb("response_body").notNull(),
  shipmentId: integer("shipment_id").references(() => shipments.id),
  createdAt: createdAt(),
});

// Idempotency keys for approve (M4). Separate from booking keys, which belong to a partner.
export const approvalIdempotencyKeys = pgTable("approval_idempotency_keys", {
  id: serial("id").primaryKey(),
  key: text("key").notNull().unique(),
  incidentId: integer("incident_id").notNull(),
  requestHash: text("request_hash").notNull(),
  responseStatus: integer("response_status").notNull(),
  responseBody: jsonb("response_body").notNull(),
  createdAt: createdAt(),
});

// ---------- Disruptions ----------

export const alerts = pgTable("alerts", {
  id: serial("id").primaryKey(),
  eventId: text("event_id").notNull().unique(),
  truckId: integer("truck_id")
    .notNull()
    .references(() => trucks.id),
  type: alertType("type").notNull(),
  payload: jsonb("payload").notNull().default({}),
  // Response of the first successful ingest; a duplicate eventId replays it.
  result: jsonb("result"),
  receivedAt: tsz("received_at").notNull().defaultNow(),
});

export const incidents = pgTable(
  "incidents",
  {
    id: serial("id").primaryKey(),
    alertId: integer("alert_id")
      .notNull()
      .references(() => alerts.id),
    allocationId: integer("allocation_id")
      .notNull()
      .references(() => allocations.id),
    status: incidentStatus("status").notNull().default("OPEN"),
    version: integer("version").notNull().default(1),
    deadlineAt: tsz("deadline_at").notNull(), // spoilage deadline
    escalationReason: text("escalation_reason"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    closedAt: tsz("closed_at"),
  },
  (t) => [
    // Only one not-closed incident (OPEN / PLAN_PROPOSED / ESCALATED) per allocation;
    // closed ones (RESOLVED / DISMISSED) may pile up. Written with the OLD enum values only,
    // because Postgres cannot use an enum value in the same transaction that added it.
    uniqueIndex("incidents_one_active_per_allocation")
      .on(t.allocationId)
      .where(sql`status NOT IN ('RESOLVED', 'DISMISSED')`),
  ],
);

export const rescuePlans = pgTable(
  "rescue_plans",
  {
    id: serial("id").primaryKey(),
    incidentId: integer("incident_id")
      .notNull()
      .references(() => incidents.id),
    source: planSource("source").notNull(),
    status: planStatus("status").notNull().default("PROPOSED"),
    version: integer("version").notNull().default(1),
    moves: jsonb("moves").notNull(),
    validation: jsonb("validation"),
    createdBy: text("created_by").notNull(),
    decidedBy: text("decided_by"),
    decidedAt: tsz("decided_at"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("rescue_plans_incident_idx").on(t.incidentId),
    // Safety net against double dispatch: at most one APPROVED plan per incident.
    uniqueIndex("rescue_plans_one_approved_per_incident")
      .on(t.incidentId)
      .where(sql`status = 'APPROVED'`),
  ],
);

// ---------- Audit (append-only, enforced by trigger in migration 0001) ----------

export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    occurredAt: tsz("occurred_at").notNull().defaultNow(),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    outcome: auditOutcome("outcome").notNull(),
    details: jsonb("details").notNull().default({}),
  },
  (t) => [index("audit_log_entity_idx").on(t.entityType, t.entityId)],
);
