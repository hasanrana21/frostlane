import type { FastifyInstance } from "fastify";
import type { z } from "zod";

// A known, expected failure that maps directly to an HTTP response.
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
    public readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = "AppError";
  }

  toBody() {
    return { error: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) };
  }
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      if (err.headers) reply.headers(err.headers);
      return reply.status(err.status).send(err.toBody());
    }
    // Fastify's own errors (e.g. invalid JSON body) carry a 4xx statusCode.
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode && statusCode >= 400 && statusCode < 500) {
      const message = err instanceof Error ? err.message : "Bad request";
      return reply.status(statusCode).send({ error: "BAD_REQUEST", message });
    }
    req.log.error(err);
    return reply.status(500).send({ error: "INTERNAL", message: "Internal server error" });
  });
}

// Zod-parse request input; invalid -> 400 VALIDATION_ERROR with the issues.
export function parseInput<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw new AppError(400, "VALIDATION_ERROR", `Invalid ${what}`, {
      issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data;
}
