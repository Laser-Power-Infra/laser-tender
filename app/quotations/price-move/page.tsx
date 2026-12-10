// Quotation and Cost > Price-move trigger: Firm quotations watched against the aluminium price (lib/priceMove.ts).
// Section 7 of the structure doc: any account holder opens a quotation here to see the full calculation; nothing is sent to them.
import Link from "next/link";
import { pool } from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { istToday } from "@/lib/mailIngest";
import { DEFAULT_SOURCE, DISCOUNT_SHARE, FALL_TRIGGER, RISE_TRIGGER, calculation, decide, readAlPrice, readSettings, selectQuotes, type Quote } from "@/lib/priceMove";
import { FilterTable } from "@/components/FilterTable";
import { addQuoteAction, saveSettingsAction } from "@/actions/priceMove";

export const dynamic = "force-dynamic";

const PATH = "/quotations/price-move";
const n2 = (n: number | null | undefined) => (n == null ? "" : n.toLocaleString("en-IN", { maximumFractionDigits: 2 }));
const pctText = (m: number | null) => (m == null ? "" : `${m >= 0 ? "+" : ""}${(m * 100).toFixed(2)}%`);
const dmy = (d: string) => d.split("-").reverse().join("-");

interface Event { at: string; rev: number; kind: string; base_al: number; al_now: number; move_pct: number; rate_before: number; new_rate: number | null; discount_now: number | null; discount_total: number; message_ids: string; mail_error: string | null }

export default async function PriceMovePage({ searchParams }: { searchParams: Promise<{ id?: string; error?: string; ok?: string }> }) {
  const sp = await searchParams;
  const user = await getSessionUser();
  if (!user) return <Shell><p className="smartsheet-state-title" role="status">Sign in to see this page.</p></Shell>;

  const today = istToday();
  let quotes: Quote[] = [], events: Event[] = [], problem = "";
  let settings = DEFAULT_SOURCE, al: number | null = null, alDate = "", alError = "";
  try {
    settings = await readSettings(pool);
    quotes = (await pool.query(selectQuotes())).rows;
    if (sp.id) events = (await pool.query(`SELECT at::text, rev, kind, base_al::float8, al_now::float8, move_pct::float8, rate_before::float8, new_rate::float8,
      discount_now::float8, discount_total::float8, message_ids, mail_error FROM price_quote_event WHERE quote_id = $1 ORDER BY id DESC`, [Number(sp.id)])).rows;
  } catch (err) {
    if (["42P01", "42703"].includes((err as { code?: string })?.code ?? "")) problem = "Not available yet: the price_quote tables are not deployed in this database (migrations 20261210130000 and 20261211090000).";
    else { console.error("[PriceMove] Error:", err); problem = "This page could not be loaded. Please try again."; }
  }
  if (!problem) {
    try { const p = await readAlPrice(pool, today); al = p.price; alDate = p.date; } catch (err) { alError = err instanceof Error ? err.message : String(err); }
  }
  const picked = quotes.find(q => String(q.id) === sp.id);

  return (
    <Shell>
      {sp.error && <p role="alert" style={{ color: "#b91c1c" }}>{sp.error}</p>}
      {sp.ok && <p role="status">{sp.ok}</p>}
      {problem ? <p className="smartsheet-state-title" role="status">{problem}</p> : (
        <>
          <section style={{ marginBottom: 16 }}>
            <p>
              Aluminium price now: <b>{al == null ? "not available" : `Rs ${n2(al)}/kg (${dmy(alDate)})`}</b>{alError && ` (${alError})`}.
              Rules: rise of {RISE_TRIGGER * 100}% or more withdraws and re-quotes; fall of {FALL_TRIGGER * 100}% or more offers {DISCOUNT_SHARE * 100}% of the fall;
              Firm quotations only, within validity and within one month of the first quotation; a quotation stops once an ERP contract exists against its number. Mails go to the party, account holder in CC.
            </p>
            <p style={{ fontSize: 13 }}>
              Price: <a href={settings.sheetUrl} target="_blank" rel="noreferrer">sheet</a>, tab {settings.tab}, column {settings.column}, newest dated row.
              Rate change per km = aluminium change (Rs/kg) × BOM aluminium kg/km × (1 + MFG + PROF) × (1 + Intt + Insp + TTR), starting from the last offer.
            </p>
            {user.role === "ADMIN" && (
              <form action={saveSettingsAction} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
                <label>Price sheet link<br /><input name="sheet_url" defaultValue={settings.sheetUrl} required className="tender-detail-input" style={{ width: 420 }} /></label>
                <label>Tab<br /><input name="tab" defaultValue={settings.tab} required className="tender-detail-input" /></label>
                <label>Column<br /><input name="column" defaultValue={settings.column} required className="tender-detail-input" /></label>
                <button type="submit" className="smartsheet-page-btn">Save price sheet</button>
              </form>
            )}
          </section>

          {picked && <Query q={picked} al={al} today={today} events={events} />}

          <FilterTable title="Quotations" badge="Open a quotation for its full calculation."
            cols={["No", "Quotation no.", "Party", "Item", "Qty", "Basis", "Account holder", "First quotation", "Rev", "Quoted rate", "Valid till", "Base Al price", "Move now", "Discount offered", "Left for negotiation", "Trigger now"].map(label => ({ label }))}
            rows={quotes.map(q => {
              const c = calculation(q, al), d = al == null ? null : decide(q, al, today);
              const text = [String(q.id), q.quotation_no, q.party_name, q.item, `${n2(q.quantity)} ${q.unit ?? ""}`.trim(), q.price_basis, q.account_name, dmy(q.first_quote_date), String(q.rev),
                n2(q.quoted_rate), dmy(q.validity_date), n2(q.base_al), pctText(c.move), n2(c.discountOffered), n2(c.leftForNegotiation),
                q.closed_reason ? `closed: ${q.closed_reason}` : d == null ? "" : d.kind === "NONE" ? d.reason : d.kind === "RISE" ? "rise: withdraw and re-quote on the next run" : "fall: discount on the next run"];
              return { text, cells: [<Link key="id" href={`${PATH}?id=${q.id}`}>{q.id}</Link>, ...text.slice(1)] };
            })} />

          <AddForm today={today} />
        </>
      )}
    </Shell>
  );
}

