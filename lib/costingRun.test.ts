import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import type { Db } from '../sync/lib.ts';
import { schemaSql } from '../sync/env.ts';
import { draftCosting, readCostingRuns, recostUnsent, saveTypedInputs, NO_CONSUMPTION } from './costingRun.ts';

// One PGlite for the whole file, schema reset per test (several instances crash V8 here).
let pglite: PGlite | undefined;
async function freshDb() {
  pglite ??= new PGlite();
  await pglite.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;' + schemaSql());
  const db = pglite as unknown as Db;
  await db.query(`INSERT INTO enquiry (docket_no, quotation_no) VALUES ('ENQ-1', NULL)`);
  // Percent columns are fractions. Item 1 has a BOM and an unapproved special VA; item 2 has no BOM id; item 3 is deleted.
  await db.query(`INSERT INTO enquiry_item (docket_no, propose_erp_item, qty, unit, freight, gst_pct, mfg_pct, prof_pct, intt_pct, insp_pct,
                    special_value_addition_pct, special_rate_approval_dvg, actual_non_chain_bom_id, base_date, deleted_at) VALUES
    ('ENQ-1', 'CABLE A@FA1300213', 10, 'KMS', 25000, 0.18, 0.05, 0.10, 0.01, 0, 0.02, 'NO', ' U1-C0003-2922 ', '2026-10-01', NULL),
    ('ENQ-1', 'CABLE B@FA0000001', 5, 'KMS', NULL, 0.18, 0.05, 0.10, NULL, NULL, NULL, NULL, NULL, NULL, NULL),
    ('ENQ-1', 'GONE@X', 1, 'KMS', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'U1-C0003-2922', NULL, now())`);
  // BOM RM names as in NON CHAIN BOM; rate names as in DAILY MKT CP (note the double space); no rate for XLPE CCV-TR.
  await db.query(`INSERT INTO non_chain_bom (bom_id, erp_code, rm_name, consumption) VALUES
    ('U1-C0003-2922', 'FA1300213', 'Aluminium Wire Rod', 2616), ('U1-C0003-2922', 'FA1300213', 'PP FILLER - 18 MM', 10),
    ('U1-C0003-2922', 'FA1300213', 'XLPE CCV-TR', 717)`);
  await db.query(`INSERT INTO rm_rate (rate_date, rm_name, rate, rate_unit, source_tab) VALUES
    ('2026-11-23', 'Aluminium Wire Rod', 340, 'KG', 'DAILY MKT CP'), ('2026-11-24', 'Aluminium Wire Rod', 341, 'KG', 'DAILY MKT CP'),
    ('2026-11-25', 'Aluminium Wire Rod', 999, 'KG', 'DAILY MKT CP'), ('2026-11-24', 'PP FILLER  - 18 MM', 132, NULL, 'DAILY MKT CP'),
    ('2026-11-24', 'Aluminium Wire Rod', 1, 'KG', 'DAILY RM RATES')`);
  return db;
}
const itemsSnapshot = async (db: Db) => JSON.stringify((await db.query('SELECT * FROM enquiry_item ORDER BY id')).rows);

test('draft run: BOM item gets rm_detail with source + formula, item without BOM is flagged with no numbers', async () => {
  const db = await freshDb();
  const before = await itemsSnapshot(db);
  const res = await draftCosting(db, 'ENQ-1', 'puja@example.com', '2026-11-24');
  assert.equal(res.revision, 1);

  const [run] = await readCostingRuns(db, 'docket_no', 'ENQ-1');
  assert.deepEqual([run.status, run.rm_rate_policy, run.created_by, run.items.length], ['DRAFT', 'FIRM', 'puja@example.com', 2]);

  const [a, b] = run.items;
  assert.equal(a.it_code, 'IT001');
  assert.deepEqual(a.rm.map(r => [r.rm_name, Number(r.consumption), r.rate == null ? null : Number(r.rate), r.rate_date, r.amount == null ? null : Number(r.amount)]), [
    ['Aluminium Wire Rod', 2616, 341, '2026-11-24', 892056],       // today's rate, not the later one, not the other tab
    ['PP FILLER - 18 MM', 10, 132, '2026-11-24', 1320],            // matched despite the double space in the rate sheet
    ['XLPE CCV-TR', 717, null, null, null],
  ]);
  for (const r of a.rm) {
    assert.equal(r.consumption_source, 'NON_CHAIN_BOM');
    assert.match(r.source_ref!, /NON CHAIN BOM, BOM Code U1-C0003-2922/);
    assert.match(r.formula!, /consumption = NON CHAIN BOM U1-C0003-2922, column ".+" \| amount = consumption x rate/);
  }
  // XLPE CCV-TR has no rate: the RM detail is kept but no (understated) totals are stored
  assert.deepEqual([a.rm_cost, a.ex_works, a.price_ex_gst, a.price_incl_gst], [null, null, null, null]);
  const w = a.warnings.join('\n');
  for (const re of [/XLPE CCV-TR: no rate/, /RM cost incomplete/, /Special VA % 0.02 NOT applied: no DVG approval/, /markup chain as the costing template/, /FLAG: blank % taken as 0: ttr, extra - enter them under Costing inputs/, /Q10.*freight 25000 NOT applied/, /drum cost per unit = 0: item FA1300213 not in STD DRUM MAP/, /delivery location not recorded: freight not costed - hold the offer/])
    assert.match(w, re);

  assert.deepEqual([b.it_code, b.bom_match_note, b.rm.length], ['IT002', 'no weights in the price list, no ACTUAL NON CHAIN BOM ID and no layer weights under Costing inputs', 0]);
  assert.deepEqual([b.rm_cost, b.ex_works, b.price_ex_gst, b.price_incl_gst], [null, null, null, null]);
  assert.deepEqual(b.warnings, [NO_CONSUMPTION]);
  assert.ok(res.warnings.includes(`IT002: ${NO_CONSUMPTION}`));

  const stored = (await db.query('SELECT inputs, breakdown FROM item_costing ORDER BY id LIMIT 1')).rows[0];
  assert.equal(stored.inputs.rmLines.length, 3);
  assert.equal(stored.breakdown.markup_order, 'TOUHID_SHEETS_PARTIAL');

  assert.equal(await itemsSnapshot(db), before);                                   // nothing on enquiry_item changes
  assert.equal((await db.query(`SELECT quotation_no FROM enquiry`)).rows[0].quotation_no, null);
});

