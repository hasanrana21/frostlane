// Plain-language wording, in English and Bangla, for every code the backend returns.
// Bangla text uses 0-9 digits, like the truck codes, tables and form fields around it.
// Screens show these words; the raw codes stay available under "Technical details".
import { tr } from "../composables/useLang";

type Words = Record<string, readonly [en: string, bn: string]>;

/** Words for a code; an unknown code is shown as it is (or as `fallback`). */
const pick = (words: Words, code: string, fallback = code) => {
  const w = words[code];
  return w ? tr(w[0], w[1]) : fallback;
};

/** Truck, incident, plan, shipment and history statuses. */
const STATUS: Words = {
  // trucks
  ACTIVE: ["Working", "সচল"],
  DEGRADED: ["Cooling failed", "কুলিং নষ্ট"],
  MAINTENANCE: ["In the workshop", "মেরামতে আছে"],
  DISABLED: ["Not in use", "ব্যবহারে নেই"],
  STANDBY: ["Standby", "জরুরি কাজের জন্য রাখা"],
  // emergencies
  OPEN: ["Needs a rescue plan", "উদ্ধার পরিকল্পনা দরকার"],
  PLAN_PROPOSED: ["Waiting for approval", "অনুমোদনের অপেক্ষায়"],
  ESCALATED: ["No truck found", "ট্রাক পাওয়া যায়নি"],
  RESOLVED: ["Solved", "সমাধান হয়েছে"],
  DISMISSED: ["Closed", "বন্ধ"],
  // rescue plans
  PROPOSED: ["Safe, waiting for approval", "নিরাপদ, অনুমোদনের অপেক্ষায়"],
  APPROVED: ["Approved", "অনুমোদিত"],
  REJECTED: ["Blocked, not safe", "আটকানো হয়েছে, নিরাপদ নয়"],
  SUPERSEDED: ["Not used", "ব্যবহার হয়নি"],
  // shipments
  BOOKED: ["Booked", "বুক করা"],
  AT_RISK: ["At risk", "ঝুঁকিতে"],
  RESCUED: ["Rescued", "উদ্ধার হয়েছে"],
  CANCELLED: ["Taken off the truck", "ট্রাক থেকে নামানো হয়েছে"],
  // history
  SUCCESS: ["Done", "সম্পন্ন"],
  FAILED: ["Refused", "নেওয়া হয়নি"],
  CONFLICT: ["Duplicate refused", "একই জিনিস আবার, নেওয়া হয়নি"],
  REJECTED_CONFLICT: ["Too late, already decided", "দেরি হয়েছে, আগেই সিদ্ধান্ত হয়ে গেছে"],
  PLAN_STALE: ["Plan was out of date", "পরিকল্পনা পুরোনো ছিল"],
};
export const statusWords = (s: string) => pick(STATUS, s);

/** Why the safety check blocked a rescue plan. */
const REASONS: Words = {
  TEMP_MISMATCH: [
    "Wrong temperature: this truck would damage the cargo.",
    "তাপমাত্রা মেলে না: এই ট্রাকে মাল নষ্ট হবে।",
  ],
  INSUFFICIENT_CAPACITY: ["Not enough free space on this truck.", "এই ট্রাকে যথেষ্ট খালি জায়গা নেই।"],
  DEADLINE_MISSED: [
    "Too slow: the cargo would spoil before this truck can deliver it.",
    "দেরি হবে: এই ট্রাক গন্তব্যে পৌঁছানোর আগেই মাল নষ্ট হবে।",
  ],
  WRONG_DESTINATION: [
    "Wrong direction: this truck does not go to the cargo's destination.",
    "ভুল গন্তব্য: মাল যেখানে যাবে, এই ট্রাক সেখানে যায় না।",
  ],
  TRUCK_INACTIVE: ["This truck is not working.", "এই ট্রাক সচল নেই।"],
  OWN_CARGO_LATE: [
    "This truck already carries cargo that would spoil because of the detour.",
    "এই ট্রাকে আগে থেকে মাল আছে, ঘুরে গেলে সেই মাল নষ্ট হবে।",
  ],
  UNKNOWN_ZONE: ["This truck does not exist.", "এমন কোনো ট্রাক নেই।"],
  PALLET_COUNT_MISMATCH: ["Wrong number of pallets.", "প্যালেটের সংখ্যা মেলে না।"],
};
export const reasonWords = (r: string) => pick(REASONS, r);

/** The backend's safety checks (GET /admin/invariants). */
const CHECKS: Words = {
  zone_reserved_within_capacity: ["No truck is overbooked", "কোনো ট্রাকে জায়গার বেশি বুকিং নেই"],
  zone_reserved_equals_allocations: [
    "Space used matches the cargo on board",
    "বুক করা জায়গা আর ট্রাকের মালের হিসাব মেলে",
  ],
  no_partially_allocated_shipment: ["No shipment is only half booked", "কোনো চালান অর্ধেক বুক হয়ে নেই"],
  degraded_truck_allocations_have_incident: [
    "All cargo on a failed truck has an emergency open",
    "নষ্ট ট্রাকের সব মালের জন্য জরুরি সমস্যা খোলা আছে",
  ],
  resolved_incident_has_one_approved_plan: [
    "Every solved emergency has one approved plan",
    "সমাধান হওয়া প্রতিটি সমস্যার একটি অনুমোদিত পরিকল্পনা আছে",
  ],
  at_most_one_approved_plan_per_incident: [
    "No cargo was sent to two trucks",
    "কোনো মাল দুই ট্রাকে পাঠানো হয়নি",
  ],
};
export const checkWords = (name: string) => pick(CHECKS, name);

