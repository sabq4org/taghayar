// One evening APNs notification for all stories a device follows in daily mode.
// The cursor is advanced only after APNs accepts the combined payload, so a
// transient provider failure remains retryable. withLock prevents two workers
// from claiming the same device concurrently.
import { withLock } from "./db.js";
import { apnsKind } from "./apns.js";
import { clip, isQuiet, riyadhHour, EXPIRE_DAYS } from "./push.js";

export const DIGEST_HOUR = 18; // 18:00 Riyadh, communicated to readers in the app.
const LOCK_KEY = 7_316_448;
const HOLD_MS = 15 * 60_000;
const MAX_PAYLOAD = 4096;
const MAX_TRANSIENT = 20;

export function riyadhDate(now) {
  return new Date(now.getTime() + 3 * 60 * 60_000).toISOString().slice(0, 10);
}

export function digestDue(now, lastDigestDate) {
  return riyadhHour(now) >= DIGEST_HOUR && lastDigestDate !== riyadhDate(now);
}

const row = (d) => ({
  id: String(d.id),
  title: clip(d.title, 140),
  source: clip(d.source_name, 60),
  at: new Date(d.published_at).toISOString(),
  fetchedAt: new Date(d.fetched_at).toISOString(),
  ...(d.line ? { line: clip(d.line, 180) } : {}),
});

export function buildDigestPayloadData({ items, date }) {
  const ordered = [...items].sort((a, b) => {
    const ap = a.follow?.last_sent_at ? new Date(a.follow.last_sent_at).getTime() : 0;
    const bp = b.follow?.last_sent_at ? new Date(b.follow.last_sent_at).getTime() : 0;
    return ap - bp || new Date(b.devs.at(-1).fetched_at) - new Date(a.devs.at(-1).fetched_at);
  });
  const count = ordered.length === 1 ? "قصة واحدة" : ordered.length === 2 ? "قصتان" : ordered.length <= 10 ? `${ordered.length} قصص` : `${ordered.length} قصة`;
  const latest = ordered[0]?.devs.at(-1);
  const title = `موجز متابعاتك · ${count}`;
  const body = latest ? `${clip(latest.line || latest.title, 110)} / ${clip(latest.source_name, 50)}` : "تطورات جديدة في قصص تتابعها";
  const message = {
    aps: {
      alert: { title, body },
      "thread-id": "daily-digest",
      category: "DAILY_DIGEST",
      sound: "default",
    },
    digestDate: date,
    stories: [],
  };
  for (const item of ordered) {
    const preview = {
      storyId: String(item.storyId),
      storyTitle: clip(item.storyTitle, 120),
      developmentCount: item.devs.length,
      devs: item.devs.slice(-3).map(row),
    };
    message.stories.push(preview);
    while (Buffer.byteLength(JSON.stringify(message)) > MAX_PAYLOAD && preview.devs.length > 1) {
      preview.devs.shift();
    }
    if (Buffer.byteLength(JSON.stringify(message)) > MAX_PAYLOAD) {
      message.stories.pop();
      break;
    }
  }
  return { payload: JSON.stringify(message), representedStoryIds: new Set(message.stories.map((story) => story.storyId)) };
}

export function buildDigestPayload({ items, date }) {
  return buildDigestPayloadData({ items, date }).payload;
}

