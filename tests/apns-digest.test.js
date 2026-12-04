import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildDigestPayload, buildDigestPayloadData, digestDue, riyadhDate, DIGEST_HOUR } from "../lib/apns-digest.js";
import { createPool } from "../lib/db.js";
import { followApns, sendApnsDue } from "../lib/apns.js";
import { sendApnsDigestDue } from "../lib/apns-digest.js";
import { followStory, sendDue } from "../lib/push.js";
import { enrichDue } from "../lib/llm.js";

const d = (id, title, fetchedAt) => ({ id, title, source_name: "سبق", published_at: fetchedAt, fetched_at: fetchedAt });

test("daily digest is due once after 18:00 Riyadh", () => {
  const evening = new Date("2026-12-04T15:00:00Z"); // 18:00 Riyadh
  assert.equal(DIGEST_HOUR, 18);
  assert.equal(riyadhDate(evening), "2026-12-04");
  assert.equal(digestDue(evening, null), true);
  assert.equal(digestDue(evening, "2026-12-04"), false);
  assert.equal(digestDue(new Date("2026-12-04T14:59:59Z"), null), false);
});

test("digest combines stories, uses newest development in alert text, and stays under APNs limit", () => {
  const a = { storyId: 1, storyTitle: "الأولى", devs: [d(1, "أقدم", "2026-12-04T10:00:00Z"), d(2, "الأحدث", "2026-12-04T14:00:00Z")] };
  const b = { storyId: 2, storyTitle: "الثانية", devs: [d(3, "تطور آخر", "2026-12-04T13:00:00Z")] };
  const p = JSON.parse(buildDigestPayload({ items: [b, a], date: "2026-12-04" }));
  assert.equal(p.aps.category, "DAILY_DIGEST");
  assert.equal(p.aps.alert.title, "موجز متابعاتك · قصتان");
  assert.match(p.aps.alert.body, /الأحدث/);
  assert.equal(p.stories[0].storyId, "1", "newest story first");
  assert.equal(p.stories[0].devs.at(-1).id, "2");
  assert.ok(Buffer.byteLength(JSON.stringify(p)) < 4096);
  const many = JSON.parse(buildDigestPayload({ items: Array.from({ length: 11 }, (_, i) => ({ storyId: i + 10, storyTitle: `قصة ${i}`, devs: [d(i + 10, "تطور", "2026-12-04T12:00:00Z")] })), date: "2026-12-04" }));
  assert.equal(many.aps.alert.title, "موجز متابعاتك · 11 قصة");
  const compacted = buildDigestPayloadData({ items: Array.from({ length: 50 }, (_, i) => ({ storyId: i, storyTitle: "ع".repeat(1000), devs: [d(i, "ب".repeat(600), "2026-12-04T12:00:00Z")] })), date: "2026-12-04" });
  assert.ok(compacted.representedStoryIds.size < 50, "large digest has omitted stories");
});

