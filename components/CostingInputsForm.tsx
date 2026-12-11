"use client";
// Admin form per item: layer weights (kg/km, DAILY RM RATES names), % overrides and drum cost per km, as Touhid types them in his sheets.
import React, { useState } from "react";
import { saveCostingInputs, type CostingInputItem } from "@/actions/costing";

const PCTS = [["mfg", "MFG %"], ["prof", "PROF %"], ["intt", "Intt %"], ["insp", "Insp %"], ["ttr", "TTR %"], ["extra", "Extra cons. %"]] as const;
type Key = typeof PCTS[number][0];
const toPct = (f: number | null | undefined) => (f == null ? "" : String(Math.round(f * 1e6) / 1e4));   // fraction -> "15"
const input = "rounded border border-line px-2 py-1 text-[12px]";

function ItemForm({ item, n }: { item: CostingInputItem; n: number }) {
  const t = item.typed;
  // nothing typed yet: start from the item's weights in the Circulars price list
  const start = t?.layers.length ? t.layers : item.listed;
  const [layers, setLayers] = useState<{ rm_name: string; kg: string }[]>(
    start.length ? start.map(l => ({ rm_name: l.rm_name, kg: String(l.kg) })) : [{ rm_name: "", kg: "" }]);
  const [pct, setPct] = useState<Record<Key, string>>(Object.fromEntries(PCTS.map(([k]) => [k, toPct(t?.pct?.[k])])) as Record<Key, string>);
  const [drum, setDrum] = useState(t?.drum_per_km ?? "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true); setMsg(null);
    const res = await saveCostingInputs(item.id, {
      layers: layers.filter(l => l.rm_name.trim() || l.kg.trim()).map(l => ({ rm_name: l.rm_name, kg: Number(l.kg) })),
      pct: Object.fromEntries(PCTS.filter(([k]) => pct[k].trim() !== "").map(([k]) => [k, Number(pct[k]) / 100])),
      drum_per_km: drum.trim() === "" ? null : drum,
    });
    setMsg(res.success ? { ok: true, text: "Saved. Click RUN DRAFT COSTING to recost." } : { ok: false, text: res.error ?? "Save failed" });
    setSaving(false);
  };

  return (
    <div className="mb-3 rounded border border-line bg-white p-3">
      <div className="mb-2 text-[13px] font-bold">IT{String(n + 1).padStart(3, "0")} · {item.erp_item ?? "-"} <span className="font-normal">({item.unit ?? "?"})</span></div>
      {!t?.layers.length && (item.listed.length
        ? <div role="status" className="mb-2 text-[12px] text-[#1e8e3e]">Layer weights from the Circulars price list. The run uses them; Save only to change them.</div>
        : <div role="status" className="mb-2 text-[12px] text-[#c62828]">This item has no weights in the Circulars price list (and the run falls back to its non-chain BOM, if set). Enter the layer weights, or add them to the price list.</div>)}
      <div className="flex flex-wrap gap-6">
        <div>
          <div className="mb-1 text-[11px] font-bold uppercase">Layer weights (kg per km) – replace the non-chain BOM when filled</div>
          {layers.map((l, i) => (
            <div key={i} className="mb-1 flex gap-2">
              <input className={`${input} w-72`} list="daily-rm-rates" placeholder="RM (DAILY RM RATES name)" value={l.rm_name}
                onChange={e => setLayers(ls => ls.map((x, j) => (j === i ? { ...x, rm_name: e.target.value } : x)))} />
              <input className={`${input} w-24 text-right`} inputMode="decimal" placeholder="kg/km" value={l.kg}
                onChange={e => setLayers(ls => ls.map((x, j) => (j === i ? { ...x, kg: e.target.value } : x)))} />
              <button type="button" className="text-[12px] text-[#c62828]" onClick={() => setLayers(ls => ls.filter((_, j) => j !== i))} aria-label="Remove layer">✕</button>
            </div>
          ))}
          <button type="button" className="text-[12px] font-semibold text-[#1a73e8]" onClick={() => setLayers(ls => [...ls, { rm_name: "", kg: "" }])}>+ layer</button>
        </div>
        <div>
          <div className="mb-1 text-[11px] font-bold uppercase">% (blank = item list value)</div>
          <div className="grid grid-cols-3 gap-2">
            {PCTS.map(([k, label]) => (
              <label key={k} className="text-[11px]">{label}
                <input className={`${input} block w-24 text-right`} inputMode="decimal" value={pct[k]}
                  placeholder={item.list_pct[k] == null ? "blank" : toPct(item.list_pct[k])}
                  onChange={e => setPct(p => ({ ...p, [k]: e.target.value }))} />
              </label>
            ))}
          </div>
          <label className="mt-2 block text-[11px]">Drum cost per km (Rs, blank = STD DRUM calculation)
            <input className={`${input} block w-32 text-right`} inputMode="decimal" value={drum} onChange={e => setDrum(e.target.value)} />
          </label>
        </div>
      </div>
      <div className="mt-2 flex items-center gap-3">
        <button type="button" className="clear-filters-btn" onClick={save} disabled={saving}>{saving ? "Saving..." : "Save inputs"}</button>
        {msg && <span role={msg.ok ? "status" : "alert"} className={`text-[12px] ${msg.ok ? "text-[#1e8e3e]" : "text-[#c62828]"}`}>{msg.text}</span>}
        {t?.updated_by && <span className="text-[11px]">last saved by {t.updated_by}</span>}
      </div>
    </div>
  );
}

export function CostingInputsForm({ items, rmNames }: { items: CostingInputItem[]; rmNames: string[] }) {
  if (!items.length) return null;
  return (
    <section className="mb-6 shrink-0">
      <h3 className="smartsheet-table-title mb-2">Costing inputs</h3>
      <datalist id="daily-rm-rates">{rmNames.map(r => <option key={r} value={r} />)}</datalist>
      {items.map((it, n) => <ItemForm key={it.id} item={it} n={n} />)}
    </section>
  );
}
