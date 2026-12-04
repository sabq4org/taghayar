// Follow alerts for the iOS app over APNs. Same rules as Web Push (see lib/push.js, which
// runs both channels through one sender); this file holds what is specific to Apple:
// device storage, the HTTP/2 sender with its ES256 provider token, and the payload.
import http2 from "node:http2";
import { createPrivateKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sendChannel, composeAlert, clip } from "./push.js";
import { knownIdsColumn, idsOf, insertKnown, addKnown, unfollowKnown } from "./follow-ids.js";

const LOCK_KEY = 7_316_447;
const MAX_FAILURES = 5;
const TOKEN_TTL_MS = 50 * 60_000; // Apple wants a fresh token between 20 and 60 minutes
const MAX_PAYLOAD = 4096;
const PERMANENT_REASONS = new Set(["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"]);
export const ALERT_MODES = new Set(["instant", "daily", "mute"]);

export function cleanAlertMode(mode, fallback = "instant") {
  return typeof mode === "string" && ALERT_MODES.has(mode) ? mode : fallback;
}

// Lowercase hex, 64-200 chars (today's tokens are 64 hex; Apple warns they may grow).
export function cleanToken(token) {
  if (typeof token !== "string" || !/^[0-9a-fA-F]{64,200}$/.test(token)) return null;
  return token.toLowerCase();
}

// "ok" | "gone" (remove the device) | "temporary". Our own key trouble (403), 429 and 5xx
// are never the reader's fault, so they never cost the device.
export function apnsKind(status, reason) {
  if (status === 200) return "ok";
  if (status === 410) return "gone";
  if (status === 400 && PERMANENT_REASONS.has(reason)) return "gone";
  return "temporary";
}

const b64url = (v) => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

// Provider token: ES256 over "header.claims", raw r||s signature as JWT requires.
export function apnsJwt({ key, keyId, teamId, iat }) {
  const data = `${b64url({ alg: "ES256", kid: keyId })}.${b64url({ iss: teamId, iat })}`;
  const sig = sign("sha256", Buffer.from(data), { key: createPrivateKey(key), dsaEncoding: "ieee-p1363" });
  return `${data}.${sig.toString("base64url")}`;
}

// The notification: Arabic title/body from composeAlert, plus what the app needs to
// open the story and split developments by its own read position.
export function buildPayload({ story, devs, alert }) {
  const row = (d) => ({
    id: String(d.id),
    title: clip(d.title, 140),
    source: d.source_name,
    at: new Date(d.published_at).toISOString(),
    fetchedAt: new Date(d.fetched_at).toISOString(),
    ...(d.line ? { line: clip(d.line, 180) } : {}),
  });
  const make = (list) => ({
    aps: { alert: { title: alert.title, body: alert.body }, "thread-id": `story-${story.id}`, category: "STORY_UPDATE", sound: "default" },
    storyId: String(story.id),
    storyTitle: clip(story.title, 140),
    outlets: story.outlets,
    developmentCount: story.developmentCount,
    startedAt: new Date(story.createdAt).toISOString(),
    devs: list.map(row),
  });
  let list = devs;
  let json = JSON.stringify(make(list));
  // Titles are clipped, so this is a safety net only: drop the oldest until it fits.
  while (Buffer.byteLength(json) >= MAX_PAYLOAD && list.length) {
    list = list.slice(1);
    json = JSON.stringify(make(list));
  }
  return json;
}

// --- storage -------------------------------------------------------------

export async function apnsTablesReady(pool) {
  const { rows } = await pool.query(
    `SELECT to_regclass('public.apns_devices') IS NOT NULL AND to_regclass('public.apns_follows') IS NOT NULL AS ok`,
  );
  return rows[0].ok === true;
}

// Daily mode was added after the first APNs rollout. Keep instant alerts available
// on an old schema, but advertise/use daily only after the migration is present.
export async function apnsDailyTablesReady(pool) {
  const { rows } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'apns_follows' AND column_name = 'mode')
       AND EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'apns_devices' AND column_name = 'last_digest_date') AS ok`,
  );
  return rows[0].ok === true;
}

async function modeColumn(db) {
  const { rows } = await db.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'apns_follows' AND column_name = 'mode') AS ok`,
  );
  return rows[0].ok === true;
}

async function deviceId(db, dev, create) {
  if (create) {
    const { rows } = await db.query(
      `INSERT INTO apns_devices (token, sandbox) VALUES ($1, $2)
       ON CONFLICT (token) DO UPDATE SET sandbox = EXCLUDED.sandbox, failures = 0
       RETURNING id`,
      [dev.token, dev.sandbox],
    );
    return rows[0].id;
  }
  const { rows } = await db.query(`SELECT id FROM apns_devices WHERE token = $1`, [dev.token]);
  return rows[0]?.id ?? null;
}

