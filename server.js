// وش تغيّر؟ web server and feed collector.
//   DATABASE_URL            Postgres connection (required to serve stories)
//   PORT                    default 8080
//   BASE_URL                canonical origin, default https://taghayar.com
//   COLLECT_EVERY_MINUTES   collector interval, default 5; 0 turns it off
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT
//                           follow alerts (Web Push); off until set and db/schema_push.sql is applied
//   APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID, APNS_KEY (.p8 text) or APNS_KEY_FILE (path)
//                           follow alerts for the iOS app; off until set and db/schema_apns.sql is applied
//   ANTHROPIC_API_KEY       «الجديد» lines and sections by Claude; off until set and db/schema_llm.sql is applied
//   FEED_JUDGE              on: the main feed follows Claude's story verdicts (stored for comparison otherwise)
//   STORY_MERGE             on: stories Claude finds to be one are joined (recorded only otherwise)
//   METRICS_KEY             opens /internal/metrics?key=…; trial counters are on once db/schema_metrics.sql is applied
// Until the database answers and db/schema.sql has been applied, the server keeps
// serving the original static demo, so deploying this never takes the site down.
import http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { brotliCompressSync, gzipSync, constants as zlibConstants } from "node:zlib";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createPool, movingNow, movingCandidates, storyWithArticles, developmentsFor, addReport, sourceCount, upsertSources, indexableStories, archiveStories, searchStories } from "./lib/db.js";
import { collectOnce } from "./lib/collector.js";
import { appSummary, esc, layout, movingPage, todayPage, searchPage, storyPage, archivePage, developmentsOf, safeHref, followingPage, messagePage, setAssetVersion, setSpendingEnabled, setPushKey, sitemapXml, rssXml, STORY_MIN_OUTLETS, todayDateLabel, todayDateKey } from "./lib/views.js";
import { posTablesReady, loadSpending } from "./lib/pos-db.js";
import { spendingPage, cityPage, cityKeys } from "./lib/pos-views.js";
import { cleanSubscription, followStory, followStories, unfollowStory, removeSubscription, followedStories, pushTablesReady, sendDue, webPushSender } from "./lib/push.js";
import { llmCaller, llmTablesReady, enrichDue, rankDue, enrichMoving, enrichStory, SECTIONS, CHANGE_KINDS, judgeDue, verdictsReady, verdictsFor } from "./lib/llm.js";
import { linkDue, linksReady, mergedInto, resolveStories } from "./lib/linker.js";
import { cleanEvent, countEvent, metricsTablesReady, metricsReport, metricsPage } from "./lib/metrics.js";
import { cleanToken, cleanAlertMode, followApns, followApnsMany, unfollowApns, removeApnsDevice, followedApns, apnsStatus, setApnsMode, apnsTablesReady, apnsDailyTablesReady, sendApnsDue, apnsSender } from "./lib/apns.js";
import { sendApnsDigestDue } from "./lib/apns-digest.js";
import { editorialDesk } from "./lib/editorial-desk.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const STATIC = new Map([
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/static/feed.css", ["public/feed.css", "text/css; charset=utf-8"]],
  ["/static/app.js", ["public/app.js", "text/javascript; charset=utf-8"]],
  ["/static/theme.js", ["public/theme.js", "text/javascript; charset=utf-8"]],
  ["/static/favicon.svg", ["public/favicon.svg", "image/svg+xml"]],
  ["/static/spending.css", ["public/spending.css", "text/css; charset=utf-8"]],
  ["/static/icon-192.png", ["public/icon-192.png", "image/png"]],
  ["/static/icon-512.png", ["public/icon-512.png", "image/png"]],
  ["/static/apple-touch-icon.png", ["public/apple-touch-icon.png", "image/png"]],
  ["/static/og-card.png", ["public/og-card.png", "image/png"]],
  ["/manifest.webmanifest", ["public/manifest.webmanifest", "application/manifest+json; charset=utf-8"]],
  ["/assets/plex-regular.woff2", ["assets/plex-regular.woff2", "font/woff2"]],
  ["/assets/plex-bold.woff2", ["assets/plex-bold.woff2", "font/woff2"]],
  ["/assets/plex-regular.ttf", ["assets/plex-regular.ttf", "font/ttf"]],
  ["/assets/plex-bold.ttf", ["assets/plex-bold.ttf", "font/ttf"]],
]);

// The service worker must sit at the root so its scope covers every page, and must not
// be cached long, or a fix would take a day to reach readers.
const WORKER = ["public/sw.js", "text/javascript; charset=utf-8"];

// The original static demo, served only while no database is ready.
const DEMO = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/index.html", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/data.js", ["data.js", "text/javascript; charset=utf-8"]],
  ["/assets/metro.jpg", ["assets/metro.jpg", "image/jpeg"]],
  ["/assets/library.jpg", ["assets/library.jpg", "image/jpeg"]],
  ["/assets/stadium.jpg", ["assets/stadium.jpg", "image/jpeg"]],
  ["/assets/festival.jpg", ["assets/festival.jpg", "image/jpeg"]],
]);

const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

const COMPRESSIBLE = /^(text\/|application\/(xml|rss\+xml|json|manifest\+json)|image\/svg\+xml)/i;

