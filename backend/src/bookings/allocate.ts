export type FreeZone = { id: number; free: number };
export type PlannedAllocation = { zoneId: number; pallets: number };

/**
 * Decide how to spread `pallets` over the locked candidate zones.
 * 1. If one zone can take everything, use the smallest such zone (keeps big zones free).
 * 2. Otherwise fill the largest free zones first (fewest zones / trucks).
 * 3. Not enough total space -> null (caller rejects the whole booking).
 */
export function planAllocation(zones: FreeZone[], pallets: number): PlannedAllocation[] | null {
  const usable = zones.filter((z) => z.free > 0);
  const total = usable.reduce((s, z) => s + z.free, 0);
  if (total < pallets) return null;

  const single = usable
    .filter((z) => z.free >= pallets)
    .sort((a, b) => a.free - b.free || a.id - b.id)[0];
  if (single) return [{ zoneId: single.id, pallets }];

  const plan: PlannedAllocation[] = [];
  let left = pallets;
  for (const z of [...usable].sort((a, b) => b.free - a.free || a.id - b.id)) {
    if (left === 0) break;
    const take = Math.min(z.free, left);
    plan.push({ zoneId: z.id, pallets: take });
    left -= take;
  }
  return plan;
}
