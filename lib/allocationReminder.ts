// Hourly WhatsApp reminder: each allocated person gets one week (by enquiry date) of the dockets whose Status is still empty, a different week each hour.
// Delivery is the notification-service's job; this only publishes its envelope (lib/tenderQueue.ts publishNotification).
import { randomUUID } from "node:crypto";
import type { Db } from "../sync/lib";
import type { WhatsAppNotification } from "./tenderQueue";

export interface PendingDocket { docket: string; week: string | null; weekLabel: string | null }
export interface ReminderRun { people: number; dockets: number; sent: string[]; failed: string[]; noPhone: string[] }

// Status and Allocated To are app-owned (SmartsheetTender); the enquiry date comes from `enquiry`, as on the dashboard.
const PENDING_SQL = `
  WITH p AS (
    SELECT t."docketNumber" AS docket, t."allocatedTo" AS allocated,
           COALESCE(e.enquiry_date, CASE WHEN t."enquiryDate" ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN t."enquiryDate"::date END) AS d
      FROM "SmartsheetTender" t
      LEFT JOIN enquiry e ON btrim(e.docket_no) = t."docketNumber"
     WHERE NULLIF(btrim(t.status), '') IS NULL
       AND NULLIF(btrim(t."allocatedTo"), '') IS NOT NULL
       AND t."docketNumber" IS NOT NULL
       AND e.deleted_at IS NULL)
  SELECT docket, allocated,
         to_char(date_trunc('week', d), 'YYYY-MM-DD') AS week,
         to_char(date_trunc('week', d), 'DD Mon YYYY') AS "weekLabel"
    FROM p`;

/** Pending dockets per person (upper-cased name). "A, B" in Allocated To counts for both. */
export async function readPendingByPerson(db: Db): Promise<Map<string, PendingDocket[]>> {
  const { rows } = await db.query(PENDING_SQL);
  const byPerson = new Map<string, PendingDocket[]>();
  for (const r of rows as Array<PendingDocket & { allocated: string }>) {
    for (const name of r.allocated.split(",").map((n) => n.trim().toUpperCase()).filter(Boolean)) {
      if (!byPerson.has(name)) byPerson.set(name, []);
      byPerson.get(name)!.push({ docket: r.docket, week: r.week, weekLabel: r.weekLabel });
    }
  }
  return byPerson;
}

const plural = (n: number) => `${n} docket${n === 1 ? "" : "s"}`;

/**
 * WhatsApp text for one week of the person's pending dockets: run 0 = newest week, then older,
 * dockets without a date last, then round again. Each hourly run sends the next week.
 */
export function buildReminderText(name: string, dockets: PendingDocket[], run: number): string {
  const weeks = new Map<string, PendingDocket[]>();
  for (const d of dockets) {
    const key = d.week ?? "";
    if (!weeks.has(key)) weeks.set(key, []);
    weeks.get(key)!.push(d);
  }
  const keys = [...weeks.keys()].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : b.localeCompare(a)));
  const i = run % keys.length;
  const week = weeks.get(keys[i])!;
  const list = week.map((d) => d.docket).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const title = keys[i] ? `Week of ${week[0].weekLabel}` : "No enquiry date";
  return `*Status pending: ${title} (${plural(list.length)})*\n` +
    `Hi ${name}, please update the Status on the dashboard for:\n\n${list.join("\n")}\n\n` +
    `Week ${i + 1} of ${keys.length}, ${plural(dockets.length)} pending in all.`;
}

// Counts the reminder runs, so the week sent moves on each hour and across days (11 runs a day would never reach older weeks if it restarted daily).
async function nextRun(db: Db): Promise<number> {
  const { rows } = await db.query(`
    INSERT INTO app_setting (key, value) VALUES ('allocation_reminder_run', '0')
    ON CONFLICT (key) DO UPDATE SET value = (app_setting.value::int + 1)::text
    RETURNING value::int AS run`);
  return rows[0].run;
}

/** Digits with country code, as the notification-service wants; null when unusable. */
export function toWhatsAppNumber(phone: string | null): string | null {
  const digits = phone?.replace(/\D/g, "") ?? "";
  return /^\d{8,15}$/.test(digits) ? digits : null;
}

export async function sendAllocationReminders(
  db: Db,
  publish: (payload: WhatsAppNotification) => Promise<boolean>,
): Promise<ReminderRun> {
  const pending = await readPendingByPerson(db);
  const { rows } = await db.query(`SELECT name, phone FROM tender_assignee`);
  const phones = new Map((rows as Array<{ name: string; phone: string | null }>)
    .map((r) => [r.name.trim().toUpperCase(), toWhatsAppNumber(r.phone)]));

  const runNo = await nextRun(db);
  const run: ReminderRun = { people: pending.size, dockets: 0, sent: [], failed: [], noPhone: [] };
  for (const [name, dockets] of pending) {
    run.dockets += dockets.length;
    const to = phones.get(name);
    if (!to) { run.noPhone.push(name); continue; }
    const ok = await publish({
      id: randomUUID(), version: 1, notification_platform: "whatsapp", type: "whatsapp_text",
      recipient: { to }, text: buildReminderText(name, dockets, runNo),
    });
    (ok ? run.sent : run.failed).push(name);
  }
  return run;
}
