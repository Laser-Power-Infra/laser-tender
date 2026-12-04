// Laser logistics (Puja's developer guides 00, 01 and 13, 1 Dec 2026). Read-only, from the database only:
// erp_snapshot (ERP copy) and sheet_snapshot (truck requirement sheet), both refreshed by the daily job (sync/logistics_sync.ts).
import Link from "next/link";
import { pool } from "@/lib/prisma";
import { VIEWS, lastLogisticsSync } from "@/lib/logisticsData";
import { PAGES } from "@/lib/pages";
import { FilterTable, type FilterTableRow } from "@/components/FilterTable";

export const dynamic = "force-dynamic";

type Cell = string | number;
const TABS = {
  ready: {
    title: "DIs not yet invoiced",
    cols: ["Gap", "DI no", "DI date", "Days since DI", "Party", "Item", "Contract", "Freight basis", "Who books truck", "Requisition", "FO", "DI qty", "Balance to invoice", "UM"],
    load: async (today: string): Promise<Cell[][]> => (await VIEWS.ready(pool, today))
      .map(r => [r.gap, r.diNo, r.diDate, r.daysSinceDi, r.party, r.item, r.contract, r.freightBasis, r.who, r.reqNo, r.fo, r.diQty, r.balance, r.um]),
  },
  planning: {
    title: "Requisitions to plan: pending, no FO, needed by tomorrow",
    cols: ["Company", "REQ NO", "Requirement date", "Urgency", "Loading", "Unloading", "Trucks", "Truck type", "Approx weight (MT)", "Items", "Drums", "ERP DI no", "Party", "Requisition by"],
    load: async (today: string): Promise<Cell[][]> => (await VIEWS.planning(pool, today))
      .map(r => [r.company, r.reqNo, r.reqDateText, r.urgency, r.loading, r.unloading, r.trucks, r.truckType, r.weightMt, r.items, r.drums, r.diNos.join(", "), r.party, r.requisitionBy]),
  },
  preplan: {
    title: "Inspected, DI not yet made (tentative)",
    cols: ["Party", "Item", "MC", "Contract", "Inspection date", "Balance DI qty", "UM", "Last DI", "DI status", "Freight basis", "Who books truck"],
    load: async (): Promise<Cell[][]> => (await VIEWS.preplan(pool))
      .map(r => [r.party, r.item, r.mc, r.contract, r.inspectionDate, r.balDiQty, r.um, r.lastDi, r.diStatus, r.freightBasis, r.who]),
  },
  deadlines: {
    title: "Open FOR contracts: book the truck by",
    cols: ["Contract", "Party", "Item", "Balance qty", "UM", "Next due date", "Book truck by", "Days left", "Flag"],
    load: async (today: string): Promise<Cell[][]> => (await VIEWS.deadlines(pool, today))
      .map(r => [r.contract, r.party, r.item, r.balance, r.um, r.due, r.bookBy, r.daysLeft, r.flag]),
  },
} as const;
type Tab = keyof typeof TABS;

const NOTE = "ERP and truck requirement sheet as last synced (read only). Who books the truck follows the contract's freight basis (FOR: Laser, EX: customer). Book-by = due date minus 1 buffer day; in-transit days not applied yet. Gaps are shown here only; nothing is sent.";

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
    if ((err as { code?: string })?.code === "42P01") problem = "Not available yet: the logistics tables are not deployed in this database.";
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
            <FilterTable key={key} title={tab.title} badge={`${NOTE} · ${freshness}`} cols={tab.cols.map(label => ({ label }))} rows={rows} />
          )}
        </main>
      </div>
    </div>
  );
}
