import { useOperator } from "./useOperator";

const BASE = "/api"; // nginx (Docker) and the Vite dev proxy both forward /api to the backend

/** A non-2xx response (or a network failure, status 0) with the backend's error body. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export type ApiResult<T> = { status: number; headers: Headers; body: T };

type Options = { idempotencyKey?: string; signal?: AbortSignal };

export async function request<T>(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  opts: Options = {},
): Promise<ApiResult<T>> {
  const { operator } = useOperator();
  const headers: Record<string, string> = { accept: "application/json" };
  if (body !== undefined) headers["content-type"] = "application/json";
  // Headers only allow Latin characters: encode, so a name like "রানা" works too.
  if (operator.value.trim()) headers["x-operator-id"] = encodeURIComponent(operator.value.trim());
  if (opts.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: opts.signal,
    });
  } catch (err) {
    throw new ApiError(0, "NETWORK_ERROR", "Could not reach the backend", {
      cause: err instanceof Error ? err.message : String(err),
    });
  }

  const text = await res.text();
  let parsed: unknown = undefined;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = text;
  }

  if (!res.ok) {
    const e = (parsed && typeof parsed === "object" ? parsed : {}) as {
      error?: string;
      message?: string;
      details?: Record<string, unknown>;
    };
    // nginx answers 502/504 with its own HTML page when the backend is down.
    if (!e.error && res.status >= 502) throw new ApiError(res.status, "SERVER_DOWN", "The server is not answering");
    throw new ApiError(
      res.status,
      e.error ?? `HTTP_${res.status}`,
      e.message ?? (typeof parsed === "string" && parsed ? parsed : res.statusText || "Request failed"),
      e.details,
    );
  }
  return { status: res.status, headers: res.headers, body: parsed as T };
}

export function useApi() {
  return {
    get: <T>(path: string) => request<T>("GET", path),
    post: <T>(path: string, body?: unknown, opts?: Options) => request<T>("POST", path, body ?? {}, opts),
  };
}

/** Normalize anything thrown into an ApiError for display. */
export function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  return new ApiError(0, "CLIENT_ERROR", err instanceof Error ? err.message : String(err));
}
