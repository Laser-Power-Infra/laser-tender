// Read-only client for the ERP data API on the office server (schema "sfg", one JSON array per table): GET /<table>.
export type SfgRow = Record<string, string | null>;

export async function sfgTable(name: string): Promise<SfgRow[]> {
  const base = process.env.SFG_API_URL ?? "http://192.168.1.190:8090";
  const res = await fetch(`${base}/${encodeURIComponent(name)}`, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`ERP data API ${res.status} for ${name}`);
  return res.json();
}
