// Draft costing of one docket: enquiry_item + typed rate tables -> costing_run / item_costing / rm_detail.
// DRAFT ONLY (BUILD_BRIEF §6): reads enquiry / enquiry_item, never writes them, never touches quotation_no.
import { type Db, inTransaction } from "../sync/lib";
import { costItem, type ItemInput } from "../costing/engine";
import type { ConsumptionSource, RateRow } from "../costing/rules";

export const NO_CONSUMPTION = "consumption not available - ask Soumitra Dey / Soumyashree Samanta";
export const DRAFT_BANNER = "DRAFT for Touhid's review — extra consumption and freight per km are inputs to check; special VA % is not in the template";

// NON CHAIN BOM RM names equal the DAILY MKT CP column names except for case / repeated spaces.
export const RATE_TAB = "DAILY MKT CP";
// Layer weights typed per item use DAILY RM RATES names, the costing rate tab (Puja, 11 Dec 2026; Touhid's sheets).
export const DESIGN_RATE_TAB = "DAILY RM RATES";
export interface TypedInputs { layers: { rm_name: string; kg: number }[]; pct: Partial<Record<"mfg" | "prof" | "intt" | "insp" | "ttr" | "extra", number>>; drum_per_km: string | null; updated_by: string | null }
const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const num = (v: unknown) => (v == null ? null : Number(v));

/** Drum cost per km as in Touhid's costings: cost per drum x 1000 / standard length (m)  (e.g. 2724 / 0.5 km = 5448).
 *  Item -> drum + standard length from CIRCULARS "STD DRUM MAP", drum -> cost from "STD DRUM COST" (both read from sheet_snapshot).
 *  Anything missing -> 0 with a note that says what is missing; nothing is assumed. */
async function drumPerKm(db: Db, it: { propose_erp_item: string | null; unit: string | null; party_length: string | null }): Promise<{ perKm: number; note: string }> {
  const zero = (why: string) => ({ perKm: 0, note: `drum cost per unit = 0: ${why}` });
  if (!/^k/i.test(String(it.unit ?? "").trim())) return zero(`item unit "${it.unit ?? ""}" is not km - per-unit conversion not defined`);
  const code = String(it.propose_erp_item ?? "").split("@").pop()!.trim();
  if (!code) return zero("no ERP item code on the line");
  const snap = async (tab: string, key: string, value: string) => (await db.query(
    "SELECT data FROM sheet_snapshot WHERE sheet_key = 'CIRCULARS' AND tab_name = $1 AND btrim(data->>$2) = $3 ORDER BY row_no LIMIT 1", [tab, key, value])).rows[0]?.data as Record<string, string> | undefined;
  const map = await snap("STD DRUM MAP", "ITEM CODE", code);
  if (!map) return zero(`item ${code} not in STD DRUM MAP`);
  const drumCode = String(map["DRUM CODE"] ?? "").trim(), len = Number(String(map["STD LENGTH (M)"] ?? "").replace(/,/g, ""));
  const cost = await snap("STD DRUM COST", "DRUM CODE", drumCode);
  const perDrum = Number(String(cost?.["DRUM COST PER DRUM (Rs)"] ?? "").replace(/,/g, ""));
  if (!drumCode || !(len > 0)) return zero(`STD DRUM MAP has no drum / standard length for item ${code}`);
  if (!cost || !(perDrum > 0)) return zero(`drum ${drumCode} has no cost in STD DRUM COST`);
  const perKm = Math.round((perDrum * 1000 / len) * 100) / 100;
  const party = String(it.party_length ?? "").trim();
  return { perKm, note: `drum cost/km ${perKm} = drum ${drumCode} Rs ${perDrum} x 1000 / std length ${len} m (STD DRUM MAP + STD DRUM COST; cost source: ${cost["COST SOURCE"] ?? "?"})`
    + (party ? `; PARTY LENGTH "${party}" is set on the line - verify the drum and length` : "") };
}

