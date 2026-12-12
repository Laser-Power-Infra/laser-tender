-- People tenders are allocated to (was hardcoded in lib/tenderAllocation.ts), with the WhatsApp number for status reminders, 12 Dec 2026.
-- phone: digits with country code, e.g. 919876543210. NULL = no reminders.
CREATE TABLE "tender_assignee" (
    "name" TEXT NOT NULL,
    "phone" TEXT,
    CONSTRAINT "tender_assignee_pkey" PRIMARY KEY ("name")
);
INSERT INTO "tender_assignee" ("name") VALUES ('PRITIKANA'), ('RITWICK'), ('TASHMITA'), ('AKASH');
