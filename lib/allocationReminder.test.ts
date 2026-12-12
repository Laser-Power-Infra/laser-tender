import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import type { Db } from '../sync/lib.ts';
import { schemaSql } from '../sync/env.ts';
import { sendAllocationReminders, toWhatsAppNumber } from './allocationReminder.ts';
import type { WhatsAppNotification } from './tenderQueue.ts';

test('reminder: empty-status dockets per person, split names, grouped by week, no phone reported', async () => {
  const pg = new PGlite();
  await pg.exec(schemaSql());
  const db = pg as unknown as Db;
  await db.query(`UPDATE tender_assignee SET phone = '+91 98765 43210' WHERE name = 'PRITIKANA'`);
  await db.query(`UPDATE tender_assignee SET phone = '91 11111 22222' WHERE name = 'TASHMITA'`);
  await db.query(`INSERT INTO enquiry (docket_no, enquiry_date) VALUES
    ('ENQ-10', '2026-12-08'), ('ENQ-9', '2026-12-09'), ('ENQ-2', '2026-12-01'), ('ENQ-5', '2026-12-10'), ('ENQ-7', '2026-12-10')`);
  await db.query(`UPDATE enquiry SET deleted_at = now() WHERE docket_no = 'ENQ-7'`);
  await db.query(`INSERT INTO "SmartsheetTender" (id, "updatedAt", "docketNumber", "allocatedTo", status, "enquiryDate") VALUES
    ('a', now(), 'ENQ-10', 'PRITIKANA', NULL, NULL),
    ('b', now(), 'ENQ-9', 'pritikana, TASHMITA', '  ', NULL),
    ('c', now(), 'ENQ-2', 'PRITIKANA', NULL, NULL),
    ('d', now(), 'ENQ-5', 'PRITIKANA', 'quoted', NULL),
    ('e', now(), 'ENQ-7', 'PRITIKANA', NULL, NULL),
    ('f', now(), 'ENQ-99', 'PRITIKANA', '', 'not a date'),
    ('g', now(), 'ENQ-50', 'ANISH KUKREJA', NULL, '2026-11-30'),
    ('h', now(), 'ENQ-51', NULL, NULL, NULL)`);

  const sent: WhatsAppNotification[] = [];
  const run = await sendAllocationReminders(db, async (p) => { sent.push(p); return true; });

  assert.deepEqual(run.sent.sort(), ['PRITIKANA', 'TASHMITA']);
  assert.deepEqual(run.noPhone, ['ANISH KUKREJA']);
  assert.equal(run.dockets, 6);   // PRITIKANA 4, TASHMITA 1, ANISH 1

  const p = sent.find((s) => s.recipient.to === '919876543210')!;
  assert.equal(p.notification_platform, 'whatsapp');
  assert.equal(p.type, 'whatsapp_text');
  assert.equal(p.text,
    '*Status pending: Week of 07 Dec 2026 (2 dockets)*\nHi PRITIKANA, please update the Status on the dashboard for:\n\n' +
    'ENQ-9\nENQ-10\n\nWeek 1 of 3, 4 dockets pending in all.');
  assert.match(sent.find((s) => s.recipient.to === '911111122222')!.text, /^\*Status pending: Week of 07 Dec 2026 \(1 docket\)\*/);

  // Each later run moves to the next older week, no-date last, then starts over.
  const firstLines: string[] = [];
  for (let i = 0; i < 3; i++) {
    sent.length = 0;
    await sendAllocationReminders(db, async (s) => { sent.push(s); return true; });
    firstLines.push(sent.find((s) => s.recipient.to === '919876543210')!.text.split('\n')[0]);
  }
  assert.deepEqual(firstLines, [
    '*Status pending: Week of 30 Nov 2026 (1 docket)*',
    '*Status pending: No enquiry date (1 docket)*',
    '*Status pending: Week of 07 Dec 2026 (2 dockets)*',
  ]);
  await pg.close();
});

test('phone number normalisation', () => {
  assert.equal(toWhatsAppNumber('+91 98765-43210'), '919876543210');
  assert.equal(toWhatsAppNumber('123'), null);
  assert.equal(toWhatsAppNumber(null), null);
});