/** Typed inputs by item id. Before migration 20261213090000 is applied the table is missing: no typed inputs. */
export async function readTypedInputs(db: Db, itemIds: string[]): Promise<Map<string, TypedInputs>> {
  try {
    const rows = (await db.query(`SELECT item_id::text, layers, pct, drum_per_km::text, updated_by FROM costing_item_input WHERE item_id::text = ANY($1::text[])`, [itemIds])).rows;
    return new Map(rows.map(r => [r.item_id, { layers: r.layers ?? [], pct: r.pct ?? {}, drum_per_km: r.drum_per_km, updated_by: r.updated_by }]));
  } catch (err) {
    if ((err as { code?: string })?.code === "42P01") return new Map();
    throw err;
  }
}

/** Saves one item's typed inputs after checking them; throws a message fit for the page. pct values are fractions (0.15 = 15%). */
export async function saveTypedInputs(db: Db, itemId: string, v: Omit<TypedInputs, "updated_by">, actor: string): Promise<void> {
  const layers = v.layers.map(l => ({ rm_name: String(l.rm_name ?? "").trim(), kg: Number(l.kg) })).filter(l => l.rm_name || l.kg);
  for (const l of layers) {
    if (!l.rm_name) throw new Error(`a layer weight ${l.kg} has no RM name`);
    if (!(l.kg > 0 && l.kg < 100000)) throw new Error(`${l.rm_name}: weight must be a number of kg per km above 0`);
  }
  const pct: TypedInputs["pct"] = {};
  for (const [k, x] of Object.entries(v.pct)) {
    if (x == null || (x as unknown) === "") continue;
    const n = Number(x);
    if (!(n >= 0 && n < 1)) throw new Error(`${k} %: enter a percentage between 0 and 100`);
    pct[k as keyof TypedInputs["pct"]] = n;
  }
  const drum = v.drum_per_km == null || v.drum_per_km === "" ? null : Number(v.drum_per_km);
  if (drum != null && !(drum >= 0)) throw new Error("drum cost per km must be 0 or more");
  await db.query(
    `INSERT INTO costing_item_input (item_id, layers, pct, drum_per_km, updated_by, updated_at) VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, now())
     ON CONFLICT (item_id) DO UPDATE SET layers = EXCLUDED.layers, pct = EXCLUDED.pct, drum_per_km = EXCLUDED.drum_per_km, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [itemId, JSON.stringify(layers), JSON.stringify(pct), drum, actor]);
}

// Circulars "price list": one row per item code, one column per DAILY RM RATES material = kg per km (header row 2).
const PRICE_LIST_META = /^(Item Level 3 Name|Item Code|Item Name|NO\.OF CORE|SQMM|VOLTAGE|ALU\/CU|WIRE\/STRIP\/UN-ARD|Insu\. - type|PRICE LIST.*|price for purchase.*|LEVEL 3 NAME|proposed|MOQ \(KM\)|below moq VA %|STD .*|DRUM .*)$/i;

/** Layer weights (kg/km) of an item from the price list. Repeated columns ("PVC Type ST-2", "PVC Type ST-2_2") are one material: summed.
 *  An item listed twice takes the row that has weights. Empty when the item has no weights there. */
export async function priceListLayers(db: Db, itemCode: string): Promise<{ rm_name: string; kg: number }[]> {
  if (!itemCode) return [];
  const rows = (await db.query(
    "SELECT data FROM sheet_snapshot WHERE sheet_key = 'CIRCULARS' AND tab_name = 'price list' AND upper(btrim(data->>'Item Code')) = upper($1) ORDER BY row_no", [itemCode])).rows;
  for (const r of rows) {
    const kg = new Map<string, number>();
    for (const [k, v] of Object.entries(r.data as Record<string, string>)) {
      const name = k.replace(/_\d+$/, "").trim(), n = Number(String(v).replace(/,/g, ""));
      if (PRICE_LIST_META.test(name) || !(n > 0)) continue;
      kg.set(name, Math.round(((kg.get(name) ?? 0) + n) * 1e6) / 1e6);
    }
    if (kg.size) return [...kg].map(([rm_name, w]) => ({ rm_name, kg: w }));
  }
  return [];
}

export interface DraftResult { runId: number; docketNo: string; revision: number; warnings: string[] }

export async function draftCosting(db: Db, docketNo: string, actor: string, today: string): Promise<DraftResult> {
  const items = (await db.query(
    `SELECT id, propose_erp_item, qty, unit, freight, gst_pct, mfg_pct, prof_pct, intt_pct, insp_pct, ttr_charges_pct, firm_pct,
            special_value_addition_pct, special_rate_approval_dvg, actual_non_chain_bom_id, duplicate_item, party_length, destination_pin_code,
            to_char(base_date, 'YYYY-MM-DD') AS base_date
       FROM enquiry_item WHERE docket_no = $1 AND deleted_at IS NULL ORDER BY id`, [docketNo])).rows;
  if (!items.length) throw new Error(`No live items for docket ${docketNo}`);

  // FIRM -> today's rates; price variation -> rates on the item's Base Date; not stated -> firm (COSTING_RULES §3).
  const basis: string | null = (await db.query("SELECT price_basis FROM enquiry WHERE docket_no = $1", [docketNo])).rows[0]?.price_basis ?? null;
  const rmPolicy = /variation|\bpv\b/i.test(basis ?? "") ? "PV" as const : "FIRM" as const;
  const baseDates = [...new Set(items.map(i => i.base_date).filter(Boolean))];
  const typedInputs = await readTypedInputs(db, items.map(i => String(i.id)));

  return inTransaction(db, async () => {
    const rev = Number((await db.query("SELECT coalesce(max(revision), 0) + 1 AS n FROM costing_run WHERE docket_no = $1", [docketNo])).rows[0].n);
    const runId = Number((await db.query(
      `INSERT INTO costing_run (docket_no, revision, status, rm_rate_policy, rm_base_date, created_by) VALUES ($1, $2, 'DRAFT', $3, $4, $5) RETURNING id`,
      [docketNo, rev, rmPolicy, rmPolicy === "PV" && baseDates.length === 1 ? baseDates[0] : null, actor])).rows[0].id);
    const allWarnings: string[] = [];

    for (const [n, it] of items.entries()) {
      const itCode = `IT${String(n + 1).padStart(3, "0")}`;
      const typed = typedInputs.get(String(it.id));
      const typedLayers = (typed?.layers ?? []).filter(l => String(l.rm_name ?? "").trim() && Number(l.kg) > 0);
      const code = String(it.propose_erp_item ?? "").split("@").pop()!.trim();
      const listed = typedLayers.length ? [] : await priceListLayers(db, code);
      const layers = typedLayers.length ? typedLayers : listed;
      const design = layers.length > 0;        // layer weights (typed, else the price list) replace the non-chain BOM
      const layerSrc = typedLayers.length
        ? `Costing inputs (typed${typed?.updated_by ? ` by ${typed.updated_by}` : ""})`
        : listed.length ? `Circulars "price list", item ${code}` : "";
      const bomId = design ? "" : String(it.actual_non_chain_bom_id ?? "").trim();
      const bom: { rm_name: string; consumption: string | number; unit: string | null }[] = design
        ? layers.map(l => ({ rm_name: l.rm_name.trim(), consumption: Number(l.kg), unit: "kg/km" }))
        : bomId ? (await db.query("SELECT rm_name, consumption, unit FROM non_chain_bom WHERE bom_id = $1 ORDER BY rm_name", [bomId])).rows : [];
      const rateTab = design ? DESIGN_RATE_TAB : RATE_TAB;
      const warnings: string[] = [];
      if (String(it.duplicate_item ?? "").trim()) warnings.push(`item line is marked DUPLICATE ITEM ("${it.duplicate_item}") - do not count twice`);

      let inputs: object = { item: it, today }, out: ReturnType<typeof costItem> | null = null;
      if (!bom.length) {
        warnings.push(NO_CONSUMPTION);
      } else {
        const baseDate: string | null = it.base_date;
        // Latest rate on/before the target date per RM (the engine applies the same rule; this keeps the stored inputs small).
        const rates = (await db.query(
          `SELECT DISTINCT ON (rm_name) rm_name, to_char(rate_date, 'YYYY-MM-DD') AS rate_date, rate FROM rm_rate
            WHERE source_tab = $1 AND rate_date <= $2::date
              AND lower(regexp_replace(btrim(rm_name), '\\s+', ' ', 'g')) IN (SELECT jsonb_array_elements_text($3::jsonb))
            ORDER BY rm_name, rate_date DESC`,
          [rateTab, rmPolicy === "PV" && baseDate ? baseDate : today, JSON.stringify(bom.map(l => norm(l.rm_name)))])).rows;
        const rmRates: RateRow[] = rates.map(r => ({ rate_date: r.rate_date, rate: Number(r.rate), rm_name: bom.find(l => norm(l.rm_name) === norm(r.rm_name))!.rm_name }));

        // A % typed under Costing inputs overrides the item list's column.
        // typed % > item list
        const over = (k: keyof TypedInputs["pct"], fromList: unknown) => { const v = typed?.pct?.[k]; return v != null && Number.isFinite(Number(v)) ? Number(v) : num(fromList); };
        const pct = { mfg: over("mfg", it.mfg_pct), profit: over("prof", it.prof_pct), insp: over("insp", it.insp_pct), ttr: over("ttr", it.ttr_charges_pct), gst: num(it.gst_pct), extra: over("extra", it.firm_pct) };
        const typedKeys = Object.keys(typed?.pct ?? {}).filter(k => typed!.pct[k as keyof TypedInputs["pct"]] != null);
        if (typedKeys.length) warnings.push(`% typed under Costing inputs (override the item list): ${typedKeys.join(", ")}`);
        const blank = Object.entries(pct).filter(([, v]) => v == null).map(([k]) => k);
        if (blank.length) warnings.push(`FLAG: blank % taken as 0: ${blank.join(", ")} - enter them under Costing inputs`
          + (blank.includes("extra") ? " (extra consumption = FIRM %; template: 1.5% control, 1% power)" : ""));

        const approved = String(it.special_rate_approval_dvg ?? "").trim().toUpperCase() === "YES";
        const va = num(it.special_value_addition_pct);
        if (va != null && !approved) warnings.push(`Special VA % ${va} NOT applied: no DVG approval`);

        const typedDrum = typed?.drum_per_km == null ? null : Number(typed.drum_per_km);
        const drum = typedDrum != null && Number.isFinite(typedDrum)
          ? { perKm: typedDrum, note: `drum cost/km ${typedDrum} typed under Costing inputs${typed?.updated_by ? ` by ${typed.updated_by}` : ""}` }
          : await drumPerKm(db, it);

        // Item-list Intt % is a fraction; the engine wants credit days (1 % per 30 days).
        const intt = over("intt", it.intt_pct);
        if (intt == null) warnings.push("FLAG: Intt % blank: interest 0 used - the default rule (< Rs 50 lakh advance / above = 60-day LC) is NOT applied; check payment terms and enter it under Costing inputs");

        warnings.push(
          `RM rate policy ${rmPolicy} (enquiry price basis: ${basis ?? "not stated"}); rates from ${rateTab}`,
          design
            ? `consumption = layer weights (kg/km) from ${layerSrc}, priced at ${DESIGN_RATE_TAB}`
            : `consumption taken as-is from NON CHAIN BOM ${bomId} (the sheet states no unit / per-what basis) - verify against item unit ${it.unit ?? "?"}; this is the ACTUAL costing from the BOM (DAILY MKT CP), the main costing uses price-list / typed layer weights at DAILY RM RATES`,
          "markup chain as the costing template (TM26Y-00549, Costing_22401): extra consumption, MFG and PROF on RM + drum; Intt, Insp and TTR on 1st EXW; EXW rounded to Rs 10; special VA % placed with PROF (not in the template)",
          `freight per unit = 0: full-truck to per-unit conversion is an open question (OPEN_QUESTIONS Q10)${it.freight != null ? `; item-list freight ${Number(it.freight)} NOT applied` : ""}`,
          drum.note,
        );
        // Guideline 3.5 step 5 as changed on 27 Nov 2026 (Puja still to confirm, 9.8 F): no delivery location no longer means ex-works.
        // The only delivery field today is the item line's Destination PIN Code.
        if (!String(it.destination_pin_code ?? "").trim())
          warnings.push("delivery location not recorded: freight not costed - hold the offer until the location is confirmed (do not treat as ex-works unless the enquiry says so)");

        const input: ItemInput = {
          qty: num(it.qty) ?? 0, unit: it.unit ?? "",
          rmLines: bom.map(l => ({
            rm_name: l.rm_name, consumption: Number(l.consumption), unit: l.unit ?? undefined,
            // The engine's source list has no entry for these; label them truthfully (rm_detail.consumption_source is text).
            source: (typedLayers.length ? "TYPED_LAYERS" : listed.length ? "PRICE_LIST" : "NON_CHAIN_BOM") as ConsumptionSource,
            source_ref: design ? layerSrc : `MASTER_BOM_ACTUAL / NON CHAIN BOM, BOM Code ${bomId}`,
            formula: design ? `consumption = layer weight "${l.rm_name}" (kg/km)` : `consumption = NON CHAIN BOM ${bomId}, column "${l.rm_name}"`,
          })),
          rmRates, rmPolicy, baseDate, today,
          drumCostPerUnit: drum.perKm, freightPerUnit: 0,
          pct: { mfg: pct.mfg ?? 0, profit: pct.profit ?? 0, insp: pct.insp ?? 0, ttr: pct.ttr ?? 0, gst: pct.gst ?? 0, extra: pct.extra ?? 0 },
          interest: { statedCreditDays: Math.round((intt ?? 0) * 3000 * 1e6) / 1e6, orderValueRupees: 0 },
          specialVaPct: approved ? va : null,
        };
        out = costItem(input);
        inputs = { ...input, item: it };
        warnings.unshift(...out.warnings);
      }

      const icId = (await db.query(
        `INSERT INTO item_costing (run_id, item_id, it_code, erp_item, qty, unit, bom_id, bom_match_note,
                                   rm_cost, drum_cost, freight, ex_works, price_ex_gst, gst, price_incl_gst, inputs, breakdown)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17::jsonb) RETURNING id`,
        [runId, it.id, itCode, it.propose_erp_item, it.qty, it.unit, bomId || null,
          design ? `layer weights from ${typedLayers.length ? "Costing inputs" : "the price list"}` : out ? null : bomId ? `BOM ${bomId} not found in NON CHAIN BOM` : "no weights in the price list, no ACTUAL NON CHAIN BOM ID and no layer weights under Costing inputs",
          // an RM without a rate would understate every price: keep the RM detail, store no totals
          ...(out && out.rm_detail.every(d => d.amount != null)
            ? [out.rm_cost, out.drum_cost, out.freight, out.ex_works, out.price_ex_gst, out.gst, out.price_incl_gst]
            : [null, null, null, null, null, null, null]),
          JSON.stringify(inputs), JSON.stringify({ ...out, warnings })])).rows[0].id;
      for (const d of out?.rm_detail ?? []) {
        await db.query(
          `INSERT INTO rm_detail (item_costing_id, rm_name, consumption, unit, rate, rate_date, amount, consumption_source, source_ref, formula)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [icId, d.rm_name, d.consumption, d.unit ?? null, d.rate, d.rate_date, d.amount, d.consumption_source, d.source_ref, `${d.formula} | rate: ${d.rate_note}`]);
      }
      allWarnings.push(...warnings.map(w => `${itCode}: ${w}`));
    }
    return { runId, docketNo, revision: rev, warnings: allWarnings };
  });
}

