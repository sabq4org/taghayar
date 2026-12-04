// Fetches the feeds, stores new articles, then assigns them to stories.
import { parseFeed, parseSpaNews, isSpaFeed } from "./feeds.js";
import { assign, isDevelopment } from "./cluster.js";
import { activeSources, withLock } from "./db.js";

export const USER_AGENT = "taghayar-news-reader/0.1 (+https://taghayar.com)";
const FETCH_TIMEOUT_MS = 15_000;
const MAX_FEED_BYTES = 3 * 1024 * 1024;
const WINDOW_HOURS = 48;
// One collector at a time across replicas. (7_316_442 was the old session-lock key; a
// copy of it may still be stuck on a pooled connection, so the key moved.)
const LOCK_KEY = 7_316_444;

async function readCapped(res, limit) {
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new Error(`feed larger than ${limit} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function fetchFeed(source, fetchImpl = fetch) {
  const spa = isSpaFeed(source.feed_url);
  const headers = spa
    ? { "user-agent": USER_AGENT, accept: "application/json", "accept-language": "ar" }
    : { "user-agent": USER_AGENT, accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5" };
  if (source.etag) headers["if-none-match"] = source.etag;
  if (source.last_modified) headers["if-modified-since"] = source.last_modified;
  const res = await fetchImpl(source.feed_url, {
    headers,
    redirect: "follow",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status === 304) return { status: 304, items: [] };
  if (!res.ok) return { status: res.status, items: [], error: `HTTP ${res.status}` };
  const xml = await readCapped(res, MAX_FEED_BYTES);
  return {
    status: res.status,
    items: spa ? parseSpaNews(xml) : parseFeed(xml),
    etag: res.headers.get("etag"),
    lastModified: res.headers.get("last-modified"),
  };
}

// Stores items that are within the window. Future dates are clamped to the fetch
// time. Undated items get the fetch time, except on a source's first fetch, where
// they would all look brand new and flood the front page.
export async function storeItems(db, sourceId, items, now, { firstFetch = false } = {}) {
  let added = 0;
  const oldest = now.getTime() - WINDOW_HOURS * 3600e3;
  for (const it of items) {
    if (!it.publishedAt && firstFetch) continue;
    let at = it.publishedAt?.getTime() ?? now.getTime();
    if (at > now.getTime()) at = now.getTime();
    if (at < oldest) continue;
    const { rowCount } = await db.query(
      `INSERT INTO articles (source_id, guid, url, title, summary, published_at, fetched_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (source_id, guid) DO NOTHING`,
      [sourceId, it.guid, it.url, it.title, it.summary, new Date(at), now],
    );
    added += rowCount;
  }
  return added;
}

export async function assignStories(client, now) {
  const since = new Date(now.getTime() - WINDOW_HOURS * 3600e3);
  const { rows: pool } = await client.query(
    `SELECT id, story_id AS "storyId", title, summary, published_at AS "publishedAt"
       FROM articles WHERE story_id IS NOT NULL AND published_at > $1 ORDER BY published_at, id`,
    [since],
  );
  const { rows: incoming } = await client.query(
    `SELECT id, title, summary, published_at AS "publishedAt"
       FROM articles WHERE story_id IS NULL ORDER BY published_at, id`,
  );
  if (!incoming.length) return { assigned: 0, created: 0, developments: 0 };

  const byId = new Map(incoming.map((a) => [a.id, a]));
  const titlesByStory = new Map();
  for (const a of pool) {
    if (!titlesByStory.has(a.storyId)) titlesByStory.set(a.storyId, []);
    titlesByStory.get(a.storyId).push(a.title);
  }

  const keyToStory = new Map();
  let created = 0;
  let developments = 0;
  for (const r of assign(pool, incoming)) {
    const a = byId.get(r.id);
    let storyId = r.storyId ?? keyToStory.get(r.newKey);
    if (!storyId) {
      const { rows } = await client.query(
        `INSERT INTO stories (title, created_at, last_article_at, last_development_at)
         VALUES ($1, $2, $2, $2) RETURNING id`,
        [a.title, a.publishedAt],
      );
      storyId = rows[0].id;
      keyToStory.set(r.newKey, storyId);
      created++;
    }
    const previous = titlesByStory.get(storyId) ?? [];
    const dev = isDevelopment(a.title, previous);
    previous.push(a.title);
    titlesByStory.set(storyId, previous);
    if (dev) developments++;
    await client.query(
      `UPDATE articles SET story_id = $2, is_development = $3, match_score = $4 WHERE id = $1`,
      [a.id, storyId, dev, r.score],
    );
    await client.query(
      `UPDATE stories SET last_article_at = greatest(last_article_at, $2),
         last_development_at = CASE WHEN $3 THEN greatest(last_development_at, $2) ELSE last_development_at END
       WHERE id = $1`,
      [storyId, a.publishedAt, dev],
    );
  }
  return { assigned: incoming.length, created, developments };
}

// One full pass. Returns a summary for logs.
export async function collectOnce(pool, { now = new Date(), fetchImpl = fetch } = {}) {
  const run = await withLock(pool, LOCK_KEY, async () => {
    const sources = await activeSources(pool);
    const perSource = {};
    await Promise.all(
      sources.map(async (s) => {
        try {
          const r = await fetchFeed(s, fetchImpl);
          const added = r.items.length
            ? await storeItems(pool, s.id, r.items, now, { firstFetch: !s.last_fetched_at })
            : 0;
          await pool.query(
            `UPDATE sources SET last_fetched_at = $2, last_status = $3, last_error = $4,
               etag = coalesce($5, etag), last_modified = coalesce($6, last_modified) WHERE id = $1`,
            [s.id, now, r.status, r.error ?? null, r.etag ?? null, r.lastModified ?? null],
          );
          perSource[s.id] = r.error ?? added;
        } catch (err) {
          perSource[s.id] = `error: ${err.message}`;
          await pool.query(
            `UPDATE sources SET last_fetched_at = $2, last_status = NULL, last_error = $3 WHERE id = $1`,
            [s.id, now, String(err.message).slice(0, 300)],
          );
        }
      }),
    );
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const stories = await assignStories(client, now);
      await client.query("COMMIT");
      return { perSource, ...stories };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  });
  return run.locked ? run.result : { skipped: "another collector is running" };
}
