-- Laser logistics (Puja's developer guides 00/01/13, 1 Dec 2026). Filled by sync/logistics_sync.ts (daily job and npm run sync:logistics).
-- erp_snapshot: current copy of the ERP tables served at 192.168.1.190:8090, one row per source row, whole table replaced each run.
CREATE TABLE erp_snapshot (
  table_name text NOT NULL,
  row_no     integer NOT NULL,
  data       jsonb NOT NULL,
  synced_at  timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT erp_snapshot_pkey PRIMARY KEY (table_name, row_no)
);

-- logistics_history: what each logistics page showed on a day (ready, planning, preplan, deadlines). A rerun the same day replaces that day.
CREATE TABLE logistics_history (
  snapshot_date date NOT NULL,
  view          text NOT NULL,
  row_no        integer NOT NULL,
  data          jsonb NOT NULL,
  saved_at      timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT logistics_history_pkey PRIMARY KEY (snapshot_date, view, row_no)
);