test('second call makes revision 2; PV uses the item base date; approved special VA is applied', async () => {
  const db = await freshDb();
  await draftCosting(db, 'ENQ-1', 'a@x', '2026-11-24');
  await db.query(`UPDATE enquiry SET price_basis = 'PRICE VARIATION' WHERE docket_no = 'ENQ-1'`);
  await db.query(`UPDATE enquiry_item SET special_rate_approval_dvg = 'YES', base_date = '2026-11-23' WHERE actual_non_chain_bom_id IS NOT NULL`);
  await db.query(`INSERT INTO rm_rate (rate_date, rm_name, rate, source_tab) VALUES ('2026-11-23', 'PP FILLER - 18 MM', 132, 'DAILY MKT CP'), ('2026-11-23', 'XLPE CCV-TR', 100, 'DAILY MKT CP')`);
  await db.query(`INSERT INTO sheet_snapshot (sheet_key, tab_name, row_no, data) VALUES
    ('CIRCULARS', 'STD DRUM MAP', 2, '{"ITEM CODE":"FA1300213","DRUM CODE":"MD0100066","STD LENGTH (M)":"500"}'),
    ('CIRCULARS', 'STD DRUM COST', 2, '{"DRUM CODE":"MD0100066","DRUM COST PER DRUM (Rs)":"2724","COST SOURCE":"DRUM MASTER - old costing rate"}')`);
  const res = await draftCosting(db, 'ENQ-1', 'a@x', '2026-11-24');
  assert.equal(res.revision, 2);

  const runs = await readCostingRuns(db, 'docket_no', 'ENQ-1');
  assert.deepEqual(runs.map(r => [r.revision, r.rm_rate_policy, r.rm_base_date]), [[2, 'PV', '2026-11-23'], [1, 'FIRM', null]]);
  const a = runs[0].items[0];
  assert.deepEqual([Number(a.rm[0].rate), a.rm[0].rate_date], [340, '2026-11-23']);
  // every RM rated: 2616 x 340 + 10 x 132 + 717 x 100 = 962460; drum 2724 x 1000 / 500 = 5448 per km (as in Touhid's old costings)
  // cost 967908 x (1 + 0.05 mfg + 0.10 profit + 0.02 approved VA) = 1132452.36; x (1 + 0.01 interest) = 1143776.88, rounded to Rs 10
  assert.equal(Number(a.rm_cost), 962460);
  assert.deepEqual([Number(a.drum_cost), Number(a.freight)], [5448, 0]);
  assert.equal(Number(a.ex_works), 1143780);
  assert.match(a.warnings.join('\n'), /drum cost\/km 5448 = drum MD0100066 Rs 2724 x 1000 \/ std length 500 m/);
  assert.deepEqual((await readCostingRuns(db, 'id', runs[1].id)).map(r => r.revision), [1]);
  await assert.rejects(draftCosting(db, 'ENQ-404', 'a@x', '2026-11-24'), /No live items/);
});

