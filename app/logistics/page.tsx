// Laser logistics (Puja's developer guides 00, 01 and 13, 1 Dec 2026). Read-only, from the database only:
// erp_snapshot (ERP copy) and sheet_snapshot (truck requirement sheet), both refreshed by the daily job (sync/logistics_sync.ts).
import Link from "next/link";
import { pool } from "@/lib/prisma";
import { VIEWS, auctionRows, gapHistory, lastLogisticsSync } from "@/lib/logisticsData";
import { BULK_HEADERS } from "@/lib/logistics";
import { BulkUploadButtons } from "@/components/BulkUploadButtons";
import { PAGES } from "@/lib/pages";
import { FilterTable, type FilterTableRow } from "@/components/FilterTable";

export const dynamic = "force-dynamic";

type Cell = string | number;
const TABS = {
  ready: {
    title: "DIs not yet invoiced",
    cols: ["Gap", "DI no", "DI date", "Days since DI", "Party", "Item", "Contract", "Freight basis", "Who books truck", "Decided from", "Requisition", "Requisition by", "FO", "Truck needed", "Book by", "DI qty", "Balance to invoice", "UM"],
    load: async (today: string): Promise<Cell[][]> => (await VIEWS.ready(pool, today))
      .map(r => [r.gap, r.diNo, r.diDate, r.daysSinceDi, r.party, r.item, r.contract, r.freightBasis, r.who, r.source, r.reqNo, r.requisitionBy, r.fo, r.truckNeeded, r.bookBy, r.diQty, r.balance, r.um]),
  },
  planning: {
    title: "Requisitions to plan: pending, no FO, needed by tomorrow",
    cols: ["Company", "REQ NO", "Requirement date", "Urgency", "Loading", "Unloading", "Trucks", "Truck type", "Approx weight (MT)", "Items", "Drums", "ERP DI no", "Party", "Requisition by"],
    load: async (today: string): Promise<Cell[][]> => (await VIEWS.planning(pool, today))
      .map(r => [r.company, r.reqNo, r.reqDateText, r.urgency, r.loading, r.unloading, r.trucks, r.truckType, r.weightMt, r.items, r.drums, r.diNos.join(", "), r.party, r.requisitionBy]),
  },
  auction: {
    title: "To post on SuperProcure: pending, no FO",
    cols: ["Account", "Check", "Company", "REQ NO", ...BULK_HEADERS],
    load: async (today: string): Promise<Cell[][]> => {
      const rows = await auctionRows(pool, today);
      if (!rows) throw Object.assign(new Error("bulk upload tab not synced"), { code: "NOSYNC" });
      return rows.map(r => [r.account, r.check, r.company, r.reqNo, ...r.cells]);
    },
  },
  preplan: {
    title: "Inspected, DI not yet made (tentative)",
    cols: ["Party", "Item", "MC", "Contract", "Inspection date", "Balance DI qty", "UM", "Last DI", "DI status", "Freight basis", "Who books truck", "Decided from"],
    load: async (): Promise<Cell[][]> => (await VIEWS.preplan(pool))
      .map(r => [r.party, r.item, r.mc, r.contract, r.inspectionDate, r.balDiQty, r.um, r.lastDi, r.diStatus, r.freightBasis, r.who, r.source]),
  },
  deadlines: {
    title: "Open FOR contracts due from today: book the truck by",
    cols: ["Contract", "Party", "Item", "Balance qty", "UM", "Next due date", "Truck needed", "Book truck by", "Days left", "Flag"],
    load: async (today: string): Promise<Cell[][]> => (await VIEWS.deadlines(pool, today))
      .map(r => [r.contract, r.party, r.item, r.balance, r.um, r.due, r.truckNeeded, r.bookBy, r.daysLeft, r.flag]),
  },
  overdue: {
    title: "Schedule overdue - verify (not treated as backlog until the Laser team checks them)",
    cols: ["Customer", "Contract", "Item", "Balance qty", "UM", "Scheduled date", "Days past schedule", "Age", "Last invoice", "Last DI"],
    load: async (today: string): Promise<Cell[][]> => (await VIEWS.overdue(pool, today))
      .map(r => [r.party, r.contract, r.item, r.balance, r.um, r.due, r.daysPast, r.bucket, r.lastInvoice, r.lastDi]),
  },
  gaps: {
    title: "Gap list as saved each day, last 7 days",
    cols: ["Day", "Gap", "DI no", "DI date", "Party", "Contract", "Who books truck", "Requisition", "Requisition by", "FO", "Book by"],
    load: async (today: string): Promise<Cell[][]> => (await gapHistory(pool, today))
      .map(r => [r.day, r.gap, r.diNo, r.diDate, r.party, r.contract, r.who, r.reqNo, r.requisitionBy ?? "", r.fo, r.bookBy ?? ""]),
  },
} as const;
type Tab = keyof typeof TABS;

