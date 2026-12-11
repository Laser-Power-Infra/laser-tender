import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RULES, calculation, decide, lifeCycleEnd, latestPrice, mailsFor, markupFactor, mixMove, sheetId, type Quote } from './priceMove.ts';

const q = (over: Partial<Quote> = {}): Quote => ({
  id: 7, quotation_no: 'LQ26Y-00123', docket_no: 'ENQ-22360', erp_code: 'FA1100094', bom_id: 'U1-C0003-3626', party_name: 'WBSEDCL', party_email: 'buyer@example.com', item: 'AB cable 3x95', quantity: 10, unit: 'km',
  al_qty_per_unit: 1, markup_factor: 1, margin: 8, closed_reason: null, price_basis: 'FIRM', account_name: 'Sales One', account_email: 'sales1@example.com',
  first_quote_date: '2026-12-01', rev: 1, quote_date: '2026-12-01', validity_date: '2026-12-16',
  quoted_rate: 1000, quote_al: 250, base_al: 250, discount_offered: 0, fall_total: 0, ...over,
});

test('month end and sheet link', () => {
  assert.equal(lifeCycleEnd({ first_quote_date: '2026-12-01' }), '2027-01-01');
  assert.equal(lifeCycleEnd({ first_quote_date: '2027-01-31' }), '2027-02-28');
  assert.equal(lifeCycleEnd({ first_quote_date: '2026-12-01' }, 2), '2027-02-01');
  assert.equal(sheetId('https://docs.google.com/spreadsheets/d/1qATwj8rCRpyzpto_-ErKEbjKrEVEfAp0DLGJE7K47Go/edit#gid=0'), '1qATwj8rCRpyzpto_-ErKEbjKrEVEfAp0DLGJE7K47Go');
  assert.equal(sheetId('not a link'), null);
});

test('costing logic: markup factor and rate change match IT1064 (BOM U1-C0003-3626)', () => {
  const f = markupFactor({ mfg: 0.2, prof: 0, intt: 0.02, insp: 0.005, ttr: 0 });
  assert.equal(Math.round(f * 1e6) / 1e6, 1.23);
  // Al 321 -> 330 Rs/kg (+2.8%) on 1,027.14 kg/km: rate up 9 x 1,027.14 x 1.23 = 11,370.44 per km
  const d = decide(q({ quoted_rate: 658720, quote_al: 321, base_al: 321, al_qty_per_unit: 1027.14, markup_factor: f }), 330, '2026-12-05');
  assert.equal(d.kind === 'RISE' && d.newRate, 670090.44);
});

test('rate sheet: newest dated row on or before today, blanks and future rows skipped', () => {
  const grid = [['AL-4', 'DATE', 'Alumimium'], ['320', '9-Dec-2026', '315'], ['320', '10-Dec-2026', ''], ['320', '8-Dec-2026', '318'], ['1', '11-Dec-2026', '999'], ['1', 'x', '5']];
  assert.deepEqual(latestPrice(grid, 'Alumimium', '2026-12-10'), { price: 315, date: '2026-12-09' });
  assert.equal(latestPrice(grid, 'Copper', '2026-12-10'), null);
});

test('closed quotation: nothing triggers; mails carry the ERP quotation number', () => {
  assert.equal(decide(q({ closed_reason: 'ERP contract C1' }), 300, '2026-12-05').kind, 'NONE');
  assert.match(mailsFor(q(), decide(q(), 260, '2026-12-05'), '2026-12-05')[0].body, /Ref: our quotation no. LQ26Y-00123 dated 01-12-2026/);
});

test('below 2% nothing; exactly 2% triggers both ways', () => {
  assert.equal(decide(q(), 254.9, '2026-12-05').kind, 'NONE');
  assert.equal(decide(q(), 245.1, '2026-12-05').kind, 'NONE');
  assert.equal(decide(q(), 255, '2026-12-05').kind, 'RISE');
  assert.equal(decide(q(), 245, '2026-12-05').kind, 'FALL');
});

test('rise: new rate from the Al quantity, same validity period from today', () => {
  const d = decide(q({ al_qty_per_unit: 2 }), 260, '2026-12-05');
  assert.deepEqual(d, { kind: 'RISE', move: 0.04, newRate: 1020, newValidity: '2026-12-20' });
  const mails = mailsFor(q(), d, '2026-12-05');
  assert.equal(mails.length, 2);
  assert.deepEqual([mails[0].to, mails[0].cc], ['buyer@example.com', 'sales1@example.com']);
  assert.match(mails[0].subject, /Withdrawal/);
  assert.match(mails[1].body, /Valid till: 20-12-2026/);
});

