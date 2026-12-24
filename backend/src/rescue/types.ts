import { z } from "zod";

// Fixed time to move pallets from the distressed truck to the rescue truck.
export const TRANSFER_MINUTES = 15;

/**
 * Everything a planner (and the validator) may look at for one incident.
 * Plain data, no DB handle: planners and the validator stay pure and testable.
 */
export type RescueContext = {
  incidentId: number;
  minutesRemaining: number; // until the spoilage deadline, measured on the DB clock
  distressed: {
    truckId: number;
    hubId: number; // current hub, or origin hub when in transit (documented assumption)
    allocationId: number;
    zoneId: number;
    pallets: number;
    reqTempMin: number;
    reqTempMax: number;
  };
  fleet: Array<{
    truckId: number;
    truckCode: string;
    status: string;
    hubId: number;
    zones: Array<{
      zoneId: number;
      code: string;
      kind: string;
      tempMin: number;
      tempMax: number;
      free: number;
    }>;
  }>;
  travel: Array<{ fromHubId: number; toHubId: number; minutes: number }>;
};

/** STANDBY trucks exist only for rescues; every other status but ACTIVE cannot help. */
export const canRescue = (status: string): boolean => status === "ACTIVE" || status === "STANDBY";

/** Travel minutes between hubs; same hub = 0; unknown pair = null. */
export function travelMinutes(ctx: RescueContext, fromHubId: number, toHubId: number): number | null {
  if (fromHubId === toHubId) return 0;
  return ctx.travel.find((t) => t.fromHubId === fromHubId && t.toHubId === toHubId)?.minutes ?? null;
}

/** Temperature rule (CLAUDE.md): the zone range must sit inside the required range. */
export function tempFits(zone: { tempMin: number; tempMax: number }, reqMin: number, reqMax: number): boolean {
  return zone.tempMin >= reqMin && zone.tempMax <= reqMax;
}

// ---- Planner output: UNTRUSTED. Its shape is Zod-parsed before the validator sees it. ----

const id = z.number().int().positive();

export const MAX_MOVES = 10; // zones one plan may use

export const PlanMove = z
  .object({ toTruckId: id, toZoneId: id, pallets: z.number().int().positive().max(1000) })
  .strict();

export const PlanProposal = z
  .object({
    moves: z.array(PlanMove).min(1).max(MAX_MOVES),
    score: z.number().finite().optional(),
    rationale: z.string().max(500).optional(),
  })
  .strict();
export type PlanProposal = z.infer<typeof PlanProposal>;

// A planner returns 0..5 proposals. An empty list means "no feasible rescue".
export const PlannerOutput = z.array(PlanProposal).max(5);

export const REASON_CODES = [
  "TEMP_MISMATCH",
  "INSUFFICIENT_CAPACITY",
  "DEADLINE_MISSED",
  "TRUCK_INACTIVE",
  // Two extra safety codes, so a hallucinated plan can never pass silently:
  "UNKNOWN_ZONE", // zone id does not exist or is not on the named truck
  "PALLET_COUNT_MISMATCH", // plan does not move exactly the at-risk pallets
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export type ValidationResult = {
  ok: boolean;
  reasons: ReasonCode[]; // unique codes, sorted, empty when ok
  details: Array<{ code: ReasonCode; moveIndex?: number; message: string }>;
};
