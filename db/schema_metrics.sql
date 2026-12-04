-- Return-rate measures for the trial. Run once, by hand, after db/schema.sql:
--   psql "$DATABASE_URL" -f db/schema_metrics.sql
-- Daily counters only: no device, no story, no address. The app sends a kind of event;
-- the server adds one to that day's count. The alert senders count what they send.

CREATE TABLE IF NOT EXISTS metric_counts (
  day      date NOT NULL,                  -- Riyadh calendar day
  kind     text NOT NULL,                  -- see lib/metrics.js KINDS
  platform text NOT NULL,                  -- ios | web | server
  outlet   text NOT NULL DEFAULT '',       -- source id, for referral clicks only
  n        integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, platform, outlet)
);
