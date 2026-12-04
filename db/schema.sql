-- وش تغيّر؟ news engine schema. Run once, by hand, against the project's own database:
--   psql "$DATABASE_URL" -f db/schema.sql
-- The server never creates or alters tables on its own.

CREATE TABLE IF NOT EXISTS sources (
  id              text PRIMARY KEY,            -- short stable key, e.g. 'okaz'
  name            text NOT NULL,               -- display name in Arabic
  feed_url        text NOT NULL,
  homepage        text NOT NULL,
  active          boolean NOT NULL DEFAULT true,
  etag            text,
  last_modified   text,
  last_fetched_at timestamptz,
  last_status     integer,
  last_error      text
);

CREATE TABLE IF NOT EXISTS stories (
  id                  bigserial PRIMARY KEY,
  title               text NOT NULL,           -- headline of the article that opened the story
  created_at          timestamptz NOT NULL,
  last_article_at     timestamptz NOT NULL,
  last_development_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS stories_last_article_idx ON stories (last_article_at DESC);

CREATE TABLE IF NOT EXISTS articles (
  id             bigserial PRIMARY KEY,
  source_id      text NOT NULL REFERENCES sources (id),
  guid           text NOT NULL,
  url            text NOT NULL,
  title          text NOT NULL,
  summary        text NOT NULL DEFAULT '',
  published_at   timestamptz NOT NULL,
  fetched_at     timestamptz NOT NULL DEFAULT now(),
  story_id       bigint REFERENCES stories (id),
  -- Held/rejected candidates keep their proposed linkage here while story_id
  -- stays NULL, so every existing reader naturally sees approved material only.
  editorial_proposed_story_id bigint REFERENCES stories (id),
  is_development boolean NOT NULL DEFAULT false,
  match_score    real,
  -- The clustering decision is not an editorial approval. Existing rows are
  -- approved during migration so the legacy site keeps operating unchanged;
  -- newly assigned candidates are explicitly evaluated by lib/editorial.js.
  editorial_status       text NOT NULL DEFAULT 'approved' CHECK (editorial_status IN ('approved', 'held', 'rejected')),
  editorial_reason       text,
  editorial_checked_at   timestamptz,
  editorial_available_at timestamptz,
  editorial_original_fetched_at timestamptz,
  editorial_reviewed_at  timestamptz,
  editorial_reviewed_by  text,
  editorial_review_note  text,
  UNIQUE (source_id, guid)
);
-- Safe migration for installations created by the pre-gate schema. The
-- DEFAULT fills existing records as approved, preserving their old behaviour.
ALTER TABLE articles ADD COLUMN IF NOT EXISTS editorial_status text DEFAULT 'approved';
ALTER TABLE articles ADD COLUMN IF NOT EXISTS feed_byline text;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS editorial_proposed_story_id bigint REFERENCES stories (id);
UPDATE articles SET editorial_status = 'approved' WHERE editorial_status IS NULL;
ALTER TABLE articles ALTER COLUMN editorial_status SET DEFAULT 'approved';
ALTER TABLE articles ALTER COLUMN editorial_status SET NOT NULL;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS editorial_reason text;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS editorial_checked_at timestamptz;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS editorial_available_at timestamptz;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS editorial_original_fetched_at timestamptz;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS editorial_reviewed_at timestamptz;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS editorial_reviewed_by text;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS editorial_review_note text;
UPDATE articles SET editorial_available_at = fetched_at
 WHERE editorial_status = 'approved' AND editorial_available_at IS NULL;
UPDATE articles SET editorial_original_fetched_at = fetched_at
 WHERE editorial_original_fetched_at IS NULL;
DO $$ BEGIN
  ALTER TABLE articles ADD CONSTRAINT articles_editorial_status_check
    CHECK (editorial_status IN ('approved', 'held', 'rejected'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- Keep unreleased candidates out of all public story joins, including during a rolling update.
DO $$ BEGIN
  ALTER TABLE articles ADD CONSTRAINT articles_editorial_visibility_check
    CHECK (editorial_status = 'approved' OR story_id IS NULL);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
CREATE INDEX IF NOT EXISTS articles_story_idx ON articles (story_id, published_at);
CREATE INDEX IF NOT EXISTS articles_published_idx ON articles (published_at DESC);
CREATE INDEX IF NOT EXISTS articles_unassigned_idx ON articles (fetched_at) WHERE story_id IS NULL;
CREATE INDEX IF NOT EXISTS articles_editorial_queue_idx ON articles (editorial_status, fetched_at, id)
  WHERE editorial_status = 'held';
CREATE INDEX IF NOT EXISTS articles_editorial_proposed_idx ON articles (editorial_proposed_story_id)
  WHERE editorial_proposed_story_id IS NOT NULL;

-- An append-only audit trail for authenticated CLI/editor actions. It also
-- makes a correction reversible by showing the prior story linkage.
CREATE TABLE IF NOT EXISTS editorial_reviews (
  id                 bigserial PRIMARY KEY,
  article_id         bigint NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  previous_story_id  bigint REFERENCES stories (id),
  action             text NOT NULL CHECK (action IN ('approve', 'reject', 'correct')),
  target_story_id    bigint REFERENCES stories (id),
  previous_status    text NOT NULL,
  original_fetched_at timestamptz,
  reviewer           text NOT NULL,
  note               text,
  created_at         timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE editorial_reviews ADD COLUMN IF NOT EXISTS original_fetched_at timestamptz;
CREATE INDEX IF NOT EXISTS editorial_reviews_article_idx ON editorial_reviews (article_id, created_at DESC);
CREATE INDEX IF NOT EXISTS editorial_reviews_created_idx ON editorial_reviews (created_at DESC);

-- Readers flag an article that landed in the wrong story. No personal data is kept.
CREATE TABLE IF NOT EXISTS story_reports (
  id         bigserial PRIMARY KEY,
  story_id   bigint NOT NULL REFERENCES stories (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE story_reports ADD COLUMN IF NOT EXISTS article_id bigint REFERENCES articles (id);
CREATE INDEX IF NOT EXISTS story_reports_article_idx ON story_reports (article_id);
