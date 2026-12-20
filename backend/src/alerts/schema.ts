import { z } from "zod";

const base = {
  eventId: z.string().trim().min(1).max(200),
  truckId: z.number().int().positive(),
};

// One schema per alert type: COOLING_FAILURE has no delay, DELAY must carry delayMinutes.
export const AlertRequest = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("COOLING_FAILURE") }).strict(),
  z
    .object({ ...base, type: z.literal("DELAY"), delayMinutes: z.number().int().min(1).max(60 * 24 * 7) })
    .strict(),
]);
export type AlertRequest = z.infer<typeof AlertRequest>;