const url = process.env.TEST_DATABASE_URL;
test("daily digest cursor/date updates roll back together on a DB failure", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  const token = "aa".repeat(32);
  try {
    await db.query("DROP TABLE IF EXISTS apns_follows, apns_devices, article_lines, story_sections, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await db.query(await readFile(new URL("../db/schema_apns.sql", import.meta.url), "utf8"));
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES ('s', 'مصدر', 'https://x/rss', 'https://x')`);
    const t0 = new Date("2026-12-04T10:00:00Z");
    const t1 = new Date("2026-12-04T14:00:00Z");
    const { rows } = await db.query(
      `INSERT INTO stories (title, created_at, last_article_at, last_development_at) VALUES ('قصة', $1, $1, $1) RETURNING id`,
      [t0],
    );
    const storyId = rows[0].id;
    await db.query(
      `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
       VALUES ('s', 'g0', 'https://x/0', 'قديم', $1, $1, $2, true),
              ('s', 'g1', 'https://x/1', 'جديد', $3, $3, $2, true)`,
      [t0, storyId, t1],
    );
    await db.query(`INSERT INTO apns_devices (token, sandbox) VALUES ($1, true)`, [token]);
    await followApns(db, { token, sandbox: true }, String(storyId), "daily");
    await db.query(`UPDATE apns_follows SET mode = 'daily', notified_up_to = $2 WHERE story_id = $1`, [storyId, t0]);
    await db.query(`CREATE OR REPLACE FUNCTION qa_fail_digest() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'digest update failure'; END $$`);
    await db.query(`CREATE TRIGGER qa_fail_digest BEFORE UPDATE OF notified_up_to ON apns_follows FOR EACH ROW EXECUTE FUNCTION qa_fail_digest()`);
    const sent = [];
    const failed = await sendApnsDigestDue(db, { now: new Date("2026-12-04T15:00:00Z"), send: async (_device, payload) => sent.push(JSON.parse(payload)) });
    assert.equal(failed.sent, 0);
    assert.equal(failed.retry, 1);
    assert.equal(sent.length, 1, "APNs accepted the payload before the forced DB failure");
    const unchanged = await db.query(`SELECT f.notified_up_to, d.last_digest_date FROM apns_follows f JOIN apns_devices d ON d.id = f.device_id WHERE f.story_id = $1`, [storyId]);
    assert.equal(new Date(unchanged.rows[0].notified_up_to).toISOString(), t0.toISOString());
    assert.equal(unchanged.rows[0].last_digest_date, null);
    await db.query(`DROP TRIGGER qa_fail_digest ON apns_follows`);
    const retried = await sendApnsDigestDue(db, { now: new Date("2026-12-04T15:01:00Z"), send: async () => {} });
    assert.equal(retried.sent, 1);
    const advanced = await db.query(`SELECT f.notified_up_to, d.last_digest_date FROM apns_follows f JOIN apns_devices d ON d.id = f.device_id WHERE f.story_id = $1`, [storyId]);
    assert.equal(new Date(advanced.rows[0].notified_up_to).toISOString(), t1.toISOString());
    assert.equal(advanced.rows[0].last_digest_date, "2026-12-04");

    // A held article followed by a later article must not let the cursor jump over it.
    await db.query(await readFile(new URL("../db/schema_llm.sql", import.meta.url), "utf8"));
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES ('s2', 'مصدر ثان', 'https://y/rss', 'https://y')`);
    const h1 = new Date("2026-12-05T14:55:00Z");
    const h2 = new Date("2026-12-05T14:59:00Z");
    await db.query(
      `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
       VALUES ('s', 'held-1', 'https://x/h1', 'معلّق أول', $1, $1, $2, true),
              ('s', 'held-2', 'https://x/h2', 'لاحق', $3, $3, $2, true)`,
      [h1, storyId, h2],
    );
    await db.query(`UPDATE articles SET source_id = 's2' WHERE guid = 'held-1'`);
    await db.query(`UPDATE stories SET last_development_at = $2 WHERE id = $1`, [storyId, h2]);
    await db.query(`UPDATE apns_devices SET last_digest_date = '2026-12-04'`);
    const held = await sendApnsDigestDue(db, { now: new Date("2026-12-05T15:00:00Z"), send: async () => {} , hold: true });
    assert.equal(held.sent, 0);
    const heldCursor = await db.query(`SELECT notified_up_to FROM apns_follows WHERE story_id = $1`, [storyId]);
    assert.equal(new Date(heldCursor.rows[0].notified_up_to).toISOString(), t1.toISOString());
    await db.query(`INSERT INTO article_lines (article_id, line, model) SELECT id, title, 'qa' FROM articles WHERE guid IN ('held-1', 'held-2')`);
    const released = await sendApnsDigestDue(db, { now: new Date("2026-12-05T15:01:00Z"), send: async () => {}, hold: true });
    assert.equal(released.sent, 1);
  } finally {
    await db.end();
  }
});