test('fall: 20% of the fresh fall offered, repeat falls add up, 80% left for negotiation', () => {
  // the doc's example: a Rs 100 fall offers Rs 20
  const d1 = decide(q({ base_al: 1000, quote_al: 1000, quoted_rate: 5000 }), 900, '2026-12-05');
  assert.deepEqual(d1, { kind: 'FALL', move: -0.1, freshFall: 100, discountNow: 20, discountTotal: 20, fallTotal: 100 });
  // the fallen price is the new base: a further 2% fall offers 20% of the fresh fall only
  const after = q({ base_al: 900, quote_al: 1000, quoted_rate: 5000, discount_offered: 20, fall_total: 100 });
  assert.equal(decide(after, 890, '2026-12-06').kind, 'NONE');
  const d2 = decide(after, 850, '2026-12-06');
  assert.deepEqual(d2, { kind: 'FALL', move: -50 / 900, freshFall: 50, discountNow: 10, discountTotal: 30, fallTotal: 150 });
  assert.match(mailsFor(after, d2, '2026-12-06')[0].body, /Net rate: Rs 4,970.00 per km/);
  const c = calculation({ ...after, base_al: 850, discount_offered: 30, fall_total: 150 }, 850);
  assert.deepEqual([c.discountOffered, c.leftForNegotiation, c.netRate], [30, 120, 4970]);
  // a rise of 2% from the fallen base withdraws and re-quotes from the net rate on offer (4,980), never below it
  const up = decide(after, 918, '2026-12-06');
  assert.equal(up.kind === 'RISE' && up.newRate, 4998);
  const [withdraw] = mailsFor(after, up, '2026-12-06');
  assert.match(withdraw.body, /withdraw this quotation at Rs 4,980.00 per km/);
  // aluminium prices never go to the party (they would reveal the 80% kept for negotiation)
  for (const m of [...mailsFor(after, up, '2026-12-06'), ...mailsFor(after, d2, '2026-12-06')]) assert.doesNotMatch(m.body, /918|900|850/);
});

test('not covered: variable, past validity, past one month from the first quotation', () => {
  assert.equal(decide(q({ price_basis: 'VARIABLE' }), 300, '2026-12-05').kind, 'NONE');
  assert.equal(decide(q(), 300, '2026-12-17').kind, 'NONE');
  // a re-quote keeps the first quotation's life cycle
  const requoted = q({ rev: 3, quote_date: '2026-12-28', validity_date: '2027-01-12' });
  assert.equal(decide(requoted, 300, '2027-01-01').kind, 'RISE');
  assert.equal(decide(requoted, 300, '2027-01-02').kind, 'NONE');
});

test('settings: trigger, discount share and life cycle change the rules; always-CC and GST extra in the mails', () => {
  const r = { ...DEFAULT_RULES, trigger: 0.05, discountShare: 0.5, lifeMonths: 2, cc: 'pritikana@example.com' };
  assert.equal(decide(q(), 260, '2026-12-05', r).kind, 'NONE');               // +4% < 5%
  assert.match((decide(q(), 260, '2026-12-05', r) as { reason: string }).reason, /less than 5%/);
  const f = decide(q({ base_al: 1000, quote_al: 1000 }), 900, '2026-12-05', r);
  assert.equal(f.kind === 'FALL' && f.discountNow, 50);
  assert.equal(decide(q({ validity_date: '2027-03-01' }), 300, '2027-01-15').kind, 'NONE');   // one month over
  assert.equal(decide(q({ validity_date: '2027-03-01' }), 300, '2027-01-15', r).kind, 'RISE'); // two months: still on
  const m = mailsFor(q(), decide(q(), 260, '2026-12-05'), '2026-12-05', 'pritikana@example.com');
  assert.equal(m[0].cc, 'sales1@example.com, pritikana@example.com');
  assert.match(m[1].body, /\(firm price\), GST extra/);
});

test('RM mix: weighted over lines with both rates', () => {
  const lines = [{ rm_name: 'Al', kg: 10, then: 100, now: 110 }, { rm_name: 'XLPE', kg: 10, then: 100, now: 90 }, { rm_name: 'Steel', kg: 5, then: null, now: 50 }];
  assert.equal(mixMove(lines), 0);
  assert.equal(Math.round(mixMove(lines.slice(0, 1))! * 100), 10);
  assert.equal(mixMove([lines[2]]), null);
});
