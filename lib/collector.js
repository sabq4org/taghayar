// Fetches the feeds, stores new articles, then assigns them to stories.
import { filterItemsSince, parseFeed, parseSpaNews, isSpaFeed, readPublisherByline } from "./feeds.js";
import { assign, isDevelopment } from "./cluster.js";
import { evaluateEditorialCandidate, enforceEditorialPolicy } from "./editorial.js";
import { developmentFromSyndication, isSpaSource, syndicationEvidence, syndicationFingerprint } from "./syndication.js";
import { activeSources, withLock } from "./db.js";

export const USER_AGENT = "taghayar-news-reader/0.1 (+https://taghayar.com)";
const FETCH_TIMEOUT_MS = 15_000;
const MAX_FEED_BYTES = 3 * 1024 * 1024;
const WINDOW_HOURS = 48;
// One collector at a time across replicas. (7_316_442 was the old session-lock key; a
// copy of it may still be stuck on a pooled connection, so the key moved.)
const LOCK_KEY = 7_316_444;
const BYLINE_COLUMN = new WeakMap();

export function parseNewsStartAt(value = process.env.NEWS_START_AT) {
  if (value == null || String(value).trim() === "") return null;
  const time = Date.parse(String(value));
  if (!Number.isFinite(time)) throw new Error("NEWS_START_AT must be a valid date");
  return new Date(time);
}

