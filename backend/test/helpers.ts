export const API_URL = process.env.API_URL ?? "http://localhost:3000";

export type ApiResponse<T = any> = { status: number; headers: Headers; body: T };

export async function api<T = any>(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<ApiResponse<T>> {
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined };
}

export type Zone = {
  zoneId: number;
  zoneCode: string;
  kind: string;
  capacity: number;
  reserved: number;
  free: number;
  truckId: number;
  truckCode: string;
  truckStatus: string;
  currentHubId: number | null;
  minutesToArrival: number;
  originHubId: number;
  originCode: string;
  destinationHubId: number;
  destinationCode: string;
};

export async function reset(): Promise<void> {
  const r = await api("POST", "/demo/reset");
  if (r.status !== 200) throw new Error(`reset failed: ${r.status} ${JSON.stringify(r.body)}`);
}

export async function zones(): Promise<Zone[]> {
  return (await api<{ zones: Zone[] }>("GET", "/admin/zones")).body.zones;
}

export async function hubIds(): Promise<Record<string, number>> {
  const map: Record<string, number> = {};
  for (const z of await zones()) {
    map[z.originCode] = z.originHubId;
    map[z.destinationCode] = z.destinationHubId;
  }
  return map;
}

export async function invariants(): Promise<{ ok: boolean; checks: Array<{ name: string; ok: boolean }> }> {
  return (await api("GET", "/admin/invariants")).body;
}

export const CHILLED = { reqTempMin: 2, reqTempMax: 8 };

export async function truck(code: string): Promise<{ id: number; status: string; zones: Zone[] }> {
  const zs = (await zones()).filter((z) => z.truckCode === code);
  if (zs.length === 0) throw new Error(`unknown truck ${code}`);
  return { id: zs[0]!.truckId, status: zs[0]!.truckStatus, zones: zs };
}

export async function incidentsForTruck(truckId: number): Promise<any[]> {
  const r = await api<{ incidents: any[] }>("GET", "/incidents");
  return r.body.incidents.filter((i) => i.truckId === truckId);
}

export function checkOf(inv: { checks: Array<{ name: string; ok: boolean }> }, name: string) {
  const c = inv.checks.find((x) => x.name === name);
  if (!c) throw new Error(`no invariant check named ${name}`);
  return c;
}
