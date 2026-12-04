-- Follow alerts (Web Push). Run once, by hand, after db/schema.sql:
--   psql "$DATABASE_URL" -f db/schema_push.sql
-- Alerts stay off until these tables exist and VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY are set.
-- No personal data: a browser's push endpoint and keys, and the story ids it follows.

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         bigserial PRIMARY KEY,
  endpoint   text NOT NULL UNIQUE,
  p256dh     text NOT NULL,
  auth       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  failures   integer NOT NULL DEFAULT 0     -- consecutive send failures; removed after 5
);

CREATE TABLE IF NOT EXISTS push_follows (
  subscription_id bigint NOT NULL REFERENCES push_subscriptions (id) ON DELETE CASCADE,
  story_id        bigint NOT NULL REFERENCES stories (id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  notified_up_to  timestamptz NOT NULL,     -- fetch time of the newest development already alerted (or seen when followed)
  last_sent_at    timestamptz,
  PRIMARY KEY (subscription_id, story_id)
);
CREATE INDEX IF NOT EXISTS push_follows_story_idx ON push_follows (story_id);
