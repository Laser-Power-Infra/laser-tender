// Quotation and Cost > Price-move trigger: Firm quotations watched against the aluminium price (lib/priceMove.ts).
// Section 7 of the structure doc: any account holder opens a quotation here to see the full calculation; nothing is sent to them.
import Link from "next/link";
import { pool } from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { istToday } from "@/lib/mailIngest";
import { DEFAULT_RULES, DEFAULT_SOURCE, calculation, decide, itemMix, mixMove, readAlPrice, readRules, readSettings, selectQuotes, type Mail, type MixLine, type Quote, type Rules } from "@/lib/priceMove";
import { addDays } from "@/costing/pv";
import { FilterTable } from "@/components/FilterTable";
import { addQuoteAction, decideDraftAction, saveRulesAction, saveSettingsAction } from "@/actions/priceMove";

export const dynamic = "force-dynamic";

const PATH = "/quotations/price-move";
const n2 = (n: number | null | undefined) => (n == null ? "" : n.toLocaleString("en-IN", { maximumFractionDigits: 2 }));
const pctText = (m: number | null) => (m == null ? "" : `${m >= 0 ? "+" : ""}${(m * 100).toFixed(2)}%`);
const dmy = (d: string) => d.split("-").reverse().join("-");

interface Event { at: string; rev: number; kind: string; base_al: number; al_now: number; move_pct: number; rate_before: number; new_rate: number | null; discount_now: number | null; discount_total: number; message_ids: string; mail_error: string | null; status: string; approved_by: string | null }
interface Draft { id: number; quote_id: number; at: string; kind: string; move_pct: number; al_now: number; quotation_no: string; party_name: string; mails: Mail[] }
const pctOf = (f: number) => Math.round(f * 10000) / 100;

