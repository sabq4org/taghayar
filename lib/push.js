// Follow alerts over Web Push. A reader who follows a story gets one alert per new
// development, with three rules against noise:
//   - at most one alert per story every 30 minutes (what arrives meanwhile is grouped);
//   - nothing between 00:00 and 07:00 Riyadh time (the night is grouped into one morning alert);
//   - a story with no development for 7 days stops alerting.
// The server POSTs to the endpoint a browser hands us, so only known push services are accepted.
import { withLock } from "./db.js";
import { knownIdsColumn, idsOf, insertKnown, addKnown, unfollowKnown } from "./follow-ids.js";

const LOCK_KEY = 7_316_446;
export const THROTTLE_MS = 30 * 60_000;
export const EXPIRE_DAYS = 7;
export const QUIET_FROM = 0; // Riyadh hour, inclusive
export const QUIET_TO = 7; // Riyadh hour, exclusive
const MAX_FAILURES = 5; // runs in a row in which the push service rejected this subscription
const MAX_TRANSIENT = 20; // temporary errors in one run before stopping until the next

// 404/410: the browser dropped the subscription. 400/413: the service rejects it.
// Anything else (network, timeout, 429, 5xx, or 401/403 from our own keys) is on our
// side or temporary, and must never cost a reader the subscription.
function kindOf(err) {
  const code = err?.statusCode;
  if (code === 404 || code === 410) return "gone";
  if (code === 400 || code === 413) return "rejected";
  return "temporary";
}

const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^web\.push\.apple\.com$/,
  /^[a-z0-9-]+(\.[a-z0-9-]+)*\.push\.apple\.com$/,
  /^[a-z0-9-]+(\.[a-z0-9-]+)*\.notify\.windows\.com$/,
];
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

// Returns { endpoint, p256dh, auth } or null when anything looks off.
export function cleanSubscription(sub) {
  if (!sub || typeof sub !== "object") return null;
  const { endpoint, keys } = sub;
  if (typeof endpoint !== "string" || endpoint.length > 1000) return null;
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
  if (!PUSH_HOSTS.some((re) => re.test(url.hostname))) return null;
  const p256dh = keys?.p256dh;
  const auth = keys?.auth;
  if (typeof p256dh !== "string" || !B64URL.test(p256dh) || p256dh.length < 80 || p256dh.length > 100) return null;
  if (typeof auth !== "string" || !B64URL.test(auth) || auth.length < 16 || auth.length > 32) return null;
  return { endpoint: url.href, p256dh, auth };
}

export function riyadhHour(now) {
  return (now.getUTCHours() + 3) % 24;
}
export function isQuiet(now) {
  const h = riyadhHour(now);
  return h >= QUIET_FROM && h < QUIET_TO;
}

export const clip = (text, max) => {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max - 1).trimEnd() + "…";
};
function devsCount(n) {
  if (n === 2) return "تطوران";
  if (n >= 3 && n <= 10) return `${n} تطورات`;
  return `${n} تطورًا`;
}

// One alert for one story: `devs` are the new developments, oldest first.
export function composeAlert(story, devs) {
  const latest = devs.at(-1);
  const storyTitle = story.brief_headline || story.title;
  const latestText = latest.line || latest.title;
  const title = devs.length === 1 ? `تطور في: ${clip(storyTitle, 90)}` : `${devsCount(devs.length)} في: ${clip(storyTitle, 80)}`;
  const others = new Set(devs.map((d) => d.source_name));
  others.delete(latest.source_name);
  const tail = others.size === 1 ? "، ومصدر آخر" : others.size === 2 ? "، ومصدران آخران" : others.size > 2 ? `، و${others.size} مصادر أخرى` : "";
  // What changed, as Claude wrote it; the publisher's headline only while there is no line yet.
  const what = latest.line ? clip(latest.line, 170) : clip(latestText, 140);
  const body = `${devs.length === 1 ? "" : "آخرها: "}${what} / ${latest.source_name}${tail}`;
  return { title, body, url: `/story/${story.id}`, tag: `story-${story.id}` };
}

// --- storage -------------------------------------------------------------

export async function pushTablesReady(pool) {
  const { rows } = await pool.query(
    `SELECT to_regclass('public.push_subscriptions') IS NOT NULL AND to_regclass('public.push_follows') IS NOT NULL AS ok`,
  );
  return rows[0].ok === true;
}

async function subscriptionId(db, sub, create) {
  if (create) {
    const { rows } = await db.query(
      `INSERT INTO push_subscriptions (endpoint, p256dh, auth) VALUES ($1, $2, $3)
       ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, failures = 0
       RETURNING id`,
      [sub.endpoint, sub.p256dh, sub.auth],
    );
    return rows[0].id;
  }
  const { rows } = await db.query(`SELECT id FROM push_subscriptions WHERE endpoint = $1`, [sub.endpoint]);
  return rows[0]?.id ?? null;
}

