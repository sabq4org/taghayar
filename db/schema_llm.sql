-- «الجديد» lines and story sections written by Claude. Run once, by hand, after db/schema.sql:
--   psql "$DATABASE_URL" -f db/schema_llm.sql
-- Off until these tables exist and ANTHROPIC_API_KEY is set. Without them the pages
-- show the headline, as before.

CREATE TABLE IF NOT EXISTS article_lines (
  article_id     bigint PRIMARY KEY REFERENCES articles (id) ON DELETE CASCADE,
  line           text,                      -- null when the model's answer was unusable
  adds_something boolean NOT NULL DEFAULT true,
  change_kind    text,                      -- a key of CHANGE_KINDS in lib/llm.js, or null
  model          text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE article_lines ADD COLUMN IF NOT EXISTS change_kind text;

CREATE TABLE IF NOT EXISTS story_sections (
  story_id   bigint PRIMARY KEY REFERENCES stories (id) ON DELETE CASCADE,
  section    text NOT NULL,                 -- a key of SECTIONS in lib/llm.js
  model      text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS story_sections_section_idx ON story_sections (section);

CREATE TABLE IF NOT EXISTS story_briefs (
  story_id        bigint PRIMARY KEY REFERENCES stories (id) ON DELETE CASCADE,
  headline        text,                     -- clean editorial title; null keeps stories.title
  status_now      text NOT NULL,            -- 1-2 complete sentences describing where the story stands now
  key_fact        text,                     -- optional short anchor fact (e.g. date, figure, decision)
  based_on_dev_id bigint NOT NULL,          -- latest development id reflected in this brief
  model           text NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Reader-priority for stories that already passed the deterministic gate.
-- It reorders the main feed; it never admits a story the gate omitted.
CREATE TABLE IF NOT EXISTS story_priorities (
  story_id        bigint PRIMARY KEY REFERENCES stories (id) ON DELETE CASCADE,
  priority        smallint NOT NULL CHECK (priority BETWEEN 1 AND 5),
  why             text,
  based_on_dev_id bigint NOT NULL,
  model           text NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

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

-- Claude's check of whether a story is the same as another active story (lib/linker.js).
-- same_as is the story it matched; merged_at is set once its articles and followers
-- moved there, and links to it redirect. article_id is the latest article checked.
CREATE TABLE IF NOT EXISTS story_links (
  story_id   bigint PRIMARY KEY REFERENCES stories (id),
  article_id bigint,
  same_as    bigint REFERENCES stories (id),
  reason     text,
  merged_at  timestamptz,
  checked_at timestamptz NOT NULL DEFAULT now()
);

-- Where each article moved by a merge came from, to undo a wrong merge.
CREATE TABLE IF NOT EXISTS story_link_moves (
  article_id    bigint NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
  from_story_id bigint NOT NULL,
  into_story_id bigint NOT NULL,
  moved_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS story_link_moves_from_idx ON story_link_moves (from_story_id);

-- The story ids a device knows a follow by, after the linker moved it from a merged story
-- (lib/follow-ids.js). NULL means just story_id. Added only where alerts are installed.
DO $$ BEGIN
  IF to_regclass('public.apns_follows') IS NOT NULL THEN
    ALTER TABLE apns_follows ADD COLUMN IF NOT EXISTS known_ids bigint[];
  END IF;
  IF to_regclass('public.push_follows') IS NOT NULL THEN
    ALTER TABLE push_follows ADD COLUMN IF NOT EXISTS known_ids bigint[];
  END IF;
END $$;
