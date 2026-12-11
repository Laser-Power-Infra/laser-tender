// Quotation price-move trigger (Deepak Goel, 10 Dec 2026, "Quotation Price-Move Trigger – App Structure"; Puja's answers 10 Dec 2026).
// Firm quotations only, within validity and within the life cycle (default one month) of the first quotation. Against the latest base aluminium price:
//  - rise >= trigger (default 2%): withdrawal mail + new quotation at the new price; the new price becomes the base.
//  - fall >= trigger: discount mail offering the discount share (default 20%) of the fresh fall; the rest kept for negotiation; the fallen price becomes the base.
// Trigger, discount share and life cycle are settings (app_setting), editable on the page.
// Guardrail (Asmita, 10 Dec 2026): mails are drafts until an admin (Puja) approves them; auto-send is a setting, off by default.
// While a quotation has a draft waiting, the run skips it. A rejected draft is not drafted again until the price moves the trigger from the rejected price.
// A quotation stops once an ERP contract exists against its quotation number (CONT DUMP); a lost order is not tracked.
// Mails go to the party with the account holder in CC, through the n8n workflow "Quotation price-move – send mail (laser-tender)".
//
// Rate change follows the costing logic (costing/engine.ts applyMarkups; checked on IT1064 / BOM U1-C0003-3626, 7-Dec-2026:
// RM cost 5,16,464.84 reproduced exactly with "Alumimium" at Rs 321/kg):
//   change in rate per unit = change in Al Rs/kg x Al kg per unit (BOM "Aluminium Wire Rod") x (1 + extra + MFG + PROF) x (1 + Intt + Insp + TTR)
// The new rate always starts from the last offer (quoted rate less any discount already offered).
// Mails never show aluminium prices: the party must not be able to work out the 80% kept for negotiation.
import type { Db } from "../sync/lib.ts";
import { inTransaction } from "../sync/lib.ts";
import { fetchTab, googleToken } from "../sync/gsheets_sync.ts";
import { addMonths, parseSheetDate } from "../costing/pv.ts";
import { DESIGN_RATE_TAB, RATE_TAB, priceListLayers } from "./costingRun.ts";

export interface Rules { trigger: number; discountShare: number; lifeMonths: number; autoSend: boolean; cc: string }
export const DEFAULT_RULES: Rules = { trigger: 0.02, discountShare: 0.2, lifeMonths: 1, autoSend: false, cc: "" };
const EPS = 1e-9; // a move of exactly 2% must trigger despite float rounding
export const STALE_DAYS = 4;   // the daily rate sheet skips Sundays and holidays; older than this, the run stops

export interface Quote {
  id: number; quotation_no: string; docket_no: string | null; erp_code: string | null; bom_id: string;
  party_name: string; party_email: string; item: string; quantity: number; unit: string | null;
  al_qty_per_unit: number; markup_factor: number; margin: number | null; price_basis: "FIRM" | "VARIABLE";
  account_name: string; account_email: string;
  first_quote_date: string; rev: number; quote_date: string; validity_date: string;   // dates as YYYY-MM-DD
  quoted_rate: number; quote_al: number; base_al: number; discount_offered: number; fall_total: number;
  closed_reason: string | null;
}

export type Decision =
  | { kind: "NONE"; reason: string; move: number }
  | { kind: "RISE"; move: number; newRate: number; newValidity: string }
  | { kind: "FALL"; move: number; freshFall: number; discountNow: number; discountTotal: number; fallTotal: number };

const round2 = (n: number) => Math.round(n * 100) / 100;
const dayMs = 86400000;
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / dayMs);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * dayMs).toISOString().slice(0, 10);

/** Life cycle end: months after the first quotation; 31 Jan + 1 month -> 28/29 Feb. */
export const lifeCycleEnd = (q: Pick<Quote, "first_quote_date">, months = 1) => addMonths(q.first_quote_date, months);