test("omitted stories keep their cursor and are prioritized the next evening", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  const token = "bb".repeat(32);
  try {
    await db.query("DROP TABLE IF EXISTS apns_follows, apns_devices, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await db.query(await readFile(new URL("../db/schema_apns.sql", import.meta.url), "utf8"));
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES ('s', 'مصدر', 'https://x/rss', 'https://x')`);
    const before = new Date("2026-12-06T10:00:00Z");
    const after = new Date("2026-12-06T14:00:00Z");
    const ids = [];
    for (let i = 0; i < 50; i++) {
      const { rows } = await db.query(
        `INSERT INTO stories (title, created_at, last_article_at, last_development_at) VALUES ($1, $2, $2, $2) RETURNING id`,
        [`قصة ${i} ${"ع".repeat(1000)}`, before],
      );
      const id = rows[0].id;
      ids.push(id);
      await db.query(
        `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
         VALUES ('s', $1, $2, $3, $4, $4, $5, true), ('s', $6, $7, $8, $9, $9, $5, true)`,
        [`old-${i}`, `https://x/old-${i}`, "قديم", before, id, `new-${i}`, `https://x/new-${i}`, `تطور ${i} ${"ب".repeat(600)}`, after],
      );
      await db.query(`UPDATE stories SET last_article_at = $2, last_development_at = $2 WHERE id = $1`, [id, after]);
    }
    await db.query(`INSERT INTO apns_devices (token, sandbox) VALUES ($1, true)`, [token]);
    for (const id of ids) await followApns(db, { token, sandbox: true }, String(id), "daily");
    await db.query(`UPDATE apns_follows SET notified_up_to = $1`, [before]);
    await db.query(`UPDATE apns_devices SET last_digest_date = NULL`);
    let payload;
    const first = await sendApnsDigestDue(db, { now: new Date("2026-12-06T15:00:00Z"), send: async (_d, p) => { payload = JSON.parse(p); } });
    assert.equal(first.sent, 1);
    const represented = new Set(payload.stories.map((s) => s.storyId));
    assert.ok(represented.size < ids.length);
    const cursors = await db.query(`SELECT story_id::text AS id, notified_up_to FROM apns_follows ORDER BY story_id`);
    for (const story of cursors.rows) {
      assert.equal(new Date(story.notified_up_to).toISOString(), (represented.has(story.id) ? after : before).toISOString());
    }
    // Yesterday's featured stories have even newer news, so ordering by recency
    // alone would keep displacing the stories omitted yesterday.
    await db.query(`INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
      SELECT 's', 'again-' || id, 'https://x/again-' || id, title, $2, $2, id, true
        FROM stories WHERE id = ANY($1::bigint[])`, [[...represented], new Date("2026-12-07T14:00:00Z")]);
    let nextPayload;
    const next = await sendApnsDigestDue(db, { now: new Date("2026-12-07T15:00:00Z"), send: async (_d, p) => { nextPayload = JSON.parse(p); } });
    assert.equal(next.sent, 1);
    assert.ok(nextPayload.stories.length > 0);
    assert.ok(nextPayload.stories.every((s) => !represented.has(s.storyId)), "unrepresented stories have priority over new arrivals in yesterday's featured stories");
  } finally {
    await db.end();
  }
});

