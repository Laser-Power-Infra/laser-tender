"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { pool } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { SETTING_CELL, SETTING_SHEET, sheetId } from "@/lib/priceMove";

const PATH = "/quotations/price-move";
const back = (msg: string, ok = false): never => redirect(`${PATH}?${ok ? "ok" : "error"}=${encodeURIComponent(msg)}`);
const email = (v: FormDataEntryValue | null) => { const s = String(v ?? "").trim().toLowerCase(); return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(s) ? s : null; };
const pos = (v: FormDataEntryValue | null) => { const n = Number(String(v ?? "").replace(/,/g, "")); return Number.isFinite(n) && n > 0 ? n : null; };
const date = (v: FormDataEntryValue | null) => { const s = String(v ?? ""); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; };

/** Record a quotation (section 1). Any signed-in user: marketing enters their own quotations. */
export async function addQuoteAction(f: FormData) {
  const user = await requireUser();
  const text = (k: string) => String(f.get(k) ?? "").trim();
  const v = {
    party_name: text("party_name"), party_email: email(f.get("party_email")), item: text("item"), quantity: pos(f.get("quantity")), unit: text("unit") || null,
    quoted_rate: pos(f.get("quoted_rate")), al: pos(f.get("al_price")), al_qty: pos(f.get("al_qty_per_unit")),
    quote_date: date(f.get("quote_date")), validity_date: date(f.get("validity_date")), margin: f.get("margin") ? Number(f.get("margin")) : null,
    basis: text("price_basis"), account_name: text("account_name"), account_email: email(f.get("account_email")),
  };
  const bad = Object.entries(v).filter(([k, x]) => !["unit", "margin"].includes(k) && (x === null || x === "")).map(([k]) => k.replace(/_/g, " "));
  if (bad.length) back(`Missing or invalid: ${bad.join(", ")}`);
  if (v.margin !== null && !Number.isFinite(v.margin)) back("Margin must be a number");
  if (!["FIRM", "VARIABLE"].includes(v.basis)) back("Price basis must be Firm or Variable");
  if (v.validity_date! < v.quote_date!) back("Validity date is before the quotation date");
  let id = 0;
  try {
    const { rows } = await pool.query(`INSERT INTO price_quote (party_name, party_email, item, quantity, unit, al_qty_per_unit, margin, price_basis, account_name, account_email,
        first_quote_date, quote_date, validity_date, quoted_rate, quote_al, base_al, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11, $12, $13, $14, $14, $15) RETURNING id`,
      [v.party_name, v.party_email, v.item, v.quantity, v.unit, v.al_qty, v.margin, v.basis, v.account_name, v.account_email, v.quote_date, v.validity_date, v.quoted_rate, v.al, user.email]);
    id = rows[0].id;
  } catch (err) {
    if ((err as { code?: string })?.code === "42P01") back("Not available yet: the price_quote table is not deployed in this database.");
    throw err;
  }
  revalidatePath(PATH);
  redirect(`${PATH}?id=${id}`);
}

/** The price sheet link and the cell holding the aluminium price (section 2). Admins only. */
export async function saveSettingsAction(f: FormData) {
  const user = await requireUser();
  if (user.role !== "ADMIN") back("Only an admin can change the price sheet");
  const url = String(f.get("sheet_url") ?? "").trim(), cell = String(f.get("cell") ?? "").trim();
  if (!sheetId(url)) back("That is not a Google Sheet link");
  if (!/^('[^']+'|[^!']+)!\$?[A-Z]{1,3}\$?\d+$/.test(cell)) back("Cell must look like 'Tab name'!B2");
  for (const [k, val] of [[SETTING_SHEET, url], [SETTING_CELL, cell]])
    await pool.query("INSERT INTO app_setting (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [k, val]);
  revalidatePath(PATH);
  back("Price sheet saved", true);
}