/** Markup multiplier of the costing sheet: (1 + extra consumption + MFG + PROF) x (1 + Intt + Insp + TTR), percentages as fractions. */
export const markupFactor = (p: { mfg: number; prof: number; intt: number; insp: number; ttr: number; extra?: number }) =>
  (1 + (p.extra ?? 0) + p.mfg + p.prof) * (1 + p.intt + p.insp + p.ttr);

/** Rupees of rate per unit for each rupee per kg the aluminium price moves. */
const perRupee = (q: Quote) => q.al_qty_per_unit * q.markup_factor;

/** What the rules say to do for this quotation at today's aluminium price. Pure: the run and the query page both use it. */
export function decide(q: Quote, alNow: number, today: string, r: Rules = DEFAULT_RULES): Decision {
  const move = (alNow - q.base_al) / q.base_al;
  if (q.closed_reason) return { kind: "NONE", reason: `closed: ${q.closed_reason}`, move };
  if (q.price_basis !== "FIRM") return { kind: "NONE", reason: "Variable (PV) quotation: not covered", move };
  if (today > q.validity_date) return { kind: "NONE", reason: "validity over", move };
  if (today > lifeCycleEnd(q, r.lifeMonths)) return { kind: "NONE", reason: `life cycle (${r.lifeMonths} month(s) from the first quotation) over`, move };
  if (move >= r.trigger - EPS) {
    // From the last offer (net of any discount), so a rise after a fall never re-quotes below the standing offer. Same validity period, from today.
    const newRate = round2(q.quoted_rate - q.discount_offered + (alNow - q.base_al) * perRupee(q));
    return { kind: "RISE", move, newRate, newValidity: addDays(today, days(q.quote_date, q.validity_date)) };
  }
  if (move <= -r.trigger + EPS) {
    const freshFall = round2((q.base_al - alNow) * perRupee(q)), discountNow = round2(freshFall * r.discountShare);
    return { kind: "FALL", move, freshFall, discountNow, discountTotal: round2(q.discount_offered + discountNow), fallTotal: round2(q.fall_total + freshFall) };
  }
  return { kind: "NONE", reason: `moved less than ${round2(r.trigger * 100)}% from the base price`, move };
}

/** The on-demand query (section 7): the full calculation for one quotation. */
export function calculation(q: Quote, alNow: number | null, lifeMonths = 1) {
  return {
    basePrice: q.base_al, currentPrice: alNow, move: alNow == null ? null : (alNow - q.base_al) / q.base_al,
    rateChangeNow: alNow == null ? null : round2((alNow - q.base_al) * perRupee(q)), perRupee: round2(perRupee(q)),
    discountOffered: q.discount_offered, leftForNegotiation: round2(q.fall_total - q.discount_offered),
    netRate: round2(q.quoted_rate - q.discount_offered), lifeCycleEnd: lifeCycleEnd(q, lifeMonths),
  };
}

