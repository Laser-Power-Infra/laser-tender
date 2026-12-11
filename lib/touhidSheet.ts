// Reads layer weights, drum cost and % from Touhid's uploaded costing sheets ("Costing_<docket> - Touhid Sk.xlsx",
// listed in COST_UPLOAD / Cost, files in Drive). Layout of the "AUTO CALCULATION SHEET" tab (Costing_22401, TM26Y-00549):
// headers in rows 1-2 (RM names in row 2, the markup chain headers in row 1 or 2), RM rates in row 3, one row per item from row 4,
// col C = ITEM CODE. A rate cell like "=Q3" means the column is priced at column Q's RM (e.g. "Alumimium ALLOY" priced as "AL-59").
import * as XLSX from "xlsx";
import type { Db } from "../sync/lib";
import { googleToken } from "../sync/gsheets_sync";
import type { TypedInputs } from "./costingRun";

export interface SheetInputs { layers: TypedInputs["layers"]; pct: TypedInputs["pct"]; drum_per_km: number | null; warnings: string[] }

const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const head = (h: string) => clean(h).toLowerCase();

/** The item's inputs from one costing workbook, or null when the item code is not in it. */
export function inputsFromSheet(wb: XLSX.WorkBook, itemCode: string): SheetInputs | null {
  const name = wb.SheetNames.find(n => /^AUTO CALCULATION SHEET/i.test(n) && wb.Sheets[n]["!ref"]);
  if (!name) return null;
  const ws = wb.Sheets[name];
  const range = XLSX.utils.decode_range(ws["!ref"]!);
  const cell = (r: number, c: number) => ws[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
  const val = (r: number, c: number) => cell(r, c)?.v;
  const numAt = (r: number, c: number) => { const v = Number(val(r, c)); return Number.isFinite(v) ? v : 0; };

  // column of a header in row 1 or row 2
  const col = (...names: string[]) => {
    for (let c = range.s.c; c <= range.e.c; c++) for (const r of [1, 0]) if (names.includes(head(String(val(r, c) ?? "")))) return c;
    return -1;
  };
  let row = -1;
  for (let r = 3; r <= range.e.r; r++) if (clean(val(r, 2)).toUpperCase() === itemCode.toUpperCase()) { row = r; break; }
  if (row < 0) return null;

  const drumC = col("drum cost per km"), totalC = col("total rm cost");
  const firstRm = col("total price of full qty (including fright & gst)") + 1;
  if (drumC < 0 || firstRm <= 0) return null;
  const layers: { rm_name: string; kg: number }[] = [];
  let rmCost = 0;
  for (let c = firstRm; c < drumC; c++) {
    const kg = numAt(row, c), rate = numAt(2, c);
    if (!(kg > 0) || !(rate > 0)) continue;
    // a rate copied from another column ("=Q3") names the RM it is priced as
    const ref = /^=?\+?\$?([A-Z]+)\$?3$/.exec(String(cell(2, c)?.f ?? "").trim());
    const rm = clean(ref ? val(1, XLSX.utils.decode_col(ref[1])) : val(1, c));
    if (!rm) continue;
    layers.push({ rm_name: rm, kg });
    rmCost += kg * rate;
  }
  const pctAt = (...names: string[]) => { const c = col(...names); return c < 0 || val(row, c) == null || val(row, c) === "" ? undefined : numAt(row, c); };
  const pct: TypedInputs["pct"] = {};
  for (const [k, names] of [["mfg", ["mfg%"]], ["prof", ["prof%"]], ["intt", ["intt %"]], ["insp", ["insp%"]], ["ttr", ["ttr charges%"]], ["extra", ["extra consumption"]]] as const) {
    const v = pctAt(...names);
    if (v != null) pct[k] = v;
  }
  const drum = drumC < 0 ? null : numAt(row, drumC);
  const warnings: string[] = [];
  const total = totalC < 0 ? null : numAt(row, totalC);
  if (total != null && Math.abs(rmCost + (drum ?? 0) - total) > 1)
    warnings.push(`sheet check: weights x row-3 rates + drum = ${Math.round((rmCost + (drum ?? 0)) * 100) / 100}, sheet TOTAL RM COST = ${total} - check the layers`);
  return layers.length ? { layers, pct, drum_per_km: drum, warnings } : null;
}

export type Download = (fileId: string) => Promise<ArrayBuffer>;

/** Drive download with the app's service account (drive.readonly); Google-native sheets are exported as xlsx. */
export const driveDownload: Download = async fileId => {
  const token = await googleToken();
  const get = (url: string) => fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  let res = await get(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media&supportsAllDrives=true`);
  if (res.status === 403) res = await get(`https://www.googleapis.com/drive/v3/files/${fileId}/export?mimeType=${encodeURIComponent("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")}`);
  if (!res.ok) throw new Error(`Drive ${res.status}`);
  return res.arrayBuffer();
};

export interface FoundInputs extends SheetInputs { docket: string; file: string; sameDocket: boolean }

/** Touhid's latest costing of this item: the docket's own upload first, then the newest upload of any docket with the same ERP code.
 *  Tries at most `tries` files; a file that cannot be read is skipped with a note. */
export async function findSheetInputs(db: Db, docketNo: string, itemCode: string, download: Download = driveDownload, tries = 4): Promise<{ found: FoundInputs | null; notes: string[] }> {
  const notes: string[] = [];
  if (!itemCode) return { found: null, notes };
  const uploads = (await db.query(
    `SELECT u.data->>'ENQ Docket No' AS docket, u.data->>'Upload Costing Sheet' AS url
       FROM sheet_snapshot u
      WHERE u.sheet_key = 'COST_UPLOAD' AND u.tab_name = 'Cost'
        AND (u.data->>'ENQ Docket No' = $1 OR u.data->>'ENQ Docket No' IN
             (SELECT docket_no FROM enquiry_item WHERE deleted_at IS NULL AND upper(btrim(split_part(propose_erp_item, '@', 2))) = upper($2)))
      ORDER BY (u.data->>'ENQ Docket No' = $1) DESC, u.row_no DESC
      LIMIT $3`, [docketNo, itemCode, tries])).rows as { docket: string; url: string }[];
  for (const u of uploads) {
    const id = /[?&]id=([\w-]+)|\/d\/([\w-]+)/.exec(u.url ?? "");
    const fileId = id?.[1] ?? id?.[2];
    if (!fileId) continue;
    try {
      const got = inputsFromSheet(XLSX.read(await download(fileId), { cellFormula: true }), itemCode);
      if (got) return { found: { ...got, docket: u.docket, file: u.url, sameDocket: u.docket === docketNo }, notes };
    } catch (err) {
      notes.push(`costing sheet of ${u.docket} could not be read (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  return { found: null, notes };
}
