// Laser logistics (Puja's developer guides 00 and 01, 1 Dec 2026): pure rules over the ERP tables served by lib/sfgApi.ts.
// Dates are ISO calendar dates ("2026-12-04"). Sales side only: purchase terms have no source yet (guide 15, gap 3).
import type { SfgRow } from "./sfgApi.ts";

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const num = (v: string | null | undefined) => Number(v ?? 0) || 0;
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
export const isoDate = (v: string | null | undefined) => (v ? v.slice(0, 10) : "");
export const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);

/** Who books the truck, from the contract's FREIGHT_BASIS (guide 00 Â§5.2, sales rows; still PROPOSED by Puja). */
export function whoArranges(freightBasis: string | null | undefined): string {
  const b = (freightBasis ?? "").trim().toUpperCase();
  if (b.startsWith("FOR")) return "Laser";
  if (b === "EX" || b.startsWith("EX-") || b.startsWith("EX ")) return "Customer (track pickup)";
  if (b === "CIF") return "Export";
  return b ? `Unknown (${b})` : "Unknown";
}

/** ORDER_PLAN_SCH "28-FEB-25-25.7,30-APR-25-94.238" -> [{date, qty}] sorted by date. */
export function parseSchedule(sch: string | null | undefined): { date: string; qty: number }[] {
  const out = [...(sch ?? "").matchAll(/(\d{1,2})-([A-Z]{3})-(\d{2})-([\d.]+)/gi)]
    .filter(m => MONTHS.includes(m[2].toUpperCase()))
    .map(m => ({ date: iso(2000 + Number(m[3]), MONTHS.indexOf(m[2].toUpperCase()) + 1, Number(m[1])), qty: Number(m[4]) }));
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** The next delivery date not yet covered by what is billed. Falls back to "WITHIN dd-mm-yyyy" in DELIVERY_TERMS. */
export function nextDue(sch: string | null | undefined, billed: number, deliveryTerms: string | null | undefined): string | null {
  const lots = parseSchedule(sch);
  let cum = 0;
  for (const l of lots) { cum += l.qty; if (cum > billed + 1e-6) return l.date; }
  if (lots.length) return lots[lots.length - 1].date;
  const m = /(\d{1,2})[-./](\d{1,2})[-./](\d{4})/.exec(deliveryTerms ?? "");
  return m ? iso(Number(m[3]), Number(m[2]), Number(m[1])) : null;
}

// shortcut: in-transit and off days default to 0 (no route table yet); upgrade when Puja gives in-transit days per route.
/** guide 00 Â§5.2: latest_booking_date = delivery_date - intransit_days - off_days - buffer_days. */
export const latestBookingDate = (due: string, intransitDays = 0, offDays = 0, bufferDays = 1) => addDays(due, -(intransitDays + offDays + bufferDays));

const byKey = (rows: SfgRow[], key: (r: SfgRow) => string) => new Map(rows.map(r => [key(r), r]));

/** "4-Jun-2025" / "3-Dec-26" (the truck sheet's REQUIREMENT DATE) -> ISO, or "" when unreadable. */
export function parseDmy(v: string | null | undefined): string {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{2}|\d{4})$/.exec((v ?? "").trim());
  const mon = m ? MONTHS.indexOf(m[2].toUpperCase()) : -1;
  return m && mon >= 0 ? iso(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), mon + 1, Number(m[1])) : "";
}

type SheetRow = Record<string, string>;
/** Sheet headers carry line breaks ("TRUCK TYPE\n(ERP)"): look columns up with whitespace collapsed. */
const cols = (d: SheetRow) => { const o: SheetRow = {}; for (const [k, v] of Object.entries(d)) o[k.replace(/\s+/g, " ").trim()] = v; return o; };

export interface Requisition { company: string; reqNo: string; loading: string; unloading: string; trucks: string; truckType: string; urgency: string; status: string;
  reqDate: string; reqDateText: string; requisitionBy: string; diNos: string[]; party: string; items: string; drums: string; weightMt: string; fo: string }
