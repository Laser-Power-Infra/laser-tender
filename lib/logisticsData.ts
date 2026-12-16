// Laser logistics views, read from the database only: erp_snapshot (ERP copy) and sheet_snapshot (truck requirement sheet, key TRUCK_REQ).
// Both are filled by the daily job; the page and the daily history (sync/logistics_sync.ts) use these same functions.
import type { Db } from '../sync/lib.ts';
import type { SfgRow } from './sfgApi.ts';
import { readyToShip, preplan, bookingDeadlines, scheduleOverdue, holidays, requisitions, planning, requisitionsByDi, auctionList, addDays, type Requisition, type ReadyRow } from './logistics.ts';

export const ERP_TABLES = ['oracle_open_contract', 'oracle_balance_inv_ag_di', 'oracle_balance_di_ag_ic', 'oracle_open_mc', 'oracle_hr_holiday', 'oracle_last_3_month_sale'] as const;
export type ErpTable = (typeof ERP_TABLES)[number];
export const erpJob = (t: ErpTable) => `sfg:${t}`;

async function erp(db: Db, table: ErpTable): Promise<SfgRow[]> {
  return (await db.query('SELECT data FROM erp_snapshot WHERE table_name = $1 ORDER BY row_no', [table])).rows.map(r => r.data);
}
const offDays = async (db: Db) => holidays(await erp(db, 'oracle_hr_holiday'));

/** The truck requirement sheet as last synced; null = not synced yet. */
async function sheetRequisitions(db: Db): Promise<Requisition[] | null> {
  const { rows } = await db.query("SELECT tab_name, data FROM sheet_snapshot WHERE sheet_key = 'TRUCK_REQ' AND tab_name = ANY($1) ORDER BY row_no",
    [['MERGE ALL REQUIREMENT', 'REQ VS FREIGHT ORDER']]);
  const tab = (t: string) => rows.filter(r => r.tab_name === t).map(r => r.data);
  const merge = tab('MERGE ALL REQUIREMENT');
  return merge.length ? requisitions(merge, tab('REQ VS FREIGHT ORDER')) : null;
}

/** The Auction page. Not in VIEWS: it is a work list, not saved into logistics_history. null = the bulk upload tab is not synced yet. */
export async function auctionRows(db: Db, today: string) {
  const { rows } = await db.query("SELECT data FROM sheet_snapshot WHERE sheet_key = 'TRUCK_REQ' AND tab_name = 'PENDING & BULK UPLOAD REQUISITION' ORDER BY row_no");
  return rows.length ? auctionList(rows.map(r => r.data), (await sheetRequisitions(db)) ?? [], today) : null;
}

export const VIEWS = {
  ready: async (db: Db, today: string) => {
    const [dis, contracts, reqs, off] = [await erp(db, 'oracle_balance_inv_ag_di'), await erp(db, 'oracle_open_contract'), await sheetRequisitions(db), await offDays(db)];
    return readyToShip(dis, contracts, today, off, reqs ? requisitionsByDi(reqs) : undefined);
  },
  planning: async (db: Db, today: string) => planning((await sheetRequisitions(db)) ?? [], today),
  preplan: async (db: Db) => preplan(await erp(db, 'oracle_balance_di_ag_ic'), await erp(db, 'oracle_open_mc'), await erp(db, 'oracle_open_contract')),
  deadlines: async (db: Db, today: string) => bookingDeadlines(await erp(db, 'oracle_open_contract'), today, await offDays(db)),
  overdue: async (db: Db, today: string) =>
    scheduleOverdue(await erp(db, 'oracle_open_contract'), today, await erp(db, 'oracle_last_3_month_sale'), await erp(db, 'oracle_balance_inv_ag_di')),
};
export type View = keyof typeof VIEWS;

/** The gap rows of Ready to ship as saved each day (logistics_history), last 7 days, newest day first: for Puja's weekly review. */
export async function gapHistory(db: Db, today: string): Promise<(ReadyRow & { day: string })[]> {
  const { rows } = await db.query(`SELECT to_char(snapshot_date, 'YYYY-MM-DD') AS day, data FROM logistics_history
                                   WHERE view = 'ready' AND snapshot_date > $1::date AND coalesce(data->>'gap', '') <> '' ORDER BY snapshot_date DESC, row_no`,
    [addDays(today, -7)]);
  return rows.map(r => ({ ...r.data, day: r.day }));
}

/** When the data behind the logistics pages was last refreshed (oldest successful ERP table copy), or null if never. */
export async function lastLogisticsSync(db: Db): Promise<Date | null> {
  const { rows } = await db.query(`SELECT min(at) AS at, count(*)::int AS n FROM (SELECT max(finished_at) AS at FROM sync_log WHERE ok AND job = ANY($1) GROUP BY job) x`,
    [ERP_TABLES.map(erpJob)]);
  return rows[0]?.n === ERP_TABLES.length ? new Date(rows[0].at) : null;
}
