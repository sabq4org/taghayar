// Postgres access. All time windows take `now` as a parameter so tests and
// replays of saved feeds behave the same as live runs.
import pg from "pg";
import { linesFor, prioritiesFor } from "./llm.js";
import { selectFeed } from "./feed-selection.js";
import { normalize } from "./text.js";

// DATE columns come back as "YYYY-MM-DD" text; converting them through the local
// timezone shifts them by a day.
pg.types.setTypeParser(1082, (v) => v);

export function createPool(url) {
  const pool = new pg.Pool({ connectionString: url, max: 8, idleTimeoutMillis: 30_000 });
  // An idle connection dropped by Postgres must not crash the process.
  pool.on("error", (err) => console.error(JSON.stringify({ level: "error", event: "pg-pool", message: err.message })));
  return pool;
}

// Runs `fn` only if no other process holds `key`. The production database sits behind a
// transaction-mode pooler, where a session lock taken on one server connection can't be
// released from another and stays stuck. A transaction-scoped lock in a transaction kept
// open for the whole run pins one server connection and is released when it ends,
// including when the connection drops.
export async function withLock(pool, key, fn) {
  const client = await pool.connect();
  let broken = null;
  const onError = (err) => { broken = err; };
  client.on("error", onError);
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = 0");
    const { rows } = await client.query("SELECT pg_try_advisory_xact_lock($1) AS ok", [key]);
    if (!rows[0].ok) return { locked: false };
    return { locked: true, result: await fn() };
  } finally {
    await client.query("ROLLBACK").catch((err) => { broken ??= err; });
    client.removeListener("error", onError);
    client.release(broken ?? undefined);
  }
}

export async function upsertSources(db, sources) {
  for (const s of sources) {
    await db.query(
      `INSERT INTO sources (id, name, feed_url, homepage) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, feed_url = EXCLUDED.feed_url,
         homepage = EXCLUDED.homepage`,
      [s.id, s.name, s.feed_url, s.homepage],
    );
  }
}

export async function activeSources(db) {
  const { rows } = await db.query(`SELECT * FROM sources WHERE active ORDER BY id`);
  return rows;
}

export async function sourceCount(db) {
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM sources WHERE active`);
  return rows[0].n;
}

// Read every eligible story in the day before applying the editorial ranking.
// The first report may qualify on its own. Reprints have no vote.
export async function movingCandidates(db, now) {
  const { rows } = await db.query(
    `SELECT st.id, st.title, st.created_at, stats.*, history.reports, a.id AS latest_id, a.title AS latest_title,
            a.summary AS latest_summary, a.url AS latest_url, a.published_at AS latest_at, a.fetched_at AS latest_fetched_at,
            src.name AS latest_source, src.id AS latest_source_id
       FROM stories st
       JOIN LATERAL (
         SELECT count(DISTINCT source_id)::int AS outlets, count(*)::int AS developments,
                count(*) FILTER (WHERE published_at > $1::timestamptz - interval '2 hours')::int AS recent_devs,
                max(published_at) AS last_development_at, max(fetched_at) AS devs_fetched_at,
                (array_agg(id ORDER BY published_at DESC, id DESC))[1] AS latest_article_id
           FROM articles
          WHERE story_id = st.id AND is_development AND published_at <= $1 AND fetched_at <= $1
       ) stats ON stats.last_development_at > $1::timestamptz - interval '24 hours'
       JOIN articles a ON a.id = stats.latest_article_id
       JOIN sources src ON src.id = a.source_id
       JOIN LATERAL (
         SELECT coalesce(json_agg(json_build_object('title', r.title, 'summary', r.summary, 'source_id', r.source_id,
                  'outlets', (SELECT count(DISTINCT e.source_id) FROM articles e
                               WHERE e.story_id = st.id AND e.is_development AND e.published_at <= r.published_at
                                 AND e.fetched_at <= $1))), '[]') AS reports
           FROM articles r
          WHERE r.story_id = st.id AND r.is_development AND r.fetched_at <= $1
            AND r.published_at <= $1 AND r.published_at > $1::timestamptz - interval '24 hours'
       ) history ON true
      WHERE st.last_development_at > $1::timestamptz - interval '24 hours'`, [now]);
  return rows;
}

// `verdicts(db, ids)` returns Claude's stored verdicts when the feed is judged by them.
// A stored reader-priority only reorders stories the gate already accepted.
export async function movingNow(db, now, limit = 12, { verdicts } = {}) {
  const candidates = await movingCandidates(db, now);
  const ids = candidates.map((s) => s.id);
  const [priorities, judged] = await Promise.all([
    prioritiesFor(db, ids),
    verdicts ? verdicts(db, ids) : null,
  ]);
  for (const story of candidates) story.editorial_priority = priorities.get(String(story.id)) ?? null;
  const stories = selectFeed(candidates, now, limit, judged);
  if (!stories.length) return stories;
  // Supply the hourly series for existing app versions only after the selection.
  const { rows } = await db.query(
    `SELECT story_id, floor(extract(epoch FROM ($1::timestamptz - published_at)) / 3600)::int AS hours_ago,
            count(*)::int AS n
       FROM articles WHERE story_id = ANY($2::bigint[]) AND is_development AND fetched_at <= $1
        AND published_at <= $1 AND published_at > $1::timestamptz - interval '6 hours'
      GROUP BY story_id, hours_ago`, [now, stories.map((s) => s.id)]);
  const hourly = new Map(stories.map((s) => [s.id, Array(6).fill(0)]));
  for (const row of rows) hourly.get(row.story_id)[5 - row.hours_ago] = row.n;
  return stories.map((s) => ({ ...s, hourly: hourly.get(s.id) }));
}

export async function storyWithArticles(db, id, now) {
  const { rows: storyRows } = await db.query(`SELECT * FROM stories WHERE id = $1`, [id]);
  if (!storyRows.length) return null;
  const { rows: articles } = await db.query(
    `SELECT a.id, a.title, a.summary, a.url, a.published_at, a.fetched_at, a.is_development,
            a.source_id, s.name AS source_name
       FROM articles a JOIN sources s ON s.id = a.source_id
      WHERE a.story_id = $1 AND a.is_development AND a.published_at <= $2
      ORDER BY a.published_at, a.id`,
    [id, now],
  );
  return { story: storyRows[0], articles };
}

// For "since your last visit": the latest developments of followed stories.
// The browser compares fetch times, so a late-arriving older report still counts as new.
export async function developmentsFor(db, ids, now, includeLines = false) {
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT st.id, st.title,
            coalesce(json_agg(json_build_object('id', d.id, 'title', d.title, 'source', d.source_name, 'at', d.published_at, 'fetchedAt', d.fetched_at, 'isOpening', d.is_opening)
                     ORDER BY d.published_at DESC, d.id DESC) FILTER (WHERE d.id IS NOT NULL), '[]') AS developments
       FROM stories st
       LEFT JOIN LATERAL (
         SELECT a.id, a.title, a.published_at, a.fetched_at, src.name AS source_name,
                (row_number() OVER (ORDER BY a.fetched_at, a.published_at, a.id) = 1) AS is_opening
           FROM articles a JOIN sources src ON src.id = a.source_id
          WHERE a.story_id = st.id AND a.is_development AND a.published_at <= $2
          ORDER BY a.fetched_at DESC, a.published_at DESC, a.id DESC LIMIT 10) d ON true
      WHERE st.id = ANY($1::bigint[])
      GROUP BY st.id`,
    [ids, now],
  );
  if (includeLines) {
    const developments = rows.flatMap((r) => r.developments);
    const lines = await linesFor(db, developments.map((d) => d.id));
    for (const d of developments) d.line = lines.get(String(d.id))?.line ?? null;
  }
  return rows;
}