/** MERGE ALL REQUIREMENT rows of the truck sheet; FO from the row itself or from REQ VS FREIGHT ORDER (first column = REQ NO). */
export function requisitions(merge: SheetRow[], reqVsFo: SheetRow[]): Requisition[] {
  const foByReq = new Map<string, string>();
  for (const r of reqVsFo) { const c = cols(r), req = (c.b ?? "").trim(); if (req && c["FO NO"]) foByReq.set(req, [foByReq.get(req), c["FO NO"].trim()].filter(Boolean).join(", ")); }
  return merge.map(cols).filter(c => c["REQ NO"]).map(c => ({
    company: c.col_1 ?? "", reqNo: c["REQ NO"].trim(), loading: c["LOADING AREA(ERP)"] ?? "", unloading: c["UNLOADING AREA (ERP)"] ?? "",
    trucks: c["NO OF TRUCKS"] ?? "", truckType: c["TRUCK TYPE (ERP)"] ?? "", urgency: c.URGENCY ?? "", status: (c["CANCELLATION STATUS"] ?? "").trim().toUpperCase(),
    reqDate: parseDmy(c["REQUIREMENT DATE"]), reqDateText: c["REQUIREMENT DATE"] ?? "", requisitionBy: c["REQUISITION BY"] ?? "",
    diNos: (c["ERP DI NO"] ?? "").toUpperCase().match(/D\d+Y-\d+/g) ?? [], party: c["PARTY NAME"] ?? c["PROJECT NAME"] ?? "", items: c.ITEMS ?? "",
    drums: c["NO OF DRUMS"] ?? "", weightMt: c["APPROX MATERIAL WAIT(MT)"] ?? "",
    fo: (c["FO NO"] || c["FO NO (USE @ IF MULTIPLE)"] || foByReq.get(c["REQ NO"].trim()) || "").trim(),
  }));
}

/** guide 00 Â§5.1 planning filter: CANCELLATION STATUS = PENDING, FO NO blank, REQUIREMENT DATE tomorrow or earlier. Oldest first. */
export const planning = (reqs: Requisition[], today: string) =>
  reqs.filter(r => r.status === "PENDING" && !r.fo && r.reqDate && r.reqDate <= addDays(today, 1)).sort((a, b) => a.reqDate.localeCompare(b.reqDate));

/** The requisition(s) that name a DI, for the gap check on Ready to ship. Cancelled ones do not count. */
export function requisitionsByDi(reqs: Requisition[]): Map<string, Requisition[]> {
  const m = new Map<string, Requisition[]>();
  for (const r of reqs) if (!r.status.startsWith("CANCEL")) for (const di of r.diNos) m.set(di, [...(m.get(di) ?? []), r]);
  return m;
}

export interface ReadyRow { diNo: string; diDate: string; daysSinceDi: number; party: string; item: string; contract: string; freightBasis: string; who: string; diQty: number; balance: number; um: string;
  reqNo: string; fo: string; gap: string }
/** DIs made but not yet invoiced (oracle_balance_inv_ag_di), with the contract's freight terms and the truck requisition that names the DI.
 *  gap (report only, nothing is sent): Laser books the truck but no requisition names the DI, or a requisition has no FO yet. Gaps first, oldest DI first. */
export function readyToShip(dis: SfgRow[], contracts: SfgRow[], today: string, reqByDi?: Map<string, Requisition[]>): ReadyRow[] {
  const c = byKey(contracts, r => `${r.VRNO}|${r.SLNO}`);
  const rank = (r: ReadyRow) => (r.gap === "NO REQUISITION" ? 0 : r.gap ? 1 : r.who === "Laser" ? 2 : 3);
  return dis.map(d => {
    const k = c.get(`${d.CONTRACT_NO}|${d.CONTRACT_SLNO}`);
    const diDate = isoDate(d.DI_DATE);
    const who = k ? whoArranges(k.FREIGHT_BASIS) : "Contract not open in ERP";
    const reqs = reqByDi?.get((d.DI_NO ?? "").toUpperCase()) ?? [];
    const fo = reqs.map(r => r.fo).filter(Boolean).join(", ");
    return {
      diNo: d.DI_NO ?? "", diDate, daysSinceDi: diDate ? daysBetween(diDate, today) : 0, party: d.ACC_NAME ?? "", item: (d.ITEM_NAME ?? "").trim(),
      contract: d.CONTRACT_NO ?? "", freightBasis: k?.FREIGHT_BASIS ?? "", who, diQty: num(d.DI_QTY), balance: num(d.BAL_TO_SALE), um: d.AUM ?? "",
      reqNo: reqs.map(r => r.reqNo).join(", "), fo,
      gap: who !== "Laser" || !reqByDi ? "" : !reqs.length ? "NO REQUISITION" : !fo ? "NO FO YET" : "",
    };
  }).sort((a, b) => rank(a) - rank(b) || a.diDate.localeCompare(b.diDate));
}