export default async function PriceMovePage({ searchParams }: { searchParams: Promise<{ id?: string; error?: string; ok?: string }> }) {
  const sp = await searchParams;
  const user = await getSessionUser();
  if (!user) return <Shell><p className="smartsheet-state-title" role="status">Sign in to see this page.</p></Shell>;

  const today = istToday();
  let quotes: Quote[] = [], events: Event[] = [], drafts: Draft[] = [], mix: MixLine[] = [], rules: Rules = DEFAULT_RULES, problem = "";
  let settings = DEFAULT_SOURCE, al: number | null = null, alDate = "", alError = "";
  try {
    settings = await readSettings(pool);
    rules = await readRules(pool);
    quotes = (await pool.query(selectQuotes())).rows;
    drafts = (await pool.query(`SELECT e.id, e.quote_id, e.at::text, e.kind, e.move_pct::float8, e.al_now::float8, e.mails, q.quotation_no, q.party_name
      FROM price_quote_event e JOIN price_quote q ON q.id = e.quote_id WHERE e.status = 'DRAFT' ORDER BY e.id`)).rows;
    if (sp.id) events = (await pool.query(`SELECT at::text, rev, kind, base_al::float8, al_now::float8, move_pct::float8, rate_before::float8, new_rate::float8,
      discount_now::float8, discount_total::float8, message_ids, mail_error, status, approved_by FROM price_quote_event WHERE quote_id = $1 ORDER BY id DESC`, [Number(sp.id)])).rows;
    const one = quotes.find(q => String(q.id) === sp.id);
    if (one) mix = await itemMix(pool, one.erp_code, one.bom_id, one.quote_date, today);
  } catch (err) {
    if (["42P01", "42703"].includes((err as { code?: string })?.code ?? "")) problem = "Not available yet: the price_quote tables are not deployed in this database (migrations 20261210130000, 20261211090000 and 20261212090000). Database says: " + (err as Error).message;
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
              Rules: rise of {pctOf(rules.trigger)}% or more withdraws and re-quotes; fall of {pctOf(rules.trigger)}% or more offers {pctOf(rules.discountShare)}% of the fall ({pctOf(1 - rules.discountShare)}% kept for negotiation);
              Firm quotations only, within validity and within {rules.lifeMonths} month(s) of the first quotation; a quotation stops once an ERP contract exists against its number.
              Mails go to the party, account holder{rules.cc ? ` and ${rules.cc}` : ""} in CC. <b>{rules.autoSend ? "Auto-send is ON: mails go without approval." : "Mails are drafts until an admin approves them."}</b>
            </p>
            <p style={{ fontSize: 13 }}>
              Price: <a href={settings.sheetUrl} target="_blank" rel="noreferrer">sheet</a>, tab {settings.tab}, column {settings.column}, newest dated row.
              Rate change per km = aluminium change (Rs/kg) × BOM aluminium kg/km × (1 + extra consumption + MFG + PROF) × (1 + Intt + Insp + TTR), starting from the last offer.
            </p>
            {user.role === "ADMIN" && (
              <form action={saveSettingsAction} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
                <label>Price sheet link<br /><input name="sheet_url" defaultValue={settings.sheetUrl} required className="tender-detail-input" style={{ width: 420 }} /></label>
                <label>Tab<br /><input name="tab" defaultValue={settings.tab} required className="tender-detail-input" /></label>
                <label>Column<br /><input name="column" defaultValue={settings.column} required className="tender-detail-input" /></label>
                <button type="submit" className="smartsheet-page-btn">Save price sheet</button>
              </form>
            )}
            {user.role === "ADMIN" && (
              <form action={saveRulesAction} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end", marginTop: 8 }}>
                <label>Trigger %<br /><input name="trigger" type="number" step="any" min="0" defaultValue={pctOf(rules.trigger)} required className="tender-detail-input" style={{ width: 90 }} /></label>
                <label>Discount share % of a fall<br /><input name="discount_share" type="number" step="any" min="0" max="100" defaultValue={pctOf(rules.discountShare)} required className="tender-detail-input" style={{ width: 90 }} /></label>
                <label>Life cycle (months)<br /><input name="life_months" type="number" step="1" min="1" defaultValue={rules.lifeMonths} required className="tender-detail-input" style={{ width: 90 }} /></label>
                <label>Always CC<br /><input name="cc" defaultValue={rules.cc} placeholder="name@laserpowerinfra.com" className="tender-detail-input" style={{ width: 260 }} /></label>
                <label><input name="auto_send" type="checkbox" defaultChecked={rules.autoSend} /> Auto-send (no approval)</label>
                <button type="submit" className="smartsheet-page-btn">Save rules</button>
              </form>
            )}
          </section>

          {drafts.length > 0 && (
            <section style={{ marginBottom: 16 }}>
              <h2 style={{ fontWeight: 600 }}>Drafts waiting for approval ({drafts.length})</h2>
              {drafts.map(d => (
                <details key={d.id} style={{ marginBottom: 8 }}>
                  <summary>{d.kind === "RISE" ? "Withdraw and re-quote" : "Discount"}: quotation {d.quotation_no} ({d.party_name}), aluminium {d.move_pct >= 0 ? "+" : ""}{n2(d.move_pct)}% at Rs {n2(d.al_now)}/kg (today {al == null ? "not available" : `Rs ${n2(al)}/kg`}), drafted {d.at.slice(0, 16)}</summary>
                  {d.mails.map(m => (
                    <pre key={m.ref} style={{ whiteSpace: "pre-wrap", border: "1px solid #ddd", padding: 8 }}>{`To: ${m.to}\nCc: ${m.cc}\nSubject: ${m.subject}\n\n${m.body}`}</pre>
                  ))}
                  {user.role === "ADMIN" ? (
                    <form action={decideDraftAction} style={{ display: "flex", gap: 8 }}>
                      <input type="hidden" name="event_id" value={d.id} />
                      <button type="submit" name="decision" value="approve" className="smartsheet-page-btn">Approve and send</button>
                      <button type="submit" name="decision" value="reject" className="smartsheet-page-btn">Reject</button>
                    </form>
                  ) : <p style={{ fontSize: 13 }}>An admin approves or rejects this draft.</p>}
                </details>
              ))}
            </section>
          )}

          {picked && <Query q={picked} al={al} today={today} events={events} rules={rules} mix={mix} />}

          <FilterTable title="Quotations" badge="Open a quotation for its full calculation."
            cols={["No", "Quotation no.", "Party", "Item", "Qty", "Basis", "Account holder", "First quotation", "Rev", "Quoted rate", "Valid till", "Base Al price", "Move now", "Discount offered", "Left for negotiation", "Trigger now"].map(label => ({ label }))}
            rows={quotes.map(q => {
              const c = calculation(q, al, rules.lifeMonths), d = al == null ? null : decide(q, al, today, rules);
              const text = [String(q.id), q.quotation_no, q.party_name, q.item, `${n2(q.quantity)} ${q.unit ?? ""}`.trim(), q.price_basis, q.account_name, dmy(q.first_quote_date), String(q.rev),
                n2(q.quoted_rate), dmy(q.validity_date), n2(q.base_al), pctText(c.move), n2(c.discountOffered), n2(c.leftForNegotiation),
                q.closed_reason ? `closed: ${q.closed_reason}` : d == null ? "" : d.kind === "NONE" ? d.reason : drafts.some(x => x.quote_id === q.id) ? "draft waiting for approval" : d.kind === "RISE" ? "rise: withdraw and re-quote on the next run" : "fall: discount on the next run"];
              return { text, cells: [<Link key="id" href={`${PATH}?id=${q.id}`}>{q.id}</Link>, ...text.slice(1)] };
            })} />

          <AddForm today={today} />
        </>
      )}
    </Shell>
  );
}