export async function addReport(db, storyId, articleId = null) {
  const query = articleId == null
    ? `INSERT INTO story_reports (story_id) SELECT id FROM stories WHERE id = $1`
    : `INSERT INTO story_reports (story_id, article_id)
         SELECT s.id, a.id FROM stories s JOIN articles a ON a.id = $2
          WHERE s.id = $1 AND a.story_id = s.id AND a.is_development`;
  const { rowCount } = await db.query(query, articleId == null ? [storyId] : [storyId, articleId]);
  return rowCount > 0;
}

// Story pages search engines may list: covered by at least `minOutlets` outlets, counting
// only articles already published, as the story page does. Most recent first, for the sitemap.
export async function indexableStories(db, now, minOutlets, limit = 5000) {
  const { rows } = await db.query(
    `SELECT a.story_id AS id, max(a.published_at) AS updated_at
       FROM articles a
      WHERE a.story_id IS NOT NULL AND a.is_development AND a.published_at <= $1
      GROUP BY a.story_id
     HAVING count(DISTINCT a.source_id) >= $2
      ORDER BY max(a.published_at) DESC
      LIMIT $3`,
    [now, minOutlets, limit],
  );
  return rows;
}

// Paginated list of indexable stories for /archive and /rss.xml, keeping older stories
// reachable through internal links so they never become orphan pages.
export async function archiveStories(db, now, minOutlets, { page = 1, pageSize = 30 } = {}) {
  const offset = (page - 1) * pageSize;
  const { rows } = await db.query(
    `WITH eligible AS (
       SELECT st.id, st.title, st.created_at,
              count(DISTINCT a.source_id)::int AS outlets,
              count(*) FILTER (WHERE a.is_development)::int AS developments,
              max(a.published_at) AS updated_at
         FROM stories st JOIN articles a ON a.story_id = st.id
        WHERE a.is_development AND a.published_at <= $1::timestamptz
        GROUP BY st.id
       HAVING count(DISTINCT a.source_id) >= $2),
     counted AS (SELECT count(*)::int AS total FROM eligible)
     SELECT e.*, c.total,
            d.title AS latest_title, d.summary AS latest_summary, d.published_at AS latest_at,
            src.name AS latest_source
       FROM eligible e
       CROSS JOIN counted c
       JOIN LATERAL (
         SELECT a.title, a.summary, a.published_at, a.source_id FROM articles a
          WHERE a.story_id = e.id AND a.is_development AND a.published_at <= $1::timestamptz
          ORDER BY a.published_at DESC, a.id DESC LIMIT 1) d ON true
       JOIN sources src ON src.id = d.source_id
      ORDER BY e.updated_at DESC, e.id DESC
      LIMIT $3 OFFSET $4`,
    [now, minOutlets, pageSize, offset],
  );
  const total = rows.length ? rows[0].total : 0;
  return { stories: rows, total };
}

