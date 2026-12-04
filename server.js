// وش تغيّر؟ web server and feed collector.
//   DATABASE_URL            Postgres connection (required to serve stories)
//   PORT                    default 8080
//   BASE_URL                canonical origin, default https://taghayar.com
//   COLLECT_EVERY_MINUTES   collector interval, default 5; 0 turns it off
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT
//                           follow alerts (Web Push); off until set and db/schema_push.sql is applied
// Until the database answers and db/schema.sql has been applied, the server keeps
// serving the original static demo, so deploying this never takes the site down.
import http from "node:http";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createPool, movingNow, storyWithArticles, developmentsFor, addReport, sourceCount, upsertSources, indexableStories } from "./lib/db.js";
import { collectOnce } from "./lib/collector.js";
import { movingPage, storyPage, followingPage, messagePage, setAssetVersion, setSpendingEnabled, setPushKey, sitemapXml, STORY_MIN_OUTLETS } from "./lib/views.js";
import { posTablesReady, loadSpending } from "./lib/pos-db.js";
import { spendingPage, cityPage, cityKeys } from "./lib/pos-views.js";
import { cleanSubscription, followStory, followStories, unfollowStory, removeSubscription, followedStories, pushTablesReady, sendDue, webPushSender } from "./lib/push.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const STATIC = new Map([
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/static/feed.css", ["public/feed.css", "text/css; charset=utf-8"]],
  ["/static/app.js", ["public/app.js", "text/javascript; charset=utf-8"]],
  ["/static/favicon.svg", ["public/favicon.svg", "image/svg+xml"]],
  ["/static/spending.css", ["public/spending.css", "text/css; charset=utf-8"]],
  ["/static/icon-192.png", ["public/icon-192.png", "image/png"]],
  ["/static/icon-512.png", ["public/icon-512.png", "image/png"]],
  ["/static/apple-touch-icon.png", ["public/apple-touch-icon.png", "image/png"]],
  ["/manifest.webmanifest", ["public/manifest.webmanifest", "application/manifest+json; charset=utf-8"]],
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

