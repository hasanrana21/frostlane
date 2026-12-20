import { TRANSFER_MINUTES, tempFits, travelMinutes, type RescueContext } from "./types.js";

/**
 * A rescue planner only PROPOSES. Its return value is `unknown` on purpose: the caller
 * treats it as untrusted input, Zod-parses it (PlannerOutput) and then runs the
 * deterministic validator against fresh DB data. Nothing a planner returns is committed
 * as PROPOSED without passing both.
 */
export interface RescuePlanner {
  readonly name: string;
  propose(ctx: RescueContext): Promise<unknown>;
}

/**
 * Local, deterministic scorer. No external API.
 * Candidates: zones on OTHER ACTIVE trucks that fit the temperature rule, have enough
 * free pallets for the whole allocation, and can reach the distressed truck's hub before
 * the deadline. Only single-truck plans for now (fewest trucks = 1).
 *
 * Score (lower is better):
 *   travel minutes + transfer minutes          (faster rescue first)
 *   + 60 per extra truck used                  (fewest trucks; always 0 here)
 *   - min(spare pallets after the move, 10)    (prefer zones with head-room)
 * Ties: lowest zone id, so the result is stable.
 */
export class LocalScorerPlanner implements RescuePlanner {
  readonly name = "local";

  async propose(ctx: RescueContext): Promise<unknown> {
    const d = ctx.distressed;
    const candidates: Array<{ truckId: number; zoneId: number; score: number; travel: number; spare: number; code: string }> = [];

    for (const t of ctx.fleet) {
      if (t.truckId === d.truckId || t.status !== "ACTIVE") continue;
      const travel = travelMinutes(ctx, t.hubId, d.hubId);
      if (travel === null || travel + TRANSFER_MINUTES > ctx.minutesRemaining) continue;
      for (const z of t.zones) {
        if (!tempFits(z, d.reqTempMin, d.reqTempMax) || z.free < d.pallets) continue;
        const spare = z.free - d.pallets;
        const trucksUsed = 1;
        const score = travel + TRANSFER_MINUTES + 60 * (trucksUsed - 1) - Math.min(spare, 10);
        candidates.push({ truckId: t.truckId, zoneId: z.zoneId, score, travel, spare, code: `${t.truckCode}/${z.code}` });
      }
    }

    candidates.sort((a, b) => a.score - b.score || a.zoneId - b.zoneId);
    const best = candidates[0];
    if (!best) return [];
    return [
      {
        moves: [{ toTruckId: best.truckId, toZoneId: best.zoneId, pallets: d.pallets }],
        score: best.score,
        rationale: `${best.code}: ${best.travel}+${TRANSFER_MINUTES} min to reach, ${best.spare} pallets spare after move`,
      },
    ];
  }
}

/**
 * Deliberately WRONG planner that imitates a careless AI. It exists only to prove the
 * validator catches bad plans. It returns:
 *   1. "wrong zone": all pallets into a zone whose temperature does not fit (if any exists)
 *   2. "overfill":   all pallets into the fitting zone with the LEAST free space, claiming
 *                    more pallets than are free (it reads capacity, not free space)
 */
export class UnsafeAiSimulator implements RescuePlanner {
  readonly name = "unsafe-ai";

  async propose(ctx: RescueContext): Promise<unknown> {
    const d = ctx.distressed;
    // Nearest first (like a naive "closest truck" heuristic), then zone id for stability.
    const zones = ctx.fleet
      .filter((t) => t.truckId !== d.truckId)
      .flatMap((t) =>
        t.zones.map((z) => ({ ...z, truckId: t.truckId, travel: travelMinutes(ctx, t.hubId, d.hubId) ?? 1e9 })),
      )
      .sort((a, b) => a.travel - b.travel || a.zoneId - b.zoneId);
    const plans: unknown[] = [];

    const wrongTemp = zones.find((z) => !tempFits(z, d.reqTempMin, d.reqTempMax));
    if (wrongTemp) {
      plans.push({
        moves: [{ toTruckId: wrongTemp.truckId, toZoneId: wrongTemp.zoneId, pallets: d.pallets }],
        rationale: "AI: closest truck with space (ignores temperature)",
      });
    }

    const fitting = zones
      .filter((z) => tempFits(z, d.reqTempMin, d.reqTempMax))
      .sort((a, b) => a.free - b.free || a.zoneId - b.zoneId)[0];
    if (fitting) {
      plans.push({
        moves: [{ toTruckId: fitting.truckId, toZoneId: fitting.zoneId, pallets: Math.max(d.pallets, fitting.free + 1) }],
        rationale: "AI: compatible zone (assumes it is empty)",
      });
    }
    return plans;
  }
}

export const PLANNERS: Record<string, RescuePlanner> = {
  local: new LocalScorerPlanner(),
  "unsafe-ai": new UnsafeAiSimulator(),
};
