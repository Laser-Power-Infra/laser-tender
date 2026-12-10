// Quotation price-move trigger (Deepak Goel, 10 Dec 2026, "Quotation Price-Move Trigger – App Structure").
// Firm quotations only, within validity and within one month of the first quotation. Against the latest base aluminium price:
//  - rise >= 2%: withdrawal mail + new quotation at the new price; the new price becomes the base.
//  - fall >= 2%: discount mail offering 20% of the fresh fall; 80% kept for negotiation; the fallen price becomes the base.
// Mails go to the party with the account holder in CC, through the n8n workflow "Quotation price-move – send mail (laser-tender)".
// The doc gives no formula from aluminium price to quoted rate, so each quotation stores its aluminium quantity per unit:
// rate change = aluminium price change x that quantity (the doc's own example: a Rs 100 fall offers Rs 20).
// Mails never show aluminium prices: the party must not be able to work out the 80% kept for negotiation.
import type { Db } from "../sync/lib.ts";
import { inTransaction } from "../sync/lib.ts";
import { googleToken } from "../sync/gsheets_sync.ts";

export const RISE_TRIGGER = 0.02, FALL_TRIGGER = 0.02, DISCOUNT_SHARE = 0.2;
const EPS = 1e-9; // a move of exactly 2% must trigger despite float rounding

export interface Quote {
  id: number; party_name: string; party_email: string; item: string; quantity: number; unit: string | null;
  al_qty_per_unit: number; margin: number | null; price_basis: "FIRM" | "VARIABLE";
  account_name: string; account_email: string;
  first_quote_date: string; rev: number; quote_date: string; validity_date: string;   // dates as YYYY-MM-DD
  quoted_rate: number; quote_al: number; base_al: number; discount_offered: number; fall_total: number;
}

export type Decision =
  | { kind: "NONE"; reason: string; move: number }
  | { kind: "RISE"; move: number; newRate: number; newValidity: string }
  | { kind: "FALL"; move: number; freshFall: number; discountNow: number; discountTotal: number; fallTotal: number };

const round2 = (n: number) => Math.round(n * 100) / 100;
const dayMs = 86400000;
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / dayMs);
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * dayMs).toISOString().slice(0, 10);

/** One calendar month later; 31 Jan -> 28/29 Feb, not 3 Mar. */
export function addMonth(d: string): string {
  const [y, m, day] = d.split("-").map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, last))).toISOString().slice(0, 10);
}
export const lifeCycleEnd = (q: Pick<Quote, "first_quote_date">) => addMonth(q.first_quote_date);

/** What the rules say to do for this quotation at today's aluminium price. Pure: the run and the query page both use it. */
export function decide(q: Quote, alNow: number, today: string): Decision {
  const move = (alNow - q.base_al) / q.base_al;
  if (q.price_basis !== "FIRM") return { kind: "NONE", reason: "Variable (PV) quotation: not covered", move };
  if (today > q.validity_date) return { kind: "NONE", reason: "validity over", move };
  if (today > lifeCycleEnd(q)) return { kind: "NONE", reason: "life cycle (one month from the first quotation) over", move };
  if (move >= RISE_TRIGGER - EPS) {
    // From the net rate on offer, so a rise after a fall never re-quotes below the standing offer. Same validity period, counted from today.
    const newRate = round2(q.quoted_rate - q.discount_offered + (alNow - q.base_al) * q.al_qty_per_unit);
    return { kind: "RISE", move, newRate, newValidity: addDays(today, days(q.quote_date, q.validity_date)) };
  }
  if (move <= -FALL_TRIGGER + EPS) {
    const freshFall = round2((q.base_al - alNow) * q.al_qty_per_unit), discountNow = round2(freshFall * DISCOUNT_SHARE);
    return { kind: "FALL", move, freshFall, discountNow, discountTotal: round2(q.discount_offered + discountNow), fallTotal: round2(q.fall_total + freshFall) };
  }
  return { kind: "NONE", reason: "moved less than 2% from the base price", move };
}

