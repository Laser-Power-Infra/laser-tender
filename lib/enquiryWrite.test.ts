import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import picklists from '../seed/picklists.json';
import { Db, loadColumns } from '../sync/lib.ts';
import { schemaSql } from '../sync/env.ts';
import { seed } from '../sync/seed.ts';
import { REPORTS, reportRows } from './reports.ts';
import { DEFAULT_RULES, alPriceOn, approveDraft, bomAluminium, itemMix, priceListAluminium, rejectDraft, runPriceMove, type Mail } from './priceMove.ts';
const AUTO = { ...DEFAULT_RULES, autoSend: true };
import { addItem,createEnquiry, formFields, getForEdit, listItems, picklistOptions, updateEnquiry, updateItem } from './enquiryWrite.ts';

// One PGlite for the whole file, schema reset per test (see sync/sync.test.ts).
let pglite: PGlite | undefined;
async function freshDb() {
  pglite ??= new PGlite();
  await pglite.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;' + schemaSql());
  return pglite as unknown as Db;
}
const ME = 'user@example.com';
const audits = async (db: Db) => (await db.query('SELECT actor, action, table_name, pk, changes FROM audit_log ORDER BY id')).rows;

test('formFields: no system columns, no docket number, every picklist key has a source', () => {
  const small = (picklists as any).small_picklists;
  for (const kind of ['sales_enquiry', 'item_list'] as const) {
    const names = new Set(formFields(kind).map(f => f.name));
    for (const c of loadColumns()[kind]) if (c.system_column || c.formula || c.db_column === 'docket_no') assert.ok(!names.has(c.db_column), c.db_column);
    for (const f of formFields(kind)) if (f.picklist && !['parties', 'utilities', 'erp_items', 'countries'].includes(f.picklist)) assert.ok(small[f.picklist], f.picklist);
  }
  const f = Object.fromEntries(formFields('sales_enquiry').map(x => [x.name, x]));
  assert.deepEqual([f.party_name.picklist, f.enquiry_date.type, f.interest_pct.type, f.forwarded_to_uic.type, f.reference_no.type], ['parties', 'date', 'number', 'checkbox', 'text']);
  assert.equal(f.due_date.group, 'Marketing team');
});

test('createEnquiry: PENDING docket, dashboard-owned, audit row', async () => {
  const db = await freshDb();
  const { docketNo } = await createEnquiry(db, { party_name: 'ACME LTD', enquiry_date: '2026-11-24', interest_pct: '1.5', email_subject: '' }, ME);
  assert.equal(docketNo, 'PENDING-1');
  const row = (await db.query('SELECT master, updated_by, created_by, entry_datetime, reference_no, interest_pct, row_version FROM enquiry WHERE docket_no = $1', [docketNo])).rows[0];
  assert.deepEqual([row.master, row.updated_by, row.created_by, row.reference_no, Number(row.interest_pct), row.row_version], ['dashboard', ME, ME, null, 1.5, 1]);
  assert.ok(row.entry_datetime);
  assert.deepEqual(await audits(db), [{ actor: ME, action: 'INSERT', table_name: 'enquiry', pk: 'PENDING-1',
    changes: { party_name: { old: null, new: 'ACME LTD' }, enquiry_date: { old: null, new: '2026-11-24' }, interest_pct: { old: null, new: 1.5 } } }]);
  assert.equal((await createEnquiry(db, { party_name: 'B' }, ME)).docketNo, 'PENDING-2');
  await assert.rejects(createEnquiry(db, { party_name: ' ' }, ME), /Nothing to save/);
});