const NOTE = "ERP and truck requirement sheet as last synced (read only). Laser books on FOR or freight in price; customer on EX without freight; a requisition means Laser is booking. " +
  "Truck needed = requisition date, else due date (Sundays and Laser holidays skipped; in-transit days not in any feed yet). Book by = the working day before. " +
  "Gaps go to: requisition by, then Nilanjana, then Puja. Shown here only; nothing is sent.";

export default async function LogisticsPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  const key: Tab = sp.tab && Object.hasOwn(TABS, sp.tab) ? (sp.tab as Tab) : "ready";
  const tab = TABS[key];
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);      // IST calendar date

  let rows: FilterTableRow[] = [];
  let problem = "";
  let synced: Date | null = null;
  try {
    synced = await lastLogisticsSync(pool);
    if (!synced) problem = "No logistics data yet: run npm run sync:logistics (the daily job also does it), then reload this page.";
    else {
      rows = (await tab.load(today)).map(r => ({ text: r.map(v => String(v ?? "")) }));
      if (!rows.length) problem = "Nothing pending.";
    }
  } catch (err) {
    if ((err as { code?: string })?.code === "NOSYNC") problem = "The bulk upload tab is not synced yet: run npm run sync:gsheets -- --sheet TRUCK_REQ, then reload this page.";
    else if ((err as { code?: string })?.code === "42P01") problem = "Not available yet: the logistics tables are not deployed in this database.";
    else { console.error("[Logistics] Error:", err); problem = "This page could not be loaded. Please try again."; }
  }
  const freshness = synced ? `last synced ${synced.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}` : "";

  return (
    <div className="tender-layout-container">
      <div className="tender-workspace">
        <header className="tender-top-header">
          <div className="tender-header-brand">
            <h1 className="tender-header-title">Logistics <span>{PAGES.find(p => p.href === `/logistics?tab=${key}`)?.label}</span></h1>
          </div>
          <nav className="tender-header-actions" aria-label="Logistics">
            {PAGES.filter(p => p.group === "Logistics").map(p => {
              const here = p.href === `/logistics?tab=${key}`;
              return <Link key={p.href} href={p.href} aria-current={here ? "page" : undefined} className={`smartsheet-page-btn${here ? " active" : ""}`}>{p.label}</Link>;
            })}
          </nav>
        </header>
        <main className="tender-body">
          {problem ? (
            <div className="smartsheet-table-container">
              <div className="smartsheet-state-wrapper"><p className="smartsheet-state-title" role="status">{problem}</p></div>
            </div>
          ) : (
            <>
              {key === "auction" && <BulkUploadButtons headers={[...BULK_HEADERS]} rows={rows.map(r => r.text)} />}
              <FilterTable key={key} title={tab.title} badge={`${NOTE} · ${freshness}`} cols={tab.cols.map(label => ({ label }))} rows={rows} />
            </>
          )}
        </main>
      </div>
    </div>
  );
}
