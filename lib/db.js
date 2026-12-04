// Postgres access. All time windows take `now` as a parameter so tests and
// replays of saved feeds behave the same as live runs.
import pg from "pg";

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
  client.on("error", (err) => { broken = err; }); // a dropped connection must not crash the process
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = 0");
    const { rows } = await client.query("SELECT pg_try_advisory_xact_lock($1) AS ok", [key]);
    if (!rows[0].ok) return { locked: false };
    return { locked: true, result: await fn() };
  } finally {
    await client.query("ROLLBACK").catch((err) => { broken ??= err; });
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

// Stories that moved in the last day and were covered by at least two outlets, ranked by
// heat: each development in the last two hours counts, and its weight halves every 30
// minutes. A fresh development outranks a burst from over an hour ago, and a story stops
// leading once nothing new arrives, while several developments in the last half hour still win.
export async function movingNow(db, now, limit = 30) {
  const { rows } = await db.query(
    `WITH s AS (
       SELECT st.id, st.title, st.created_at, st.last_article_at, st.last_development_at,
              count(*)::int AS articles,
              count(DISTINCT a.source_id)::int AS outlets,
              count(*) FILTER (WHERE a.is_development)::int AS developments,
              count(*) FILTER (WHERE a.is_development AND a.published_at > $1::timestamptz - interval '2 hours')::int AS recent_devs,
              coalesce(sum(power(0.5, extract(epoch FROM $1::timestamptz - a.published_at) / 1800))
                         FILTER (WHERE a.is_development AND a.published_at > $1::timestamptz - interval '2 hours'), 0) AS heat,
              count(*) FILTER (WHERE NOT a.is_development AND a.published_at > st.last_development_at)::int AS repeats_since,
              max(a.fetched_at) FILTER (WHERE a.is_development) AS devs_fetched_at
         FROM stories st JOIN articles a ON a.story_id = st.id
        WHERE st.last_article_at > $1::timestamptz - interval '24 hours'
          AND a.published_at <= $1::timestamptz
        GROUP BY st.id)
     SELECT s.*, d.id AS latest_id, d.title AS latest_title, d.published_at AS latest_at, d.fetched_at AS latest_fetched_at,
            src.name AS latest_source,
            (SELECT array_agg(n ORDER BY h) FROM (
               SELECT h, count(*) FILTER (WHERE a.is_development)::int AS n
                 FROM generate_series(0, 5) h
                 LEFT JOIN articles a ON a.story_id = s.id
                  AND a.published_at > $1::timestamptz - ((6 - h) * interval '1 hour')
                  AND a.published_at <= $1::timestamptz - ((5 - h) * interval '1 hour')
                GROUP BY h) x) AS hourly
       FROM s
       JOIN LATERAL (
         SELECT a.id, a.title, a.published_at, a.fetched_at, a.source_id FROM articles a
          WHERE a.story_id = s.id AND a.is_development AND a.published_at <= $1::timestamptz
          ORDER BY a.published_at DESC, a.id DESC LIMIT 1) d ON true
       JOIN sources src ON src.id = d.source_id
      WHERE s.outlets >= 2
      ORDER BY s.heat DESC, s.last_development_at DESC
      LIMIT $2`,
    [now, limit],
  );
  return rows;
}

export async function storyWithArticles(db, id, now) {
  const { rows: storyRows } = await db.query(`SELECT * FROM stories WHERE id = $1`, [id]);
  if (!storyRows.length) return null;
  const { rows: articles } = await db.query(
    `SELECT a.id, a.title, a.summary, a.url, a.published_at, a.fetched_at, a.is_development,
            a.source_id, s.name AS source_name
       FROM articles a JOIN sources s ON s.id = a.source_id
      WHERE a.story_id = $1 AND a.published_at <= $2
      ORDER BY a.published_at, a.id`,
    [id, now],
  );
  return { story: storyRows[0], articles };
}

// For "since your last visit": the latest developments of followed stories.
// The browser compares fetch times, so a late-arriving older report still counts as new.
export async function developmentsFor(db, ids, now) {
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT st.id, st.title,
            coalesce(json_agg(json_build_object('id', d.id, 'title', d.title, 'at', d.published_at, 'fetchedAt', d.fetched_at)
                     ORDER BY d.published_at DESC, d.id DESC) FILTER (WHERE d.id IS NOT NULL), '[]') AS developments
       FROM stories st
       LEFT JOIN LATERAL (
         SELECT a.id, a.title, a.published_at, a.fetched_at FROM articles a
          WHERE a.story_id = st.id AND a.is_development AND a.published_at <= $2
          ORDER BY a.published_at DESC, a.id DESC LIMIT 10) d ON true
      WHERE st.id = ANY($1::bigint[])
      GROUP BY st.id`,
    [ids, now],
  );
  return rows;
}

export async function addReport(db, storyId) {
  const { rowCount } = await db.query(
    `INSERT INTO story_reports (story_id) SELECT id FROM stories WHERE id = $1`,
    [storyId],
  );
  return rowCount > 0;
}

// Story pages search engines may list: covered by at least `minOutlets` outlets, counting
// only articles already published, as the story page does. Most recent first, for the sitemap.
export async function indexableStories(db, now, minOutlets, limit = 5000) {
  const { rows } = await db.query(
    `SELECT a.story_id AS id, max(a.published_at) AS updated_at
       FROM articles a
      WHERE a.story_id IS NOT NULL AND a.published_at <= $1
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
        WHERE a.published_at <= $1::timestamptz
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
          WHERE a.story_id = e.id AND a.published_at <= $1::timestamptz
          ORDER BY a.is_development DESC, a.published_at DESC, a.id DESC LIMIT 1) d ON true
       JOIN sources src ON src.id = d.source_id
      ORDER BY e.updated_at DESC, e.id DESC
      LIMIT $3 OFFSET $4`,
    [now, minOutlets, pageSize, offset],
  );
  const total = rows.length ? rows[0].total : 0;
  return { stories: rows, total };
}