test('updateEnquiry: audit holds only changed columns, row_version bumps, no-op writes nothing', async () => {
  const db = await freshDb();
  const { docketNo } = await createEnquiry(db, { party_name: 'ACME LTD', enquiry_date: '2026-11-24', interest_pct: '1.5' }, ME);
  const r = await updateEnquiry(db, docketNo, { party_name: 'ACME LTD', enquiry_date: '2026-11-24', interest_pct: '1.50', utility: 'WBSEDCL', forwarded_to_uic: true }, 'other@example.com');
  assert.deepEqual(r.changed, ['utility', 'forwarded_to_uic']);
  const row = (await getForEdit(db, 'sales_enquiry', docketNo))!;
  assert.deepEqual([row.row_version, row.utility, row.forwarded_to_uic, row.enquiry_date], ['2', 'WBSEDCL', 'true', '2026-11-24']);
  const a = await audits(db);
  assert.equal(a.length, 2);
  assert.deepEqual(a[1], { actor: 'other@example.com', action: 'UPDATE', table_name: 'enquiry', pk: docketNo,
    changes: { utility: { old: null, new: 'WBSEDCL' }, forwarded_to_uic: { old: false, new: true } } });
  const stamp = (await db.query('SELECT updated_by, modified_by FROM enquiry WHERE docket_no = $1', [docketNo])).rows[0];
  assert.deepEqual([stamp.updated_by, stamp.modified_by], ['other@example.com', 'other@example.com']);
  assert.deepEqual((await updateEnquiry(db, docketNo, { utility: 'WBSEDCL' }, ME)).changed, []);
  assert.equal((await getForEdit(db, 'sales_enquiry', docketNo))!.row_version, '2');
  assert.equal((await audits(db)).length, 2);
  // clearing a value
  assert.deepEqual((await updateEnquiry(db, docketNo, { utility: '' }, ME)).changed, ['utility']);
  assert.equal((await getForEdit(db, 'sales_enquiry', docketNo))!.utility, null);
});

test('Smartsheet-owned rows are read-only', async () => {
  const db = await freshDb();
  await db.query(`INSERT INTO enquiry (docket_no, party_name) VALUES ('ENQ-1-25-26', 'OLD')`);
  await db.query(`INSERT INTO enquiry_item (docket_no, party_item_name) VALUES ('ENQ-1-25-26', 'CABLE')`);
  await assert.rejects(updateEnquiry(db, 'ENQ-1-25-26', { party_name: 'NEW' }, ME), /owned by Smartsheet/);
  await assert.rejects(updateItem(db, 1, { qty: '5' }, ME), /owned by Smartsheet/);
  await assert.rejects(updateEnquiry(db, 'ENQ-404', { party_name: 'NEW' }, ME), /not found/);
  assert.equal((await db.query('SELECT party_name FROM enquiry')).rows[0].party_name, 'OLD');
  assert.equal((await audits(db)).length, 0);
});

