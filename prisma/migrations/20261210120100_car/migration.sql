-- CreateTable
CREATE TABLE "car" (
    "car_number" TEXT NOT NULL,
    "row_no" INTEGER NOT NULL,
    "make_model" TEXT,
    "reg_date" TEXT,
    "mfg_date" TEXT,
    "owner" TEXT,
    "engine_no" TEXT,
    "chassis_no" TEXT,
    "location" TEXT,
    "used_by" TEXT,
    "state_location" TEXT,
    "purchase_date" TEXT,
    "vendor" TEXT,
    "insurer" TEXT,
    "policy_no" TEXT,
    "insurance_expiry" TEXT,
    "road_tax_upto" TEXT,
    "puc" TEXT,
    "remarks" TEXT,
    "vehicle_status" TEXT,
    "all_docs_available" TEXT,

    CONSTRAINT "car_pkey" PRIMARY KEY ("car_number")
);