export interface RmDetailView { rm_name: string; consumption: string; unit: string | null; rate: string | null; rate_date: string | null; amount: string | null; consumption_source: string; source_ref: string | null; formula: string | null }
export interface ItemCostingView {
  id: string; it_code: string; erp_item: string | null; qty: string | null; unit: string | null; bom_id: string | null; bom_match_note: string | null;
  rm_cost: string | null; drum_cost: string | null; freight: string | null; ex_works: string | null; price_ex_gst: string | null; gst: string | null; price_incl_gst: string | null;
  warnings: string[]; rm: RmDetailView[];
  pct: { mfg: number; profit: number; insp: number; ttr: number; gst: number; extra?: number } | null; intt_pct: string | null; va_pct: string | null;   // Intt in %, VA a fraction
}
export interface CostingRunView { id: string; docket_no: string; revision: number; status: string; rm_rate_policy: string; rm_base_date: string | null; created_by: string | null; created_at: string; items: ItemCostingView[] }

/** Runs of a docket (by = "docket_no") or one run (by = "id"), latest revision first, with items and RM detail. */
export async function readCostingRuns(db: Db, by: "docket_no" | "id", value: string): Promise<CostingRunView[]> {
  const runs: CostingRunView[] = (await db.query(
    `SELECT id::text, docket_no, revision, status::text, rm_rate_policy, to_char(rm_base_date, 'YYYY-MM-DD') AS rm_base_date, created_by,
            to_char(created_at, 'YYYY-MM-DD HH24:MI') AS created_at
       FROM costing_run WHERE ${by}::text = $1 ORDER BY revision DESC`, [value])).rows;
  for (const r of runs) {
    r.items = (await db.query(
      `SELECT id::text, it_code, erp_item, qty::text, unit, bom_id, bom_match_note, rm_cost::text, drum_cost::text, freight::text, ex_works::text,
              price_ex_gst::text, gst::text, price_incl_gst::text, coalesce(breakdown->'warnings', '[]'::jsonb) AS warnings,
              inputs->'pct' AS pct, breakdown->'interest'->>'pct' AS intt_pct, inputs->>'specialVaPct' AS va_pct
         FROM item_costing WHERE run_id = $1 ORDER BY id`, [r.id])).rows;
    for (const it of r.items) {
      it.rm = (await db.query(
        `SELECT rm_name, consumption::text, unit, rate::text, to_char(rate_date, 'YYYY-MM-DD') AS rate_date, amount::text, consumption_source, source_ref, formula
           FROM rm_detail WHERE item_costing_id = $1 ORDER BY id`, [it.id])).rows;
    }
  }
  return runs;
}

