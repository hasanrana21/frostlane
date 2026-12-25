// Shapes returned by the backend (see backend/src/**/routes.ts and services).

export type Zone = {
  zoneId: number;
  zoneCode: string;
  kind: string;
  tempMin: number;
  tempMax: number;
  capacity: number;
  reserved: number;
  free: number;
  truckId: number;
  truckCode: string;
  truckStatus: string;
  currentHubId: number | null;
  minutesToArrival: number;
  originHubId: number;
  originCode: string;
  originName: string;
  destinationHubId: number;
  destinationCode: string;
  destinationName: string;
};

export type TruckAllocation = {
  allocationId: number;
  pallets: number;
  zoneId: number;
  zoneCode: string;
  truckId: number;
  shipmentId: number;
  partnerId: string;
  shipmentRef: string;
  shipmentStatus: string;
  shipmentPallets: number;
};

export type InvariantCheck = { name: string; ok: boolean; violations: unknown[] };
export type Invariants = { ok: boolean; checks: InvariantCheck[] };

export type BookingAllocation = {
  truckId: number;
  truckCode: string;
  zoneId: number;
  zoneCode: string;
  pallets: number;
};

export type BookingResponse = {
  departedTrucks?: string[]; // missing in answers stored before this field existed
  shipmentId: number;
  partnerId: string;
  shipmentRef: string;
  pallets: number;
  status: string;
  allocations: BookingAllocation[];
};

export type Incident = {
  hubName: string; // last city the broken truck left
  id: number;
  status: string;
  version: number;
  deadlineAt: string;
  minutesRemaining: number;
  escalationReason: string | null;
  createdAt: string;
  updatedAt: string;
  alertId: number;
  eventId: string;
  alertType: string;
  allocationId: number;
  pallets: number;
  allocationStatus: string;
  shipmentId: number;
  partnerId: string;
  shipmentRef: string;
  reqTempMin: number;
  reqTempMax: number;
  shipmentStatus: string;
  destinationHubId: number; // where the cargo has to go
  zoneId: number;
  zoneCode: string;
  truckId: number;
  truckCode: string;
  truckStatus: string;
  planCount: number;
};

export type PlanMove = { toTruckId: number; toZoneId: number; pallets: number };

export type Plan = {
  id: number;
  status: string;
  version: number;
  source: "PLANNER" | "MANUAL";
  createdBy: string;
  moves: PlanMove[];
  validation: {
    ok: boolean;
    reasons: string[];
    details: Array<{ code: string; moveIndex?: number; message: string }>;
    planner?: string;
    rationale?: string | null;
  };
  reasonCodes: string[] | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
};

export type IncidentDetail = Incident & { plans: Plan[] };

export type AuditEntry = {
  id: number;
  occurredAt: string;
  operator: string;
  action: string;
  outcome: string;
  entityType: string;
  entityId: string | null;
  details: Record<string, unknown>;
};

export type FlashSurgeResult = {
  runId: string;
  truckCode: string;
  route: string;
  requests: number;
  palletsPerRequest: number;
  succeeded: number;
  rejected: number;
  errors: Record<string, number>;
  palletsBooked: number;
  zone: { capacity: number; reservedBefore: number; reservedAfter: number };
  oversold: boolean;
  invariants: Invariants;
};

export type RetryStormResult = {
  runId: string;
  idempotencyKey: string;
  requests: number;
  route: string;
  routeFreeBefore: number;
  capacityRejected: number;
  bookingsCreated: number;
  replays: number;
  otherStatuses: Record<string, number>;
  distinctResponses: number;
  shipmentId: number | null;
};

export type AlertWave = { sent: number; stored: number; replayed: number; errors: Record<string, number> };
export type AlertStormResult = {
  runId: string;
  truckCode: string;
  shipmentsOnTruck: number;
  sameAlert: AlertWave;
  differentAlerts: AlertWave;
  openIncidentsBefore: number;
  openIncidentsAfter: number;
};

export type DualApproveResult = {
  incidentId: number;
  expectedVersion: number;
  attempts: Array<{ operator: string; planId: number; status: number; body: Record<string, unknown> }>;
  winner: { operator: string; planId: number } | null;
  auditRows: AuditEntry[];
};