// ---- mails ----
export interface Mail { to: string; cc: string; subject: string; body: string; ref: string }
const rs = (n: number) => `Rs ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (m: number) => `${(Math.abs(m) * 100).toFixed(2)}%`;
const dmy = (d: string) => d.split("-").reverse().join("-");
const per = (q: Quote) => `per ${q.unit || "unit"}`;
const sign = (q: Quote) => `\n\nRegards,\n${q.account_name}\nLaser Power & Infra Limited`;
const ref = (q: Quote) => `our quotation no. ${q.quotation_no} dated ${dmy(q.quote_date)}`;
const head = (q: Quote) => `Dear Sir/Madam,\n\nRef: ${ref(q)} for ${q.item}, quantity ${q.quantity} ${q.unit ?? ""}`.trimEnd() + ".";

/** `cc`: the always-CC setting (Pritikana), added to the account holder. */
export function mailsFor(q: Quote, d: Decision, today: string, cc = ""): Mail[] {
  const base = { to: q.party_email, cc: [q.account_email, cc].filter(Boolean).join(", ") };
  if (d.kind === "RISE") return [
    { ...base, ref: `quote-${q.id}-${q.rev}-withdraw`, subject: `Withdrawal of our quotation no. ${q.quotation_no} – ${q.item}`,
      body: `${head(q)}\n\nThe aluminium price has risen ${pct(d.move)} since this firm price quotation. We therefore withdraw this quotation at ${rs(round2(q.quoted_rate - q.discount_offered))} ${per(q)} with immediate effect.\n\nOur revised quotation follows in a separate mail.${sign(q)}` },
    { ...base, ref: `quote-${q.id}-${q.rev + 1}-new`, subject: `Revised quotation against our quotation no. ${q.quotation_no} – ${q.item}`,
      body: `Dear Sir/Madam,\n\nFurther to the withdrawal of ${ref(q)}, we are pleased to quote as below:\n\nItem: ${q.item}\nQuantity: ${q.quantity} ${q.unit ?? ""}\nRate: ${rs(d.newRate)} ${per(q)} (firm price), GST extra\nQuotation date: ${dmy(today)}\nValid till: ${dmy(d.newValidity)}\n\nAll other terms remain as in our earlier quotation.${sign(q)}` },
  ];
  if (d.kind === "FALL") return [
    { ...base, ref: `quote-${q.id}-${q.rev}-discount-${d.discountTotal}`, subject: `Price benefit on our quotation no. ${q.quotation_no} – ${q.item}`,
      body: `${head(q)}\n\nThe aluminium price has come down. We are glad to pass on a discount of ${rs(d.discountNow)} ${per(q)} on this quotation${q.discount_offered ? `, in addition to the ${rs(q.discount_offered)} ${per(q)} offered earlier` : ""}.\n\nQuoted rate: ${rs(q.quoted_rate)} ${per(q)}\nTotal discount: ${rs(d.discountTotal)} ${per(q)}\nNet rate: ${rs(round2(q.quoted_rate - d.discountTotal))} ${per(q)}, GST extra\nValid till: ${dmy(q.validity_date)}\n\nAll other terms remain unchanged.${sign(q)}` },
  ];
  return [];
}

/** POST one mail to the n8n workflow. Throws unless n8n says it was sent. */
export async function sendMail(m: Mail): Promise<string> {
  const url = process.env.N8N_QUOTE_MAIL_URL, key = process.env.N8N_QUOTE_MAIL_KEY;
  if (!url || !key) throw new Error("N8N_QUOTE_MAIL_URL / N8N_QUOTE_MAIL_KEY are not set");
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-quote-key": key }, body: JSON.stringify(m) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.ok) throw new Error(`n8n ${res.status}: ${JSON.stringify(out).slice(0, 200)}`);
  return String(out.messageId ?? "");
}

// ---- price source (section 2): Circulars, DAILY RM RATES, column "Alumimium" (Rs/kg), as the costing uses. Changeable on the page. ----
export const SETTING_SHEET = "price_move_sheet_url", SETTING_TAB = "price_move_tab", SETTING_COLUMN = "price_move_column";
export const DEFAULT_SOURCE = {
  sheetUrl: "https://docs.google.com/spreadsheets/d/1qATwj8rCRpyzpto_-ErKEbjKrEVEfAp0DLGJE7K47Go/edit",   // CIRCULARS in sync/sheets.config.json
  tab: "DAILY RM RATES", column: "Alumimium",   // the sheet's own spelling
};
export type PriceSource = typeof DEFAULT_SOURCE;

export async function readSettings(db: Db): Promise<PriceSource> {
  const { rows } = await db.query("SELECT key, value FROM app_setting WHERE key = ANY($1)", [[SETTING_SHEET, SETTING_TAB, SETTING_COLUMN]]);
  const get = (k: string, d: string) => rows.find(r => r.key === k)?.value || d;
  return { sheetUrl: get(SETTING_SHEET, DEFAULT_SOURCE.sheetUrl), tab: get(SETTING_TAB, DEFAULT_SOURCE.tab), column: get(SETTING_COLUMN, DEFAULT_SOURCE.column) };
}

export const sheetId = (url: string) => url.match(/\/spreadsheets\/d\/([\w-]+)/)?.[1] ?? (/^[\w-]{30,}$/.test(url.trim()) ? url.trim() : null);
const num = (v: unknown) => { const n = Number(String(v ?? "").replace(/[,₹\s]/g, "")); return String(v ?? "").trim() && Number.isFinite(n) && n > 0 ? n : null; };

/** Newest dated row on or before today with a price in the column. Grid = header row first, then one row per date. Pure, for the test. */
export function latestPrice(grid: unknown[][], column: string, today: string): { price: number; date: string } | null {
  const head = (grid[0] ?? []).map(h => String(h ?? "").trim());
  const di = head.indexOf("DATE"), ci = head.indexOf(column);
  if (di < 0 || ci < 0) return null;
  let best: { price: number; date: string } | null = null;
  for (const r of grid.slice(1)) {
    const date = parseSheetDate(String(r[di] ?? "")), price = num(r[ci]);
    if (date && price != null && date <= today && (!best || date > best.date)) best = { price, date };
  }
  return best;
}

/** Today's aluminium price, read live from the sheet. Throws when the column is missing or the newest rate is stale. */
export async function readAlPrice(db: Db, today: string): Promise<{ price: number; date: string }> {
  const s = await readSettings(db), id = sheetId(s.sheetUrl);
  if (!id) throw new Error("The price sheet link is not a Google Sheet link (Price-move page, settings)");
  const p = latestPrice(await fetchTab(await googleToken(), id, s.tab), s.column, today);
  if (!p) throw new Error(`No "${s.column}" price with a DATE in tab "${s.tab}"`);
  if (days(p.date, today) > STALE_DAYS) throw new Error(`Newest "${s.column}" price is from ${p.date}: older than ${STALE_DAYS} days, not used`);
  return p;
}

/** The price on a past date (the base of a new quotation), from the synced copy of the same sheet (rm_rate). */
export async function alPriceOn(db: Db, date: string): Promise<{ price: number; date: string } | null> {
  const s = await readSettings(db);
  const { rows } = await db.query(`SELECT rate::float8 AS price, rate_date::text AS date FROM rm_rate WHERE rm_name = $1 AND source_tab = $2 AND rate_date <= $3::date
    ORDER BY rate_date DESC LIMIT 1`, [s.column, s.tab, date]);
  return rows[0] ?? null;
}

// Aluminium materials of the Circulars price list (conductor and aluminium armour); the trigger follows the "Alumimium" price move.
export const AL_COLUMNS = ["Alumimium", "Alumimium Alloy", "AL-59", "AL-7", "AL-4", "Aluminium Round Wire", "Aluminium Flat Strip"];

/** Aluminium kg per km of an item from the price list, as the costing reads it (Puja: "refer costing sheet"); null when it has none. */
export async function priceListAluminium(db: Db, itemCode: string): Promise<{ kg: number; erpCode: string; columns: string[] } | null> {
  const al = (await priceListLayers(db, itemCode)).filter(l => AL_COLUMNS.some(c => c.toLowerCase() === l.rm_name.toLowerCase()));
  const kg = Math.round(al.reduce((a, l) => a + l.kg, 0) * 1e6) / 1e6;
  return kg > 0 ? { kg, erpCode: itemCode.trim().toUpperCase(), columns: al.map(l => l.rm_name) } : null;
}

/** Aluminium kg per km of a BOM in the BOM master (NON CHAIN BOM): the fallback when the item has no price-list weights. */
export async function bomAluminium(db: Db, bomId: string): Promise<{ kg: number; erpCode: string | null } | null> {
  const { rows } = await db.query(`SELECT sum(consumption)::float8 AS kg, min(erp_code) AS erp_code FROM non_chain_bom WHERE btrim(bom_id) = $1 AND rm_name = 'Aluminium Wire Rod'`, [bomId.trim()]);
  return rows[0]?.kg ? { kg: rows[0].kg, erpCode: rows[0].erp_code } : null;
}

// ---- order received: an ERP contract against the quotation number (TENDER_DUMP / CONT DUMP, as last synced) ----
export async function closeOrdered(db: Db): Promise<number> {
  const { rows } = await db.query(`UPDATE price_quote q SET closed_at = now(), updated_at = now(),
      closed_reason = 'ERP contract ' || (SELECT min(s.data->>'CONTRACT_NO') FROM sheet_snapshot s WHERE s.sheet_key = 'TENDER_DUMP' AND s.tab_name = 'CONT DUMP' AND upper(btrim(s.data->>'QUOTATION_NO')) = upper(btrim(q.quotation_no)))
    WHERE q.closed_at IS NULL AND EXISTS (SELECT 1 FROM sheet_snapshot s WHERE s.sheet_key = 'TENDER_DUMP' AND s.tab_name = 'CONT DUMP'
      AND upper(btrim(s.data->>'QUOTATION_NO')) = upper(btrim(q.quotation_no)))
    RETURNING q.id`);
  return rows.length;
}

// ---- the scheduled run ----
const QUOTE_COLS = `id, quotation_no, docket_no, erp_code, bom_id, party_name, party_email, item, quantity::float8, unit, al_qty_per_unit::float8,
  markup_factor::float8, margin::float8, price_basis, account_name, account_email, first_quote_date::text, rev, quote_date::text, validity_date::text,
  quoted_rate::float8, quote_al::float8, base_al::float8, discount_offered::float8, fall_total::float8, closed_reason`;
export const selectQuotes = (where = "TRUE") => `SELECT ${QUOTE_COLS} FROM price_quote WHERE ${where} ORDER BY id DESC`;

// ---- rules (settings): trigger %, discount share %, life cycle months, auto-send, always-CC. Defaults are Deepak's. ----
export const RULE_KEYS = { trigger: "price_move_trigger_pct", discountShare: "price_move_discount_pct", lifeMonths: "price_move_life_months", autoSend: "price_move_auto_send", cc: "price_move_cc" } as const;

export async function readRules(db: Db): Promise<Rules> {
  const { rows } = await db.query("SELECT key, value FROM app_setting WHERE key = ANY($1)", [Object.values(RULE_KEYS)]);
  const get = (k: string) => String(rows.find(r => r.key === k)?.value ?? "").trim();
  const n = (k: string) => { const v = Number(get(k)); return get(k) && Number.isFinite(v) && v > 0 ? v : null; };
  return {
    trigger: (n(RULE_KEYS.trigger) ?? DEFAULT_RULES.trigger * 100) / 100, discountShare: (n(RULE_KEYS.discountShare) ?? DEFAULT_RULES.discountShare * 100) / 100,
    lifeMonths: Math.round(n(RULE_KEYS.lifeMonths) ?? DEFAULT_RULES.lifeMonths), autoSend: get(RULE_KEYS.autoSend) === "on", cc: get(RULE_KEYS.cc),
  };
}

// ---- the scheduled run ----
export interface RunResult { alPrice: number; priceDate: string; closed: number; checked: number; drafts: number; rises: number; falls: number; errors: string[] }
/** What a draft stores so that approval applies exactly what was drafted. */
type Stored = Exclude<Decision, { kind: "NONE" }> & { day: string };

/** Sends the mails in order. Throws if the first fails (nothing went); a later failure is returned, since the withdrawal already went. */
async function sendAll(mails: Mail[], send: (m: Mail) => Promise<string>): Promise<{ sent: string[]; mailError: string | null }> {
  const sent: string[] = [];
  for (const m of mails) {
    try { sent.push(await send(m)); }
    catch (e) { if (!sent.length) throw e; return { sent, mailError: `${m.subject}: ${e instanceof Error ? e.message : e}` }; }
  }
  return { sent, mailError: null };
}

/** Re-base the quotation once its mails went. */
async function applyDecision(db: Db, id: number, d: Stored, al: number) {
  if (d.kind === "RISE") await db.query(`UPDATE price_quote SET rev = rev + 1, quote_date = $2, validity_date = $3, quoted_rate = $4, quote_al = $5, base_al = $5,
      discount_offered = 0, fall_total = 0, updated_at = now() WHERE id = $1`, [id, d.day, d.newValidity, d.newRate, al]);
  else await db.query("UPDATE price_quote SET base_al = $2, discount_offered = $3, fall_total = $4, updated_at = now() WHERE id = $1", [id, al, d.discountTotal, d.fallTotal]);
}

/** Check every covered quotation once. Drafts by default; sends only when auto-send is on. `db` must be one connection. */
export async function runPriceMove(db: Db, today: string, alNow?: { price: number; date: string }, send = sendMail, rules?: Rules): Promise<RunResult> {
  const r = rules ?? await readRules(db);
  const { price: al, date: priceDate } = alNow ?? await readAlPrice(db, today);
  const closed = await closeOrdered(db);
  const { rows: ids } = await db.query(`SELECT id FROM price_quote q WHERE closed_at IS NULL AND price_basis = 'FIRM' AND validity_date >= $1::date
    AND first_quote_date >= ($1::date - make_interval(months => $2::int))
    AND NOT EXISTS (SELECT 1 FROM price_quote_event e WHERE e.quote_id = q.id AND e.status = 'DRAFT')`, [today, r.lifeMonths]);
  const res: RunResult = { alPrice: al, priceDate, closed, checked: ids.length, drafts: 0, rises: 0, falls: 0, errors: [] };
  for (const { id } of ids) {
    try {
      await inTransaction(db, async () => {
        // the row lock keeps two overlapping runs from acting on the same move twice
        const q: Quote | undefined = (await db.query(`${selectQuotes("id = $1")} FOR UPDATE`, [id])).rows[0];
        if (!q) return;
        const d = decide(q, al, today, r);
        if (d.kind === "NONE") return;
        const rejected = (await db.query(`SELECT al_now::float8 FROM price_quote_event WHERE quote_id = $1 AND rev = $2 AND base_al = $3 AND status = 'REJECTED'
          ORDER BY id DESC LIMIT 1`, [q.id, q.rev, q.base_al])).rows[0];
        if (rejected && Math.abs(al - rejected.al_now) / rejected.al_now < r.trigger - EPS) return;
        const mails = mailsFor(q, d, today, r.cc), stored: Stored = { ...d, day: today };
        let sent: string[] = [], mailError: string | null = null;
        if (r.autoSend) ({ sent, mailError } = await sendAll(mails, send));
        await db.query(`INSERT INTO price_quote_event (quote_id, rev, kind, base_al, al_now, move_pct, rate_before, new_rate, discount_now, discount_total, message_ids, mail_error,
            status, mails, decision, approved_by, approved_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, CASE WHEN $16::text IS NULL THEN NULL ELSE now() END)`,
          [q.id, q.rev, d.kind, q.base_al, al, round2(d.move * 100), q.quoted_rate, d.kind === "RISE" ? d.newRate : null,
           d.kind === "FALL" ? d.discountNow : null, d.kind === "FALL" ? d.discountTotal : q.discount_offered, sent.join(","), mailError,
           r.autoSend ? "SENT" : "DRAFT", JSON.stringify(mails), JSON.stringify(stored), r.autoSend ? "auto" : null]);
        if (!r.autoSend) { res.drafts++; return; }
        await applyDecision(db, q.id, stored, al);
        if (d.kind === "RISE") res.rises++; else res.falls++;
        if (mailError) res.errors.push(`quotation ${q.id}: ${mailError}`);
      });
    } catch (e) {
      res.errors.push(`quotation ${id}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return res;
}