export interface PreplanRow { party: string; item: string; mc: string; contract: string; inspectionDate: string; balDiQty: number; um: string; lastDi: string; diStatus: string; freightBasis: string; who: string }
/** Inspected but no DI yet (oracle_balance_di_ag_ic): trucks to plan ahead, tentative (guide 13). Contract found through the MC. */
export function preplan(insp: SfgRow[], mcs: SfgRow[], contracts: SfgRow[]): PreplanRow[] {
  const mc = byKey(mcs, r => `${r.VRNO}|${r.SLNO}`);
  const c = byKey(contracts, r => `${r.VRNO}|${r.ITEM_CODE}`);
  return insp.filter(r => r.ENTITY_CODE == null || r.ENTITY_CODE === "LP").map(r => {
    const contract = mc.get(`${r.MC_VRNO}|${r.MC_SLNO}`)?.CONTRACT_VRNO ?? "";
    const k = c.get(`${contract}|${r.ITEM_CODE}`);
    return {
      party: r.ACC_NAME ?? "", item: (r.ITEM_NAME ?? "").trim(), mc: r.MC_VRNO ?? "", contract, inspectionDate: isoDate(r.INSPECTION_DATE),
      balDiQty: num(r.BAL_DI_QTY), um: r.UM ?? "", lastDi: r.LAST_DI_VRNO ?? "", diStatus: r.DI_STATUS ?? "",
      freightBasis: k?.FREIGHT_BASIS ?? "", who: k ? whoArranges(k.FREIGHT_BASIS) : "Unknown",
    };
  }).sort((a, b) => a.inspectionDate.localeCompare(b.inspectionDate));
}

export interface DeadlineRow { contract: string; party: string; item: string; balance: number; um: string; due: string; bookBy: string; daysLeft: number; flag: string }
/** Open FOR contracts (Laser books the truck) with quantity still to bill: when the truck must be booked by.
 *  Upcoming first (soonest on top), then overdue (most recently missed on top), so old backlog does not bury this week. */
export function bookingDeadlines(contracts: SfgRow[], today: string): DeadlineRow[] {
  const out: DeadlineRow[] = [];
  for (const k of contracts) {
    if (whoArranges(k.FREIGHT_BASIS) !== "Laser" || k.CLOSED_FLAG) continue;
    const net = num(k.NET_QTYORDER), billed = num(k.BILLED), balance = net - billed;
    if (balance <= 0.01 * net) continue;               // within 1 % is the usual cable length tolerance, not a pending lot
    const due = nextDue(k.ORDER_PLAN_SCH, billed, k.DELIVERY_TERMS);
    if (!due) continue;
    const bookBy = latestBookingDate(due), daysLeft = daysBetween(today, bookBy);
    out.push({
      contract: `${k.VRNO}/${k.SLNO}`, party: k.ACC_NAME ?? "", item: (k.ITEM_NAME ?? "").trim(), balance: Math.round(balance * 1000) / 1000, um: k.UM ?? "",
      due, bookBy, daysLeft, flag: daysLeft < 0 ? "OVERDUE" : daysLeft <= 3 ? "BOOK NOW" : "",
    });
  }
  const late = (r: DeadlineRow) => Number(r.daysLeft < 0);
  return out.sort((a, b) => late(a) - late(b) || (late(a) ? b.daysLeft - a.daysLeft : a.daysLeft - b.daysLeft));
}
