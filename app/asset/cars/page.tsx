// Asset > Car maintenance: every tab of the Car Maintenance sheet (sync key CAR_MAINTENANCE), one sub-tab each, read only.
// Full Car List comes from table car; the other tabs from sheet_snapshot. Both are rebuilt by the gsheets sync.
// ASSET and ADMIN only: checked here on the server; the navigation only hides the link.
import Link from "next/link";
import { pool } from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { PAGES, canSee } from "@/lib/pages";
import { FilterTable, type FilterTableRow } from "@/components/FilterTable";

export const dynamic = "force-dynamic";

const PAGE = PAGES.find(p => p.href === "/asset/cars")!;
const CAR_COLS: [string, string][] = [
  ["car_number", "Car number"], ["make_model", "Make & model"], ["used_by", "Used by"], ["location", "Location"], ["state_location", "State"],
  ["vehicle_status", "Vehicle status"], ["insurance_expiry", "Insurance expiry (own damage)"], ["road_tax_upto", "Road tax paid upto"], ["puc", "PUC"],
  ["all_docs_available", "All docs available"], ["remarks", "Remarks"], ["owner", "Owner"], ["insurer", "Insurer"], ["policy_no", "Policy no"],
  ["reg_date", "Reg. date"], ["mfg_date", "Mfg date"], ["purchase_date", "Date of purchase"], ["vendor", "Vendor"], ["engine_no", "Engine no"], ["chassis_no", "Chassis no"],
];
// The other tabs, in sheet order, with their columns in sheet order (sheet_snapshot keeps a row as jsonb, which loses column order).
// Headers read live on 10 Dec 2026; a column added to the sheet later still shows, at the end.
// label: the sub-tab name when the sheet's own name says nothing. merge: another tab of the same kind shown in this one, its headers renamed to ours.
// Not shown: AKSHAY MEHERA BILL (a title row, no data; not synced).
const SHEET_TABS: { name: string; label?: string; cols: string[]; merge?: { tab: string; rename: Record<string, string> } }[] = [
  { name: "NEW SERVICE RECORD", cols: ["SL NO", "CAR MODEL", "REG NO.", "LAST SERVICE DATE", "NEXT SERVICE DATE", "REMARKS", "Contact No. & Name", "Service Workshop Location", "RSA NUMBER"] },
  // Sheet4 = 8 service jobs of 2021-22 with vendor, none of them in OLD SERVICE RECORD (checked 10 Dec 2026)
  { name: "OLD SERVICE RECORD", cols: ["Car Model", "RC NO.", "WORK", "PICK UP\nDATE", "KM", "NEXT SERVICING", "RETURN DATE", "AMOUNT", "REMARKS", "INSURANCE CLAIM BY DRIVER", "year", "periodic service", "VENDOR", "CONTACT NO", "Owner of the Car", "Location", "From tab"],
    merge: { tab: "Sheet4", rename: { "JOB DETAILS": "WORK", "LASE SERVICE DATE": "PICK UP\nDATE" } } },
  { name: "Pivot Table 1", label: "Service cost by year", cols: ["Car Model", "periodic service", "2022", "2023", "2024", "2025", "Grand Total"] },
  { name: "CAR PROBLEM", cols: ["col_1", "PROBLEM NOTED", "col_3", "col_4", "col_5", "col_6", "col_7"] },
  // an older car register (insurance dates of 2024-25), kept for what Full Car List lacks: last service, km, service frequency, ERP note
  { name: "Sheet3", label: "Service frequency (old register)", cols: ["Car Model", "RC NO.", "Owner of the Car", "Location", "Year of Purchase Shyamasree", "Policy No. (Shyamasree)", "Insurace expired on Shyamasree", "ROAD TAX PAID UP", "last Service", "km", "Frequency", "Exp. 18-19", "col_13", "col_14"] },
  // who uses each car and their department; older user names than Full Car List, so not merged into it
  { name: "Sheet13", label: "Car allotment by department", cols: ["CAR MODEL", "REGISTRATION NO.", "USED BY", "DEPT"] },
  { name: "SERVICE VENDOR", cols: ["Car Model", "RC NO.", "Owner of the Car", "Location", "VENDOR", "VENDOR_2", "VENDOR_3", "#N/A"] },
];
const FULL = "Full Car List";
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const TABS = [{ name: FULL, label: FULL }, ...SHEET_TABS.map(t => ({ name: t.name, label: t.label ?? t.name }))];
/** "col_7" (a column with no header in the sheet) -> "Column G". */
const label = (key: string) => key.replace(/^col_(\d+)$/, (m, n) => (Number(n) <= 26 ? `Column ${String.fromCharCode(64 + Number(n))}` : m));

