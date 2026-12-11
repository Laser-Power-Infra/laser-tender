// Profit threshold (Puja, 10 Dec 2026; MD sir to confirm): VA = MFG % + PROF % (+ approved special VA %).
// 6 % or more = OK (green), 3 % up to 6 % = Puja review (amber), below 3 % = MD approval (red). Both limits are editable settings.
import type { Db } from "../sync/lib";

export const BAND_KEYS = { green: "va_green_min_pct", amber: "va_amber_min_pct" } as const;
export const DEFAULT_BANDS = { green: 0.06, amber: 0.03 };
export type Bands = typeof DEFAULT_BANDS;
export type Band = "GREEN" | "AMBER" | "RED";
export const BAND_TEXT: Record<Band, string> = { GREEN: "OK", AMBER: "Puja review", RED: "MD approval" };

export function vaBand(va: number, b: Bands = DEFAULT_BANDS): Band {
  return va >= b.green - 1e-9 ? "GREEN" : va >= b.amber - 1e-9 ? "AMBER" : "RED";
}

/** Limits as fractions; a missing or invalid setting keeps the default. */
export async function readBands(db: Db): Promise<Bands> {
  const { rows } = await db.query("SELECT key, value FROM app_setting WHERE key = ANY($1)", [Object.values(BAND_KEYS)]);
  const pct = (k: string, d: number) => { const v = Number(rows.find(r => r.key === k)?.value); return Number.isFinite(v) && v >= 0 && v < 100 ? v / 100 : d; };
  const green = pct(BAND_KEYS.green, DEFAULT_BANDS.green), amber = pct(BAND_KEYS.amber, DEFAULT_BANDS.amber);
  return amber <= green ? { green, amber } : DEFAULT_BANDS;
}

/** Saves the limits, given in % ("6" = 6 %); amber must not be above green. Throws a message fit for the page. */
export async function saveBands(db: Db, greenPct: number, amberPct: number): Promise<void> {
  if (!(greenPct >= 0 && greenPct < 100 && amberPct >= 0 && amberPct < 100)) throw new Error("Limits are percentages between 0 and 100");
  if (amberPct > greenPct) throw new Error("The amber limit cannot be above the green limit");
  for (const [k, v] of [[BAND_KEYS.green, greenPct], [BAND_KEYS.amber, amberPct]] as const)
    await db.query("INSERT INTO app_setting (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [k, String(v)]);
}
