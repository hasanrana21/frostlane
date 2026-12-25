import {
  canRescue,
  deliveryMinutes,
  goesToDestination,
  keepsOwnCargoSafe,
  tempFits,
  type PlanProposal,
  type ReasonCode,
  type RescueContext,
  type ValidationResult,
} from "./types.js";

/**
 * Deterministic plan validator. Pure: same plan + same context -> same answer.
 * No AI, no DB. The caller must Zod-parse the plan (PlanProposal) before calling this,
 * and must build `ctx` from fresh DB data at commit time.
 *
 * Checks every move:
 *   UNKNOWN_ZONE           zone missing, or not on the named truck
 *   TRUCK_INACTIVE         rescue truck not ACTIVE or STANDBY (or it is the distressed truck itself)
 *   TEMP_MISMATCH          zone.temp_min >= req_min AND zone.temp_max <= req_max fails
 *   INSUFFICIENT_CAPACITY  pallets put into a zone (summed over moves) > its free pallets
 *   WRONG_DESTINATION      an ACTIVE rescue truck goes to another hub than the cargo
 *   DEADLINE_MISSED        travel(rescue hub -> distressed hub) + 15 min transfer
 *                          + travel(distressed hub -> cargo destination) > minutes remaining
 *   OWN_CARGO_LATE         the detour takes longer than cargo already on that truck stays good
 * and the whole plan:
 *   PALLET_COUNT_MISMATCH  total moved pallets != pallets of the at-risk allocation
 */
export function validatePlan(plan: PlanProposal, ctx: RescueContext): ValidationResult {
  const details: ValidationResult["details"] = [];
  const add = (code: ReasonCode, message: string, moveIndex?: number) =>
    details.push({ code, message, ...(moveIndex === undefined ? {} : { moveIndex }) });

  const { distressed } = ctx;
  const usedPerZone = new Map<number, number>();

  plan.moves.forEach((m, i) => {
    const truck = ctx.fleet.find((t) => t.truckId === m.toTruckId);
    const zone = truck?.zones.find((z) => z.zoneId === m.toZoneId);
    if (!truck || !zone) {
      add("UNKNOWN_ZONE", `zone ${m.toZoneId} is not on truck ${m.toTruckId}`, i);
      return;
    }

    if (!canRescue(truck.status) || truck.truckId === distressed.truckId) {
      add("TRUCK_INACTIVE", `truck ${truck.truckCode} is ${truck.status}`, i);
    }

    if (!tempFits(zone, distressed.reqTempMin, distressed.reqTempMax)) {
      add(
        "TEMP_MISMATCH",
        `zone ${truck.truckCode}/${zone.code} is ${zone.tempMin}..${zone.tempMax}C, ` +
          `cargo needs ${distressed.reqTempMin}..${distressed.reqTempMax}C`,
        i,
      );
    }

    const used = (usedPerZone.get(zone.zoneId) ?? 0) + m.pallets;
    usedPerZone.set(zone.zoneId, used);
    if (used > zone.free) {
      add("INSUFFICIENT_CAPACITY", `zone ${truck.truckCode}/${zone.code} has ${zone.free} free, plan puts ${used}`, i);
    }

    if (!goesToDestination(ctx, truck)) {
      add(
        "WRONG_DESTINATION",
        `truck ${truck.truckCode} goes to hub ${truck.destinationHubId}, cargo must go to hub ${distressed.destinationHubId}`,
        i,
      );
    }

    const delivery = deliveryMinutes(ctx, truck.hubId);
    if (delivery === null || delivery > ctx.minutesRemaining) {
      add(
        "DEADLINE_MISSED",
        delivery === null
          ? `no route from hub ${truck.hubId} via hub ${distressed.hubId} to hub ${distressed.destinationHubId}`
          : `delivery takes ${delivery} min, only ${ctx.minutesRemaining} min left`,
        i,
      );
    }
    if (delivery !== null && !keepsOwnCargoSafe(truck, delivery)) {
      add(
        "OWN_CARGO_LATE",
        `truck ${truck.truckCode} would arrive in ${delivery} min, its own cargo spoils in ${truck.ownCargoMinutesLeft} min`,
        i,
      );
    }
  });

  const total = plan.moves.reduce((s, m) => s + m.pallets, 0);
  if (total !== distressed.pallets) {
    add("PALLET_COUNT_MISMATCH", `plan moves ${total} pallets, ${distressed.pallets} are at risk`);
  }

  const reasons = [...new Set(details.map((d) => d.code))].sort();
  return { ok: reasons.length === 0, reasons, details };
}
