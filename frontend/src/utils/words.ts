// Plain-language wording for every code the backend returns, in one place.
// Screens show these words; the raw codes stay available under "Technical details".

/** Truck, incident, plan, shipment and history statuses. */
export const STATUS_WORDS: Record<string, string> = {
  // trucks
  ACTIVE: "Working",
  DEGRADED: "Cooling failed",
  MAINTENANCE: "In the workshop",
  DISABLED: "Not in use",
  // emergencies
  OPEN: "Needs a rescue plan",
  PLAN_PROPOSED: "Waiting for approval",
  ESCALATED: "No truck found",
  RESOLVED: "Solved",
  DISMISSED: "Closed",
  // rescue plans
  PROPOSED: "Safe, waiting for approval",
  APPROVED: "Approved",
  REJECTED: "Blocked, not safe",
  SUPERSEDED: "Not used",
  // shipments
  BOOKED: "Booked",
  AT_RISK: "At risk",
  RESCUED: "Rescued",
  // history
  SUCCESS: "Done",
  FAILED: "Refused",
  CONFLICT: "Duplicate refused",
  REJECTED_CONFLICT: "Too late, already decided",
  PLAN_STALE: "Plan was out of date",
};
export const statusWords = (s: string) => STATUS_WORDS[s] ?? s;

/** Why the safety check blocked a rescue plan. */
export const REASON_WORDS: Record<string, string> = {
  TEMP_MISMATCH: "Wrong temperature: this truck would damage the cargo.",
  INSUFFICIENT_CAPACITY: "Not enough free space on this truck.",
  DEADLINE_MISSED: "Too far away: the cargo would spoil before this truck arrives.",
  TRUCK_INACTIVE: "This truck is not working.",
  UNKNOWN_ZONE: "This truck does not exist.",
  PALLET_COUNT_MISMATCH: "Wrong number of pallets.",
};
export const reasonWords = (r: string) => REASON_WORDS[r] ?? r;

/** The backend's safety checks (GET /admin/invariants). */
export const CHECK_WORDS: Record<string, string> = {
  zone_reserved_within_capacity: "No truck is overbooked",
  zone_reserved_equals_allocations: "Space used matches the cargo on board",
  no_partially_allocated_shipment: "No shipment is only half booked",
  degraded_truck_allocations_have_incident: "All cargo on a failed truck has an emergency open",
  resolved_incident_has_one_approved_plan: "Every solved emergency has one approved plan",
  at_most_one_approved_plan_per_incident: "No cargo was sent to two trucks",
};

/** What to tell the user for an error code from the API. */
export const ERROR_WORDS: Record<string, string> = {
  INSUFFICIENT_CAPACITY: "There is not enough free space on this route at this temperature. Nothing was booked.",
  ARRIVES_TOO_LATE:
    "There is free space, but the trucks arrive after the cargo would spoil. Nothing was booked.",
  DUPLICATE_SHIPMENT_REF:
    "This customer already has a booking with this order number. Nothing was booked twice. For a new shipment, use a new order number.",
  IDEMPOTENCY_KEY_REUSED: "This request was already used for something else. Please try again.",
  EVENT_ID_REUSED: "This alert number was already used for a different alert.",
  HUB_NOT_FOUND: "This city is not in the system.",
  VALIDATION_ERROR: "Some of the information is missing or not correct.",
  BUSY: "The system is busy. Please try again in a moment.",
  NEED_TWO_PROPOSED_PLANS: "This test needs two plans that are waiting for approval.",
  INCIDENT_CLOSED: "This emergency is already closed.",
  INCIDENT_NOT_FOUND: "This emergency no longer exists.",
  NETWORK_ERROR: "The page cannot reach the server. Check your connection; it will retry by itself.",
  SERVER_DOWN: "The server is not answering right now. This page will retry by itself.",
  INTERNAL: "Something went wrong on the server. Nothing was changed. Please try again.",
};

/** Names of request fields, for "this field is wrong" messages. */
export const FIELD_WORDS: Record<string, string> = {
  partnerId: "Customer",
  shipmentRef: "Order number",
  pallets: "Pallets",
  reqTempMin: "Coldest allowed",
  reqTempMax: "Warmest allowed",
  spoilageWindowMinutes: "Stays fresh for",
  originHubId: "From",
  destinationHubId: "To",
  delayMinutes: "Delay",
  count: "How many",
};

/** What a history row was about. */
export const ACTION_WORDS: Record<string, string> = {
  "booking.create": "Book a shipment",
  "alert.ingest": "Truck alert received",
  "rescue_plan.propose": "Suggest a rescue plan",
  "rescue_plan.reject": "Safety check blocked a plan",
  "rescue_plan.approve": "Approve a rescue plan",
  "rescue_plan.override": "Choose a rescue truck by hand",
  "incident.plan_proposed": "Emergency is waiting for approval",
  "incident.escalate": "No safe truck was found",
  "demo.reset": "Demo data was reset",
};

export const ALERT_WORDS: Record<string, string> = {
  COOLING_FAILURE: "The cooling failed",
  DELAY: "The truck is delayed",
};

const KIND_WORDS: Record<string, string> = { FROZEN: "Frozen", CHILLED: "Chilled" };
export const kindWords = (k: string) => KIND_WORDS[k] ?? k;

export const tempRange = (min: number, max: number) => `${min} to ${max} °C`.replace(/-/g, "−");

/** 239 -> "3 h 59 min". */
export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "operator:rana" -> "rana", "iot" -> "Truck sensor". */
export function actorWords(actor: string): string {
  if (actor === "iot") return "Truck sensor";
  if (actor === "demo") return "Demo";
  if (actor === "planner:unsafe-ai") return "Careless AI (test)";
  if (actor.startsWith("planner:")) return "Rescue planner";
  if (actor.startsWith("partner:")) return `Customer ${actor.slice(8)}`;
  return actor.replace(/^operator:/, "");
}