async function load(name: string): Promise<{ cols: string[]; rows: FilterTableRow[] }> {
  if (name === FULL) {
    const { rows } = await pool.query(`SELECT ${CAR_COLS.map(c => c[0]).join(", ")} FROM car ORDER BY row_no`);
    return { cols: CAR_COLS.map(c => c[1]), rows: rows.map(r => ({ text: CAR_COLS.map(([k]) => String(r[k] ?? "")) })) };
  }
  const { cols: known, merge } = SHEET_TABS.find(t => t.name === name)!;
  const { rows: raw } = await pool.query<{ tab_name: string; data: Record<string, string> }>(
    "SELECT tab_name, data FROM sheet_snapshot WHERE sheet_key = 'CAR_MAINTENANCE' AND tab_name = ANY($1) ORDER BY tab_name <> $2, row_no", [[name, merge?.tab ?? name], name]);
  const rows: Record<string, string>[] = raw.map(r => ({
    ...Object.fromEntries(Object.entries(r.data).map(([k, v]) => [r.tab_name === merge?.tab ? merge.rename[k] ?? k : k, v])),
    ...(merge ? { "From tab": r.tab_name } : {}),
  }));
  const cols = [...known, ...[...new Set(rows.flatMap(r => Object.keys(r)))].filter(k => !known.includes(k)).sort()];
  return { cols: cols.map(label), rows: rows.map(r => ({ text: cols.map(k => r[k] ?? "") })) };
}

export default async function CarMaintenancePage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  const tab = TABS.find(t => slug(t.label) === sp.tab) ?? TABS[0];
  const name = tab.name;
  const user = await getSessionUser();
  const allowed = !!user && canSee(PAGE, user.role);
  let data: { cols: string[]; rows: FilterTableRow[] } = { cols: [], rows: [] };
  let problem = "";
  if (!user) problem = "Sign in to see this page.";
  else if (!allowed) problem = "This page is open to the asset team and admins only.";
  else {
    try {
      data = await load(name);
      if (!data.rows.length) problem = `No rows in "${tab.label}" yet. The tab may be empty in the sheet, or not synced: run npm run sync:gsheets -- --sheet CAR_MAINTENANCE (the daily job also does it), then reload.`;
    } catch (err) {
      if ((err as { code?: string })?.code === "42P01") problem = "Not available yet: the car table is not deployed in this database.";
      else { console.error("[Car maintenance] Error:", err); problem = "This page could not be loaded. Please try again."; }
    }
  }

  return (
    <div className="tender-layout-container">
      <div className="tender-workspace">
        <header className="tender-top-header">
          <div className="tender-header-brand">
            <h1 className="tender-header-title">Asset <span>{PAGE.label}</span></h1>
          </div>
          {allowed && (
            <nav className="tender-header-actions" aria-label="Car maintenance sheet tabs">
              {TABS.map(t => (
                <Link key={t.name} href={`/asset/cars?tab=${slug(t.label)}`} aria-current={t.name === name ? "page" : undefined}
                  className={`smartsheet-page-btn${t.name === name ? " active" : ""}`}>{t.label}</Link>
              ))}
            </nav>
          )}
        </header>
        <main className="tender-body">
          {problem ? (
            <div className="smartsheet-table-container">
              <div className="smartsheet-state-wrapper"><p className="smartsheet-state-title" role="status">{problem}</p></div>
            </div>
          ) : (
            <FilterTable key={name} title={tab.label === name ? name : `${tab.label} (sheet tab ${name})`} badge="Car Maintenance sheet as last synced (read only); values as the sheet shows them."
              cols={data.cols.map(label => ({ label }))} rows={data.rows} />
          )}
        </main>
      </div>
    </div>
  );
}