test("typed layer weights + % reproduce Touhid's Costing_22401 (EXW 159,720 / incl GST 188,469.60)", async () => {
  const db = await freshDb();
  await db.query(`INSERT INTO enquiry (docket_no) VALUES ('ENQ-22401-25-26')`);
  const id = (await db.query(`INSERT INTO enquiry_item (docket_no, propose_erp_item, qty, unit, gst_pct, mfg_pct, base_date, destination_pin_code)
    VALUES ('ENQ-22401-25-26', 'COVERED CONDUCTOR - 1 CORE x 100 SQ. MM. (AAAC) - 11KV@FA2900004', 50, 'KMS', 0.18, 0.15, '2026-12-09', NULL) RETURNING id::text`)).rows[0].id;
  // DAILY RM RATES on 9 Dec 2026 as stored in Circulars (AL-59 shows as 320 but is 320.28)
  await db.query(`INSERT INTO rm_rate (rate_date, rm_name, rate, source_tab) VALUES
    ('2026-12-09', 'AL-59', 320.28, 'DAILY RM RATES'), ('2026-12-09', 'Extruded Semiconductive', 235, 'DAILY RM RATES'), ('2026-12-09', 'HT-XLPE', 171, 'DAILY RM RATES'),
    ('2026-12-09', 'UV & Track Resistant XLPE', 270, 'DAILY RM RATES'), ('2026-12-09', 'Water Tight Compound', 190, 'DAILY RM RATES'),
    ('2026-12-10', 'AL-59', 999, 'DAILY RM RATES')`);
  await saveTypedInputs(db, id, {
    layers: [{ rm_name: 'AL-59', kg: 273 }, { rm_name: 'Extruded Semiconductive', kg: 46 }, { rm_name: 'HT-XLPE', kg: 58 }, { rm_name: 'UV & Track Resistant XLPE', kg: 74 }, { rm_name: 'Water Tight Compound', kg: 16 }],
    pct: { intt: 0.02, insp: 0.005, prof: 0, ttr: 0, extra: 0 }, drum_per_km: '4313' }, 'admin@x');
  await assert.rejects(saveTypedInputs(db, id, { layers: [{ rm_name: 'AL-59', kg: -1 }], pct: {}, drum_per_km: null }, 'a'), /above 0/);
  await assert.rejects(saveTypedInputs(db, id, { layers: [], pct: { mfg: 15 }, drum_per_km: null }, 'a'), /between 0 and 100/);

  await draftCosting(db, 'ENQ-22401-25-26', 'a@x', '2026-12-09');
  const [it] = (await readCostingRuns(db, 'docket_no', 'ENQ-22401-25-26'))[0].items;
  assert.deepEqual([Number(it.rm_cost), Number(it.drum_cost), Number(it.ex_works), Number(it.price_incl_gst)], [131184.44, 4313, 159720, 188469.6]);
  assert.equal(it.bom_id, null);
  assert.equal(it.rm[0].consumption_source, 'TYPED_LAYERS');
  const w = it.warnings.join('\n');
  for (const re of [/rates from DAILY RM RATES/, /layer weights \(kg\/km\) from Costing inputs \(typed by admin@x\)/, /drum cost\/km 4313 typed/, /override the item list\): .*intt/])
    assert.match(w, re);
  assert.doesNotMatch(w, /FLAG: blank/);
});

