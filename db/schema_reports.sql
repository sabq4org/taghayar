-- Existing story-level reports keep a NULL article_id.
ALTER TABLE story_reports ADD COLUMN IF NOT EXISTS article_id bigint REFERENCES articles (id);
CREATE INDEX IF NOT EXISTS story_reports_article_idx ON story_reports (article_id);