function Query({ q, al, today, events }: { q: Quote; al: number | null; today: string; events: Event[] }) {
  const c = calculation(q, al), d = al == null ? null : decide(q, al, today);
  const rows: [string, string][] = [
    ["Quotation no.", q.quotation_no], ["Party", `${q.party_name} (${q.party_email})`], ["Item", `${q.item}, ${n2(q.quantity)} ${q.unit ?? ""}`], ["Account holder", `${q.account_name} (${q.account_email})`],
    ["Price basis", q.price_basis], ["Revision", `${q.rev} dated ${dmy(q.quote_date)}, valid till ${dmy(q.validity_date)}`],
    ["Life cycle", `${dmy(q.first_quote_date)} to ${dmy(c.lifeCycleEnd)}`], ["Quoted rate (per km)", n2(q.quoted_rate)], ["BOM", `${q.bom_id}${q.erp_code ? ` (ERP ${q.erp_code})` : ""}: aluminium ${n2(q.al_qty_per_unit)} kg/km`],
    ["Markup factor", `${q.markup_factor.toFixed(4)} (rate moves Rs ${n2(c.perRupee)}/km per Rs 1/kg of aluminium)`],
    ["Base price (aluminium)", n2(c.basePrice)], ["Current price (aluminium)", c.currentPrice == null ? "not available" : n2(c.currentPrice)],
    ["Price moved", `${pctText(c.move)}${c.rateChangeNow == null ? "" : ` (rate effect Rs ${n2(c.rateChangeNow)}/km)`}`], ["Status", q.closed_reason ? `closed: ${q.closed_reason}` : "open"], ["Discount already offered", n2(c.discountOffered)], ["Left for negotiation", n2(c.leftForNegotiation)],
    ["Net rate after discount", n2(c.netRate)], ["Next run", d == null ? "" : d.kind === "NONE" ? `nothing: ${d.reason}` : d.kind === "RISE" ? `withdraw and re-quote at ${n2(d.newRate)}` : `offer a further ${n2(d.discountNow)}`],
  ];
  return (
    <section style={{ marginBottom: 16 }}>
      <h2 style={{ fontWeight: 600 }}>Quotation {q.id}: full calculation</h2>
      <table><tbody>{rows.map(([k, v]) => <tr key={k}><th style={{ textAlign: "left", paddingRight: 16 }}>{k}</th><td>{v}</td></tr>)}</tbody></table>
      {events.length > 0 && (
        <FilterTable title="Triggers on this quotation" badge="Newest first."
          cols={["When", "Rev", "Trigger", "Base Al", "Al then", "Move %", "Rate before", "New rate", "Discount", "Total discount", "Mail"].map(label => ({ label }))}
          rows={events.map(e => ({ text: [e.at.slice(0, 16), String(e.rev), e.kind, n2(e.base_al), n2(e.al_now), n2(e.move_pct), n2(e.rate_before), n2(e.new_rate), n2(e.discount_now), n2(e.discount_total),
            e.mail_error ? `NOT ALL SENT: ${e.mail_error}` : "sent"] }))} />
      )}
    </section>
  );
}

