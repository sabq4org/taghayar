-- Follow alerts for the iOS app (APNs). Run once, by hand, after db/schema.sql:
--   psql "$DATABASE_URL" -f db/schema_apns.sql
-- Alerts stay off until these tables exist and APNS_KEY_ID / APNS_TEAM_ID / APNS_BUNDLE_ID
-- and the .p8 key (APNS_KEY or APNS_KEY_FILE) are set.
-- No personal data: the device token Apple hands the app, and the story ids it follows.
-- Existing installs should also run db/migration_apns_daily.sql; its default keeps all old follows instant.

CREATE TABLE IF NOT EXISTS apns_devices (
  id         bigserial PRIMARY KEY,
  token      text NOT NULL UNIQUE,
  sandbox    boolean NOT NULL,              -- development build: use api.sandbox.push.apple.com
  created_at timestamptz NOT NULL DEFAULT now(),
  failures   integer NOT NULL DEFAULT 0,    -- consecutive definite rejections; removed after 5
  last_digest_date date                      -- Riyadh calendar date of the last daily digest
);

CREATE TABLE IF NOT EXISTS apns_follows (
  device_id      bigint NOT NULL REFERENCES apns_devices (id) ON DELETE CASCADE,
  story_id       bigint NOT NULL REFERENCES stories (id) ON DELETE CASCADE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  mode           text NOT NULL DEFAULT 'instant' CHECK (mode IN ('instant', 'daily', 'mute')),
  notified_up_to timestamptz NOT NULL,      -- fetch time of the newest development already alerted (or seen when followed)
  last_sent_at   timestamptz,
  PRIMARY KEY (device_id, story_id)
);
CREATE INDEX IF NOT EXISTS apns_follows_story_idx ON apns_follows (story_id);
