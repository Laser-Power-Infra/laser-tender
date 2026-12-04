import test from 'node:test';
import assert from 'node:assert/strict';
import { whoArranges, parseSchedule, nextDue, latestBookingDate, readyToShip, preplan, bookingDeadlines, parseDmy, requisitions, planning, requisitionsByDi } from './logistics.ts';

test('truck sheet: requisitions, planning filter, FO from REQ VS FREIGHT ORDER', () => {
  assert.equal(parseDmy('4-Jun-2025'), '2025-06-04');
  assert.equal(parseDmy('3-Dec-26'), '2026-12-03');
  assert.equal(parseDmy('ASAP'), '');
  const base = { col_1: 'LASER MFG SALE', 'CANCELLATION STATUS': 'PENDING', 'TRUCK TYPE\n(ERP)': 'Truck-9MT' };
  const reqs = requisitions([
    { ...base, 'REQ NO': 'LP_S-1', 'REQUIREMENT DATE': '5-Dec-2026', 'ERP DI NO': 'D126Y-10, d126y-11' },   // due tomorrow, no FO: plan
    { ...base, 'REQ NO': 'LP_S-2', 'REQUIREMENT DATE': '9-Dec-2026' },                                      // later: not yet
    { ...base, 'REQ NO': 'LP_S-3', 'REQUIREMENT DATE': '1-Dec-2026', 'ERP DI NO': 'D126Y-12' },             // FO in the other tab: done
    { ...base, 'REQ NO': 'LP_S-4', 'REQUIREMENT DATE': '1-Dec-2026', 'CANCELLATION STATUS': 'CANCEL', 'ERP DI NO': 'D126Y-13' },
    { ...base, 'REQ NO': 'LP_S-5', 'REQUIREMENT DATE': '2-Dec-2026', 'FO NO': 'FR26D-1' },
    { col_1: 'x' },                                                                                          // no REQ NO: skipped
  ], [{ b: 'LP_S-3', 'FO NO': 'FR26D-9' }]);
  assert.equal(reqs.length, 5);
  assert.equal(reqs[0].truckType, 'Truck-9MT');
  assert.deepEqual(reqs[0].diNos, ['D126Y-10', 'D126Y-11']);
  assert.equal(reqs[2].fo, 'FR26D-9');
  assert.deepEqual(planning(reqs, '2026-12-04').map(r => r.reqNo), ['LP_S-1']);

  const byDi = requisitionsByDi(reqs);
  assert.equal(byDi.has('D126Y-13'), false);                   // cancelled requisition does not cover the DI
  const k = [{ VRNO: 'S1', SLNO: '1', FREIGHT_BASIS: 'FOR-CPT' }, { VRNO: 'S2', SLNO: '1', FREIGHT_BASIS: 'EX' }];
  const di = (n: string, c = 'S1') => ({ DI_NO: n, DI_DATE: '2026-12-01 00:00:00', CONTRACT_NO: c, CONTRACT_SLNO: '1' });
  const r = readyToShip([di('D126Y-12'), di('D126Y-10'), di('D126Y-13'), di('D126Y-99', 'S2')], k, '2026-12-04', byDi);
  assert.deepEqual(r.map(x => [x.diNo, x.gap, x.reqNo, x.fo]), [
    ['D126Y-13', 'NO REQUISITION', '', ''], ['D126Y-10', 'NO FO YET', 'LP_S-1', ''], ['D126Y-12', '', 'LP_S-3', 'FR26D-9'], ['D126Y-99', '', '', ''],
  ]);
  assert.equal(readyToShip([di('D126Y-13')], k, '2026-12-04')[0].gap, '');   // sheet not loaded: no gap claimed
});

test('freight basis decides who books the truck', () => {
  assert.equal(whoArranges('FOR-CPT'), 'Laser');
  assert.equal(whoArranges('FOR-DAP'), 'Laser');
  assert.equal(whoArranges('EX'), 'Customer (track pickup)');
  assert.equal(whoArranges('CIF'), 'Export');
  assert.equal(whoArranges(null), 'Unknown');
});

test('delivery schedule and next due date', () => {
  const sch = '28-FEB-25-25.7,30-APR-25-94.238,31-MAR-25-29.062';
  assert.deepEqual(parseSchedule(sch).map(l => l.date), ['2025-02-28', '2025-03-31', '2025-04-30']);
  assert.equal(nextDue(sch, 0, null), '2025-02-28');
  assert.equal(nextDue(sch, 30, null), '2025-03-31');          // first lot billed
  assert.equal(nextDue(sch, 149, null), '2025-04-30');         // all billed: the last date
  assert.equal(nextDue('', 0, 'WITHIN 17-06-2026'), '2026-06-17');
  assert.equal(nextDue(null, 0, 'AS PER REQUIREMENT'), null);
  assert.equal(latestBookingDate('2026-12-10'), '2026-12-09');
  assert.equal(latestBookingDate('2026-12-10', 3, 1), '2026-12-05');
});