export const RECOST_ACTOR = "Claude (draft) - daily recost";

/** Puja, 10 Dec 2026 (item 5): an offer not sent yet (Quotation No. blank) is recosted at the current DAILY RM RATES, as a draft.
 *  Dockets whose latest run is FIRM (a PV offer keeps its base-date rates); sent offers are never touched.
 *  A new revision is kept only when an item's price changed. Pass one connection (draftCosting uses BEGIN/COMMIT). */
export async function recostUnsent(db: Db, today: string): Promise<{ checked: number; revised: string[]; unchanged: number; failed: string[] }> {
  const latest = (await db.query(
    `SELECT * FROM (SELECT DISTINCT ON (r.docket_no) r.docket_no, r.id, r.rm_rate_policy FROM costing_run r ORDER BY r.docket_no, r.revision DESC) l
      WHERE l.rm_rate_policy = 'FIRM'
        AND EXISTS (SELECT 1 FROM enquiry e WHERE e.docket_no = l.docket_no AND btrim(coalesce(e.quotation_no, '')) = '')`)).rows as { docket_no: string; id: string }[];
  const prices = async (runId: string | number) => JSON.stringify((await db.query(
    "SELECT it_code, ex_works::text, price_incl_gst::text FROM item_costing WHERE run_id = $1 ORDER BY it_code", [runId])).rows);
  const out = { checked: latest.length, revised: [] as string[], unchanged: 0, failed: [] as string[] };
  for (const l of latest) {
    try {
      const before = await prices(l.id);
      const res = await draftCosting(db, l.docket_no, RECOST_ACTOR, today);
      if (await prices(res.runId) === before) { await db.query("DELETE FROM costing_run WHERE id = $1", [res.runId]); out.unchanged++; }
      else out.revised.push(`${l.docket_no} rev ${res.revision}`);
    } catch (err) {
      out.failed.push(`${l.docket_no}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return out;
}