// Starts alerts for several stories at once (enabling from «أتابعها»).
// `storyIds` may be a Map(asked id -> story it lives in now) after a merge.
export async function followStories(db, sub, storyIds) {
  let n = 0;
  const pairs = storyIds instanceof Map ? [...storyIds] : storyIds.map((id) => [id, id]);
  for (const [asked, id] of pairs) if (await followStory(db, sub, id, asked)) n++;
  return n;
}

// Starts alerts for one story. Developments that already exist never alert. `asked` is
// the id the device holds when the story was merged into `storyId` (lib/follow-ids.js).
export async function followStory(db, sub, storyId, asked = storyId) {
  const { rows: story } = await db.query(`SELECT id FROM stories WHERE id = $1`, [storyId]);
  if (!story.length) return false;
  const id = await subscriptionId(db, sub, true);
  const known = await knownIdsColumn(db, "push_follows");
  await db.query(
    known
      ? `INSERT INTO push_follows AS f (subscription_id, story_id, notified_up_to, known_ids)
         VALUES ($1, $2, coalesce((SELECT max(fetched_at) FROM articles WHERE story_id = $2 AND is_development), now()), ${insertKnown("$3", "$2")})
         ON CONFLICT (subscription_id, story_id) DO UPDATE SET known_ids = ${addKnown("f", "$3")}`
      : `INSERT INTO push_follows (subscription_id, story_id, notified_up_to)
         VALUES ($1, $2, coalesce((SELECT max(fetched_at) FROM articles WHERE story_id = $2 AND is_development), now()))
         ON CONFLICT (subscription_id, story_id) DO NOTHING`,
    known ? [id, storyId, asked] : [id, storyId],
  );
  return true;
}

export async function unfollowStory(db, sub, storyId, asked = storyId) {
  const id = await subscriptionId(db, sub, false);
  if (id) await unfollowKnown(db, { table: "push_follows", who: "subscription_id", id, target: storyId, asked });
}

export async function removeSubscription(db, endpoint) {
  await db.query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [endpoint]);
}

// Which of the given stories alert on this device.
export async function followedStories(db, sub) {
  const known = await knownIdsColumn(db, "push_follows");
  const { rows } = await db.query(
    `SELECT f.story_id::text AS story_id${known ? ", f.known_ids::text[] AS known_ids" : ""}
       FROM push_follows f JOIN push_subscriptions s ON s.id = f.subscription_id
      WHERE s.endpoint = $1 ORDER BY f.story_id`,
    [sub.endpoint],
  );
  return rows.flatMap(idsOf);
}

// --- sending -------------------------------------------------------------

// One channel = one kind of device. The rules (throttle, quiet hours, expiry, strikes,
// "advance first, put back on temporary failure") live in sendChannel and are shared.
//   devices/follows/fk   table names and the follows column pointing at the device
//   deviceCols           extra columns of the device row the sender needs
//   kindOf(err)          "gone" | "rejected" | anything else = temporary
//   build(pool, f, devs) -> { payload, device } for one due follow row
//   maxFailures, lockKey, event
const WEB_CHANNEL = {
  devices: "push_subscriptions",
  follows: "push_follows",
  fk: "subscription_id",
  deviceCols: "s.endpoint, s.p256dh, s.auth",
  lockKey: LOCK_KEY,
  maxFailures: MAX_FAILURES,
  event: "push",
  kindOf,
  async build(_pool, f, devs) {
    const alert = composeAlert({ id: f.story_id, title: f.story_title }, devs);
    return { device: { endpoint: f.endpoint, keys: { p256dh: f.p256dh, auth: f.auth } }, payload: JSON.stringify(alert) };
  },
};

// `send(subscription, payloadJson, storyId)` resolves, or rejects with an error carrying `statusCode`.
export function sendDue(pool, { now = new Date(), send, hold = false }) {
  return sendChannel(pool, { now, send, hold }, WEB_CHANNEL);
}

// `hold`: Claude writes a line for every development of a followed story (lib/llm.js lineScope).
// A story with a development still waiting for it sends nothing for up to HOLD_MS, so the alert
// says what changed rather than the publisher's headline, and one Claude finds adds nothing
// («لا جديد») is filed as a copy before it can alert. After HOLD_MS it alerts regardless.
const HOLD_MS = 15 * 60_000;
// Only built with `hold`: article_lines exists only once db/schema_llm.sql is applied.
const HELD = `AND NOT EXISTS (
                SELECT 1 FROM articles h
                 WHERE h.story_id = f.story_id AND h.is_development AND h.fetched_at > f.notified_up_to
                   AND h.fetched_at > $2
                   AND NOT EXISTS (SELECT 1 FROM article_lines l WHERE l.article_id = h.id))`;

