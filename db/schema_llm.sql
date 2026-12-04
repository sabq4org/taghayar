-- «الجديد» lines and story sections written by Claude. Run once, by hand, after db/schema.sql:
--   psql "$DATABASE_URL" -f db/schema_llm.sql
-- Off until these tables exist and ANTHROPIC_API_KEY is set. Without them the pages
-- show the headline, as before.

CREATE TABLE IF NOT EXISTS article_lines (
  article_id     bigint PRIMARY KEY REFERENCES articles (id) ON DELETE CASCADE,
  line           text,                      -- null when the model's answer was unusable
  adds_something boolean NOT NULL DEFAULT true,
  model          text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS story_sections (
  story_id   bigint PRIMARY KEY REFERENCES stories (id) ON DELETE CASCADE,
  section    text NOT NULL,                 -- a key of SECTIONS in lib/llm.js
  model      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS story_sections_section_idx ON story_sections (section);

-- Claude's verdict on whether a story belongs in the main feed, renewed when a newer
-- development arrives (article_id is the latest development it judged).
CREATE TABLE IF NOT EXISTS story_verdicts (
  story_id   bigint PRIMARY KEY REFERENCES stories (id) ON DELETE CASCADE,
  article_id bigint,
  tier       text NOT NULL CHECK (tier IN ('lead', 'brief', 'omit')),
  reason     text,
  model      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
