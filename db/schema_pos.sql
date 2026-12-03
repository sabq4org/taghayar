-- «نبض الإنفاق»: SAMA weekly points-of-sale data. Run once, by hand, after db/schema.sql:
--   psql "$DATABASE_URL" -f db/schema_pos.sql
-- The tab stays hidden until these tables exist.

CREATE TABLE IF NOT EXISTS pos_reports (
  id           bigserial PRIMARY KEY,
  url          text NOT NULL UNIQUE,
  published    text,                          -- publish date as SAMA lists it
  fetched_at   timestamptz NOT NULL DEFAULT now(),
  status       text NOT NULL,                 -- 'ok' or 'rejected'
  problems     text,                          -- why a report failed its own arithmetic
  last_week    date                           -- start of the newest week the report covers
);

-- One row per week, dimension and key. Reports overlap by three weeks;
-- the newest report wins and any change is logged in pos_revisions.
CREATE TABLE IF NOT EXISTS pos_values (
  week_start date NOT NULL,
  week_end   date NOT NULL,
  dim        text NOT NULL CHECK (dim IN ('total', 'activity', 'city')),
  key        text NOT NULL,
  parent     text,
  label_en   text NOT NULL,
  label_ar   text NOT NULL,
  tx_count   numeric NOT NULL,                -- thousands of transactions
  tx_value   numeric NOT NULL,                -- thousands of riyals
  report_id  bigint NOT NULL REFERENCES pos_reports (id),
  PRIMARY KEY (week_start, dim, key)
);
CREATE INDEX IF NOT EXISTS pos_values_key_idx ON pos_values (dim, key, week_start);

CREATE TABLE IF NOT EXISTS pos_revisions (
  id         bigserial PRIMARY KEY,
  week_start date NOT NULL,
  dim        text NOT NULL,
  key        text NOT NULL,
  old_count  numeric NOT NULL,
  new_count  numeric NOT NULL,
  old_value  numeric NOT NULL,
  new_value  numeric NOT NULL,
  report_id  bigint NOT NULL REFERENCES pos_reports (id),
  noted_at   timestamptz NOT NULL DEFAULT now()
);