async function deviceTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function sendApnsDigestDue(pool, { now = new Date(), send, hold = false }) {
  const run = await withLock(pool, LOCK_KEY, async () => {
    if (isQuiet(now) || riyadhHour(now) < DIGEST_HOUR) return { sent: 0, quiet: isQuiet(now) };
    const date = riyadhDate(now);
    const { rows } = await pool.query(
      `WITH due_devices AS (
         SELECT d.id
           FROM apns_devices d
          WHERE (d.last_digest_date IS NULL OR d.last_digest_date <> $1::date)
            AND EXISTS (
              SELECT 1 FROM apns_follows f JOIN stories st ON st.id = f.story_id
               WHERE f.device_id = d.id AND f.mode = 'daily'
                 AND st.last_development_at >= $2
                 AND EXISTS (SELECT 1 FROM articles a WHERE a.story_id = f.story_id
                              AND a.is_development
                              AND a.fetched_at > f.notified_up_to AND a.fetched_at <= $3)
            )
          ORDER BY d.id
          LIMIT 2000
       )
       SELECT d.id AS device_id, d.token, d.sandbox, d.last_digest_date,
              f.story_id, f.notified_up_to, f.last_sent_at, st.title AS story_title
         FROM due_devices x
         JOIN apns_devices d ON d.id = x.id
         JOIN apns_follows f ON f.device_id = d.id AND f.mode = 'daily'
         JOIN stories st ON st.id = f.story_id
        WHERE st.last_development_at >= $2
          AND EXISTS (SELECT 1 FROM articles a WHERE a.story_id = f.story_id
                        AND a.is_development
                        AND a.fetched_at > f.notified_up_to AND a.fetched_at <= $3)
        ORDER BY d.id, f.story_id`,
      [date, new Date(now.getTime() - EXPIRE_DAYS * 86_400_000), now],
    );
    const devices = new Map();
    for (const f of rows) {
      const d = devices.get(f.device_id) ?? { device: { token: f.token, sandbox: f.sandbox }, date: f.last_digest_date, follows: [] };
      d.follows.push(f);
      devices.set(f.device_id, d);
    }
    let sent = 0;
    let failed = 0;
    let removed = 0;
    let transient = 0;
    for (const [deviceId, d] of devices) {
      if (transient >= MAX_TRANSIENT) break;
      const items = [];
      for (const f of d.follows) {
        const { rows: devs } = await pool.query(
          `SELECT a.id, a.title, a.published_at, a.fetched_at, src.name AS source_name${hold ? ", l.line" : ""},
              ${hold ? "(a.fetched_at > $4 AND NOT EXISTS (SELECT 1 FROM article_lines pending WHERE pending.article_id = a.id) AND (SELECT count(DISTINCT x.source_id) FROM articles x WHERE x.story_id = a.story_id AND x.is_development) >= 2)" : "false"} AS blocked
             FROM articles a JOIN sources src ON src.id = a.source_id
            ${hold ? "LEFT JOIN article_lines l ON l.article_id = a.id" : ""}
            WHERE a.story_id = $1 AND a.is_development
              AND a.fetched_at > $2 AND a.fetched_at <= $3
            ORDER BY a.fetched_at, a.id`,
          hold ? [f.story_id, f.notified_up_to, now, new Date(now.getTime() - HOLD_MS)] : [f.story_id, f.notified_up_to, now],
        );
        // Do not jump the cursor over a still-held article: a later article in
        // the same story must wait until every earlier due article is eligible.
        if (devs.length && !devs.some((d) => d.blocked)) items.push({ storyId: f.story_id, storyTitle: f.story_title, devs, follow: f });
      }
      if (!items.length || !digestDue(now, d.date)) continue;
      try {
        const digest = buildDigestPayloadData({ items, date });
        await send(d.device, digest.payload);
        await deviceTransaction(pool, async (client) => {
          for (const item of items.filter((item) => digest.representedStoryIds.has(String(item.storyId)))) {
            const newest = item.devs.at(-1).fetched_at;
            await client.query(
              `UPDATE apns_follows SET notified_up_to = $3, last_sent_at = $4
                WHERE device_id = $1 AND story_id = $2 AND mode = 'daily' AND notified_up_to = $5`,
              [deviceId, item.follow.story_id, newest, now, item.follow.notified_up_to],
            );
          }
          await client.query(`UPDATE apns_devices SET last_digest_date = $2, failures = 0 WHERE id = $1`, [deviceId, date]);
        });
        sent++;
      } catch (err) {
        failed++;
        const kind = apnsKind(err?.statusCode, err?.reason);
        if (kind === "gone") {
          await deviceTransaction(pool, (client) => client.query(`DELETE FROM apns_devices WHERE id = $1`, [deviceId]));
          removed++;
        } else {
          transient++;
        }
      }
    }
    return { sent, failed, removed, retry: transient };
  });
  return run.locked ? run.result : { skipped: "another sender is running" };
}
