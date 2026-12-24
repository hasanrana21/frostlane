import { createHash } from "node:crypto";
import { z } from "zod";
import { dbId } from "../http/ids.js";

export const BookingRequest = z
  .object({
    // No auth in this prototype: partnerId is trusted from the body (documented assumption).
    partnerId: z.string().trim().min(1).max(100),
    shipmentRef: z.string().trim().min(1).max(100),
    pallets: z.number().int().min(1).max(1000),
    reqTempMin: z.number().int().min(-60).max(30),
    reqTempMax: z.number().int().min(-60).max(30),
    spoilageWindowMinutes: z.number().int().positive().max(60 * 24 * 14),
    originHubId: dbId,
    destinationHubId: dbId,
  })
  .strict()
  .refine((b) => b.reqTempMin <= b.reqTempMax, {
    message: "reqTempMin must be <= reqTempMax",
    path: ["reqTempMin"],
  })
  .refine((b) => b.originHubId !== b.destinationHubId, {
    message: "originHubId and destinationHubId must differ",
    path: ["destinationHubId"],
  });
export type BookingRequest = z.infer<typeof BookingRequest>;

export const IdempotencyKeyHeader = z.string().trim().min(1).max(200).optional();

// Effective key: the header if sent, otherwise "partnerId:shipmentRef".
export function effectiveKey(header: string | undefined, b: BookingRequest): string {
  return header ?? `${b.partnerId}:${b.shipmentRef}`;
}

// Stable hash of the parsed body: keys sorted so property order does not matter.
export function requestHash(b: BookingRequest): string {
  const canonical = JSON.stringify(
    Object.fromEntries(Object.entries(b).sort(([a], [c]) => a.localeCompare(c))),
  );
  return createHash("sha256").update(canonical).digest("hex");
}
