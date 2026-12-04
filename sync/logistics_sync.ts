// ERP data API (192.168.1.190:8090) -> Postgres, for the Laser logistics pages; then a dated copy of each page into logistics_history.
//
//   npm run sync:logistics
//
// Runs after the Google Sheets sync in the daily job (lib/dailyJobs.ts): the planning view and the gaps need the truck sheet (TRUCK_REQ).
// Read only towards the ERP. Each ERP table is replaced whole (one transaction); an empty answer keeps the old copy.
import { Db, inTransaction } from './lib.ts';
import { isMain, cliPool, loadEnv } from './env.ts';
import { sfgTable, type SfgRow } from '../lib/sfgApi.ts';
import { ERP_TABLES, VIEWS, erpJob, type ErpTable, type View } from '../lib/logisticsData.ts';

/** Replace our copy of one ERP table. Empty = far more likely a fault than the truth: keep the old rows. */
export async function replaceErpTable(db: Db, table: ErpTable, rows: SfgRow[]): Promise<number> {
  if (!rows.length) throw new Error(`${table}: the ERP data API returned no rows, our copy is kept`);
  await inTransaction(db, async () => {
    await db.query('DELETE FROM erp_snapshot WHERE table_name = $1', [table]);
    for (let i = 0; i < rows.length; i += 2000) {
      await db.query(`INSERT INTO erp_snapshot (table_name, row_no, data)
                      SELECT $1, (x.ord + $2)::int, x.data FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS x(data, ord)`,
        [table, i, JSON.stringify(rows.slice(i, i + 2000))]);
    }
  });
  return rows.length;
}

/** Save today's rows of every logistics view (a rerun the same day replaces them). */
export async function saveHistory(db: Db, today: string): Promise<Record<View, number>> {
  const out = {} as Record<View, number>;
  for (const view of Object.keys(VIEWS) as View[]) {
    const rows = await VIEWS[view](db, today);
    await inTransaction(db, async () => {
      await db.query('DELETE FROM logistics_history WHERE snapshot_date = $1 AND view = $2', [today, view]);
      if (rows.length) await db.query(`INSERT INTO logistics_history (snapshot_date, view, row_no, data)
                                       SELECT $1, $2, x.ord::int, x.data FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS x(data, ord)`,
        [today, view, JSON.stringify(rows)]);
    });
    out[view] = rows.length;
  }
  return out;
}

/** Copy every ERP table (each logged in sync_log), then save the day's history. `db` must be one connection. */
export async function runLogisticsSync(db: Db, fetchTable: (t: ErpTable) => Promise<SfgRow[]> = sfgTable): Promise<{ tables: number; failed: string[]; history: Record<View, number> }> {
  const failed: string[] = [];
  let tables = 0;
  for (const t of ERP_TABLES) {
    const started = new Date();
    try {
      const n = await replaceErpTable(db, t, await fetchTable(t));
      await db.query('INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written) VALUES ($1,$2,now(),true,$3,$3)', [erpJob(t), started, n]);
      tables++;
    } catch (e: any) {
      failed.push(t);
      await db.query('INSERT INTO sync_log(job,started_at,finished_at,ok,message) VALUES ($1,$2,now(),false,$3)', [erpJob(t), started, String(e.message).slice(0, 500)]);
    }
  }
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);      // IST calendar date
  return { tables, failed, history: await saveHistory(db, today) };
}

async function main() {
  loadEnv();
  const { db, close } = await cliPool();
  try {
    const r = await runLogisticsSync(db);
    console.log(`[Logistics] ${r.tables} ERP tables copied${r.failed.length ? `, FAILED: ${r.failed.join(', ')}` : ''}; history saved:`, r.history);
  } finally { await close(); }
}

if (isMain(import.meta.url)) main().catch(e => { console.error(e); process.exit(1); });
