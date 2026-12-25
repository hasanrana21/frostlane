import { MAX_MOVES, TRANSFER_MINUTES, deliveryMinutes, goesToDestination, keepsOwnCargoSafe, tempFits, travelMinutes, type RescueContext } from "./types.js";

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

type Candidate = { truckId: number; zoneId: number; free: number; minutes: number; code: string };

/**
 * Local, deterministic scorer. No external API.
 * Candidates: zones on OTHER trucks that go to the cargo's destination, fit the temperature
 * rule, have free pallets and can deliver the cargo before the deadline, without spoiling what
 * they already carry.
 *
 * It tries these steps in order and proposes the first one that works:
 *   1. one ACTIVE truck takes everything
 *   2. several ACTIVE trucks share the cargo
 *   3. one STANDBY truck takes everything
 *   4. ACTIVE and STANDBY trucks together share the cargo
 * STANDBY comes last because it is the reserve for the next emergency.
 *
 * Score (lower is better):
 *   travel minutes of the slowest truck + transfer minutes   (faster rescue first)
 *   + 60 per extra truck used                                (fewest trucks)
 *   - min(spare pallets after the move, 10)                  (prefer zones with head-room)
 * Ties: lowest zone id, so the result is stable.
 */
export class LocalScorerPlanner implements RescuePlanner {
  readonly name = "local";

  async propose(ctx: RescueContext): Promise<unknown> {
    const active = this.candidates(ctx, "ACTIVE");
    const standby = this.candidates(ctx, "STANDBY");
    const need = ctx.distressed.pallets;
    const plan = single(active, need) ?? split(active, need) ?? single(standby, need) ?? split([...active, ...standby], need);
    return plan ? [plan] : [];
  }

  private candidates(ctx: RescueContext, status: string): Candidate[] {
    const d = ctx.distressed;
    return ctx.fleet
      .filter((t) => t.truckId !== d.truckId && t.status === status && goesToDestination(ctx, t))
      .flatMap((t) => {
        const travel = travelMinutes(ctx, t.hubId, d.hubId);
        const delivery = deliveryMinutes(ctx, t.hubId);
        if (travel === null || delivery === null || delivery > ctx.minutesRemaining) return [];
        if (!keepsOwnCargoSafe(t, delivery)) return [];
        return t.zones
          .filter((z) => z.free > 0 && tempFits(z, d.reqTempMin, d.reqTempMax))
          .map((z) => ({
            truckId: t.truckId,
            zoneId: z.zoneId,
            free: z.free,
            minutes: travel + TRANSFER_MINUTES,
            code: `${t.truckCode}/${z.code}`,
          }));
      });
  }
}

/** One zone that takes everything, or null. */
function single(cands: Candidate[], need: number) {
  const best = cands
    .filter((c) => c.free >= need)
    .map((c) => ({ ...c, score: c.minutes - Math.min(c.free - need, 10) }))
    .sort((a, b) => a.score - b.score || a.zoneId - b.zoneId)[0];
  if (!best) return null;
  return {
    moves: [{ toTruckId: best.truckId, toZoneId: best.zoneId, pallets: need }],
    score: best.score,
    rationale: `${best.code}: ${best.minutes} min to reach and load, ${best.free - need} pallets spare after move`,
  };
}

/** Largest free zones first (= fewest zones), or null if all of them together are too small. */
function split(cands: Candidate[], need: number) {
  const used: Array<Candidate & { pallets: number }> = [];
  let left = need;
  for (const c of [...cands].sort((a, b) => b.free - a.free || a.minutes - b.minutes || a.zoneId - b.zoneId)) {
    if (left === 0) break;
    const pallets = Math.min(c.free, left);
    used.push({ ...c, pallets });
    left -= pallets;
  }
  if (left > 0 || used.length > MAX_MOVES) return null;
  const truckCount = new Set(used.map((u) => u.truckId)).size;
  return {
    moves: used.map((u) => ({ toTruckId: u.truckId, toZoneId: u.zoneId, pallets: u.pallets })),
    score: Math.max(...used.map((u) => u.minutes)) + 60 * (truckCount - 1),
    rationale: `split: ${used.map((u) => `${u.pallets} on ${u.code}`).join(", ")}`,
  };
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