// Developments that already exist at follow time never alert.
export async function followApns(db, dev, storyId, mode = "instant", asked = storyId) {
  const { rows: story } = await db.query(`SELECT id FROM stories WHERE id = $1`, [storyId]);
  if (!story.length) return false;
  mode = cleanAlertMode(mode, "");
  if (!mode) return false;
  const hasMode = await modeColumn(db);
  // An unmigrated server can represent instant only. Never silently turn a
  // requested mute/daily follow into an instant alert.
  if (!hasMode && mode !== "instant") return false;
  const id = await deviceId(db, dev, true);
  const known = await knownIdsColumn(db, "apns_follows");
  if (!hasMode) {
    await db.query(
      known
        ? `INSERT INTO apns_follows AS f (device_id, story_id, notified_up_to, known_ids)
           VALUES ($1, $2, coalesce((SELECT max(fetched_at) FROM articles WHERE story_id = $2 AND is_development), now()), ${insertKnown("$3", "$2")})
           ON CONFLICT (device_id, story_id) DO UPDATE SET known_ids = ${addKnown("f", "$3")}`
        : `INSERT INTO apns_follows (device_id, story_id, notified_up_to)
           VALUES ($1, $2, coalesce((SELECT max(fetched_at) FROM articles WHERE story_id = $2 AND is_development), now()))
           ON CONFLICT (device_id, story_id) DO NOTHING`,
      known ? [id, storyId, asked] : [id, storyId],
    );
    return true;
  }
  if (!known) {
    await db.query(
      `INSERT INTO apns_follows (device_id, story_id, mode, notified_up_to)
       VALUES ($1, $2, $3, coalesce((SELECT max(fetched_at) FROM articles WHERE story_id = $2 AND is_development), now()))
       ON CONFLICT (device_id, story_id) DO UPDATE SET mode = EXCLUDED.mode
         WHERE apns_follows.mode = 'mute' AND EXCLUDED.mode <> 'mute'`,
      [id, storyId, mode],
    );
    return true;
  }
  // Following again only lifts a mute; it never changes an instant or daily choice.
  await db.query(
    `INSERT INTO apns_follows AS f (device_id, story_id, mode, notified_up_to, known_ids)
     VALUES ($1, $2, $3, coalesce((SELECT max(fetched_at) FROM articles WHERE story_id = $2 AND is_development), now()), ${insertKnown("$4", "$2")})
     ON CONFLICT (device_id, story_id) DO UPDATE SET
       mode = CASE WHEN f.mode = 'mute' AND EXCLUDED.mode <> 'mute' THEN EXCLUDED.mode ELSE f.mode END,
       known_ids = ${addKnown("f", "$4")}`,
    [id, storyId, mode, asked],
  );
  return true;
}

// `storyIds` may be a Map(asked id -> story it lives in now) after a merge.
export async function followApnsMany(db, dev, storyIds, mode = "instant") {
  let n = 0;
  const pairs = storyIds instanceof Map ? [...storyIds] : storyIds.map((id) => [id, id]);
  for (const [asked, id] of pairs) if (await followApns(db, dev, id, mode, asked)) n++;
  return n;
}

export async function unfollowApns(db, dev, storyId, asked = storyId) {
  const id = await deviceId(db, dev, false);
  if (id) await unfollowKnown(db, { table: "apns_follows", who: "device_id", id, target: storyId, asked });
}

export async function removeApnsDevice(db, token) {
  await db.query(`DELETE FROM apns_devices WHERE token = $1`, [token]);
}

// The story ids this device holds for its follows (see lib/follow-ids.js).
export async function followedApns(db, dev) {
  const known = await knownIdsColumn(db, "apns_follows");
  const { rows } = await db.query(
    `SELECT f.story_id::text AS story_id${known ? ", f.known_ids::text[] AS known_ids" : ""}
       FROM apns_follows f JOIN apns_devices d ON d.id = f.device_id
      WHERE d.token = $1 ORDER BY f.story_id`,
    [dev.token],
  );
  return rows.flatMap(idsOf);
}

export async function apnsStatus(db, dev) {
  if (!(await modeColumn(db))) return { stories: await followedApns(db, dev), modes: {} };
  const known = await knownIdsColumn(db, "apns_follows");
  const { rows } = await db.query(
    `SELECT f.story_id::text AS story_id, f.mode${known ? ", f.known_ids::text[] AS known_ids" : ""}
       FROM apns_follows f JOIN apns_devices d ON d.id = f.device_id
      WHERE d.token = $1 ORDER BY f.story_id`,
    [dev.token],
  );
  const pairs = rows.flatMap((r) => idsOf(r).map((id) => [id, cleanAlertMode(r.mode)]));
  return { stories: pairs.map(([id]) => id), modes: Object.fromEntries(pairs) };
}

export async function setApnsMode(db, dev, storyId, mode) {
  if (!(await modeColumn(db))) return false;
  const id = await deviceId(db, dev, false);
  if (!id) return false;
  const { rowCount } = await db.query(
    `UPDATE apns_follows SET mode = $3 WHERE device_id = $1 AND story_id = $2`,
    [id, storyId, cleanAlertMode(mode)],
  );
  return rowCount > 0;
}

// --- sending -------------------------------------------------------------