/** What to tell the user for an error code from the API. */
const ERRORS: Words = {
  INSUFFICIENT_CAPACITY: [
    "There is not enough free space on this route at this temperature. Nothing was booked.",
    "এই পথে এই তাপমাত্রায় যথেষ্ট খালি জায়গা নেই। কিছুই বুক হয়নি।",
  ],
  ARRIVES_TOO_LATE: [
    "There is free space, but the trucks arrive after the cargo would spoil. Nothing was booked.",
    "খালি জায়গা আছে, কিন্তু ট্রাক পৌঁছানোর আগেই মাল নষ্ট হবে। কিছুই বুক হয়নি।",
  ],
  DUPLICATE_SHIPMENT_REF: [
    "This customer already has a booking with this order number. Nothing was booked twice. For a new shipment, use a new order number.",
    "এই গ্রাহকের এই অর্ডার নম্বরে আগেই বুকিং আছে। দ্বিতীয়বার কিছু বুক হয়নি। নতুন চালানের জন্য নতুন অর্ডার নম্বর দিন।",
  ],
  IDEMPOTENCY_KEY_REUSED: [
    "This request was already used for something else. Please try again.",
    "এই অনুরোধটি আগে অন্য কাজে ব্যবহার হয়েছে। আবার চেষ্টা করুন।",
  ],
  EVENT_ID_REUSED: [
    "This alert number was already used for a different alert.",
    "এই সতর্কবার্তার নম্বরটি আগে অন্য সতর্কবার্তায় ব্যবহার হয়েছে।",
  ],
  HUB_NOT_FOUND: ["This city is not in the system.", "এই শহরটি সিস্টেমে নেই।"],
  TRUCK_NOT_FOUND: ["This truck is not in the system.", "এই ট্রাকটি সিস্টেমে নেই।"],
  TRUCK_EMPTY: ["This truck has no cargo, so it was not sent.", "এই ট্রাকে মাল নেই, তাই পাঠানো হয়নি।"],
  TRUCK_NOT_READY: ["This truck has already left or is not working.", "এই ট্রাক আগেই রওনা হয়েছে বা সচল নেই।"],
  VALIDATION_ERROR: [
    "Some of the information is missing or not correct.",
    "কিছু তথ্য দেওয়া হয়নি বা ঠিক নেই।",
  ],
  BUSY: [
    "The system is busy. Please try again in a moment.",
    "সিস্টেম এখন ব্যস্ত। একটু পরে আবার চেষ্টা করুন।",
  ],
  REJECTED_CONFLICT: [
    "Someone else had already decided. Nothing was changed.",
    "অন্য কেউ আগেই সিদ্ধান্ত নিয়েছেন। কিছু বদলায়নি।",
  ],
  PLAN_STALE: [
    "This plan is out of date. Nothing was moved.",
    "এই পরিকল্পনা পুরোনো হয়ে গেছে। কিছু সরানো হয়নি।",
  ],
  NEED_TWO_PROPOSED_PLANS: [
    "This test needs two plans that are waiting for approval.",
    "এই পরীক্ষার জন্য অনুমোদনের অপেক্ষায় থাকা দুটি পরিকল্পনা লাগবে।",
  ],
  INCIDENT_CLOSED: ["This emergency is already closed.", "এই জরুরি সমস্যাটি আগেই বন্ধ হয়েছে।"],
  INCIDENT_NOT_FOUND: ["This emergency no longer exists.", "এই জরুরি সমস্যাটি আর নেই।"],
  NETWORK_ERROR: [
    "The page cannot reach the server. Check your connection; it will retry by itself.",
    "সার্ভারের সঙ্গে যোগাযোগ হচ্ছে না। ইন্টারনেট সংযোগ দেখুন; পেজটি নিজেই আবার চেষ্টা করবে।",
  ],
  SERVER_DOWN: [
    "The server is not answering right now. This page will retry by itself.",
    "সার্ভার এখন সাড়া দিচ্ছে না। পেজটি নিজেই আবার চেষ্টা করবে।",
  ],
  INTERNAL: [
    "Something went wrong on the server. Nothing was changed. Please try again.",
    "সার্ভারে সমস্যা হয়েছে। কিছু বদলায়নি। আবার চেষ্টা করুন।",
  ],
};
/** Unknown codes fall back to the server's own (English) message. */
export const errorWords = (code: string, fallback?: string) =>
  pick(ERRORS, code, tr(fallback ?? code, "কাজটি হয়নি। আবার চেষ্টা করুন।"));
export const isKnownError = (code: string) => code in ERRORS;