const contracts = [
  { VRNO: 'S1', SLNO: '1', ITEM_CODE: 'A', FREIGHT_BASIS: 'FOR-CPT', NET_QTYORDER: '10', BILLED: '2', ORDER_PLAN_SCH: '20-DEC-26-5,31-JAN-27-5', DELIVERY_TERMS: null, ACC_NAME: 'P1', ITEM_NAME: 'Cable A', UM: 'KM', CLOSED_FLAG: null },
  { VRNO: 'S2', SLNO: '1', ITEM_CODE: 'B', FREIGHT_BASIS: 'EX', NET_QTYORDER: '10', BILLED: '0', ORDER_PLAN_SCH: '20-DEC-26-10', DELIVERY_TERMS: null, ACC_NAME: 'P2', ITEM_NAME: 'Cable B', UM: 'KM', CLOSED_FLAG: null },
  { VRNO: 'S3', SLNO: '1', ITEM_CODE: 'C', FREIGHT_BASIS: 'FOR-DAP', NET_QTYORDER: '10', BILLED: '9.95', ORDER_PLAN_SCH: '', DELIVERY_TERMS: 'WITHIN 01-01-2026', ACC_NAME: 'P3', ITEM_NAME: 'Cable C', UM: 'KM', CLOSED_FLAG: null },
  { VRNO: 'S4', SLNO: '1', ITEM_CODE: 'D', FREIGHT_BASIS: 'FOR-CPT', NET_QTYORDER: '10', BILLED: '0', ORDER_PLAN_SCH: '', DELIVERY_TERMS: 'WITHIN 01-11-2026', ACC_NAME: 'P4', ITEM_NAME: 'Cable D', UM: 'KM', CLOSED_FLAG: null },
];

test('booking deadlines: FOR only, tolerance skipped, upcoming before overdue', () => {
  const rows = bookingDeadlines(contracts, '2026-12-17');
  assert.deepEqual(rows.map(r => [r.contract, r.bookBy, r.daysLeft, r.flag]), [
    ['S1/1', '2026-12-19', 2, 'BOOK NOW'],
    ['S4/1', '2026-10-31', -47, 'OVERDUE'],
  ]);
});

test('ready to ship joins the DI to its contract terms; pre-plan goes through the MC', () => {
  const dis = [
    { DI_NO: 'D2', DI_DATE: '2026-12-01 00:00:00', CONTRACT_NO: 'S2', CONTRACT_SLNO: '1', ACC_NAME: 'P2', ITEM_NAME: 'Cable B ', DI_QTY: '1', BAL_TO_SALE: '1', AUM: 'KM' },
    { DI_NO: 'D1', DI_DATE: '2026-12-02 00:00:00', CONTRACT_NO: 'S1', CONTRACT_SLNO: '1', ACC_NAME: 'P1', ITEM_NAME: 'Cable A', DI_QTY: '2', BAL_TO_SALE: '2', AUM: 'KM' },
    { DI_NO: 'D9', DI_DATE: '2026-11-01 00:00:00', CONTRACT_NO: 'S9', CONTRACT_SLNO: '1', ACC_NAME: 'P9', ITEM_NAME: 'X', DI_QTY: '1', BAL_TO_SALE: '1', AUM: 'KM' },
  ];
  const r = readyToShip(dis, contracts, '2026-12-04');
  assert.deepEqual(r.map(x => [x.diNo, x.who, x.daysSinceDi]), [['D1', 'Laser', 2], ['D9', 'Contract not open in ERP', 33], ['D2', 'Customer (track pickup)', 3]]);
  assert.equal(r[2].item, 'Cable B');

  const p = preplan(
    [{ ENTITY_CODE: 'LP', MC_VRNO: 'L1', MC_SLNO: '1', ITEM_CODE: 'A', ACC_NAME: 'P1', ITEM_NAME: 'Cable A', INSPECTION_DATE: '2026-11-20 00:00:00', BAL_DI_QTY: '3', UM: 'KM', LAST_DI_VRNO: null, DI_STATUS: 'DI NOT MADE' },
     { ENTITY_CODE: 'GM', MC_VRNO: 'L1', MC_SLNO: '1', ITEM_CODE: 'A', ACC_NAME: 'other company', ITEM_NAME: '', INSPECTION_DATE: null, BAL_DI_QTY: '1', UM: '', LAST_DI_VRNO: null, DI_STATUS: null }],
    [{ VRNO: 'L1', SLNO: '1', CONTRACT_VRNO: 'S1' }], contracts);
  assert.deepEqual(p.map(x => [x.contract, x.who, x.inspectionDate]), [['S1', 'Laser', '2026-11-20']]);
});