// ---- approval (an admin: Puja). `db` must be one connection. ----
/** Sends the drafted mails as they are, then re-bases the quotation. Returns a mail error when only the withdrawal went. */
export async function approveDraft(db: Db, eventId: number, by: string, today: string, send = sendMail): Promise<string | null> {
  const r = await readRules(db);
  return inTransaction(db, async () => {
    const e = (await db.query(`SELECT quote_id, rev, al_now::float8, mails, decision FROM price_quote_event WHERE id = $1 AND status = 'DRAFT' FOR UPDATE`, [eventId])).rows[0];
    if (!e) throw new Error("This draft is no longer waiting for approval");
    const q: Quote = (await db.query(`${selectQuotes("id = $1")} FOR UPDATE`, [e.quote_id])).rows[0];
    if (q.closed_reason) throw new Error(`Quotation ${q.quotation_no} is closed (${q.closed_reason}): reject this draft`);
    if (q.rev !== e.rev) throw new Error(`Quotation ${q.quotation_no} has changed since this draft: reject it`);
    if (today > q.validity_date || today > lifeCycleEnd(q, r.lifeMonths)) throw new Error(`Quotation ${q.quotation_no} is past its validity or life cycle: reject this draft`);
    const { sent, mailError } = await sendAll(e.mails, send);
    await db.query(`UPDATE price_quote_event SET status = 'SENT', message_ids = $2, mail_error = $3, approved_by = $4, approved_at = now() WHERE id = $1`,
      [eventId, sent.join(","), mailError, by]);
    await applyDecision(db, q.id, e.decision, e.al_now);
    return mailError;
  });
}