async function hasFeedByline(db) {
  if (BYLINE_COLUMN.has(db)) return BYLINE_COLUMN.get(db);
  const { rows } = await db.query(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'articles' AND column_name = 'feed_byline'
     ) AS ok`,
  );
  const ok = rows[0]?.ok === true;
  BYLINE_COLUMN.set(db, ok);
  return ok;
}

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
export async function storeItems(db, sourceId, items, now, { firstFetch = false, startAt = null } = {}) {
  let added = 0;
  const withByline = items.some((it) => it.byline) && await hasFeedByline(db);
  const oldest = now.getTime() - WINDOW_HOURS * 3600e3;
  for (const it of filterItemsSince(items, startAt)) {
    if (!it.publishedAt && firstFetch) continue;
    let at = it.publishedAt?.getTime() ?? now.getTime();
    if (at > now.getTime()) at = now.getTime();
    if (at < oldest) continue;
    const { rowCount } = withByline
      ? await db.query(
        `INSERT INTO articles (source_id, guid, url, title, summary, published_at, fetched_at, feed_byline)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (source_id, guid) DO NOTHING`,
        [sourceId, it.guid, it.url, it.title, it.summary, new Date(at), now, it.byline],
      )
      : await db.query(
        `INSERT INTO articles (source_id, guid, url, title, summary, published_at, fetched_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (source_id, guid) DO NOTHING`,
        [sourceId, it.guid, it.url, it.title, it.summary, new Date(at), now],
      );
    added += rowCount;
  }
  return added;
}

async function enrichCarrierByline(candidate, peers, client, fetchImpl) {
  if (!fetchImpl || !isSpaSource(candidate)) return;
  const peer = peers.find((p) => p.sourceId === "almowaten" && p.isDevelopment && !p.byline && !p.editorialReviewedAt
    && syndicationEvidence(candidate, [p]).evidence?.exactText);
  if (!peer) return;
  const byline = await readPublisherByline(peer, fetchImpl);
  if (!byline) return;
  peer.byline = byline;
  if (await hasFeedByline(client)) await client.query("UPDATE articles SET feed_byline = $2 WHERE id = $1", [peer.id, byline]);
}

export async function assignStories(client, now, { reviewAll = process.env.EDITORIAL_REVIEW_ALL === "1", fetchImpl = null } = {}) {
  const since = new Date(now.getTime() - WINDOW_HOURS * 3600e3);
  const bylineSelect = await hasFeedByline(client) ? `, feed_byline AS "byline"` : `, NULL::text AS "byline"`;
  const { rows: pool } = await client.query(
    `SELECT id, story_id AS "storyId", source_id AS "sourceId", (SELECT name FROM sources WHERE id = articles.source_id) AS "sourceName",
            is_development AS "isDevelopment", url${bylineSelect},
            editorial_reviewed_at AS "editorialReviewedAt", title, summary,
            published_at AS "publishedAt", fetched_at AS "fetchedAt"
       FROM articles
      WHERE story_id IS NOT NULL AND editorial_status = 'approved' AND published_at > $1
      ORDER BY published_at, id`,
    [since],
  );
  const { rows: incoming } = await client.query(
    `SELECT id, source_id AS "sourceId", (SELECT name FROM sources WHERE id = articles.source_id) AS "sourceName",
            is_development AS "isDevelopment", url${bylineSelect},
            editorial_reviewed_at AS "editorialReviewedAt", title, summary,
            published_at AS "publishedAt", fetched_at AS "fetchedAt"
       FROM articles
      WHERE story_id IS NULL AND editorial_status = 'approved'
      ORDER BY published_at, id`,
  );
  if (!incoming.length) return { assigned: 0, created: 0, developments: 0 };

  const byId = new Map(incoming.map((a) => [a.id, a]));
  const articlesByStory = new Map();
  for (const a of pool) {
    if (!articlesByStory.has(a.storyId)) articlesByStory.set(a.storyId, []);
    articlesByStory.get(a.storyId).push(a);
  }

  const keyToStory = new Map();
  let created = 0;
  let developments = 0;
  const matchingLeads = new Map();
  const rememberLead = (article, id) => {
    const lead = syndicationFingerprint(article);
    if (lead && !matchingLeads.has(lead)) matchingLeads.set(lead, { article, id });
  };
  for (const peer of pool) rememberLead(peer, peer.storyId);
  for (const r of assign(pool, incoming)) {
    const a = byId.get(r.id);
    let storyId = r.storyId ?? keyToStory.get(r.newKey);
    if (storyId == null) {
      const match = matchingLeads.get(syndicationFingerprint(a));
      if (match && syndicationEvidence(a, [match.article]).copy) {
        storyId = match.id;
        keyToStory.set(r.newKey, storyId);
      }
    }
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
    const previous = articlesByStory.get(storyId) ?? [];
    await enrichCarrierByline(a, previous, client, fetchImpl);
    const baselineDevelopment = isDevelopment(a.title, previous.map((p) => p.title));
    const development = developmentFromSyndication(a, previous, baselineDevelopment);
    const creditedCopy = development.canonical
      ? previous.find((p) => p.id === development.syndication.evidence.peerId)
      : null;
    const replaceCredit = Boolean(creditedCopy?.isDevelopment && !creditedCopy.editorialReviewedAt);
    let dev = creditedCopy ? replaceCredit : development.isDevelopment;
    const newEvent = dev && !replaceCredit;
    const editorial = enforceEditorialPolicy(
      evaluateEditorialCandidate(a, previous, { matchScore: r.score, requireNovelty: newEvent }),
      { reviewAll, isDevelopment: newEvent, hasPrevious: previous.length > 0 },
    );
    const publicStoryId = editorial.status === "approved" ? storyId : null;
    let availableAt = a.fetchedAt;
    if (publicStoryId && replaceCredit) {
      const replaced = await client.query(
        `UPDATE articles SET is_development = false WHERE id = $1 AND story_id = $2 AND is_development
         AND editorial_status = 'approved' AND editorial_reviewed_at IS NULL RETURNING fetched_at`,
        [creditedCopy.id, storyId],
      );
      if (replaced.rowCount) {
        creditedCopy.isDevelopment = false;
        availableAt = replaced.rows[0].fetched_at;
      } else {
        dev = false;
      }
    }
    if (publicStoryId && newEvent) developments++;
    if (publicStoryId != null) {
      a.isDevelopment = dev;
      rememberLead(a, storyId);
      previous.push(a);
      articlesByStory.set(storyId, previous);
    }
    await client.query(
      `UPDATE articles SET story_id = $2, editorial_proposed_story_id = $3,
         is_development = $4, match_score = $5,
         editorial_original_fetched_at = coalesce(editorial_original_fetched_at, fetched_at),
         editorial_status = $6, editorial_reason = $7, editorial_checked_at = now(),
         fetched_at = $8,
         editorial_available_at = CASE WHEN $6 = 'approved' THEN $8::timestamptz ELSE NULL END
       WHERE id = $1`,
      [a.id, publicStoryId, editorial.status === "approved" ? null : storyId, dev, r.score, editorial.status, editorial.reasons?.join(",") || null, availableAt],
    );
    if (publicStoryId != null) await client.query(
      `UPDATE stories SET last_article_at = greatest(last_article_at, $2),
         last_development_at = CASE WHEN $3 THEN greatest(last_development_at, $2) ELSE last_development_at END
       WHERE id = $1`,
      [publicStoryId, a.publishedAt, newEvent],
    );
  }
  return { assigned: incoming.length, created, developments };
}

// One full pass. Returns a summary for logs.
export async function collectOnce(pool, { now = new Date(), fetchImpl = fetch, reviewAll = process.env.EDITORIAL_REVIEW_ALL === "1", newsStartAt = parseNewsStartAt() } = {}) {
  const run = await withLock(pool, LOCK_KEY, async () => {
    const sources = await activeSources(pool);
    const perSource = {};
    await Promise.all(
      sources.map(async (s) => {
        try {
          const r = await fetchFeed(s, fetchImpl);
          const added = r.items.length
            ? await storeItems(pool, s.id, r.items, now, { firstFetch: !s.last_fetched_at, startAt: newsStartAt })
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
      const stories = await assignStories(client, now, { reviewAll, fetchImpl });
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