function etagMatches(header, etag) {
  if (!header) return false;
  const bare = etag.replace(/^W\//, "");
  return String(header)
    .split(",")
    .some((tag) => tag.trim() === "*" || tag.trim().replace(/^W\//, "") === bare);
}

function send(res, status, body, type = "text/html; charset=utf-8", extra = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body ?? "");
  const headers = { "content-type": type, ...SECURITY_HEADERS, ...extra };
  const isRead = res.req.method === "GET" || res.req.method === "HEAD";
  if (isRead && status === 200 && buf.length > 0 && !headers.etag) {
    const etag = `W/"${createHash("sha256").update(buf).digest("hex").slice(0, 16)}"`;
    headers.etag = etag;
    if (etagMatches(res.req.headers["if-none-match"], etag)) {
      delete headers["content-type"];
      res.writeHead(304, headers);
      res.end();
      return;
    }
  }
  let payload = buf;
  if (buf.length >= 1024 && COMPRESSIBLE.test(type) && !headers["content-encoding"]) {
    const ae = String(res.req.headers["accept-encoding"] || "");
    headers.vary = headers.vary ? `${headers.vary}, accept-encoding` : "accept-encoding";
    if (/\bbr\b/i.test(ae)) {
      payload = brotliCompressSync(buf, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } });
      headers["content-encoding"] = "br";
    } else if (/\bgzip\b/i.test(ae)) {
      payload = gzipSync(buf, { level: 6 });
      headers["content-encoding"] = "gzip";
    }
  }
  res.writeHead(status, headers);
  res.end(res.req.method === "HEAD" ? undefined : payload);
}

const JSON_TYPE = "application/json; charset=utf-8";
const iso = (d) => new Date(d).toISOString();

// JSON for the iOS app, built from the same queries as the web pages.
export function appNow(stories, outlets, sections = null) {
  return {
    selectionVersion: 1,
    outlets,
    ...(sections ? { sections: Object.entries(sections).map(([key, label]) => ({ key, label })) } : {}),
    stories: stories.map((s) => ({
      id: String(s.id),
      title: s.brief_headline || s.title,
      brief: s.status_now ?? null,
      keyFact: s.key_fact ?? null,
      outlets: s.outlets,
      contributingOutlets: s.outlets,
      developments: s.developments,
      recentDevs: s.recent_devs,
      latest: {
        id: String(s.latest_id),
        title: s.latest_title,
        line: s.latest_line ?? null,
        changeKind: s.latest_change_kind ?? null,
        changeLabel: (s.latest_change_kind && CHANGE_KINDS[s.latest_change_kind]) || null,
        source: s.latest_source,
        at: iso(s.latest_at),
        fetchedAt: iso(s.latest_fetched_at),
      },
      section: s.section ?? null,
      hourly: s.hourly,
      lastDevelopmentAt: iso(s.last_development_at),
      createdAt: iso(s.created_at),
      repeatsSince: s.repeats_since ?? 0,
      devsFetchedAt: s.devs_fetched_at ? iso(s.devs_fetched_at) : null,
    })),
  };
}

// The archive list for the app: the same rows /archive renders, 30 a page.
export function appArchive({ stories, total, page, pageSize }) {
  return {
    page,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
    total,
    stories: stories.map((s) => ({
      id: String(s.id),
      title: s.brief_headline || s.title,
      ...(s.status_now ? { brief: s.status_now } : {}),
      ...(s.key_fact ? { keyFact: s.key_fact } : {}),
      outlets: s.outlets,
      contributingOutlets: s.outlets,
      developments: s.developments,
      createdAt: iso(s.created_at),
      latest: { title: s.latest_line || s.latest_title, source: s.latest_source, at: iso(s.latest_at) },
    })),
  };
}

// Daily executive briefing for the app («خلاصة اليوم في دقيقة»).
export function appToday(stories, outlets, now, sections = null) {
  const top = stories.slice(0, 6);
  const developmentsCount = top.reduce((sum, s) => sum + Math.max(0, (Number(s.developments) || 0) - 1), 0);
  const base = appNow(top, outlets, sections);
  return {
    date: todayDateKey(now),
    dateLabel: todayDateLabel(now),
    outlets,
    storiesCount: top.length,
    developmentsCount,
    stories: base.stories,
  };
}

// Arabic-normalized story search results for the app.
export function appSearch({ query, stories }) {
  return {
    query: String(query ?? "").trim(),
    total: stories.length,
    stories: stories.map((s) => ({
      id: String(s.id),
      title: s.brief_headline || s.title,
      brief: s.status_now ?? null,
      keyFact: s.key_fact ?? null,
      outlets: s.outlets,
      contributingOutlets: s.outlets,
      developments: s.developments,
      createdAt: iso(s.created_at),
      latest: { title: s.latest_line || s.latest_title, source: s.latest_source, at: iso(s.latest_at) },
    })),
  };
}

export function outletMix(articles) {
  const counts = new Map();
  for (const a of articles) {
    const e = counts.get(a.source_id) ?? { name: a.source_name, n: 0 };
    e.n++;
    counts.set(a.source_id, e);
  }
  return [...counts.values()].sort((a, b) => b.n - a.n);
}

export function appStoryJson({ story, articles }) {
  const link = (u) => safeHref(u) || null;
  const contributions = articles.filter((a) => a.is_development);
  const contributors = outletMix(contributions);
  return {
    id: String(story.id),
    title: story.brief_headline || story.title,
    brief: story.status_now ?? null,
    keyFact: story.key_fact ?? null,
    section: story.section ?? null,
    createdAt: iso(story.created_at),
    outlets: contributors.length,
    developments: developmentsOf(contributions).map((d) => ({
      id: String(d.id),
      title: d.title,
      summary: appSummary(d.summary, d.title),
      line: d.new_line ?? null,
      changeKind: d.change_kind ?? null,
      changeLabel: (d.change_kind && CHANGE_KINDS[d.change_kind]) || null,
      source: d.source_name,
      sourceId: d.source_id,
      url: link(d.url),
      at: iso(d.published_at),
      fetchedAt: iso(d.fetched_at),
      repeats: d.repeats.map((r) => ({ source: r.source_name, sourceId: r.source_id, title: r.title, url: link(r.url), at: iso(r.published_at) })),
    })),
    // Only publications that originated information contribute to this list.
    outletMix: contributors,
  };
}