// Normalizes an Arabic/Latin search query into up to 6 clean terms for substring matching.
export function searchTerms(query) {
  const clean = normalize(String(query ?? "").slice(0, 120))
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  if (!clean) return [];
  return [...new Set(clean.split(/\s+/).filter((w) => w.length >= 2 || /^\d+$/.test(w)))].slice(0, 6);
}

const SQL_AR_FROM = "إأآٱىةؤئ٠١٢٣٤٥٦٧٨٩";
const SQL_AR_TO = "ااايهوي0123456789";
const normCol = (expr) => `translate(lower(coalesce(${expr}, '')), '${SQL_AR_FROM}', '${SQL_AR_TO}')`;
const escapeLike = (term) => term.replace(/[\\%_]/g, "\\$&");
const SEARCH_BRIEFS = new WeakMap();

async function searchBriefsReady(db) {
  if (SEARCH_BRIEFS.has(db)) return SEARCH_BRIEFS.get(db);
  const { rows } = await db.query(`SELECT to_regclass('public.story_briefs') IS NOT NULL AS ok`);
  const ok = rows[0]?.ok === true;
  SEARCH_BRIEFS.set(db, ok);
  return ok;
}

// Arabic-normalized search across stories and their approved developments.
// Title matches rank ahead of body-only matches, then newest development first.
export async function searchStories(db, query, now, { limit = 30 } = {}) {
  const terms = searchTerms(query);
  if (!terms.length) return { query: String(query ?? "").trim(), terms: [], stories: [] };
  const cap = Math.min(50, Math.max(1, Number(limit) || 30));
  const patterns = terms.map((t) => `%${escapeLike(t)}%`);
  const briefs = await searchBriefsReady(db);
  const briefMatch = (i) => briefs
    ? `OR EXISTS (
        SELECT 1 FROM story_briefs b
         WHERE b.story_id = st.id
           AND (${normCol("b.headline")} LIKE $${i + 3} ESCAPE '\\'
             OR ${normCol("b.status_now")} LIKE $${i + 3} ESCAPE '\\'
             OR ${normCol("b.key_fact")} LIKE $${i + 3} ESCAPE '\\')
      )`
    : "";
  const clauses = patterns.map(
    (_, i) => `(
      ${normCol("st.title")} LIKE $${i + 3} ESCAPE '\\'
      ${briefMatch(i)}
      OR EXISTS (
        SELECT 1 FROM articles m
         WHERE m.story_id = st.id AND m.is_development AND m.published_at <= $1::timestamptz
           AND (${normCol("m.title")} LIKE $${i + 3} ESCAPE '\\' OR ${normCol("m.summary")} LIKE $${i + 3} ESCAPE '\\')
      )
    )`,
  );
  const titleHit = patterns.map((_, i) => `(
    ${normCol("st.title")} LIKE $${i + 3} ESCAPE '\\'
    ${briefs ? `OR EXISTS (SELECT 1 FROM story_briefs b WHERE b.story_id = st.id AND (${normCol("b.headline")} LIKE $${i + 3} ESCAPE '\\' OR ${normCol("b.key_fact")} LIKE $${i + 3} ESCAPE '\\'))` : ""}
  )`).join(" AND ");
  const { rows } = await db.query(
    `SELECT st.id, st.title, st.created_at,
            stats.outlets, stats.developments, stats.last_development_at, stats.devs_fetched_at,
            d.id AS latest_id, d.title AS latest_title, d.summary AS latest_summary,
            d.published_at AS latest_at, d.fetched_at AS latest_fetched_at,
            src.name AS latest_source
       FROM stories st
       JOIN LATERAL (
         SELECT count(DISTINCT a.source_id)::int AS outlets,
                count(*)::int AS developments,
                max(a.published_at) AS last_development_at,
                max(a.fetched_at) AS devs_fetched_at,
                (array_agg(a.id ORDER BY a.published_at DESC, a.id DESC))[1] AS latest_article_id
           FROM articles a
          WHERE a.story_id = st.id AND a.is_development AND a.published_at <= $1::timestamptz
       ) stats ON stats.latest_article_id IS NOT NULL
       JOIN articles d ON d.id = stats.latest_article_id
       JOIN sources src ON src.id = d.source_id
      WHERE ${clauses.join(" AND ")}
      ORDER BY (${titleHit}) DESC, stats.last_development_at DESC, st.id DESC
      LIMIT $2`,
    [now, cap, ...patterns],
  );
  return { query: String(query ?? "").trim(), terms, stories: rows };
}