export async function rejectDraft(db: Db, eventId: number, by: string): Promise<void> {
  const { rows } = await db.query(`UPDATE price_quote_event SET status = 'REJECTED', approved_by = $2, approved_at = now() WHERE id = $1 AND status = 'DRAFT' RETURNING id`, [eventId, by]);
  if (!rows.length) throw new Error("This draft is no longer waiting for approval");
}

// ---- RM mix (shown only; the trigger runs on aluminium): each BOM line's rate then and now from the costing's rate tab ----
export interface MixLine { rm_name: string; kg: number; then: number | null; now: number | null; now_date?: string | null }

/** RM mix of an item: its price-list layers at DAILY RM RATES (as the costing), else its BOM at DAILY MKT CP. */
export async function itemMix(db: Db, erpCode: string | null, bomId: string, then: string, now: string): Promise<MixLine[]> {
  const layers = erpCode ? await priceListLayers(db, erpCode) : [];
  if (!layers.length) return bomId.trim() ? rmMix(db, bomId, then, now) : [];
  const rate = (p: string, col = "rate::float8") => `(SELECT ${col} FROM rm_rate r WHERE r.source_tab = $1 AND r.rate_date <= ${p}::date
    AND lower(regexp_replace(btrim(r.rm_name), '\\s+', ' ', 'g')) = lower(regexp_replace(btrim(l.rm_name), '\\s+', ' ', 'g')) ORDER BY r.rate_date DESC LIMIT 1)`;
  return (await db.query(`SELECT l.rm_name, l.kg::float8 AS kg, ${rate("$2")} AS then, ${rate("$3")} AS now, ${rate("$3", "r.rate_date::text")} AS now_date
    FROM jsonb_to_recordset($4::jsonb) AS l(rm_name text, kg numeric) ORDER BY l.kg DESC`, [DESIGN_RATE_TAB, then, now, JSON.stringify(layers)])).rows;
}