/** The on-demand query (section 7): the full calculation for one quotation. */
export function calculation(q: Quote, alNow: number | null) {
  return {
    basePrice: q.base_al, currentPrice: alNow, move: alNow == null ? null : (alNow - q.base_al) / q.base_al,
    discountOffered: q.discount_offered, leftForNegotiation: round2(q.fall_total - q.discount_offered),
    netRate: round2(q.quoted_rate - q.discount_offered), lifeCycleEnd: lifeCycleEnd(q),
  };
}

// ---- mails ----
export interface Mail { to: string; cc: string; subject: string; body: string; ref: string }
const rs = (n: number) => `Rs ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const pct = (m: number) => `${(Math.abs(m) * 100).toFixed(2)}%`;
const dmy = (d: string) => d.split("-").reverse().join("-");
const per = (q: Quote) => `per ${q.unit || "unit"}`;
const sign = (q: Quote) => `\n\nRegards,\n${q.account_name}\nLaser Power & Infra Limited`;
const head = (q: Quote) => `Dear Sir/Madam,\n\nRef: our quotation dated ${dmy(q.quote_date)} for ${q.item}, quantity ${q.quantity} ${q.unit ?? ""}`.trimEnd() + ".";

export function mailsFor(q: Quote, d: Decision, today: string): Mail[] {
  const base = { to: q.party_email, cc: q.account_email };
  if (d.kind === "RISE") return [
    { ...base, ref: `quote-${q.id}-${q.rev}-withdraw`, subject: `Withdrawal of our quotation dated ${dmy(q.quote_date)} – ${q.item}`,
      body: `${head(q)}\n\nThe aluminium price has risen ${pct(d.move)} since this firm price quotation. We therefore withdraw this quotation at ${rs(round2(q.quoted_rate - q.discount_offered))} ${per(q)} with immediate effect.\n\nOur revised quotation follows in a separate mail.${sign(q)}` },
    { ...base, ref: `quote-${q.id}-${q.rev + 1}-new`, subject: `Revised quotation – ${q.item}`,
      body: `Dear Sir/Madam,\n\nFurther to the withdrawal of our quotation dated ${dmy(q.quote_date)}, we are pleased to quote as below:\n\nItem: ${q.item}\nQuantity: ${q.quantity} ${q.unit ?? ""}\nRate: ${rs(d.newRate)} ${per(q)} (firm price)\nQuotation date: ${dmy(today)}\nValid till: ${dmy(d.newValidity)}\n\nAll other terms remain as in our earlier quotation.${sign(q)}` },
  ];
  if (d.kind === "FALL") return [
    { ...base, ref: `quote-${q.id}-${q.rev}-discount-${d.discountTotal}`, subject: `Price benefit on our quotation dated ${dmy(q.quote_date)} – ${q.item}`,
      body: `${head(q)}\n\nThe aluminium price has come down. We are glad to pass on a discount of ${rs(d.discountNow)} ${per(q)} on this quotation${q.discount_offered ? `, in addition to the ${rs(q.discount_offered)} ${per(q)} offered earlier` : ""}.\n\nQuoted rate: ${rs(q.quoted_rate)} ${per(q)}\nTotal discount: ${rs(d.discountTotal)} ${per(q)}\nNet rate: ${rs(round2(q.quoted_rate - d.discountTotal))} ${per(q)}\nValid till: ${dmy(q.validity_date)}\n\nAll other terms remain unchanged.${sign(q)}` },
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

// ---- price source (section 2): the sheet link and cell are settings in app_setting ----
export const SETTING_SHEET = "price_move_sheet_url", SETTING_CELL = "price_move_al_cell";

export async function readSettings(db: Db): Promise<{ sheetUrl: string; cell: string }> {
  const { rows } = await db.query("SELECT key, value FROM app_setting WHERE key = ANY($1)", [[SETTING_SHEET, SETTING_CELL]]);
  const get = (k: string) => rows.find(r => r.key === k)?.value ?? "";
  return { sheetUrl: get(SETTING_SHEET), cell: get(SETTING_CELL) };
}

export const sheetId = (url: string) => url.match(/\/spreadsheets\/d\/([\w-]+)/)?.[1] ?? (/^[\w-]{30,}$/.test(url.trim()) ? url.trim() : null);

/** The current aluminium price from the configured sheet cell. */
export async function readAlPrice(db: Db): Promise<number> {
  const { sheetUrl, cell } = await readSettings(db);
  const id = sheetId(sheetUrl);
  if (!id || !cell) throw new Error("Price sheet link or cell is not set (Price-move page, settings)");
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${encodeURIComponent(cell)}?valueRenderOption=UNFORMATTED_VALUE`,
    { headers: { Authorization: `Bearer ${await googleToken()}` } });
  if (!res.ok) throw new Error(`Google Sheets ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const v = Number(String((await res.json()).values?.[0]?.[0] ?? "").replace(/[,₹\s]/g, ""));
  if (!Number.isFinite(v) || v <= 0) throw new Error(`Cell ${cell} does not hold a price`);
  return v;
}

// ---- the scheduled run ----
const QUOTE_COLS = `id, party_name, party_email, item, quantity::float8, unit, al_qty_per_unit::float8, margin::float8, price_basis, account_name, account_email,
  first_quote_date::text, rev, quote_date::text, validity_date::text, quoted_rate::float8, quote_al::float8, base_al::float8, discount_offered::float8, fall_total::float8`;
export const selectQuotes = (where = "TRUE") => `SELECT ${QUOTE_COLS} FROM price_quote WHERE ${where} ORDER BY id DESC`;

export interface RunResult { alPrice: number; checked: number; rises: number; falls: number; errors: string[] }

/** Check every covered quotation once. A quotation whose mail fails is left as it was and retried on the next run. `db` must be one connection. */
export async function runPriceMove(db: Db, today: string, alNow?: number, send = sendMail): Promise<RunResult> {
  const al = alNow ?? await readAlPrice(db);
  const { rows: ids } = await db.query("SELECT id FROM price_quote WHERE price_basis = 'FIRM' AND validity_date >= $1::date AND first_quote_date >= ($1::date - interval '1 month')", [today]);
  const res: RunResult = { alPrice: al, checked: ids.length, rises: 0, falls: 0, errors: [] };
  for (const { id } of ids) {
    try {
      await inTransaction(db, async () => {
        // the row lock keeps two overlapping runs from mailing the same move twice
        const q: Quote | undefined = (await db.query(`${selectQuotes("id = $1")} FOR UPDATE`, [id])).rows[0];
        if (!q) return;
        const d = decide(q, al, today);
        if (d.kind === "NONE") return;
        const mails = mailsFor(q, d, today);
        const sent: string[] = [];
        let mailError: string | null = null;
        for (const m of mails) {
          try { sent.push(await send(m)); }
          catch (e) { if (!sent.length) throw e; mailError = `${m.subject}: ${e instanceof Error ? e.message : e}`; break; }   // withdrawal already went: record it, flag the rest
        }
        await db.query(`INSERT INTO price_quote_event (quote_id, rev, kind, base_al, al_now, move_pct, rate_before, new_rate, discount_now, discount_total, message_ids, mail_error)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
          [q.id, q.rev, d.kind, q.base_al, al, round2(d.move * 100), q.quoted_rate, d.kind === "RISE" ? d.newRate : null,
           d.kind === "FALL" ? d.discountNow : null, d.kind === "FALL" ? d.discountTotal : q.discount_offered, sent.join(","), mailError]);
        if (d.kind === "RISE") {
          await db.query(`UPDATE price_quote SET rev = rev + 1, quote_date = $2, validity_date = $3, quoted_rate = $4, quote_al = $5, base_al = $5,
            discount_offered = 0, fall_total = 0, updated_at = now() WHERE id = $1`, [q.id, today, d.newValidity, d.newRate, al]);
          res.rises++;
        } else {
          await db.query("UPDATE price_quote SET base_al = $2, discount_offered = $3, fall_total = $4, updated_at = now() WHERE id = $1", [q.id, al, d.discountTotal, d.fallTotal]);
          res.falls++;
        }
        if (mailError) res.errors.push(`quotation ${q.id}: ${mailError}`);
      });
    } catch (e) {
      res.errors.push(`quotation ${id}: ${e instanceof Error ? e.message : e}`);
    }
  }
  return res;
}
