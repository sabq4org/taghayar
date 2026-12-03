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
  is_development boolean NOT NULL DEFAULT false,
  match_score    real,
  UNIQUE (source_id, guid)
);
CREATE INDEX IF NOT EXISTS articles_story_idx ON articles (story_id, published_at);
CREATE INDEX IF NOT EXISTS articles_published_idx ON articles (published_at DESC);
CREATE INDEX IF NOT EXISTS articles_unassigned_idx ON articles (fetched_at) WHERE story_id IS NULL;

-- Readers flag an article that landed in the wrong story. No personal data is kept.
CREATE TABLE IF NOT EXISTS story_reports (
  id         bigserial PRIMARY KEY,
  story_id   bigint NOT NULL REFERENCES stories (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
