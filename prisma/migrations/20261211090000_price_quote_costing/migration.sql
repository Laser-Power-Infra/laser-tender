-- Price-move trigger, Puja's answers of 10 Dec 2026: the rate follows the costing (BOM aluminium x markups), and a quotation
-- closes when an ERP contract exists against its quotation number.
ALTER TABLE "price_quote" ADD COLUMN "quotation_no" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "docket_no" TEXT,
  ADD COLUMN "erp_code" TEXT,
  ADD COLUMN "bom_id" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "markup_factor" DECIMAL NOT NULL DEFAULT 1,
  ADD COLUMN "closed_at" TIMESTAMPTZ(6),
  ADD COLUMN "closed_reason" TEXT;