test("legacy APNs schema never downgrades mute or daily to instant", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  const token = "cc".repeat(32);
  try {
    await db.query("DROP TABLE IF EXISTS apns_follows, apns_devices, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await db.query(await readFile(new URL("../db/schema_apns.sql", import.meta.url), "utf8"));
    await db.query(`ALTER TABLE apns_follows DROP CONSTRAINT apns_follows_mode_check`);
    await db.query(`ALTER TABLE apns_follows DROP COLUMN mode`);
    await db.query(`ALTER TABLE apns_devices DROP COLUMN last_digest_date`);
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES ('s', 'مصدر', 'https://x/rss', 'https://x')`);
    const { rows } = await db.query(`INSERT INTO stories (title, created_at, last_article_at, last_development_at) VALUES ('قصة', now(), now(), now()) RETURNING id`);
    const storyId = String(rows[0].id);
    assert.equal(await followApns(db, { token, sandbox: true }, storyId, "mute"), false);
    assert.equal(await followApns(db, { token, sandbox: true }, storyId, "daily"), false);
    assert.equal((await db.query(`SELECT 1 FROM apns_devices WHERE token = $1`, [token])).rowCount, 0);
    assert.equal(await followApns(db, { token, sandbox: true }, storyId, "instant"), true);
    assert.equal((await db.query(`SELECT 1 FROM apns_follows WHERE story_id = $1`, [storyId])).rowCount, 1);
  } finally {
    await db.end();
  }
});

test("alerts and LLM count only contributing development sources and ignore the opener", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  const apnsToken = "dd".repeat(32);
  const dailyToken = "ee".repeat(32);
  const webSub = { endpoint: "https://fcm.googleapis.com/fcm/send/qa-source-count", keys: { p256dh: "A".repeat(87), auth: "B".repeat(22) } };
  try {
    await db.query("DROP TABLE IF EXISTS apns_follows, apns_devices, push_follows, push_subscriptions, article_lines, story_sections, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await db.query(await readFile(new URL("../db/schema_apns.sql", import.meta.url), "utf8"));
    await db.query(await readFile(new URL("../db/schema_push.sql", import.meta.url), "utf8"));
    await db.query(await readFile(new URL("../db/schema_llm.sql", import.meta.url), "utf8"));
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES ('a', 'مصدر أ', 'https://a/rss', 'https://a'), ('b', 'مصدر ب', 'https://b/rss', 'https://b')`);
    const t0 = new Date("2026-12-04T06:00:00Z");
    const t1 = new Date("2026-12-04T06:10:00Z");
    const { rows } = await db.query(`INSERT INTO stories (title, created_at, last_article_at, last_development_at) VALUES ('قصة', $1, $1, $1) RETURNING id`, [t0]);
    const storyId = rows[0].id;
    await db.query(
      `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
       VALUES ('a', 'opening', 'https://a/opening', 'الافتتاح', $1, $1, $2, true),
              ('b', 'copy', 'https://b/copy', 'نسخة الافتتاح', $3, $3, $2, false)`,
      [t0, storyId, t1],
    );
    await db.query(`INSERT INTO apns_devices (token, sandbox) VALUES ($1, true), ($2, true)`, [apnsToken, dailyToken]);
    await db.query(`INSERT INTO apns_follows (device_id, story_id, mode, notified_up_to) VALUES ((SELECT id FROM apns_devices WHERE token = $1), $2, 'instant', $3)`, [apnsToken, storyId, t0]);
    await db.query(`INSERT INTO apns_follows (device_id, story_id, mode, notified_up_to) VALUES ((SELECT id FROM apns_devices WHERE token = $1), $2, 'daily', $3)`, [dailyToken, storyId, t0]);
    const instant = await sendApnsDue(db, { now: new Date("2026-12-04T07:00:00Z"), send: async () => {} });
    assert.equal(instant.sent, 0, "opening alone is not an instant development alert");
    const digest = await sendApnsDigestDue(db, { now: new Date("2026-12-04T15:00:00Z"), send: async () => {} });
    assert.equal(digest.sent, 0, "opening alone is not a daily digest item");
    let llmCalls = 0;
    await enrichDue(db, { sections: false, call: async () => { llmCalls++; return { adds_something: true, line: "جديد" }; }, now: new Date("2026-12-04T07:00:00Z") });
    assert.equal(llmCalls, 0, "LLM ignores opener when it is the only development source");
    await db.query(
      `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
       VALUES ('b', 'real', 'https://b/real', 'تطور حقيقي 12', $1, $1, $2, true)`,
      [new Date("2026-12-04T06:30:00Z"), storyId],
    );
    await db.query(`UPDATE stories SET last_article_at = $2, last_development_at = $2 WHERE id = $1`, [storyId, new Date("2026-12-04T06:30:00Z")]);
    const after = await enrichDue(db, { sections: false, call: async () => { llmCalls++; return { adds_something: true, line: "جديد" }; }, now: new Date("2026-12-04T07:00:00Z") });
    assert.ok(after.lines >= 1);
    assert.ok(llmCalls >= 1, "LLM sees the real second-source development");
    const instantAfter = await sendApnsDue(db, { now: new Date("2026-12-04T07:01:00Z"), send: async () => {} });
    assert.equal(instantAfter.sent, 1, "a later real development still alerts");
  } finally {
    await db.end();
  }
});