test("no typed weights: layers come from the Circulars price list (duplicate columns summed); typed weights override it", async () => {
  const db = await freshDb();
  await db.query(`INSERT INTO enquiry (docket_no) VALUES ('ENQ-9')`);
  const id = (await db.query(`INSERT INTO enquiry_item (docket_no, propose_erp_item, qty, unit, gst_pct, mfg_pct, intt_pct, insp_pct, prof_pct, ttr_charges_pct, firm_pct)
    VALUES ('ENQ-9', 'COVERED CONDUCTOR@FA2900035', 10, 'KMS', 0.18, 0.15, 0, 0, 0, 0, 0) RETURNING id::text`)).rows[0].id;
  // row 7 is a drum-only repeat of the item (no weights); row 6 has them, "PVC Type ST-2" appears twice
  await db.query(`INSERT INTO sheet_snapshot (sheet_key, tab_name, row_no, data) VALUES
    ('CIRCULARS', 'price list', 6, '{"Item Code":"FA2900035","Item Name":"COVERED CONDUCTOR 148","Alumimium Alloy":"407.00","LT-XLPE":"72.00","PVC Type ST-2":"10","PVC Type ST-2_2":"5","FILLER":"0.00","MOQ (KM)":"5","PRICE LIST FOR TODAY":"1,234.00","STD LENGTH (M)":"1,000"}'),
    ('CIRCULARS', 'price list', 7, '{"Item Code":"FA2900035","STD LENGTH (M)":"1,000","DRUM COST PER DRUM (Rs)":"2,513"}')`);
  await db.query(`INSERT INTO rm_rate (rate_date, rm_name, rate, source_tab) VALUES ('2026-12-09', 'Alumimium Alloy', 300, 'DAILY RM RATES'), ('2026-12-09', 'LT-XLPE', 150, 'DAILY RM RATES'), ('2026-12-09', 'PVC Type ST-2', 90, 'DAILY RM RATES')`);

  await draftCosting(db, 'ENQ-9', 'a@x', '2026-12-09');
  let [it] = (await readCostingRuns(db, 'docket_no', 'ENQ-9'))[0].items;
  assert.deepEqual(it.rm.map(r => [r.rm_name, Number(r.consumption), r.consumption_source]).sort(),
    [['Alumimium Alloy', 407, 'PRICE_LIST'], ['LT-XLPE', 72, 'PRICE_LIST'], ['PVC Type ST-2', 15, 'PRICE_LIST']]);
  assert.equal(Number(it.rm_cost), 407 * 300 + 72 * 150 + 15 * 90);
  assert.match(it.warnings.join('\n'), /layer weights \(kg\/km\) from Circulars "price list", item FA2900035, priced at DAILY RM RATES/);

  await saveTypedInputs(db, id, { layers: [{ rm_name: 'Alumimium Alloy', kg: 400 }], pct: {}, drum_per_km: null }, 'admin@x');
  await draftCosting(db, 'ENQ-9', 'a@x', '2026-12-09');
  [it] = (await readCostingRuns(db, 'docket_no', 'ENQ-9'))[0].items;
  assert.deepEqual(it.rm.map(r => [r.rm_name, Number(r.consumption), r.consumption_source]), [['Alumimium Alloy', 400, 'TYPED_LAYERS']]);
});

test('daily recost: unsent FIRM offers get a new revision only when a price moved; sent and PV offers are left alone', async () => {
  const db = await freshDb();
  await db.query(`INSERT INTO enquiry (docket_no, quotation_no) VALUES ('ENQ-S', 'LQ26Y-1'), ('ENQ-P', NULL)`);
  await db.query(`INSERT INTO enquiry_item (docket_no, propose_erp_item, qty, unit, gst_pct, mfg_pct, prof_pct, intt_pct, insp_pct, ttr_charges_pct, firm_pct) VALUES
    ('ENQ-S', 'X@FA2900035', 1, 'KMS', 0.18, 0.1, 0, 0, 0, 0, 0)`);
  await db.query(`INSERT INTO sheet_snapshot (sheet_key, tab_name, row_no, data) VALUES ('CIRCULARS', 'price list', 2, '{"Item Code":"FA2900035","LT-XLPE":"100"}')`);
  await db.query(`INSERT INTO rm_rate (rate_date, rm_name, rate, source_tab) VALUES ('2026-12-01', 'LT-XLPE', 100, 'DAILY RM RATES')`);
  await draftCosting(db, 'ENQ-1', 'a@x', '2026-12-01');                       // unsent (quotation_no NULL), FIRM
  await draftCosting(db, 'ENQ-S', 'a@x', '2026-12-01');                       // sent
  await db.query(`INSERT INTO costing_run (docket_no, revision, status, rm_rate_policy) VALUES ('ENQ-P', 1, 'DRAFT', 'PV')`);   // PV
  const runs = async () => (await db.query(`SELECT docket_no, max(revision)::int AS rev FROM costing_run GROUP BY 1 ORDER BY 1`)).rows;

  let r = await recostUnsent(db, '2026-12-01');                               // same day, same rates: nothing new kept
  assert.deepEqual([r.checked, r.revised, r.unchanged, r.failed], [1, [], 1, []]);
  assert.deepEqual(await runs(), [{ docket_no: 'ENQ-1', rev: 1 }, { docket_no: 'ENQ-P', rev: 1 }, { docket_no: 'ENQ-S', rev: 1 }]);

  await db.query(`INSERT INTO rm_rate (rate_date, rm_name, rate, rate_unit, source_tab) VALUES ('2026-12-05', 'Aluminium Wire Rod', 400, 'KG', 'DAILY MKT CP'), ('2026-12-05', 'XLPE CCV-TR', 150, NULL, 'DAILY MKT CP')`);
  r = await recostUnsent(db, '2026-12-05');                                   // ENQ-1's rates moved: rev 2, by the recost
  assert.deepEqual(r.revised, ['ENQ-1 rev 2']);
  assert.deepEqual(await runs(), [{ docket_no: 'ENQ-1', rev: 2 }, { docket_no: 'ENQ-P', rev: 1 }, { docket_no: 'ENQ-S', rev: 1 }]);
  assert.equal((await db.query(`SELECT created_by FROM costing_run WHERE docket_no = 'ENQ-1' AND revision = 2`)).rows[0].created_by, 'Claude (draft) - daily recost');
});
