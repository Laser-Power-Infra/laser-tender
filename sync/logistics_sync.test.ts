import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import type { Db } from './lib.ts';
import { schemaSql } from './env.ts';
import { runLogisticsSync } from './logistics_sync.ts';
import { VIEWS, gapHistory, lastLogisticsSync } from '../lib/logisticsData.ts';

test('logistics sync: ERP copy in the db, views read it, history saved per day, an empty answer keeps the copy', async () => {
  const pglite = new PGlite();
  await pglite.exec(schemaSql());
  const db = pglite as unknown as Db;
  assert.equal(await lastLogisticsSync(db), null);

  await db.query(`INSERT INTO sheet_snapshot (sheet_key, tab_name, row_no, data) VALUES
    ('TRUCK_REQ', 'MERGE ALL REQUIREMENT', 2, '{"col_1":"LASER MFG SALE","REQ NO":"LP_S-1","CANCELLATION STATUS":"PENDING","REQUIREMENT DATE":"1-Dec-2026","ERP DI NO":"D126Y-1"}')`);
  const erp: Record<string, any[]> = {
    oracle_open_contract: [{ VRNO: 'S1', SLNO: '1', ITEM_CODE: 'A', FREIGHT_BASIS: 'FOR-CPT', NET_QTYORDER: '10', BILLED: '0', ORDER_PLAN_SCH: '31-DEC-26-10', ACC_NAME: 'P' }],
    oracle_balance_inv_ag_di: [{ DI_NO: 'D126Y-1', DI_DATE: '2026-12-01 00:00:00', CONTRACT_NO: 'S1', CONTRACT_SLNO: '1' }, { DI_NO: 'D126Y-2', DI_DATE: '2026-12-02 00:00:00', CONTRACT_NO: 'S1', CONTRACT_SLNO: '1' }],
    oracle_balance_di_ag_ic: [{ ENTITY_CODE: 'LP', MC_VRNO: 'L1', MC_SLNO: '1', ITEM_CODE: 'A' }],
    oracle_open_mc: [{ VRNO: 'L1', SLNO: '1', CONTRACT_VRNO: 'S1' }],
    oracle_hr_holiday: [{ ENTITY: 'LP', HOLIDAY_DATE: '2026-12-25' }],
    oracle_last_3_month_sale: [{ CONTRACT_VRNO: 'S1', CONTRACT_SLNO: '1', SALE_BILL_DATE: '01-DEC-2026', DI_DATE: '2026-11-30 00:00:00' }],
  };
  const r = await runLogisticsSync(db, async t => erp[t]);
  assert.deepEqual([r.tables, r.failed], [6, []]);
  assert.deepEqual(r.history, { ready: 2, planning: 1, preplan: 1, deadlines: 1, overdue: 0 });
  assert.ok(await lastLogisticsSync(db));

  const ready = await VIEWS.ready(db, '2026-12-04');
  assert.deepEqual(ready.map(x => [x.diNo, x.gap, x.reqNo]), [['D126Y-2', 'NO REQUISITION', ''], ['D126Y-1', 'NO FO YET', 'LP_S-1']]);
  assert.equal((await VIEWS.preplan(db))[0].who, 'Laser');
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  assert.deepEqual((await gapHistory(db, today)).map(x => [x.day, x.diNo]), [[today, 'D126Y-2'], [today, 'D126Y-1']]);   // the saved daily gap list

  // the API answers nothing for one table: that table keeps its rows, the run reports it, the history of the same day is replaced not doubled
  const again = await runLogisticsSync(db, async t => (t === 'oracle_balance_inv_ag_di' ? [] : erp[t]));
  assert.deepEqual(again.failed, ['oracle_balance_inv_ag_di']);
  assert.equal((await VIEWS.ready(db, '2026-12-04')).length, 2);
  const { rows } = await db.query(`SELECT view, count(*)::int n FROM logistics_history GROUP BY view ORDER BY view`);
  assert.deepEqual(rows.map(x => [x.view, x.n]), [['deadlines', 1], ['planning', 1], ['preplan', 1], ['ready', 2]]);
  const log = await db.query(`SELECT ok FROM sync_log WHERE job = 'sfg:oracle_balance_inv_ag_di' ORDER BY id`);
  assert.deepEqual(log.rows.map(x => x.ok), [true, false]);
});
