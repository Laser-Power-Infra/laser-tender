"use server";

import { pool } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { DEFAULT_BANDS, readBands, saveBands, type Bands } from "@/lib/profitBand";
import { priceListLayers, DESIGN_RATE_TAB, draftCosting, readCostingRuns, readTypedInputs, saveTypedInputs, type CostingRunView, type DraftResult, type TypedInputs } from "@/lib/costingRun";

const message = (err: unknown) => (err instanceof Error ? err.message : "An unexpected server error occurred.");

export async function runDraftCosting(docketNo: string): Promise<{ success: boolean; result?: DraftResult; error?: string }> {
  try {
    const user = await requireUser();
    if (user.role !== "ADMIN") throw new Error("Only an admin can run a draft costing");
    const client = await pool.connect();          // one connection: the run is written in a single transaction
    try {
      // en-CA = YYYY-MM-DD in the server's local time zone
      return { success: true, result: await draftCosting(client, docketNo.trim(), user.email, new Date().toLocaleDateString("en-CA")) };
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("[DraftCosting] Error:", err);
    return { success: false, error: message(err) };
  }
}

export async function getCostingRuns(docketNo: string): Promise<{ success: boolean; data: CostingRunView[]; error?: string }> {
  await requireUser();
  try {
    return { success: true, data: await readCostingRuns(pool, "docket_no", docketNo.trim()) };
  } catch (err) {
    if ((err as { code?: string })?.code === "42P01") return { success: true, data: [] };   // costing tables not deployed yet
    console.error("[CostingRuns] Error:", err);
    return { success: false, data: [], error: message(err) };
  }
}

export interface CostingInputItem {
  id: string; erp_item: string | null; unit: string | null; list_pct: Record<string, number | null>; typed: TypedInputs | null;
  // what the run uses when nothing is typed: the item's layer weights in the Circulars price list
  listed: TypedInputs["layers"];
}

/** Items of a docket with their typed costing inputs, and the DAILY RM RATES names to pick layer RMs from. */
export async function getCostingInputs(docketNo: string): Promise<{ success: boolean; items: CostingInputItem[]; rmNames: string[]; error?: string }> {
  try {
    await requireUser();
    const rows = (await pool.query(
      `SELECT id::text, propose_erp_item AS erp_item, unit, mfg_pct, prof_pct, intt_pct, insp_pct, ttr_charges_pct, firm_pct
         FROM enquiry_item WHERE docket_no = $1 AND deleted_at IS NULL ORDER BY id`, [docketNo.trim()])).rows;
    const typed = await readTypedInputs(pool, rows.map(r => r.id));
    const n = (v: unknown) => (v == null ? null : Number(v));
    const items: CostingInputItem[] = [];
    for (const r of rows) {
      const t = typed.get(r.id) ?? null;
      items.push({ id: r.id, erp_item: r.erp_item, unit: r.unit, typed: t, listed: await priceListLayers(pool, String(r.erp_item ?? "").split("@").pop()!.trim()),
        list_pct: { mfg: n(r.mfg_pct), prof: n(r.prof_pct), intt: n(r.intt_pct), insp: n(r.insp_pct), ttr: n(r.ttr_charges_pct), extra: n(r.firm_pct) } });
    }
    const rmNames = (await pool.query(`SELECT DISTINCT rm_name FROM rm_rate WHERE source_tab = $1 ORDER BY 1`, [DESIGN_RATE_TAB])).rows.map(r => r.rm_name);
    return { success: true, items, rmNames };
  } catch (err) {
    console.error("[CostingInputs] Error:", err);
    return { success: false, items: [], rmNames: [], error: message(err) };
  }
}

export async function saveCostingInputs(itemId: string, v: Omit<TypedInputs, "updated_by">): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await requireUser();
    if (user.role !== "ADMIN") throw new Error("Only an admin can change costing inputs");
    await saveTypedInputs(pool, itemId, v, user.email);
    return { success: true };
  } catch (err) {
    if ((err as { code?: string })?.code === "42P01") return { success: false, error: "Not available yet: migration 20261213090000_costing_item_input is not applied in this database." };
    console.error("[CostingInputs] Error:", err);
    return { success: false, error: message(err) };
  }
}

export async function getProfitBands(): Promise<Bands> {
  await requireUser();
  try { return await readBands(pool); } catch { return DEFAULT_BANDS; }
}

export async function saveProfitBands(greenPct: number, amberPct: number): Promise<{ success: boolean; error?: string }> {
  try {
    const user = await requireUser();
    if (user.role !== "ADMIN") throw new Error("Only an admin can change the profit limits");
    await saveBands(pool, greenPct, amberPct);
    return { success: true };
  } catch (err) {
    return { success: false, error: message(err) };
  }
}