/** Names of request fields, for "this field is wrong" messages. */
const FIELDS: Words = {
  partnerId: ["Customer", "গ্রাহক"],
  shipmentRef: ["Order number", "অর্ডার নম্বর"],
  pallets: ["Pallets", "প্যালেট"],
  reqTempMin: ["Coldest allowed", "সর্বনিম্ন তাপমাত্রা"],
  reqTempMax: ["Warmest allowed", "সর্বোচ্চ তাপমাত্রা"],
  spoilageWindowMinutes: ["Stays fresh for", "কতক্ষণ ভালো থাকে"],
  originHubId: ["From", "কোথা থেকে"],
  destinationHubId: ["To", "কোথায়"],
  delayMinutes: ["Delay", "দেরি"],
  count: ["How many", "কতগুলো"],
};
export const fieldWords = (path: string) => pick(FIELDS, path);

/** What a history row was about. */
const ACTIONS: Words = {
  "booking.create": ["Book a shipment", "চালান বুক করা"],
  "alert.ingest": ["Truck alert received", "ট্রাকের সতর্কবার্তা এসেছে"],
  "rescue_plan.propose": ["Suggest a rescue plan", "উদ্ধার পরিকল্পনার প্রস্তাব"],
  "rescue_plan.reject": ["Safety check blocked a plan", "নিরাপত্তা যাচাই পরিকল্পনা আটকেছে"],
  "rescue_plan.approve": ["Approve a rescue plan", "উদ্ধার পরিকল্পনা অনুমোদন"],
  "rescue_plan.override": ["Choose a rescue truck by hand", "নিজে উদ্ধারের ট্রাক বাছাই"],
  "incident.plan_proposed": ["Emergency is waiting for approval", "জরুরি সমস্যা অনুমোদনের অপেক্ষায়"],
  "incident.escalate": ["No safe truck was found", "নিরাপদ ট্রাক পাওয়া যায়নি"],
  "incident.dismiss": ["Emergency closed, cargo taken to a cold store", "জরুরি সমস্যা বন্ধ, মাল হিমাগারে নেওয়া হয়েছে"],
  "truck.depart": ["Truck left", "ট্রাক রওনা হয়েছে"],
  "demo.reset": ["Demo data was reset", "ডেমো নতুন করে শুরু হয়েছে"],
};
export const actionWords = (a: string) => pick(ACTIONS, a);

const ALERTS: Words = {
  COOLING_FAILURE: ["The cooling failed", "কুলিং নষ্ট হয়েছে"],
  DELAY: ["The truck is delayed", "ট্রাকের দেরি হচ্ছে"],
};
export const alertWords = (type: string) => pick(ALERTS, type);

const KINDS: Words = { FROZEN: ["Frozen", "হিমায়িত"], CHILLED: ["Chilled", "ঠান্ডা"] };
export const kindWords = (k: string) => pick(KINDS, k);

/** City names come from the database in English. */
const CITIES: Words = {
  Dhaka: ["Dhaka", "ঢাকা"],
  Chattogram: ["Chattogram", "চট্টগ্রাম"],
  Sylhet: ["Sylhet", "সিলেট"],
  Khulna: ["Khulna", "খুলনা"],
  Rajshahi: ["Rajshahi", "রাজশাহী"],
  Rangpur: ["Rangpur", "রংপুর"],
  Barishal: ["Barishal", "বরিশাল"],
  Mymensingh: ["Mymensingh", "ময়মনসিংহ"],
  Cumilla: ["Cumilla", "কুমিল্লা"],
  "Cox's Bazar": ["Cox's Bazar", "কক্সবাজার"],
};
export const cityWords = (name: string) => pick(CITIES, name);

export const tempRange = (min: number, max: number) =>
  tr(`${min} to ${max} °C`, `${min} থেকে ${max} °C`).replace(/-/g, "−");

/** 239 -> "3 h 59 min". */
export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hours = tr(`${h} h`, `${h} ঘণ্টা`);
  const mins = tr(`${m} min`, `${m} মিনিট`);
  if (h === 0) return mins;
  return m === 0 ? hours : `${hours} ${mins}`;
}

/** English only: Bangla nouns do not change with the number ("5টি প্যালেট"). */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const palletWords = (n: number) => tr(plural(n, "pallet"), `${n}টি প্যালেট`);

/** "operator:rana" -> "rana", "iot" -> "Truck sensor". */
export function actorWords(actor: string): string {
  if (actor === "iot") return tr("Truck sensor", "ট্রাকের সেন্সর");
  if (actor === "system") return tr("Automatic", "স্বয়ংক্রিয়");
  if (actor === "demo") return tr("Demo", "ডেমো");
  if (actor === "planner:unsafe-ai") return tr("Careless AI (test)", "অসতর্ক AI (পরীক্ষা)");
  if (actor.startsWith("planner:")) return tr("Rescue planner", "উদ্ধার পরিকল্পনাকারী");
  if (actor.startsWith("partner:")) return tr(`Customer ${actor.slice(8)}`, `গ্রাহক ${actor.slice(8)}`);
  return actor.replace(/^operator:/, "");
}
