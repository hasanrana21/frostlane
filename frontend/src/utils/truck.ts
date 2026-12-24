import { tr } from "../composables/useLang";
import type { TruckAllocation, Zone } from "../types";

/** Same rule as the booking engine: the truck works and has not left its starting city. */
export const takesBookings = (z: Zone) => z.truckStatus === "ACTIVE" && z.currentHubId === z.originHubId;

export type TruckState =
  | "EMPTY" | "LOADING" | "ON_ROAD" | "RESCUING" | "LATE" | "BROKEN_LOADED" | "BROKEN" | "WORKSHOP" | "STANDBY" | "OFF";

/** One status per truck, from its own status, its position and what is on board. */
export function truckState(zones: Zone[], load: TruckAllocation[]): TruckState {
  const z = zones[0]!;
  switch (z.truckStatus) {
    case "DEGRADED":
      return load.length ? "BROKEN_LOADED" : "BROKEN";
    case "MAINTENANCE":
      return "WORKSHOP";
    case "STANDBY":
      return "STANDBY";
    case "ACTIVE":
      if (load.some((a) => a.shipmentStatus === "AT_RISK")) return "LATE";
      if (z.currentHubId !== null) return load.length ? "LOADING" : "EMPTY";
      return load.some((a) => a.shipmentStatus === "RESCUED") ? "RESCUING" : "ON_ROAD";
    default:
      return "OFF";
  }
}

export function stateWords(s: TruckState): string {
  switch (s) {
    case "EMPTY": return tr("Ready to load", "মাল নিতে প্রস্তুত");
    case "LOADING": return tr("Loading", "মাল উঠছে");
    case "ON_ROAD": return tr("On the road", "পথে আছে");
    case "RESCUING": return tr("On the road with rescued cargo", "উদ্ধার করা মাল নিয়ে পথে");
    case "LATE": return tr("Late, cargo at risk", "দেরি হচ্ছে, মাল ঝুঁকিতে");
    case "BROKEN_LOADED": return tr("Broken down, cargo inside", "নষ্ট, ভেতরে মাল আছে");
    case "BROKEN": return tr("Broken down, empty", "নষ্ট, খালি");
    case "WORKSHOP": return tr("In the workshop", "মেরামতে আছে");
    case "STANDBY": return tr("Standby for emergencies", "জরুরি কাজের জন্য রাখা");
    case "OFF": return tr("Not in use", "ব্যবহারে নেই");
  }
}

export const STATE_COLORS: Record<TruckState, { badge: string; dot: string }> = {
  EMPTY: { badge: "bg-emerald-50 text-emerald-800", dot: "bg-emerald-500" },
  LOADING: { badge: "bg-amber-50 text-amber-900", dot: "bg-amber-500" },
  ON_ROAD: { badge: "bg-sky-50 text-sky-800", dot: "bg-sky-500" },
  RESCUING: { badge: "bg-sky-50 text-sky-800", dot: "bg-sky-500" },
  LATE: { badge: "bg-red-50 text-red-800", dot: "bg-red-500" },
  BROKEN_LOADED: { badge: "bg-red-50 text-red-800", dot: "bg-red-500" },
  BROKEN: { badge: "bg-slate-100 text-slate-700", dot: "bg-red-500" },
  WORKSHOP: { badge: "bg-slate-100 text-slate-700", dot: "bg-slate-400" },
  STANDBY: { badge: "bg-violet-50 text-violet-800", dot: "bg-violet-500" },
  OFF: { badge: "bg-slate-100 text-slate-700", dot: "bg-slate-400" },
};