const APNS_CHANNEL = {
  devices: "apns_devices",
  follows: "apns_follows",
  fk: "device_id",
  deviceCols: "s.token, s.sandbox",
  lockKey: LOCK_KEY,
  maxFailures: MAX_FAILURES,
  event: "apns",
  extraWhere: async (pool) => (await modeColumn(pool)) ? "f.mode = 'instant'" : "TRUE",
  kindOf: (err) => apnsKind(err?.statusCode, err?.reason),
  async build(pool, f, devs, { hold = false } = {}) {
    const { rows } = await pool.query(
      `SELECT st.created_at,
              (SELECT count(DISTINCT source_id) FROM articles WHERE story_id = st.id AND is_development)::int AS outlets,
              (SELECT greatest(count(*) - 1, 0) FROM articles WHERE story_id = st.id AND is_development)::int AS development_count
         FROM stories st WHERE st.id = $1`,
      [f.story_id],
    );
    // By fetch time, the clock the alert and the app's read line both use: a late report
    // with an old publish date is still what triggered this alert, so it must be included.
    const { rows: last } = await pool.query(
      `SELECT a.id, a.title, a.published_at, a.fetched_at, src.name AS source_name${hold ? ", l.line" : ""}
         FROM articles a JOIN sources src ON src.id = a.source_id
         ${hold ? "LEFT JOIN article_lines l ON l.article_id = a.id" : ""}
        WHERE a.story_id = $1 AND a.is_development
        ORDER BY a.fetched_at DESC, a.published_at DESC, a.id DESC LIMIT 6`,
      [f.story_id],
    );
    const story = {
      id: f.story_id,
      title: f.story_title,
      createdAt: rows[0].created_at,
      outlets: rows[0].outlets,
      developmentCount: rows[0].development_count,
    };
    const alert = composeAlert(story, devs);
    return { device: { token: f.token, sandbox: f.sandbox }, payload: buildPayload({ story, devs: last.reverse(), alert }) };
  },
};

// `send({ token, sandbox }, payloadJson)` resolves, or rejects with `statusCode` and `reason`.
export function sendApnsDue(pool, { now = new Date(), send, hold = false }) {
  return sendChannel(pool, { now, send, hold }, APNS_CHANNEL);
}

// The real sender, configured from the environment. Returns null when anything is missing.
export async function apnsSender(env = process.env, { connect = http2.connect, clock = () => Date.now() } = {}) {
  const { APNS_KEY_ID: keyId, APNS_TEAM_ID: teamId, APNS_BUNDLE_ID: topic } = env;
  if (!keyId || !teamId || !topic) return null;
  let key = env.APNS_KEY ? env.APNS_KEY.replace(/\\n/g, "\n") : null;
  if (!key && env.APNS_KEY_FILE) key = await readFile(env.APNS_KEY_FILE, "utf8");
  if (!key) return null;
  createPrivateKey(key); // fail at startup, not at the first alert, when the key is unreadable

  let cached = null;
  const token = () => {
    const now = clock();
    if (!cached || now - cached.at > TOKEN_TTL_MS) cached = { at: now, jwt: apnsJwt({ key, keyId, teamId, iat: Math.floor(now / 1000) }) };
    return cached.jwt;
  };
  const sessions = new Map();
  const session = (host) => {
    let s = sessions.get(host);
    if (s && !s.closed && !s.destroyed) return s;
    s = connect(`https://${host}`);
    s.on("error", () => {});
    s.on("close", () => { if (sessions.get(host) === s) sessions.delete(host); });
    s.on("goaway", () => s.close());
    s.unref?.();
    sessions.set(host, s);
    return s;
  };

  return (device, payload) =>
    new Promise((resolve, reject) => {
      const host = device.sandbox ? "api.sandbox.push.apple.com" : "api.push.apple.com";
      let req;
      let collapseId;
      try {
        const parsed = JSON.parse(payload);
        if (parsed.aps?.category === "DAILY_DIGEST" && parsed.digestDate) {
          collapseId = `daily-${parsed.digestDate}-${device.token.slice(0, 16)}`.slice(0, 64);
        }
      } catch { /* payload validation is handled by APNs */ }
      try {
        req = session(host).request({
          ":method": "POST",
          ":path": `/3/device/${device.token}`,
          authorization: `bearer ${token()}`,
          "apns-topic": topic,
          "apns-push-type": "alert",
          "apns-priority": "10",
          "content-type": "application/json",
          ...(collapseId ? { "apns-collapse-id": collapseId } : {}),
        });
      } catch (err) {
        return reject(err);
      }
      let status = 0;
      const chunks = [];
      req.setTimeout(15_000, () => req.close(http2.constants.NGHTTP2_CANCEL));
      req.on("response", (h) => { status = h[":status"]; });
      req.on("data", (c) => chunks.push(c));
      req.on("error", reject);
      req.on("close", () => {
        if (!status) return reject(new Error("apns: no response"));
        if (status === 200) return resolve();
        let reason = "";
        try { reason = JSON.parse(Buffer.concat(chunks).toString("utf8")).reason ?? ""; } catch { /* no body */ }
        if (status === 403) cached = null; // expired or rejected provider token: sign a new one next time
        reject(Object.assign(new Error(`apns ${status} ${reason}`), { statusCode: status, reason }));
      });
      req.end(payload);
    });
}