test('only editable columns.json columns can be written; bad values are refused', async () => {
  const db = await freshDb();
  const { docketNo } = await createEnquiry(db, { party_name: 'ACME LTD' }, ME);
  for (const bad of ['master', 'allocated_to', 'docket_no', 'created_by', 'modified_at', 'entry_datetime', 'party_name = party_name, master', '__proto__x']) {
    await assert.rejects(updateEnquiry(db, docketNo, { [bad]: 'x' }, ME), /cannot be edited/, bad);
    await assert.rejects(createEnquiry(db, { party_name: 'P', [bad]: 'x' }, ME), /cannot be edited/, bad);
  }
  await assert.rejects(addItem(db, docketNo, { party_item_name: 'X', created_at_src: '2026-01-01' }, ME), /cannot be edited/);
  await assert.rejects(updateEnquiry(db, docketNo, { interest_pct: 'abc' }, ME), /not a valid number/);
  await assert.rejects(updateEnquiry(db, docketNo, { due_date: '24/11/2026' }, ME), /not a valid date/);
  await assert.rejects(updateEnquiry(db, docketNo, [] as any, ME), /Invalid form data/);
  assert.equal((await audits(db)).length, 1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM enquiry')).rows[0].n, 1); // rejected creates left nothing behind
});

test('item lines: dashboard-owned "new" lines, duplicate rule names the existing line', async () => {
  const db = await freshDb();
  const { docketNo } = await createEnquiry(db, { party_name: 'ACME LTD' }, ME);
  const erp = 'AL CONDUCTOR 7/3.15@A123';
  const { id } = await addItem(db, docketNo, { party_item_name: '3.5C x 300 sqmm  XLPE', propose_erp_item: erp, qty: '65.0', unit: 'KMS', gst_pct: '0.18' }, ME);
  const row = (await db.query('SELECT docket_no, master, item_list, updated_by, created_by, qty FROM enquiry_item WHERE id = $1', [id])).rows[0];
  assert.deepEqual([row.docket_no, row.master, row.item_list, row.updated_by, row.created_by, Number(row.qty)], [docketNo, 'dashboard', 'new', ME, ME, 65]);
  assert.deepEqual((await audits(db))[1].changes.qty, { old: null, new: 65 });

  await assert.rejects(addItem(db, docketNo, { party_item_name: ' 3.5c X 300 SQMM xlpe ', propose_erp_item: erp, qty: '10' }, ME), new RegExp(`Duplicate item line: line #${id} `));
  const other = await addItem(db, docketNo, { party_item_name: '3.5C x 300 sqmm XLPE' }, ME);   // same name, no ERP item yet: a different line
  await assert.rejects(updateItem(db, other.id, { propose_erp_item: erp }, ME), new RegExp(`line #${id} `));
  assert.deepEqual((await updateItem(db, other.id, { qty: '10' }, ME)).changed, ['qty']);
  assert.deepEqual((await updateItem(db, id, { qty: '75', party_item_name: '3.5C x 300 sqmm  XLPE' }, ME)).changed, ['qty']);

  // a soft-deleted line does not block; another docket does not block; unknown docket is refused
  await db.query('UPDATE enquiry_item SET deleted_at = now() WHERE id = $1', [id]);
  await addItem(db, docketNo, { party_item_name: '3.5C x 300 sqmm XLPE', propose_erp_item: erp }, ME);
  const d2 = await createEnquiry(db, { party_name: 'B' }, ME);
  await addItem(db, d2.docketNo, { party_item_name: '3.5C x 300 sqmm XLPE', propose_erp_item: erp }, ME);
  await assert.rejects(addItem(db, 'ENQ-404', { party_item_name: 'X' }, ME), /not found/);
  assert.deepEqual((await listItems(db, docketNo)).map(i => i.id), [other.id, '3']);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM v_duplicate_item_candidates')).rows[0].n, 0);
});

// lib/reports.ts is tested here to share the one PGlite instance (a second instance in the same process crashes V8 on this machine).
test('reports: the four queries run, search and paging work, deleted rows are hidden', async () => {
  const db = await freshDb();
  for (const key of Object.keys(REPORTS)) assert.deepEqual(await reportRows(db, key), [], key);
  await db.query(`INSERT INTO enquiry (docket_no, party_name, utility, account_holder, quotation_no, quotation_date) VALUES
    ('ENQ-1-25-26', 'ACME LTD', 'WBSEDCL', 'AKASH', 'LP/Q/1', '2026-11-01'), ('ENQ-2-25-26', 'BETA', 'CESC', 'ANISH', 'LP/Q/2', '2026-11-20'), ('ENQ-3-25-26', 'GAMMA', NULL, NULL, ' ', NULL)`);
  await db.query(`INSERT INTO enquiry_item (docket_no, party_item_name, propose_erp_item, remarks_of_proposer, qty, unit, deleted_at) VALUES
    ('ENQ-1-25-26', 'CABLE A', 'AL CONDUCTOR@A123', NULL, 65, 'KMS', NULL), ('ENQ-1-25-26', 'CABLE B', NULL, 'NO ERP CODE', 2, 'KMS', NULL),
    ('ENQ-2-25-26', 'CABLE C', 'NO ERP CODE', NULL, 1, 'MT', NULL), ('ENQ-2-25-26', 'GONE', NULL, NULL, 1, 'MT', now())`);
  await db.query(`INSERT INTO rm_rate (rate_date, rm_name, rate, rate_unit, source_tab) VALUES
    ('2026-11-23', 'ALUMINIUM', 250, 'kg', 'DAILY RM RATES'), ('2026-11-24', 'ALUMINIUM', 255.5, 'kg', 'DAILY RM RATES'), ('2026-11-24', 'COPPER', 900, 'kg', 'DAILY RM RATES')`);

  const items = { rows: await reportRows(db, 'items') };
  assert.deepEqual(items.rows.map(r => r['Party item name']), ['CABLE C', 'CABLE B', 'CABLE A']);
  assert.deepEqual([items.rows[2].Party, items.rows[2].Utility, items.rows[2]['Quotation no.'], Number(items.rows[2].Qty)], ['ACME LTD', 'WBSEDCL', 'LP/Q/1', 65]);
  assert.deepEqual((await reportRows(db, 'no-erp-code')).map(r => r['Party item name']), ['CABLE C', 'CABLE B']);
  assert.deepEqual((await reportRows(db, 'quotations')).map(r => [r['Quotation no.'], r['Quotation date']]), [['LP/Q/2', '20-Nov-2026'], ['LP/Q/1', '01-Nov-2026']]);
  assert.deepEqual((await reportRows(db, 'rates')).map(r => [r['Raw material'], Number(r.Rate), r['Rate date']]), [['ALUMINIUM', 255.5, '24-Nov-2026'], ['COPPER', 900, '24-Nov-2026']]);

  // ERP dump tabs: newest first, a date that is not DD-mon-YYYY sorts last instead of failing
  await db.query(`INSERT INTO sheet_snapshot (sheet_key, tab_name, row_no, data) VALUES
    ('TENDER_DUMP', 'CONT DUMP', 2, '{"CONTRACT_NO":"OLD","CONTRACT_DATE":"24-may-2018"}'), ('TENDER_DUMP', 'CONT DUMP', 3, '{"CONTRACT_NO":"BAD","CONTRACT_DATE":"n/a"}'),
    ('TENDER_DUMP', 'CONT DUMP', 4, '{"CONTRACT_NO":"NEW","CONTRACT_DATE":"02-May-2025"}'), ('OTHER', 'CONT DUMP', 2, '{"CONTRACT_NO":"X"}')`);
  assert.deepEqual((await reportRows(db, 'erp-contracts')).map(r => r.CONTRACT_NO), ['NEW', 'OLD', 'BAD']);

  await db.query('DROP TABLE rm_rate');
  await assert.rejects(reportRows(db, 'rates'), (e: any) => e.code === '42P01');
});

test('picklistOptions: big lists, countries and small lists by key', async () => {
  const db = await freshDb();
  await seed(db);
  const key = 'item_list.Unit';
  const o = await picklistOptions(db, ['parties', 'erp_items', 'countries', key, 'no.such list']);
  assert.equal(o.parties.length, 2512);
  assert.ok(o.erp_items[0].includes('@'));
  assert.ok(o.countries.includes('India'));
  assert.deepEqual(o[key], ['KMS', 'MT']);
  assert.equal(o.utilities, undefined);
  assert.equal(o['no.such list'], undefined);
});

// lib/priceMove.ts runPriceMove, here for the shared PGlite (see above). Checks the price_quote migration too.
test('price-move run: mails then re-bases once; failed first mail changes nothing; half-sent rise is recorded', async () => {
  const db = await freshDb();
  const add = (basis = 'FIRM') => db.query(`INSERT INTO price_quote (party_name, party_email, item, quantity, al_qty_per_unit, price_basis, account_name, account_email,
    first_quote_date, quote_date, validity_date, quoted_rate, quote_al, base_al) VALUES ('P', 'p@example.com', 'AB cable', 10, 1, $1, 'S', 's@example.com',
    '2026-12-01', '2026-12-01', '2026-12-16', 1000, 250, 250) RETURNING id`, [basis]).then(r => r.rows[0].id as number);
  const id = await add(); await add('VARIABLE');
  const sent: Mail[] = [];
  const ok = async (m: Mail) => { sent.push(m); return `msg${sent.length}`; };

  // first mail fails: nothing moves, retried next run
  const r0 = await runPriceMove(db, '2026-12-05', { price: 260, date: '2026-12-05' }, async () => { throw new Error('n8n down'); }, AUTO);
  assert.deepEqual([r0.checked, r0.rises, r0.errors.length], [1, 0, 1]);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM price_quote_event')).rows[0].n, 0);

  const r1 = await runPriceMove(db, '2026-12-05', { price: 260, date: '2026-12-05' }, ok, AUTO);
  assert.deepEqual([r1.rises, r1.errors], [1, []]);
  assert.deepEqual(sent.map(m => m.to), ['p@example.com', 'p@example.com']);
  const row = (await db.query('SELECT rev, quoted_rate::float8 AS r, base_al::float8 AS b, quote_date::text AS d, validity_date::text AS v, first_quote_date::text AS f FROM price_quote WHERE id = $1', [id])).rows[0];
  assert.deepEqual(row, { rev: 2, r: 1010, b: 260, d: '2026-12-05', v: '2026-12-20', f: '2026-12-01' });

  // same price again: nothing sent
  await runPriceMove(db, '2026-12-06', { price: 260, date: '2026-12-06' }, ok, AUTO);
  assert.equal(sent.length, 2);

  // fall, then a rise whose second mail fails: state moves, mail_error kept
  const r2 = await runPriceMove(db, '2026-12-07', { price: 250, date: '2026-12-07' }, ok, AUTO);
  assert.equal(r2.falls, 1);
  let calls = 0;
  const r3 = await runPriceMove(db, '2026-12-08', { price: 260, date: '2026-12-08' }, async (m) => { if (++calls === 2) throw new Error('quota'); return ok(m); }, AUTO);
  assert.deepEqual([r3.rises, r3.errors.length], [1, 1]);
  const ev = (await db.query('SELECT kind, discount_total::float8 AS t, mail_error FROM price_quote_event ORDER BY id')).rows;
  assert.deepEqual(ev.map(e => [e.kind, e.t, !!e.mail_error]), [['RISE', 0, false], ['FALL', 2, false], ['RISE', 2, true]]);
  // re-quoted from the net offer 1,008 (1,010 less 2) plus the rise of 10
  assert.deepEqual((await db.query('SELECT rev, quoted_rate::float8 AS r, discount_offered::float8 AS o FROM price_quote WHERE id = $1', [id])).rows[0], { rev: 3, r: 1018, o: 0 });
});

test('price-move: ERP contract closes the quotation; BOM aluminium and base price lookups', async () => {
  const db = await freshDb();
  await db.query(`INSERT INTO price_quote (quotation_no, bom_id, party_name, party_email, item, quantity, al_qty_per_unit, price_basis, account_name, account_email,
    first_quote_date, quote_date, validity_date, quoted_rate, quote_al, base_al) VALUES ('LQ26Y-00007', 'B1', 'P', 'p@example.com', 'AB cable', 10, 1, 'FIRM', 'S', 's@example.com',
    '2026-12-01', '2026-12-01', '2026-12-16', 1000, 250, 250)`);
  await db.query(`INSERT INTO sheet_snapshot (sheet_key, tab_name, row_no, data) VALUES ('TENDER_DUMP', 'CONT DUMP', 1, '{"CONTRACT_NO":"S126Y-9","QUOTATION_NO":" lq26y-00007 "}')`);
  let mails = 0;
  const r = await runPriceMove(db, '2026-12-05', { price: 300, date: '2026-12-05' }, async () => `m${++mails}`, AUTO);
  assert.deepEqual([r.closed, r.checked, mails], [1, 0, 0]);
  assert.equal((await db.query('SELECT closed_reason FROM price_quote')).rows[0].closed_reason, 'ERP contract S126Y-9');

  await db.query(`INSERT INTO non_chain_bom (bom_id, erp_code, rm_name, consumption) VALUES ('B1', 'FA1', 'Aluminium Wire Rod', 1027.14), ('B1', 'FA1', 'LT XLPE', 187.18), ('B2', 'FA2', 'LT XLPE', 5)`);
  assert.deepEqual(await bomAluminium(db, ' B1 '), { kg: 1027.14, erpCode: 'FA1' });
  assert.equal(await bomAluminium(db, 'B2'), null);   // no aluminium line: refused at entry
  await db.query(`INSERT INTO rm_rate (rate_date, rm_name, rate, source_tab) VALUES ('2026-12-07', 'Alumimium', 321, 'DAILY RM RATES'), ('2026-12-09', 'Alumimium', 315, 'DAILY RM RATES')`);
  assert.deepEqual(await alPriceOn(db, '2026-12-08'), { price: 321, date: '2026-12-07' });
  assert.equal(await alPriceOn(db, '2026-12-01'), null);

  // price list: aluminium kg/km from its aluminium columns (conductor + Al armour), RM mix at DAILY RM RATES
  await db.query(`INSERT INTO sheet_snapshot (sheet_key, tab_name, row_no, data) VALUES ('CIRCULARS', 'price list', 9,
    '{"Item Code":"FA0100001","Alumimium":"1015.00","Alumimium Alloy":"256.00","LT-XLPE":"279.00","PRICE LIST FOR TODAY":"5,639.17"}')`);
  assert.deepEqual(await priceListAluminium(db, 'fa0100001'), { kg: 1271, erpCode: 'FA0100001', columns: ['Alumimium', 'Alumimium Alloy'] });
  assert.equal(await priceListAluminium(db, 'FA9999999'), null);
  await db.query(`INSERT INTO rm_rate (rate_date, rm_name, rate, source_tab) VALUES ('2026-12-07', 'LT-XLPE', 150, 'DAILY RM RATES'), ('2026-12-09', 'LT-XLPE', 160, 'DAILY RM RATES')`);
  const mix = await itemMix(db, 'FA0100001', '', '2026-12-08', '2026-12-09');
  assert.deepEqual(mix.find(m => m.rm_name === 'LT-XLPE'), { rm_name: 'LT-XLPE', kg: 279, then: 150, now: 160, now_date: '2026-12-09' });
  assert.deepEqual(await itemMix(db, 'FA9999999', '', '2026-12-08', '2026-12-09'), []);   // no price list, no BOM
});

test('price-move drafts: nothing sent or re-based until approved; pending draft skipped; rejected move not re-drafted', async () => {
  const db = await freshDb();
  const id = (await db.query(`INSERT INTO price_quote (party_name, party_email, item, quantity, al_qty_per_unit, price_basis, account_name, account_email,
    first_quote_date, quote_date, validity_date, quoted_rate, quote_al, base_al) VALUES ('P', 'p@example.com', 'AB cable', 10, 1, 'FIRM', 'S', 's@example.com',
    '2026-12-01', '2026-12-01', '2026-12-16', 1000, 250, 250) RETURNING id`)).rows[0].id as number;
  const sent: Mail[] = [];
  const ok = async (m: Mail) => { sent.push(m); return `msg${sent.length}`; };
  const quote = async () => (await db.query('SELECT rev, quoted_rate::float8 AS r, base_al::float8 AS b FROM price_quote WHERE id = $1', [id])).rows[0];
  const draftId = async () => (await db.query("SELECT id FROM price_quote_event WHERE status = 'DRAFT'")).rows[0]?.id as number | undefined;

  // default rules (from app_setting, none set): draft only
  const r1 = await runPriceMove(db, '2026-12-05', { price: 260, date: '2026-12-05' }, ok);
  assert.deepEqual([r1.drafts, r1.rises, sent.length], [1, 0, 0]);
  assert.deepEqual(await quote(), { rev: 1, r: 1000, b: 250 });
  // pending draft: skipped, not drafted twice
  const r2 = await runPriceMove(db, '2026-12-06', { price: 270, date: '2026-12-06' }, ok);
  assert.deepEqual([r2.checked, r2.drafts], [0, 0]);

  // reject: no mail; same price next day is not re-drafted; a further trigger move is
  await rejectDraft(db, (await draftId())!, 'puja@example.com');
  await assert.rejects(rejectDraft(db, 999, 'x'));
  assert.equal((await runPriceMove(db, '2026-12-06', { price: 262, date: '2026-12-06' }, ok)).drafts, 0);
  assert.equal((await runPriceMove(db, '2026-12-07', { price: 266, date: '2026-12-07' }, ok)).drafts, 1);

  // approve: sends the drafted mails as they are, then re-bases; approver logged
  assert.equal(await approveDraft(db, (await draftId())!, 'puja@example.com', '2026-12-08', ok), null);
  assert.deepEqual([sent.length, sent[0].to], [2, 'p@example.com']);
  assert.deepEqual(await quote(), { rev: 2, r: 1016, b: 266 });
  const ev = (await db.query("SELECT status, approved_by, message_ids FROM price_quote_event ORDER BY id")).rows;
  assert.deepEqual(ev, [{ status: 'REJECTED', approved_by: 'puja@example.com', message_ids: '' }, { status: 'SENT', approved_by: 'puja@example.com', message_ids: 'msg1,msg2' }]);
  await assert.rejects(approveDraft(db, 2, 'puja@example.com', '2026-12-08', ok), /no longer waiting/);

  // failed first mail on approval: stays a draft, nothing re-based
  await runPriceMove(db, '2026-12-08', { price: 280, date: '2026-12-08' }, ok);
  await assert.rejects(approveDraft(db, (await draftId())!, 'puja@example.com', '2026-12-08', async () => { throw new Error('n8n down'); }));
  // past validity: refused, nothing sent
  await assert.rejects(approveDraft(db, (await draftId())!, 'puja@example.com', '2027-01-30', ok), /past its validity/);
  assert.equal(sent.length, 2);
  assert.ok(await draftId());
  assert.equal((await quote()).rev, 2);
});