// Small per-IP limit for the write endpoint.
function rateLimiter(limit, windowMs) {
  const hits = new Map();
  return (ip, now = Date.now()) => {
    const h = hits.get(ip);
    if (!h || now > h.reset) {
      if (hits.size > 10_000) {
        for (const [key, value] of hits) if (now > value.reset) hits.delete(key);
        if (hits.size > 10_000) return false; // fail closed under a flood
      }
      hits.set(ip, { n: 1, reset: now + windowMs });
      return true;
    }
    h.n++;
    return h.n <= limit;
  };
}

export async function assetVersion() {
  const hash = createHash("sha256");
  for (const [file] of STATIC.values()) hash.update(await readFile(path.join(ROOT, file)));
  return hash.digest("hex").slice(0, 10);
}

// Small JSON bodies only.
async function readJson(req, limit = 4096) {
  if (!/^application\/json\b/i.test(String(req.headers["content-type"] || ""))) return null;
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

// Railway's proxy appends the client address, so the last entry is the one it added.
export function clientIp(req) {
  const real = req.headers["x-real-ip"];
  if (typeof real === "string" && real.trim()) return real.trim();
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  return fwd.at(-1) || req.socket.remoteAddress || "";
}

// `db` may be a pool or a function returning the pool once the schema is ready.
export function createApp({ db, baseUrl = "https://taghayar.com", clock = () => new Date(), spending = () => false, push = () => false, apns = () => false, apnsDaily = () => false, metrics = () => false, metricsKey = "", llm = () => false, judge = () => false, editorialKey = "" }) {
  const origin = String(baseUrl || "https://taghayar.com").replace(/\/+$/, "");
  const allowReport = rateLimiter(10, 60_000);
  const allowPush = rateLimiter(60, 60_000);
  const allowSearch = rateLimiter(60, 60_000);
  const apnsOn = typeof apns === "function" ? apns : () => apns;
  const apnsDailyOn = typeof apnsDaily === "function" ? apnsDaily : () => apnsDaily;
  const pushOn = typeof push === "function" ? push : () => push;
  const metricsOn = typeof metrics === "function" ? metrics : () => metrics;
  const llmOn = typeof llm === "function" ? llm : () => llm;
  const judgeOn = typeof judge === "function" ? judge : () => judge;
  const feedOptions = () => (judgeOn() ? { verdicts: verdictsFor } : {});
  const allowEvent = rateLimiter(120, 60_000);
  const getDb = typeof db === "function" ? db : () => db;
  const spendingOn = typeof spending === "function" ? spending : () => spending;
  // The sitemap is rebuilt at most every ten minutes; crawlers fetch it far less often.
  let sitemapCache = null;
  const sitemap = async (db, now) => {
    if (sitemapCache && now - sitemapCache.at < 600_000) return sitemapCache.xml;
    const stories = await indexableStories(db, now, STORY_MIN_OUTLETS);
    const latestStoryAt = stories[0]?.updated_at;
    const urls = [
      { loc: `${origin}/`, ...(latestStoryAt ? { lastmod: latestStoryAt } : {}) },
      { loc: `${origin}/today`, ...(latestStoryAt ? { lastmod: latestStoryAt } : {}) },
      { loc: `${origin}/archive`, ...(latestStoryAt ? { lastmod: latestStoryAt } : {}) },
    ];
    if (spendingOn()) {
      const data = await loadSpending(db);
      if (data) {
        const lastWeekEnd = data.ds.weeks?.at(-1)?.end;
        urls.push({ loc: `${origin}/spending`, ...(lastWeekEnd ? { lastmod: lastWeekEnd } : {}) });
        for (const key of cityKeys(data.ds)) {
          urls.push({ loc: `${origin}/spending/city/${key}`, ...(lastWeekEnd ? { lastmod: lastWeekEnd } : {}) });
        }
      }
    }
    for (const s of stories) {
      urls.push({ loc: `${origin}/story/${s.id}`, lastmod: s.updated_at });
    }
    const xml = sitemapXml(urls);
    sitemapCache = { at: now, xml };
    return xml;
  };
  let rssCache = null;
  const rss = async (db, now) => {
    if (rssCache && now - rssCache.at < 300_000) return rssCache.xml;
    const { stories } = await archiveStories(db, now, STORY_MIN_OUTLETS, { page: 1, pageSize: 30 });
    const xml = rssXml({ stories, baseUrl: origin, now });
    rssCache = { at: now, xml };
    return xml;
  };

  return async function handle(req, res) {
    let p = "";
    try {
      const url = new URL(req.url, "http://local");
      p = url.pathname;
      const isRead = req.method === "GET" || req.method === "HEAD";
      if (isRead && p.length > 1 && p.endsWith("/")) {
        const clean = p.replace(/\/+$/, "") || "/";
        return send(res, 301, "", "text/plain; charset=utf-8", { location: `${clean}${url.search}` });
      }
      const db = getDb();
      if (p === "/internal/editorial") return await editorialDesk(req, res, { db, key: editorialKey, origin, send });
      if (isRead && STATIC.has(p)) {
        const [file, type] = STATIC.get(p);
        const body = await readFile(path.join(ROOT, file));
        const cacheControl = url.searchParams.has("v") ? "public, max-age=31536000, immutable" : "public, max-age=3600";
        return send(res, 200, body, type, { "cache-control": cacheControl });
      }
      if (isRead && p === "/sw.js") {
        const body = await readFile(path.join(ROOT, WORKER[0]));
        return send(res, 200, body, WORKER[1], { "cache-control": "no-cache" });
      }
      if (isRead && p === "/healthz") return send(res, 200, "ok", "text/plain; charset=utf-8");
      if (isRead && p === "/robots.txt") {
        return send(res, 200, `User-agent: *\nDisallow: /api/\nDisallow: /healthz\nSitemap: ${origin}/sitemap.xml\n`, "text/plain; charset=utf-8");
      }
      if (!db) {
        if (isRead && p.startsWith("/api/app/")) return send(res, 503, "{}", JSON_TYPE, { "cache-control": "no-store" });
        if (isRead && (p === "/sitemap.xml" || p === "/rss.xml")) {
          return send(res, 503, "", "text/plain; charset=utf-8", { "retry-after": "60", "cache-control": "no-store" });
        }
        if (isRead && DEMO.has(p)) {
          const [file, type] = DEMO.get(p);
          return send(res, 200, await readFile(path.join(ROOT, file)), type, { "cache-control": "no-cache", "x-robots-tag": "noindex, nofollow" });
        }
        return send(res, 404, messagePage({ title: "لم نجد هذه الصفحة", text: "قد يكون الرابط غير صحيح." }));
      }
      const now = clock();

      if (isRead && p === "/") {
        const [all, outlets] = await Promise.all([movingNow(db, now, undefined, feedOptions()), sourceCount(db)]);
        const section = url.searchParams.get("section") || "";
        if (section && (!llmOn() || !Object.hasOwn(SECTIONS, section))) {
          return send(res, 301, "", "text/plain; charset=utf-8", { location: "/" });
        }
        if (llmOn()) await enrichMoving(db, all);
        const stories = section ? all.filter((s) => s.section === section) : all;
        const page = movingPage({ stories, allStories: all, outlets, now, baseUrl: origin, sections: llmOn() ? SECTIONS : null, section });
        return send(res, 200, page, undefined, { "cache-control": "no-cache" });
      }
      if (isRead && p === "/today") {
        const [stories, outlets] = await Promise.all([movingNow(db, now, 6), sourceCount(db)]);
        if (llmOn()) await enrichMoving(db, stories);
        const page = todayPage({ stories, outlets, now, baseUrl: origin, sections: llmOn() ? SECTIONS : null });
        return send(res, 200, page, undefined, { "cache-control": "no-cache" });
      }
      if (isRead && p === "/search") {
        const q = (url.searchParams.get("q") || "").slice(0, 120);
        if (q.trim() && !allowSearch(clientIp(req))) {
          return send(res, 429, messagePage({ title: "طلبات كثيرة", text: "جرّب البحث مرة أخرى بعد دقيقة.", outlets: await sourceCount(db) }));
        }
        const [{ stories }, outlets] = await Promise.all([
          q.trim() ? searchStories(db, q, now, { limit: 30 }) : Promise.resolve({ stories: [] }),
          sourceCount(db),
        ]);
        if (llmOn() && stories.length) await enrichMoving(db, stories);
        const page = searchPage({ query: q, stories, outlets, now, baseUrl: origin, sections: llmOn() ? SECTIONS : null });
        return send(res, 200, page, undefined, { "cache-control": "no-cache" });
      }
      if (isRead && p === "/archive") {
        const pageParam = url.searchParams.get("page");
        if (pageParam === "1") {
          return send(res, 301, "", "text/plain; charset=utf-8", { location: "/archive" });
        }
        if (pageParam !== null && !/^[1-9]\d{0,4}$/.test(pageParam)) {
          return send(res, 404, messagePage({ title: "لم نجد هذه الصفحة", text: "قد يكون الرابط غير صحيح.", outlets: await sourceCount(db) }));
        }
        const page = pageParam ? Number(pageParam) : 1;
        const pageSize = 30;
        const [{ stories, total }, outlets] = await Promise.all([
          archiveStories(db, now, STORY_MIN_OUTLETS, { page, pageSize }),
          sourceCount(db),
        ]);
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        if (page > totalPages) {
          return send(res, 404, messagePage({ title: "لم نجد هذه الصفحة", text: "قد يكون الرابط غير صحيح.", outlets }));
        }
        return send(res, 200, archivePage({ stories, page, totalPages, total, outlets, now, baseUrl: origin }), undefined, { "cache-control": "no-cache" });
      }
      if (isRead && p === "/following") {
        return send(res, 200, followingPage({ outlets: await sourceCount(db), baseUrl: origin }), undefined, { "cache-control": "no-cache" });
      }
      if (isRead && p === "/sitemap.xml") {
        return send(res, 200, await sitemap(db, now), "application/xml; charset=utf-8", { "cache-control": "public, max-age=600" });
      }
      if (isRead && p === "/rss.xml") {
        return send(res, 200, await rss(db, now), "application/rss+xml; charset=utf-8", { "cache-control": "public, max-age=300" });
      }
      if (isRead && spendingOn() && (p === "/spending" || p.startsWith("/spending/city/"))) {
        const [data, outlets] = await Promise.all([loadSpending(db), sourceCount(db)]);
        if (!data) {
          return send(res, 503, messagePage({ title: "نبض الإنفاق", text: "لم تصل بيانات البنك المركزي بعد.", outlets }));
        }
        if (p === "/spending") {
          return send(res, 200, spendingPage({ ...data, outlets, baseUrl: origin }), undefined, { "cache-control": "no-cache" });
        }
        const key = p.slice("/spending/city/".length);
        const html = /^[a-z0-9-]{1,60}$/.test(key) ? cityPage({ ds: data.ds, key, outlets, baseUrl: origin }) : null;
        if (!html) return send(res, 404, messagePage({ title: "لم نجد هذه المدينة", text: "قد يكون الرابط غير صحيح.", outlets }));
        return send(res, 200, html, undefined, { "cache-control": "no-cache" });
      }
      const storyMatch = p.match(/^\/story\/(\d{1,15})$/);
      if (isRead && storyMatch) {
        const [found, outlets] = await Promise.all([storyWithArticles(db, storyMatch[1], now), sourceCount(db)]);
        if (!found || !found.articles.length) {
          const into = await mergedInto(db, storyMatch[1]);
          if (into) return send(res, 301, "", "text/plain; charset=utf-8", { location: `/story/${into}` });
          return send(res, 404, messagePage({ title: "لم نجد هذه القصة", text: "قد يكون الرابط غير صحيح.", outlets }));
        }
        if (llmOn()) await enrichStory(db, found);
        return send(res, 200, storyPage({ ...found, outlets, now, baseUrl: origin }), undefined, { "cache-control": "no-cache" });
      }
      if (isRead && p === "/api/stories") {
        const ids = (url.searchParams.get("ids") || "")
          .split(",")
          .filter((id) => /^\d{1,15}$/.test(id))
          .slice(0, 100);
        // A followed story that was merged answers under the id the client asked for.
        const at = await resolveStories(db, ids);
        const rows = await developmentsFor(db, [...new Set(at.values())], now, llmOn());
        const byId = new Map(rows.map((r) => [String(r.id), r]));
        const answer = ids.filter((id) => byId.has(at.get(id))).map((id) => ({ ...byId.get(at.get(id)), id: at.get(id) === id ? byId.get(id).id : id }));
        return send(res, 200, JSON.stringify(answer), "application/json; charset=utf-8", { "cache-control": "no-store" });
      }
      if (isRead && p === "/api/app/now") {
        const [stories, outlets] = await Promise.all([movingNow(db, now, undefined, feedOptions()), sourceCount(db)]);
        if (llmOn()) await enrichMoving(db, stories);
        return send(res, 200, JSON.stringify(appNow(stories, outlets, llmOn() ? SECTIONS : null)), JSON_TYPE, { "cache-control": "no-store" });
      }
      if (isRead && p === "/api/app/today") {
        const [stories, outlets] = await Promise.all([movingNow(db, now, 6), sourceCount(db)]);
        if (llmOn()) await enrichMoving(db, stories);
        return send(res, 200, JSON.stringify(appToday(stories, outlets, now, llmOn() ? SECTIONS : null)), JSON_TYPE, { "cache-control": "no-store" });
      }
      if (isRead && p === "/api/app/search") {
        const q = (url.searchParams.get("q") || "").slice(0, 120);
        if (q.trim() && !allowSearch(clientIp(req))) return send(res, 429, "{}", JSON_TYPE, { "cache-control": "no-store" });
        const { stories } = q.trim() ? await searchStories(db, q, now, { limit: 30 }) : { stories: [] };
        if (llmOn() && stories.length) await enrichMoving(db, stories);
        return send(res, 200, JSON.stringify(appSearch({ query: q, stories })), JSON_TYPE, { "cache-control": "no-store" });
      }
      if (isRead && p === "/api/app/archive") {
        const pageParam = url.searchParams.get("page") ?? "1";
        if (!/^[1-9]\d{0,4}$/.test(pageParam)) return send(res, 404, "{}", JSON_TYPE, { "cache-control": "no-store" });
        const page = Number(pageParam);
        const pageSize = 30;
        const { stories, total } = await archiveStories(db, now, STORY_MIN_OUTLETS, { page, pageSize });
        return send(res, 200, JSON.stringify(appArchive({ stories, total, page, pageSize })), JSON_TYPE, { "cache-control": "no-store" });
      }
      const appStory = p.match(/^\/api\/app\/story\/(\d{1,15})$/);
      if (isRead && appStory) {
        let found = await storyWithArticles(db, appStory[1], now);
        if (found && !found.articles.length) {
          // A story joined to another answers with the story it joined.
          const into = await mergedInto(db, appStory[1]);
          if (into) found = await storyWithArticles(db, into, now);
        }
        if (!found || !found.articles.length) return send(res, 404, "{}", JSON_TYPE, { "cache-control": "no-store" });
        if (llmOn()) await enrichStory(db, found);
        return send(res, 200, JSON.stringify(appStoryJson(found)), JSON_TYPE, { "cache-control": "no-store" });
      }
      if (req.method === "POST" && p === "/api/app/event") {
        if (!metricsOn()) return send(res, 204, "", "text/plain"); // clients need not know
        if (!allowEvent(clientIp(req))) return send(res, 429, "", "text/plain");
        const event = cleanEvent(await readJson(req));
        if (!event) return send(res, 400, "", "text/plain");
        await countEvent(db, event, { at: now });
        return send(res, 204, "", "text/plain");
      }
      if (isRead && p === "/internal/metrics") {
        const given = url.searchParams.get("key") || "";
        const ok = metricsKey && metricsOn() && given.length === metricsKey.length &&
          timingSafeEqual(Buffer.from(given), Buffer.from(metricsKey));
        if (!ok) return send(res, 404, messagePage({ title: "لم نجد هذه الصفحة", text: "قد يكون الرابط غير صحيح." }));
        const report = await metricsReport(db, { now });
        return send(res, 200, metricsPage({ report, layout, esc }), undefined, { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" });
      }
      const reportMatch = p.match(/^\/api\/stories\/(\d{1,15})\/report$/);
      if (req.method === "POST" && reportMatch) {
        if (!allowReport(clientIp(req))) return send(res, 429, "", "text/plain");
        let articleId = null;
        if (Number(req.headers["content-length"]) > 0 || req.headers["transfer-encoding"]) {
          const body = await readJson(req);
          if (typeof body?.articleId !== "string" || !/^\d{1,15}$/.test(body.articleId)) {
            return send(res, 400, "", "text/plain");
          }
          articleId = body.articleId;
        }
        const ok = await addReport(db, reportMatch[1], articleId);
        return send(res, ok ? 204 : 404, "", "text/plain");
      }
      const pushMatch = p.match(/^\/api\/push\/(follow|unfollow|unsubscribe|status)$/);
      if (req.method === "POST" && pushMatch) {
        if (!pushOn()) return send(res, 404, "", "text/plain");
        if (!allowPush(clientIp(req))) return send(res, 429, "", "text/plain");
        const body = await readJson(req);
        const sub = cleanSubscription(body?.subscription);
        if (!sub) return send(res, 400, "", "text/plain");
        const action = pushMatch[1];
        if (action === "unsubscribe") {
          await removeSubscription(db, sub.endpoint);
          return send(res, 204, "", "text/plain");
        }
        if (action === "status") {
          return send(res, 200, JSON.stringify({ stories: await followedStories(db, sub) }), "application/json; charset=utf-8", { "cache-control": "no-store" });
        }
        if (action === "follow" && Array.isArray(body.storyIds)) {
          const ids = body.storyIds.map(String);
          if (!ids.length || ids.length > 100 || !ids.every((id) => /^\d{1,15}$/.test(id))) return send(res, 400, "", "text/plain");
          await followStories(db, sub, await resolveStories(db, ids));
          return send(res, 204, "", "text/plain");
        }
        const asked = String(body.storyId ?? "");
        if (!/^\d{1,15}$/.test(asked)) return send(res, 400, "", "text/plain");
        const storyId = (await resolveStories(db, [asked])).get(asked);
        if (action === "follow") {
          const ok = await followStory(db, sub, storyId, asked);
          return send(res, ok ? 204 : 404, "", "text/plain");
        }
        await unfollowStory(db, sub, storyId, asked);
        return send(res, 204, "", "text/plain");
      }
      const apnsMatch = p.match(/^\/api\/apns\/(follow|unfollow|unsubscribe|status|mode)$/);
      if (req.method === "POST" && apnsMatch) {
        if (!apnsOn()) return send(res, 404, "", "text/plain");
        if (!allowPush(clientIp(req))) return send(res, 429, "", "text/plain");
        const body = await readJson(req);
        const token = cleanToken(body?.token);
        if (!token || typeof body.sandbox !== "boolean") return send(res, 400, "", "text/plain");
        const dev = { token, sandbox: body.sandbox };
        const action = apnsMatch[1];
        const requestedMode = body.mode === undefined ? "instant" : cleanAlertMode(body.mode, "");
        if (!requestedMode) return send(res, 400, "", "text/plain");
        if ((requestedMode === "daily" || (action === "follow" && requestedMode === "mute")) && !apnsDailyOn()) return send(res, 404, "", "text/plain");
        if (action === "unsubscribe") {
          await removeApnsDevice(db, token);
          return send(res, 204, "", "text/plain");
        }
        if (action === "status") {
          if (!apnsDailyOn()) return send(res, 200, JSON.stringify({ stories: await followedApns(db, dev) }), JSON_TYPE, { "cache-control": "no-store" });
          const status = await apnsStatus(db, dev);
          return send(res, 200, JSON.stringify({ ...status, capabilities: { daily: true } }), JSON_TYPE, { "cache-control": "no-store" });
        }
        if (action === "mode") {
          const asked = String(body.storyId ?? "");
          if (!/^\d{1,15}$/.test(asked)) return send(res, 400, "", "text/plain");
          const storyId = (await resolveStories(db, [asked])).get(asked);
          const ok = await setApnsMode(db, dev, storyId, requestedMode);
          return send(res, ok ? 204 : 404, "", "text/plain");
        }
        if (action === "follow" && Array.isArray(body.storyIds)) {
          const ids = body.storyIds.map(String);
          if (!ids.length || ids.length > 100 || !ids.every((id) => /^\d{1,15}$/.test(id))) return send(res, 400, "", "text/plain");
          await followApnsMany(db, dev, await resolveStories(db, ids), requestedMode);
          return send(res, 204, "", "text/plain");
        }
        const asked = String(body.storyId ?? "");
        if (!/^\d{1,15}$/.test(asked)) return send(res, 400, "", "text/plain");
        const storyId = (await resolveStories(db, [asked])).get(asked);
        if (action === "follow") {
          const ok = await followApns(db, dev, storyId, requestedMode, asked);
          return send(res, ok ? 204 : 404, "", "text/plain");
        }
        await unfollowApns(db, dev, storyId, asked);
        return send(res, 204, "", "text/plain");
      }
      if (!isRead && !reportMatch && !pushMatch && !apnsMatch) return send(res, 405, "", "text/plain", { allow: "GET, HEAD" });
      return send(res, 404, messagePage({ title: "لم نجد هذه الصفحة", text: "قد يكون الرابط غير صحيح." }));
    } catch (err) {
      console.error(JSON.stringify({ level: "error", path: p, message: err.message }));
      if (res.headersSent) return res.end();
      return send(res, 500, messagePage({ title: "حدث خطأ", text: "حاول مرة أخرى بعد قليل." }));
    }
  };
}

export async function schemaReady(pool) {
  const { rows } = await pool.query(
    `SELECT to_regclass('public.sources') IS NOT NULL AND to_regclass('public.articles') IS NOT NULL
        AND to_regclass('public.stories') IS NOT NULL AND to_regclass('public.story_reports') IS NOT NULL AS ok`,
  );
  return rows[0].ok === true;
}

async function main() {
  const pool = process.env.DATABASE_URL ? createPool(process.env.DATABASE_URL) : null;
  let live = null; // the pool, once the schema is confirmed
  setAssetVersion(await assetVersion());
  const port = Number(process.env.PORT) || 8080;
  let spending = false; // true once db/schema_pos.sql has been applied
  let pushSend = null; // set once db/schema_push.sql is applied and VAPID keys exist
  let apnsSend = null; // set once db/schema_apns.sql is applied and the APNs keys exist
  let apnsDaily = false; // true once the daily-mode migration is applied
  let metricsOn = false; // true once db/schema_metrics.sql is applied
  let llmCall = null; // set once db/schema_llm.sql is applied and ANTHROPIC_API_KEY exists
  // Claude judges every story once story_verdicts exists; the feed follows those verdicts
  // only with FEED_JUDGE=on, so they can be compared with the rules before they decide.
  let judging = false;
  // Claude checks whether a story is one already running once story_links exists; the
  // stories are joined only with STORY_MERGE=on, so the decisions can be checked first.
  let linking = false;
  const feedJudged = () => judging && process.env.FEED_JUDGE === "on";
  const server = http.createServer(
    createApp({ db: () => live, spending: () => spending, push: () => Boolean(pushSend), apns: () => Boolean(apnsSend), apnsDaily: () => Boolean(apnsDaily), metrics: () => metricsOn, llm: () => Boolean(llmCall), judge: feedJudged, metricsKey: process.env.METRICS_KEY || "", editorialKey: process.env.EDITORIAL_KEY || "", baseUrl: process.env.BASE_URL || "https://taghayar.com" }),
  );
  server.listen(port, () => console.log(`listening on ${port}`));
  if (!pool) {
    console.warn("DATABASE_URL is not set: serving the static demo.");
    return;
  }

  const every = Number(process.env.COLLECT_EVERY_MINUTES ?? 5);
  const collect = async () => {
    try {
      const r = await collectOnce(pool);
      console.log(JSON.stringify({ level: "info", event: "collect", ...r }));
    } catch (err) {
      console.error(JSON.stringify({ level: "error", event: "collect", message: err.message }));
    }
    // A quick pass over the newest developments first, so one Claude finds adds nothing
    // («لا جديد») is filed as a copy before it can send an alert. Alerts wait for the rest
    // (`hold`, lib/push.js) until a later pass checks them.
    let featuredIds = [];
    if (llmCall) {
      try {
        featuredIds = (await movingNow(pool, new Date(), undefined, feedJudged() ? { verdicts: verdictsFor } : {})).map((s) => s.id);
      } catch (err) {
        console.error(JSON.stringify({ level: "error", event: "llm-featured", message: err.message }));
      }
      try {
        const r = await enrichDue(pool, { call: llmCall, limit: 5, sections: false, briefs: false, storyIds: featuredIds });
        if (r.lines || r.failed) console.log(JSON.stringify({ level: "info", event: "llm-first", ...r }));
      } catch (err) {
        console.error(JSON.stringify({ level: "error", event: "llm-first", message: err.message }));
      }
    }
    for (const [event, send, run] of [["push", pushSend, sendDue], ["apns", apnsSend, sendApnsDue], ["apns-digest", apnsDaily ? apnsSend : null, sendApnsDigestDue]]) {
      if (!send) continue;
      try {
        const r = await run(pool, { send, hold: Boolean(llmCall) });
        if (r.sent || r.failed || r.removed || r.expired) console.log(JSON.stringify({ level: "info", event, ...r }));
        if (metricsOn && r.sent) await countEvent(pool, { kind: "alert_sent", platform: event.startsWith("apns") ? "ios" : "web" }, { by: r.sent });
      } catch (err) {
        console.error(JSON.stringify({ level: "error", event, message: err.message }));
      }
    }
    // The rest of the lines, sections, and living editorial briefs, after alerts.
    if (llmCall) {
      try {
        const r = await enrichDue(pool, { call: llmCall, storyIds: featuredIds });
        if (r.lines || r.sections || r.briefs || r.failed) console.log(JSON.stringify({ level: "info", event: "llm", ...r }));
      } catch (err) {
        console.error(JSON.stringify({ level: "error", event: "llm", message: err.message }));
      }
      try {
        const candidates = await movingCandidates(pool, new Date());
        const r = await rankDue(pool, { call: llmCall, candidates });
        if (r.ranked || r.failed) console.log(JSON.stringify({ level: "info", event: "llm-rank", ...r }));
      } catch (err) {
        console.error(JSON.stringify({ level: "error", event: "llm-rank", message: err.message }));
      }
    }
    if (llmCall && linking) {
      try {
        const r = await linkDue(pool, { call: llmCall, limit: 30, merge: process.env.STORY_MERGE === "on" });
        if (r.checked || r.failed) console.log(JSON.stringify({ level: "info", event: "link", ...r }));
      } catch (err) {
        console.error(JSON.stringify({ level: "error", event: "link", message: err.message }));
      }
    }
    if (llmCall && judging) {
      try {
        const r = await judgeDue(pool, { call: llmCall, limit: 30 });
        if (r.judged || r.failed) console.log(JSON.stringify({ level: "info", event: "judge", ...r }));
      } catch (err) {
        console.error(JSON.stringify({ level: "error", event: "judge", message: err.message }));
      }
    }
  };
  // Follow alerts: on once their tables exist and the VAPID keys are set.
  const watchPush = () => {
    const check = async () => {
      try {
        const sender = await webPushSender();
        if (!sender) return true; // no keys: nothing to wait for
        if (!(await pushTablesReady(pool))) return false;
        pushSend = sender;
        setPushKey(process.env.VAPID_PUBLIC_KEY);
        console.log("push tables ready: follow alerts enabled");
        return true;
      } catch (err) {
        console.error(JSON.stringify({ level: "error", event: "push-check", message: err.message }));
        return false;
      }
    };
    check().then((ok) => {
      if (ok) return;
      const timer = setInterval(async () => {
        if (await check()) clearInterval(timer);
      }, 300_000);
      timer.unref();
    });
  };
  // iOS app alerts: same pattern, on once the tables exist and the APNs keys are set.
  const watchApns = () => {
    const check = async () => {
      try {
        const sender = await apnsSender();
        if (!sender) return true; // no keys: nothing to wait for
        if (!(await apnsTablesReady(pool))) return false;
        apnsSend = sender;
        apnsDaily = await apnsDailyTablesReady(pool);
        console.log("apns tables ready: iOS follow alerts enabled");
        return true;
      } catch (err) {
        console.error(JSON.stringify({ level: "error", event: "apns-check", message: err.message }));
        return false;
      }
    };
    check().then((ok) => {
      if (ok) return;
      const timer = setInterval(async () => {
        if (await check()) clearInterval(timer);
      }, 300_000);
      timer.unref();
    });
  };
  // «نبض الإنفاق»: enabled once its tables exist; SAMA publishes weekly, so checking
  // the listing every six hours is plenty.
  const posEvery = Number(process.env.POS_EVERY_HOURS ?? 6);
  const collectSpending = async () => {
    try {
      const { collectPos } = await import("./lib/pos-collector.js");
      const r = await collectPos(pool);
      console.log(JSON.stringify({ level: "info", event: "pos-collect", listed: r.listed, new: r.new, skipped: r.skipped, results: r.results?.map((x) => x.status) }));
    } catch (err) {
      console.error(JSON.stringify({ level: "error", event: "pos-collect", message: err.message }));
    }
  };
  const watchSpending = () => {
    const check = async () => {
      try {
        if (!(await posTablesReady(pool))) return false;
        spending = true;
        setSpendingEnabled(true);
        console.log("spending tables ready: «نبض الإنفاق» enabled");
        if (posEvery > 0) {
          collectSpending();
          setInterval(collectSpending, posEvery * 3600_000).unref();
        }
        return true;
      } catch (err) {
        console.error(JSON.stringify({ level: "error", event: "pos-check", message: err.message }));
        return false;
      }
    };
    check().then((ok) => {
      if (ok) return;
      const timer = setInterval(async () => {
        if (await check()) clearInterval(timer);
      }, 300_000);
      timer.unref();
    });
  };
  // Checks the database every minute until it is reachable and has the tables.
  const goLive = async () => {
    try {
      if (!(await schemaReady(pool))) {
        console.warn("Database reachable but db/schema.sql has not been applied: serving the static demo.");
        return false;
      }
      const sources = JSON.parse(await readFile(path.join(ROOT, "sources.json"), "utf8"));
      await upsertSources(pool, sources);
      live = pool;
      console.log("database ready: serving live stories");
      if (every > 0) {
        collect();
        setInterval(collect, every * 60_000).unref();
      }
      watchSpending();
      watchPush();
      watchApns();
      Promise.all([llmCaller(), llmTablesReady(pool)])
        .then(([caller, ok]) => {
          if (caller && ok) {
            llmCall = caller;
            console.log("llm tables ready: «الجديد» lines and sections enabled");
            linksReady(pool).then((ready) => {
              linking = ready;
              if (ready) console.log(`story links ready: Claude joins split stories (${process.env.STORY_MERGE === "on" ? "merging" : "shadow, STORY_MERGE is not on"})`);
            }).catch(() => {});
            return verdictsReady(pool).then((ready) => {
              judging = ready;
              if (ready) console.log(`story verdicts ready: Claude judges the feed (${feedJudged() ? "deciding" : "shadow, FEED_JUDGE is not on"})`);
            });
          }
        })
        .catch((err) => console.error(JSON.stringify({ level: "error", event: "llm-check", message: err.message })));
      metricsTablesReady(pool)
        .then((ok) => {
          metricsOn = ok;
          if (ok) console.log("metric tables ready: trial counters enabled");
        })
        .catch((err) => console.error(JSON.stringify({ level: "error", event: "metrics-check", message: err.message })));
      return true;
    } catch (err) {
      console.error(JSON.stringify({ level: "error", event: "startup", message: err.message }));
      return false;
    }
  };
  if (!(await goLive())) {
    const timer = setInterval(async () => {
      if (await goLive()) clearInterval(timer);
    }, 60_000);
  }
}

process.on("unhandledRejection", (err) => {
  console.error(JSON.stringify({ level: "error", event: "unhandledRejection", message: String(err?.message ?? err) }));
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(JSON.stringify({ level: "fatal", message: err.message }));
    process.exit(1);
  });
}