function Query({ q, al, today, events, rules, mix }: { q: Quote; al: number | null; today: string; events: Event[]; rules: Rules; mix: MixLine[] }) {
  const c = calculation(q, al, rules.lifeMonths), d = al == null ? null : decide(q, al, today, rules), mm = mixMove(mix);
  const mv = (l: MixLine) => (l.then == null || l.now == null ? null : (l.now - l.then) / l.then);
  const rows: [string, string][] = [
    ["Quotation no.", q.quotation_no], ["Party", `${q.party_name} (${q.party_email})`], ["Item", `${q.item}, ${n2(q.quantity)} ${q.unit ?? ""}`], ["Account holder", `${q.account_name} (${q.account_email})`],
    ["Price basis", q.price_basis], ["Revision", `${q.rev} dated ${dmy(q.quote_date)}, valid till ${dmy(q.validity_date)}`],
    ["Life cycle", `${dmy(q.first_quote_date)} to ${dmy(c.lifeCycleEnd)}`], ["Quoted rate (per km)", n2(q.quoted_rate)], ["Item", `${q.erp_code ?? "-"}${q.bom_id ? ` (BOM ${q.bom_id})` : " (price list)"}: aluminium ${n2(q.al_qty_per_unit)} kg/km`],
    ["Markup factor", `${q.markup_factor.toFixed(4)} (rate moves Rs ${n2(c.perRupee)}/km per Rs 1/kg of aluminium)`],
    ["Base price (aluminium)", n2(c.basePrice)], ["Current price (aluminium)", c.currentPrice == null ? "not available" : n2(c.currentPrice)],
    ["Price moved", `${pctText(c.move)}${c.rateChangeNow == null ? "" : ` (rate effect Rs ${n2(c.rateChangeNow)}/km)`}`], ["Status", q.closed_reason ? `closed: ${q.closed_reason}` : "open"], ["Discount already offered", n2(c.discountOffered)], ["Left for negotiation", n2(c.leftForNegotiation)],
    ["Net rate after discount", n2(c.netRate)], ["Next run", d == null ? "" : d.kind === "NONE" ? `nothing: ${d.reason}` : d.kind === "RISE" ? `withdraw and re-quote at ${n2(d.newRate)}` : `offer a further ${n2(d.discountNow)}`],
  ];
  return (
    <section style={{ marginBottom: 16 }}>
      <h2 style={{ fontWeight: 600 }}>Quotation {q.id}: full calculation</h2>
      <table><tbody>{rows.map(([k, v]) => <tr key={k}><th style={{ textAlign: "left", paddingRight: 16 }}>{k}</th><td>{v}</td></tr>)}</tbody></table>
      {mix.length > 0 && (
        <FilterTable title={`RM mix since ${dmy(q.quote_date)}: ${mm == null ? "no rates" : pctText(mm)}`}
          badge="Shown only: the trigger runs on aluminium. Rates from the costing's DAILY MKT CP (synced copy); a line with no rate is left out of the total."
          cols={["RM", "kg per km", "Rate then", "Rate now", "Move"].map(label => ({ label }))}
          rows={mix.map(l => ({ text: [l.rm_name, n2(l.kg), l.then == null ? "no rate" : n2(l.then), l.now == null ? "no rate" : `${n2(l.now)} (${dmy(l.now_date ?? "")})`, pctText(mv(l))] }))} />
      )}
      {events.length > 0 && (
        <FilterTable title="Triggers on this quotation" badge="Newest first."
          cols={["When", "Rev", "Trigger", "Base Al", "Al then", "Move %", "Rate before", "New rate", "Discount", "Total discount", "Mail", "Approved by"].map(label => ({ label }))}
          rows={events.map(e => ({ text: [e.at.slice(0, 16), String(e.rev), e.kind, n2(e.base_al), n2(e.al_now), n2(e.move_pct), n2(e.rate_before), n2(e.new_rate), n2(e.discount_now), n2(e.discount_total),
            e.mail_error ? `NOT ALL SENT: ${e.mail_error}` : e.status.toLowerCase(), e.approved_by ?? ""] }))} />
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
      <p style={{ fontSize: 13 }}>One line per item. The aluminium kg/km comes from the Circulars price list (as the costing), else from the BOM id; the aluminium price at quoting from the rate sheet for the quotation date. Markups as in the costing sheet (blank = 0).</p>
      <form action={addQuoteAction} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8, alignItems: "end" }}>
        {f("quotation_no", "ERP quotation no.", "text", { required: true })}
        {f("docket_no", "Docket no.")}
        {f("party_name", "Party name", "text", { required: true })}
        {f("party_email", "Party email", "email", { required: true })}
        {f("item", "Item", "text", { required: true })}
        {f("erp_code", "ERP item code", "text", { required: true, placeholder: "FA2900035" })}
        {f("bom_id", "BOM id (only if the item has no price-list weights)", "text", { placeholder: "U1-C0003-3626" })}
        {f("quantity", "Quantity (km)", "number", num)}
        {f("quoted_rate", "Quoted rate per km (last offer)", "number", num)}
        {f("quote_date", "Quotation date", "date", { required: true, defaultValue: today })}
        {f("validity_date", "Valid till (enquiry's validity, else 7 days)", "date", { required: true, defaultValue: addDays(today, 7) })}
        {f("extra", "Extra consumption %", "number", { step: "any", min: "0" })}
        {f("mfg", "MFG %", "number", { step: "any", min: "0", required: true })}
        {f("prof", "PROF %", "number", { step: "any", min: "0" })}
        {f("intt", "Intt %", "number", { step: "any", min: "0" })}
        {f("insp", "Insp %", "number", { step: "any", min: "0" })}
        {f("ttr", "TTR %", "number", { step: "any", min: "0" })}
        <label>Price basis<br />
          <select name="price_basis" className="tender-detail-input" defaultValue="FIRM"><option value="FIRM">Firm</option><option value="VARIABLE">Variable (PV): needs a base date in the docket, else Firm</option></select>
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
