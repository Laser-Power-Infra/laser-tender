import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { costingSheet } from './costingSheet.ts';
import { costItem } from '../costing/engine.ts';
import type { CostingRunView } from './costingRun.ts';

/** Evaluates the sheet's own formulas (cell refs, + * and SUMPRODUCT), so the test checks the formulas, not the cached values. */
function evaluate(ws: XLSX.WorkSheet, ref: string): number {
  const cell = ws[ref];
  if (!cell) return 0;
  if (!cell.f) return typeof cell.v === 'number' ? cell.v : 0;
  const range = (a: string, b: string) => { const r = XLSX.utils.decode_range(`${a}:${b}`.replace(/\$/g, '')); const out: string[] = [];
    for (let R = r.s.r; R <= r.e.r; R++) for (let C = r.s.c; C <= r.e.c; C++) out.push(XLSX.utils.encode_cell({ r: R, c: C })); return out; };
  const js = cell.f
    .replace(/SUMPRODUCT\(([$A-Z0-9]+):([$A-Z0-9]+),([$A-Z0-9]+):([$A-Z0-9]+)\)/g, (_: string, a: string, b: string, c: string, d: string) => {
      const x = range(a, b), y = range(c, d); return `(${x.map((r, i) => `${evaluate(ws, r)}*${evaluate(ws, y[i])}`).join('+')})`; })
    .replace(/\$?([A-Z]+)\$?(\d+)/g, (_: string, c: string, r: string) => `(${evaluate(ws, c + r)})`)
    .replace(/\bROUND\(/g, 'round(');
  return Function('round', `return ${js}`)((x: number, n: number) => Math.round(x * 10 ** n) / 10 ** n);
}

test('costing export: template layout, and its formulas give the engine numbers', () => {
  const pct = { mfg: 0.05, profit: 0.02, insp: 0.01, ttr: 0.005, gst: 0.18, extra: 0.015 };
  const lines = [{ rm_name: 'Copper Rod', consumption: 67, rate: 1379 }, { rm_name: 'STEEL WIRE 1.40 MM', consumption: 264, rate: 97 }];
  const engine = costItem({ qty: 140.5, unit: 'KM', rmLines: lines.map(l => ({ ...l, source: 'DOCKET_SPEC', source_ref: '', formula: '' })),
    rmRates: lines.map(l => ({ rm_name: l.rm_name, rate: l.rate, rate_date: '2026-11-01' })), rmPolicy: 'FIRM', today: '2026-12-11',
    drumCostPerUnit: 1665, freightPerUnit: 5533, pct, interest: { statedCreditDays: 30, orderValueRupees: 0 }, specialVaPct: 0.01 });
  const run: CostingRunView = { id: '1', docket_no: 'ENQ-22415-25-26', revision: 1, status: 'DRAFT', rm_rate_policy: 'FIRM', rm_base_date: null, created_by: null, created_at: '',
    items: [{ id: '1', it_code: 'IT001', erp_item: '3 CORE X 2.5 SQ. MM. CU/ARD - WIRE (PVC)@FA0200009', qty: '140.5', unit: 'KM', bom_id: 'B1', bom_match_note: null,
      rm_cost: String(engine.rm_cost), drum_cost: '1665', freight: '5533', ex_works: String(engine.ex_works), price_ex_gst: String(engine.price_ex_gst), gst: null, price_incl_gst: null,
      warnings: [], rm: lines.map(l => ({ rm_name: l.rm_name, consumption: String(l.consumption), unit: null, rate: String(l.rate), rate_date: '2026-11-01', amount: null, consumption_source: '', source_ref: null, formula: null })),
      pct, intt_pct: '1', va_pct: '0.01' },
      { id: '2', it_code: 'IT002', erp_item: 'NO BOM ITEM', qty: '2', unit: 'KM', bom_id: null, bom_match_note: 'no BOM', rm_cost: null, drum_cost: null, freight: null, ex_works: null,
        price_ex_gst: null, gst: null, price_incl_gst: null, warnings: [], rm: [], pct: null, intt_pct: null, va_pct: null }],
  };
  const { ws, warnings } = costingSheet(run);
  assert.deepEqual(warnings, []);
  assert.deepEqual([ws.C4.v, ws.D4.v, ws.O2.v, ws.P2.v, ws.O3.v, ws.Q2.v], ['FA0200009', '3 CORE X 2.5 SQ. MM. CU/ARD - WIRE (PVC)', 'Copper Rod', 'STEEL WIRE 1.40 MM', 1379, 'DRUM COST PER KM']);
  assert.equal(ws.R4.f, 'SUMPRODUCT($O$3:$P$3,O4:P4)+Q4');
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.01, `${a} vs ${b}`);
  near(evaluate(ws, 'E4'), engine.ex_works);
  near(evaluate(ws, 'G4'), engine.price_ex_gst);
  near(evaluate(ws, 'J4'), engine.price_incl_gst);
  near(ws.E4.v as number, engine.ex_works);                 // cached value = formula value
  near(evaluate(ws, 'M4'), evaluate(ws, 'J4') * 140.5);
  assert.equal(evaluate(ws, 'E5'), 0);                      // item without a BOM: row kept, zero

  // written to a file and read back: formulas and number formats survive
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'COSTING');
  const back = XLSX.read(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }), { cellFormula: true, cellNF: true }).Sheets.COSTING;
  assert.deepEqual([back.R4.f, back.E4.f, back.H4.z, back.E4.z], [ws.R4.f, ws.E4.f, '0.00%', '#,##0.00']);
  near(evaluate(back, 'J4'), engine.price_incl_gst);

  // an RM without a rate: row marked INCOMPLETE and listed, row 3 left blank for the rate
  run.items[0].rm[1].rate = null;
  const short = costingSheet(run);
  assert.match(String(short.ws.D4.v), /^INCOMPLETE/);
  assert.match(short.warnings.join(), /IT001: INCOMPLETE - no rate for STEEL WIRE 1.40 MM/);
  assert.equal(short.ws.P3, undefined);
});
