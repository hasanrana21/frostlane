import type { FastifyRequest } from "fastify";
import { OperatorHeader } from "../approvals/schema.js";
import { parseInput } from "./errors.js";

/**
 * HTTP headers can only carry Latin characters, so the console sends the name URL-encoded
 * ("রানা" -> "%E0%A6%B0..."). A plain name sent by any other client is used as it is.
 */
export function rawOperator(req: FastifyRequest): string | undefined {
  const h = req.headers["x-operator-id"];
  if (typeof h !== "string") return undefined;
  try {
    return decodeURIComponent(h);
  } catch {
    return h; // not URL-encoded, e.g. "50%"
  }
}

export function operatorOf(req: FastifyRequest): string {
  return parseInput(OperatorHeader, rawOperator(req), "X-Operator-Id header");
}