export async function rmMix(db: Db, bomId: string, then: string, now: string): Promise<MixLine[]> {
  const rate = (p: string, col = "rate::float8") => `(SELECT ${col} FROM rm_rate r WHERE r.source_tab = $2 AND r.rate_date <= ${p}::date
    AND lower(regexp_replace(btrim(r.rm_name), '\\s+', ' ', 'g')) = lower(regexp_replace(btrim(b.rm_name), '\\s+', ' ', 'g')) ORDER BY r.rate_date DESC LIMIT 1)`;
  return (await db.query(`SELECT b.rm_name, b.consumption::float8 AS kg, ${rate("$3")} AS then, ${rate("$4")} AS now, ${rate("$4", "r.rate_date::text")} AS now_date
    FROM non_chain_bom b WHERE btrim(b.bom_id) = $1 ORDER BY b.consumption DESC`, [bomId.trim(), RATE_TAB, then, now])).rows;
}

/** Move of the whole RM cost per unit, over the lines with both rates; null when none has. */
export function mixMove(lines: MixLine[]): number | null {
  const ok = lines.filter(l => l.then != null && l.now != null);
  const a = ok.reduce((t, l) => t + l.kg * l.then!, 0), b = ok.reduce((t, l) => t + l.kg * l.now!, 0);
  return a > 0 ? (b - a) / a : null;
}
