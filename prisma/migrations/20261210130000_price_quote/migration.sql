-- CreateTable
CREATE TABLE "price_quote" (
    "id" SERIAL NOT NULL,
    "party_name" TEXT NOT NULL,
    "party_email" TEXT NOT NULL,
    "item" TEXT NOT NULL,
    "quantity" DECIMAL NOT NULL,
    "unit" TEXT,
    "al_qty_per_unit" DECIMAL NOT NULL,
    "margin" DECIMAL,
    "price_basis" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "account_email" TEXT NOT NULL,
    "first_quote_date" DATE NOT NULL,
    "rev" INTEGER NOT NULL DEFAULT 1,
    "quote_date" DATE NOT NULL,
    "validity_date" DATE NOT NULL,
    "quoted_rate" DECIMAL NOT NULL,
    "quote_al" DECIMAL NOT NULL,
    "base_al" DECIMAL NOT NULL,
    "discount_offered" DECIMAL NOT NULL DEFAULT 0,
    "fall_total" DECIMAL NOT NULL DEFAULT 0,
    "created_by" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_quote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "price_quote_event" (
    "id" SERIAL NOT NULL,
    "quote_id" INTEGER NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rev" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "base_al" DECIMAL NOT NULL,
    "al_now" DECIMAL NOT NULL,
    "move_pct" DECIMAL NOT NULL,
    "rate_before" DECIMAL NOT NULL,
    "new_rate" DECIMAL,
    "discount_now" DECIMAL,
    "discount_total" DECIMAL NOT NULL,
    "message_ids" TEXT NOT NULL,
    "mail_error" TEXT,

    CONSTRAINT "price_quote_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "price_quote_event_quote_id_idx" ON "price_quote_event"("quote_id");

-- AddForeignKey
ALTER TABLE "price_quote_event" ADD CONSTRAINT "price_quote_event_quote_id_fkey" FOREIGN KEY ("quote_id") REFERENCES "price_quote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