function send(res, status, body, type = "text/html; charset=utf-8", extra = {}) {
  res.writeHead(status, { "content-type": type, ...SECURITY_HEADERS, ...extra });
  res.end(res.req.method === "HEAD" ? undefined : body);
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
export function createApp({ db, baseUrl = "https://taghayar.com", clock = () => new Date(), spending = () => false, push = () => false }) {
  const allowReport = rateLimiter(10, 60_000);
  const allowPush = rateLimiter(60, 60_000);
  const pushOn = typeof push === "function" ? push : () => push;
  const getDb = typeof db === "function" ? db : () => db;
  const spendingOn = typeof spending === "function" ? spending : () => spending;
  // The sitemap is rebuilt at most every ten minutes; crawlers fetch it far less often.
  let sitemapCache = null;
  const sitemap = async (db, now) => {
    if (sitemapCache && now - sitemapCache.at < 600_000) return sitemapCache.xml;
    const urls = [{ loc: `${baseUrl}/` }];
    if (spendingOn()) {
      const data = await loadSpending(db);
      if (data) {
        urls.push({ loc: `${baseUrl}/spending` });
        for (const key of cityKeys(data.ds)) urls.push({ loc: `${baseUrl}/spending/city/${key}` });
      }
    }
    for (const s of await indexableStories(db, now, STORY_MIN_OUTLETS)) {
      urls.push({ loc: `${baseUrl}/story/${s.id}`, lastmod: s.updated_at });
    }
    const xml = sitemapXml(urls);
    sitemapCache = { at: now, xml };
    return xml;
  };

  return async function handle(req, res) {
    let p = "";
    try {
      const url = new URL(req.url, "http://local");
      p = url.pathname;
      const isRead = req.method === "GET" || req.method === "HEAD";
      const db = getDb();
      if (isRead && STATIC.has(p)) {
        const [file, type] = STATIC.get(p);
        const body = await readFile(path.join(ROOT, file));
        return send(res, 200, body, type, { "cache-control": "public, max-age=3600" });
      }
      if (isRead && p === "/sw.js") {
        const body = await readFile(path.join(ROOT, WORKER[0]));
        return send(res, 200, body, WORKER[1], { "cache-control": "no-cache" });
      }
      if (isRead && p === "/healthz") return send(res, 200, "ok", "text/plain; charset=utf-8");
      if (isRead && p === "/robots.txt") {
        return send(res, 200, `User-agent: *\nDisallow: /api/\nSitemap: ${baseUrl}/sitemap.xml\n`, "text/plain; charset=utf-8");
      }
      if (!db) {
        if (isRead && DEMO.has(p)) {
          const [file, type] = DEMO.get(p);
          return send(res, 200, await readFile(path.join(ROOT, file)), type, { "cache-control": "no-cache" });
        }
        return send(res, 404, messagePage({ title: "لم نجد هذه الصفحة", text: "قد يكون الرابط غير صحيح." }));
      }
      const now = clock();

      if (isRead && p === "/") {
        const [stories, outlets] = await Promise.all([movingNow(db, now), sourceCount(db)]);
        return send(res, 200, movingPage({ stories, outlets, now, baseUrl }), undefined, { "cache-control": "no-cache" });
      }
      if (isRead && p === "/following") {
        return send(res, 200, followingPage({ outlets: await sourceCount(db), baseUrl }));
      }
      if (isRead && p === "/sitemap.xml") {
        return send(res, 200, await sitemap(db, now), "application/xml; charset=utf-8", { "cache-control": "public, max-age=600" });
      }
      if (isRead && spendingOn() && (p === "/spending" || p.startsWith("/spending/city/"))) {
        const [data, outlets] = await Promise.all([loadSpending(db), sourceCount(db)]);
        if (!data) {
          return send(res, 503, messagePage({ title: "نبض الإنفاق", text: "لم تصل بيانات البنك المركزي بعد.", outlets }));
        }
        if (p === "/spending") {
          return send(res, 200, spendingPage({ ...data, outlets, baseUrl }), undefined, { "cache-control": "no-cache" });
        }
        const key = p.slice("/spending/city/".length);
        const html = /^[a-z0-9-]{1,60}$/.test(key) ? cityPage({ ds: data.ds, key, outlets, baseUrl }) : null;
        if (!html) return send(res, 404, messagePage({ title: "لم نجد هذه المدينة", text: "قد يكون الرابط غير صحيح.", outlets }));
        return send(res, 200, html, undefined, { "cache-control": "no-cache" });
      }
      const storyMatch = p.match(/^\/story\/(\d{1,15})$/);
      if (isRead && storyMatch) {
        const [found, outlets] = await Promise.all([storyWithArticles(db, storyMatch[1], now), sourceCount(db)]);
        if (!found || !found.articles.length) {
          return send(res, 404, messagePage({ title: "لم نجد هذه القصة", text: "قد يكون الرابط غير صحيح.", outlets }));
        }
        return send(res, 200, storyPage({ ...found, outlets, now, baseUrl }), undefined, { "cache-control": "no-cache" });
      }
      if (isRead && p === "/api/stories") {
        const ids = (url.searchParams.get("ids") || "")
          .split(",")
          .filter((id) => /^\d{1,15}$/.test(id))
          .slice(0, 100);
        const rows = await developmentsFor(db, ids, now);
        return send(res, 200, JSON.stringify(rows), "application/json; charset=utf-8", { "cache-control": "no-store" });
      }
      const reportMatch = p.match(/^\/api\/stories\/(\d{1,15})\/report$/);
      if (req.method === "POST" && reportMatch) {
        if (!allowReport(clientIp(req))) return send(res, 429, "", "text/plain");
        const ok = await addReport(db, reportMatch[1]);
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
          await followStories(db, sub, [...new Set(ids)]);
          return send(res, 204, "", "text/plain");
        }
        const storyId = String(body.storyId ?? "");
        if (!/^\d{1,15}$/.test(storyId)) return send(res, 400, "", "text/plain");
        if (action === "follow") {
          const ok = await followStory(db, sub, storyId);
          return send(res, ok ? 204 : 404, "", "text/plain");
        }
        await unfollowStory(db, sub, storyId);
        return send(res, 204, "", "text/plain");
      }
      if (!isRead && !reportMatch && !pushMatch) return send(res, 405, "", "text/plain", { allow: "GET, HEAD" });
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
  const server = http.createServer(
    createApp({ db: () => live, spending: () => spending, push: () => Boolean(pushSend), baseUrl: process.env.BASE_URL || "https://taghayar.com" }),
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
    if (!pushSend) return;
    try {
      const r = await sendDue(pool, { send: pushSend });
      if (r.sent || r.failed || r.removed || r.expired) console.log(JSON.stringify({ level: "info", event: "push", ...r }));
    } catch (err) {
      console.error(JSON.stringify({ level: "error", event: "push", message: err.message }));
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
