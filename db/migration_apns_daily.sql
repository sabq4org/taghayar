-- Add per-follow alert modes and the durable daily-digest cursor to an existing APNs install.
-- Run once, by hand, after db/schema_apns.sql (safe to run more than once).

ALTER TABLE apns_devices ADD COLUMN IF NOT EXISTS last_digest_date date;
ALTER TABLE apns_follows ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'instant';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'apns_follows_mode_check'
       AND conrelid = 'apns_follows'::regclass
  ) THEN
    ALTER TABLE apns_follows
      ADD CONSTRAINT apns_follows_mode_check CHECK (mode IN ('instant', 'daily', 'mute'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS apns_follows_mode_idx ON apns_follows (mode, device_id);