export async function sendChannel(pool, { now = new Date(), send, hold = false }, ch) {
  const { devices, follows, fk } = ch;
  const run = await withLock(pool, ch.lockKey, async () => {
    const expired = await pool.query(
      `DELETE FROM ${follows} f USING stories s
        WHERE s.id = f.story_id AND s.last_development_at < $1`,
      [new Date(now.getTime() - EXPIRE_DAYS * 86_400_000)],
    );
    // A device that follows nothing for 30 days is forgotten.
    await pool.query(
      `DELETE FROM ${devices} s WHERE s.created_at < $1
          AND NOT EXISTS (SELECT 1 FROM ${follows} f WHERE f.${fk} = s.id)`,
      [new Date(now.getTime() - 30 * 86_400_000)],
    );
    if (isQuiet(now)) return { sent: 0, expired: expired.rowCount, quiet: true };

    const extraWhere = typeof ch.extraWhere === "function" ? await ch.extraWhere(pool) : (ch.extraWhere ?? "TRUE");
    const { rows: due } = await pool.query(
      `SELECT f.${fk} AS device_id, f.story_id, f.notified_up_to, f.last_sent_at, ${ch.deviceCols}, st.title AS story_title
         FROM ${follows} f
         JOIN ${devices} s ON s.id = f.${fk}
         JOIN stories st ON st.id = f.story_id
        WHERE ${extraWhere}
          AND (f.last_sent_at IS NULL OR f.last_sent_at <= $1)
          AND EXISTS (SELECT 1 FROM articles a WHERE a.story_id = f.story_id AND a.is_development
                        AND a.fetched_at > f.notified_up_to)
          ${hold ? HELD : ""}
        ORDER BY f.story_id
        LIMIT 2000`,
      hold ? [new Date(now.getTime() - THROTTLE_MS), new Date(now.getTime() - HOLD_MS)] : [new Date(now.getTime() - THROTTLE_MS)],
    );
    let sent = 0;
    let removed = 0;
    let failed = 0;
    let transient = 0;
    const gone = new Set();
    const rejected = new Set();
    const reached = new Set();
    const setMark = (f, upTo, sentAt) =>
      pool.query(`UPDATE ${follows} SET notified_up_to = $3, last_sent_at = $4 WHERE ${fk} = $1 AND story_id = $2`, [f.device_id, f.story_id, upTo, sentAt]);
    for (const f of due) {
      if (gone.has(f.device_id)) continue;
      if (transient >= MAX_TRANSIENT) break; // the service is having trouble; try next run
      const { rows: devs } = await pool.query(
        `SELECT a.title, a.fetched_at, src.name AS source_name${hold ? ", l.line" : ""}
           FROM articles a JOIN sources src ON src.id = a.source_id
           ${hold ? "LEFT JOIN article_lines l ON l.article_id = a.id" : ""}
          WHERE a.story_id = $1 AND a.is_development AND a.fetched_at > $2
          ORDER BY a.fetched_at, a.id`,
        [f.story_id, f.notified_up_to],
      );
      if (!devs.length) continue;
      // Advance first, so a crash mid-send can't repeat the alert every run.
      await setMark(f, devs.at(-1).fetched_at, now);
      try {
        const { device, payload } = await ch.build(pool, f, devs, { hold });
        await send(device, payload, f.story_id);
        sent++;
        reached.add(f.device_id);
      } catch (err) {
        failed++;
        const kind = ch.kindOf(err);
        if (kind === "gone") {
          await pool.query(`DELETE FROM ${devices} WHERE id = $1`, [f.device_id]);
          gone.add(f.device_id);
          removed++;
        } else if (kind === "rejected") {
          rejected.add(f.device_id);
        } else {
          // Put the alert back on hold so the next run retries it.
          transient++;
          await setMark(f, f.notified_up_to, f.last_sent_at);
        }
      }
    }
    // One strike per device per run, and only for a definite rejection.
    for (const id of rejected) {
      if (gone.has(id)) continue;
      const { rows } = await pool.query(`UPDATE ${devices} SET failures = failures + 1 WHERE id = $1 RETURNING failures`, [id]);
      if (rows[0]?.failures >= ch.maxFailures) {
        await pool.query(`DELETE FROM ${devices} WHERE id = $1`, [id]);
        removed++;
      }
    }
    const delivered = [...reached].filter((id) => !rejected.has(id));
    if (delivered.length) {
      await pool.query(`UPDATE ${devices} SET failures = 0 WHERE failures <> 0 AND id = ANY($1::bigint[])`, [delivered]);
    }
    if (transient) console.warn(JSON.stringify({ level: "warn", event: `${ch.event}-temporary`, count: transient }));
    return { sent, failed, removed, retry: transient, expired: expired.rowCount };
  });
  return run.locked ? run.result : { skipped: "another sender is running" };
}

// The real sender, configured from the environment. Returns null when keys are missing.
export async function webPushSender(env = process.env) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return null;
  const { default: webpush } = await import("web-push");
  webpush.setVapidDetails(env.VAPID_SUBJECT || "https://taghayar.com", env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  return (subscription, payload, storyId) =>
    webpush.sendNotification(subscription, payload, {
      TTL: 6 * 3600,
      urgency: "normal",
      topic: `story-${storyId}`.slice(0, 32),
      timeout: 15_000,
    });
}
