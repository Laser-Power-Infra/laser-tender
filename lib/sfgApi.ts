// Read-only client for the ERP data API on the office server (schema "sfg", one JSON array per table): GET /<table>.
export type SfgRow = Record<string, string | null>;

const MAX = 100_000;            // the API's largest page; without ?limit it serves only the first 1000 rows

export async function sfgTable(name: string): Promise<SfgRow[]> {
  const base = process.env.SFG_API_URL ?? "http://192.168.1.190:8090";
  const res = await fetch(`${base}/${encodeURIComponent(name)}?limit=${MAX}`, { cache: "no-store", signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`ERP data API ${res.status} for ${name}`);
  const rows: SfgRow[] = await res.json();
  if (rows.length >= MAX) throw new Error(`${name}: ${MAX}+ rows, the copy would be cut short`);
  return rows;
}