function AddForm({ today }: { today: string }) {
  const f = (name: string, label: string, type = "text", extra: Record<string, unknown> = {}) => (
    <label key={name}>{label}<br /><input name={name} type={type} className="tender-detail-input" {...extra} /></label>
  );
  const num = { step: "any", min: "0", required: true };
  return (
    <section style={{ marginTop: 24 }}>
      <h2 style={{ fontWeight: 600 }}>Add a quotation</h2>
      <p style={{ fontSize: 13 }}>One line per item. The aluminium kg/km comes from the BOM; the aluminium price at quoting from the rate sheet for the quotation date. Markups as in the costing sheet (blank = 0).</p>
      <form action={addQuoteAction} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8, alignItems: "end" }}>
        {f("quotation_no", "ERP quotation no.", "text", { required: true })}
        {f("docket_no", "Docket no.")}
        {f("party_name", "Party name", "text", { required: true })}
        {f("party_email", "Party email", "email", { required: true })}
        {f("item", "Item", "text", { required: true })}
        {f("bom_id", "BOM id used in the costing", "text", { required: true, placeholder: "U1-C0003-3626" })}
        {f("quantity", "Quantity (km)", "number", num)}
        {f("quoted_rate", "Quoted rate per km (last offer)", "number", num)}
        {f("quote_date", "Quotation date", "date", { required: true, defaultValue: today })}
        {f("validity_date", "Valid till", "date", { required: true })}
        {f("mfg", "MFG %", "number", { step: "any", min: "0", required: true })}
        {f("prof", "PROF %", "number", { step: "any", min: "0" })}
        {f("intt", "Intt %", "number", { step: "any", min: "0" })}
        {f("insp", "Insp %", "number", { step: "any", min: "0" })}
        {f("ttr", "TTR %", "number", { step: "any", min: "0" })}
        <label>Price basis<br />
          <select name="price_basis" className="tender-detail-input" defaultValue="FIRM"><option value="FIRM">Firm</option><option value="VARIABLE">Variable (PV)</option></select>
        </label>
        {f("account_name", "Account holder name", "text", { required: true })}
        {f("account_email", "Account holder email", "email", { required: true })}
        <button type="submit" className="smartsheet-page-btn">Add quotation</button>
      </form>
    </section>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="tender-layout-container">
      <div className="tender-workspace">
        <header className="tender-top-header">
          <div className="tender-header-brand"><h1 className="tender-header-title">Quotation and Cost <span>Price-move trigger</span></h1></div>
        </header>
        <main className="tender-body">{children}</main>
      </div>
    </div>
  );
}
