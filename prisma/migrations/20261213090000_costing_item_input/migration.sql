-- Costing inputs typed per item by an admin (layer weights, % overrides, drum per km), 11 Dec 2026.
CREATE TABLE "costing_item_input" (
    "item_id" BIGINT NOT NULL,
    "layers" JSONB NOT NULL DEFAULT '[]',
    "pct" JSONB NOT NULL DEFAULT '{}',
    "drum_per_km" DECIMAL,
    "updated_by" TEXT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "costing_item_input_pkey" PRIMARY KEY ("item_id")
);
ALTER TABLE "costing_item_input" ADD CONSTRAINT "costing_item_input_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "enquiry_item"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
