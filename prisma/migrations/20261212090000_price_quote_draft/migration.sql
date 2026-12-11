-- Price-move guardrails (10 Dec 2026): party mails start as drafts that Puja approves; auto-send is a setting, off by default.
-- Rows before this were sent straight away, hence the 'SENT' default.
ALTER TABLE "price_quote_event" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'SENT',
  ADD COLUMN "mails" JSONB,
  ADD COLUMN "decision" JSONB,
  ADD COLUMN "approved_by" TEXT,
  ADD COLUMN "approved_at" TIMESTAMPTZ(6);
