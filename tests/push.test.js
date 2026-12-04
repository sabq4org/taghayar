import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { cleanSubscription, composeAlert, isQuiet, followStory, unfollowStory, followedStories, sendDue } from "../lib/push.js";
import { createPool } from "../lib/db.js";
import { createApp } from "../server.js";

const KEY = "B" + "A".repeat(86); // 87 base64url chars, the length of a real p256dh key
const AUTH = "c".repeat(22);
const sub = (endpoint) => ({ endpoint, keys: { p256dh: KEY, auth: AUTH } });

test("push: only known push services, over https, with sane keys", () => {
  assert.ok(cleanSubscription(sub("https://fcm.googleapis.com/fcm/send/abc")));
  assert.ok(cleanSubscription(sub("https://web.push.apple.com/QGv")));
  assert.ok(cleanSubscription(sub("https://updates.push.services.mozilla.com/wpush/v2/x")));
  assert.ok(cleanSubscription(sub("https://wns2-db5p.notify.windows.com/w/?token=1")));
  for (const bad of [
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://localhost/x",
    "https://127.0.0.1/x",
    "https://evil.example/fcm.googleapis.com",
    "https://fcm.googleapis.com.evil.example/x",
    "https://fcm.googleapis.com:8443/x",
    "https://user@fcm.googleapis.com/x",
  ]) {
    assert.equal(cleanSubscription(sub(bad)), null, bad);
  }
  assert.equal(cleanSubscription({ endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "short", auth: AUTH } }), null);
  assert.equal(cleanSubscription({ endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: KEY, auth: "a b" } }), null);
  assert.equal(cleanSubscription(null), null);
});

test("push: quiet hours are 00:00–07:00 Riyadh (UTC+3)", () => {
  assert.equal(isQuiet(new Date("2026-12-03T20:59:00Z")), false); // 23:59
  assert.equal(isQuiet(new Date("2026-12-03T21:00:00Z")), true); // 00:00
  assert.equal(isQuiet(new Date("2026-12-04T03:59:00Z")), true); // 06:59
  assert.equal(isQuiet(new Date("2026-12-04T04:00:00Z")), false); // 07:00
});

test("push: alert wording for one and several developments", () => {
  const story = { id: 84, title: "خادم الحرمين يعتمد مبادرة ولي العهد بإصدار جنيه عربي سعودي من الذهب البنفسجي" };
  const one = composeAlert(story, [{ title: "تفاصيل الجنيه الذهبي البنفسجي", source_name: "سي إن إن بالعربية" }]);
  assert.equal(one.title, `تطور في: ${story.title}`);
  assert.equal(one.body, "تفاصيل الجنيه الذهبي البنفسجي / سي إن إن بالعربية");
  assert.equal(one.url, "/story/84");
  assert.equal(one.tag, "story-84");
  const three = composeAlert(story, [
    { title: "أ", source_name: "عكاظ" },
    { title: "ب", source_name: "الشرق الأوسط" },
    { title: "ج", source_name: "سبق" },
  ]);
  assert.ok(three.title.startsWith("3 تطورات في: "));
  assert.equal(three.body, "آخرها: ج / سبق، ومصدران آخران");
  const withLine = composeAlert(
    { id: 84, title: "عنوان خام", brief_headline: "عنوان تحريري أوضح" },
    [{ title: "عنوان مصدر", line: "أقر مجلس الوزراء تعديل اللائحة ابتداءً من يناير", source_name: "واس" }],
  );
  assert.equal(withLine.title, "تطور في: عنوان تحريري أوضح");
  assert.equal(withLine.body, "أقر مجلس الوزراء تعديل اللائحة ابتداءً من يناير / واس");
  assert.ok(composeAlert({ id: 1, title: "x".repeat(300) }, [{ title: "y", source_name: "z" }]).title.length < 110);
});

test("push: the alert says what changed, not the publisher's headline, once Claude wrote it", () => {
  const story = { id: 7, title: "تشكيل الحكومة الإسرائيلية" };
  const withLine = composeAlert(story, [{ title: "عنوان تقرير بي بي سي كما نشرته", line: "آيزنكوت يأمل إعلان ائتلافه الأسبوع المقبل", source_name: "بي بي سي عربي" }]);
  assert.equal(withLine.body, "آيزنكوت يأمل إعلان ائتلافه الأسبوع المقبل / بي بي سي عربي");
  const latestLine = composeAlert(story, [
    { title: "أ", line: "سطر قديم", source_name: "عكاظ" },
    { title: "عنوان الناشر", line: "ما استجد", source_name: "سبق" },
  ]);
  assert.equal(latestLine.body, "آخرها: ما استجد / سبق، ومصدر آخر");
  assert.ok(composeAlert(story, [{ title: "t", line: "س ".repeat(200), source_name: "z" }]).body.length < 185);
});

const url = process.env.TEST_DATABASE_URL;

test("push: follow, send, throttle, quiet hours, 410 and expiry", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  try {
    await db.query("DROP TABLE IF EXISTS push_follows, push_subscriptions, pos_revisions, pos_values, pos_reports, story_reports, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await db.query(await readFile(new URL("../db/schema_push.sql", import.meta.url), "utf8"));
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES ('okaz', 'عكاظ', 'https://x/rss', 'https://x'), ('sabq', 'سبق', 'https://y/rss', 'https://y')`);
    const t0 = new Date("2026-12-04T06:00:00Z"); // 09:00 Riyadh
    const { rows } = await db.query(
      `INSERT INTO stories (title, created_at, last_article_at, last_development_at) VALUES ('قصة الاختبار', $1, $1, $1) RETURNING id`,
      [t0],
    );
    const storyId = String(rows[0].id);
    let n = 0;
    const addDev = async (at, source = "okaz", title = `تطور ${++n}`) => {
      await db.query(
        `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
         VALUES ($1, $2, 'https://x/a', $3, $4, $4, $5, true)`,
        [source, `g${n}-${source}`, title, at, storyId],
      );
      await db.query(`UPDATE stories SET last_development_at = greatest(last_development_at, $2) WHERE id = $1`, [storyId, at]);
    };
    await addDev(t0); // exists before the follow: must never alert

    const a = cleanSubscription(sub("https://fcm.googleapis.com/fcm/send/device-a"));
    assert.equal(await followStory(db, a, storyId), true);
    assert.equal(await followStory(db, a, "999999"), false, "unknown story");
    assert.deepEqual(await followedStories(db, a), [storyId]);

    const sent = [];
    const send = async (s, payload) => sent.push({ endpoint: s.endpoint, ...JSON.parse(payload) });
    const at = (min) => new Date(t0.getTime() + min * 60_000);

    assert.equal((await sendDue(db, { now: at(5), send })).sent, 0, "nothing new yet");
    await addDev(at(6));
    assert.equal((await sendDue(db, { now: at(10), send })).sent, 1);
    assert.equal(sent[0].title, "تطور في: قصة الاختبار");
    assert.equal(sent[0].body, "تطور 2 / عكاظ");

    // Within 30 minutes: held, then grouped into one alert.
    await addDev(at(15));
    await addDev(at(20), "sabq");
    assert.equal((await sendDue(db, { now: at(25), send })).sent, 0, "throttled");
    assert.equal((await sendDue(db, { now: at(41), send })).sent, 1);
    assert.equal(sent[1].title, "تطوران في: قصة الاختبار");
    assert.equal(sent[1].body, "آخرها: تطور 4 / سبق، ومصدر آخر");

    // Quiet hours: held until 07:00 Riyadh.
    const night = new Date("2026-12-04T22:00:00Z"); // 01:00 Riyadh
    await addDev(night);
    assert.equal((await sendDue(db, { now: new Date("2026-12-04T22:30:00Z"), send })).quiet, true);
    assert.equal((await sendDue(db, { now: new Date("2026-12-05T04:00:00Z"), send })).sent, 1, "morning alert");

    // A second device that the push service says is gone is removed.
    const b = cleanSubscription(sub("https://fcm.googleapis.com/fcm/send/device-b"));
    await followStory(db, b, storyId);
    await addDev(new Date("2026-12-05T05:00:00Z"));
    const failing = async (s, payload) => {
      if (s.endpoint.endsWith("device-b")) throw Object.assign(new Error("gone"), { statusCode: 410 });
      return send(s, payload);
    };
    const r = await sendDue(db, { now: new Date("2026-12-05T05:01:00Z"), send: failing });
    assert.equal(r.sent, 1);
    assert.equal(r.removed, 1);
    assert.deepEqual(await followedStories(db, b), []);

    // Temporary trouble (the reviewer's case: 5 due stories, the service answers 503)
    // never costs the subscription, and the alerts are retried on the next run.
    const c = cleanSubscription(sub("https://fcm.googleapis.com/fcm/send/device-c"));
    const extra = [];
    for (let i = 0; i < 5; i++) {
      const { rows: r5 } = await db.query(
        `INSERT INTO stories (title, created_at, last_article_at, last_development_at) VALUES ($1, $2, $2, $2) RETURNING id`,
        [`قصة ${i}`, new Date("2026-12-05T05:00:00Z")],
      );
      extra.push(String(r5[0].id));
    }
    await db.query(`DELETE FROM push_follows WHERE subscription_id = (SELECT id FROM push_subscriptions WHERE endpoint = $1)`, [a.endpoint]);
    for (const id of extra) await followStory(db, c, id);
    for (const [i, id] of extra.entries()) {
      await db.query(
        `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
         VALUES ('okaz', $1, 'https://x/a', 'جديد', $2, $2, $3, true)`,
        [`extra-${i}`, new Date("2026-12-05T05:10:00Z"), id],
      );
    }
    const down = async () => { throw Object.assign(new Error("unavailable"), { statusCode: 503 }); };
    const r503 = await sendDue(db, { now: new Date("2026-12-05T05:11:00Z"), send: down });
    assert.equal(r503.retry, 5);
    assert.equal(r503.removed, 0);
    assert.equal((await followedStories(db, c)).length, 5, "subscription and follows kept");
    const noKey = async () => { throw Object.assign(new Error("bad key"), { statusCode: 403 }); };
    for (let i = 0; i < 6; i++) await sendDue(db, { now: new Date(Date.parse("2026-12-05T05:12:00Z") + i * 60_000), send: noKey });
    assert.equal((await followedStories(db, c)).length, 5, "our own key errors never delete readers");
    const before = sent.length;
    const back = await sendDue(db, { now: new Date("2026-12-05T05:30:00Z"), send });
    assert.equal(back.sent, 5, "held alerts go out once the service is back");
    assert.equal(sent.length - before, 5);

    // A definite rejection counts once per run, not once per story; five runs remove it.
    for (const [i, id] of extra.entries()) {
      await db.query(
        `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
         VALUES ('okaz', $1, 'https://x/a', 'أحدث', $2, $2, $3, true)`,
        [`extra2-${i}`, new Date("2026-12-05T06:00:00Z"), id],
      );
    }
    const reject = async () => { throw Object.assign(new Error("bad request"), { statusCode: 400 }); };
    const once = await sendDue(db, { now: new Date("2026-12-05T06:01:00Z"), send: reject });
    assert.equal(once.removed, 0);
    const { rows: fails } = await db.query(`SELECT failures FROM push_subscriptions WHERE endpoint = $1`, [c.endpoint]);
    assert.equal(fails[0].failures, 1);
    await db.query(`UPDATE push_subscriptions SET failures = 4 WHERE endpoint = $1`, [c.endpoint]);
    await db.query(
      `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
       VALUES ('okaz', 'extra3', 'https://x/a', 'آخر', $1, $1, $2, true)`,
      [new Date("2026-12-05T07:00:00Z"), extra[0]],
    );
    assert.equal((await sendDue(db, { now: new Date("2026-12-05T07:01:00Z"), send: reject })).removed, 1);

    // Unfollow, then expiry after 7 days without a development.
    await unfollowStory(db, a, storyId);
    assert.deepEqual(await followedStories(db, a), []);
    await followStory(db, a, storyId);
    const late = await sendDue(db, { now: new Date("2026-12-13T09:00:00Z"), send });
    assert.equal(late.expired, 1);
    assert.deepEqual(await followedStories(db, a), []);

    // Routes: hidden until enabled, strict about input, and the worker is served.
    const on = http.createServer(createApp({ db, push: true }));
    const off = http.createServer(createApp({ db, push: false }));
    await Promise.all([new Promise((ok) => on.listen(0, ok)), new Promise((ok) => off.listen(0, ok))]);
    try {
      const base = `http://127.0.0.1:${on.address().port}`;
      const post = (path, body, port = on.address().port) =>
        fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const raw = sub("https://fcm.googleapis.com/fcm/send/device-a");
      assert.equal((await post("/api/push/follow", { subscription: raw, storyId }, off.address().port)).status, 404);
      assert.equal((await post("/api/push/follow", { subscription: sub("https://evil.example/x"), storyId })).status, 400);
      assert.equal((await post("/api/push/follow", { subscription: raw, storyId: "1; drop" })).status, 400);
      assert.equal((await post("/api/push/follow", { subscription: raw, storyId })).status, 204);
      // Enabling from «أتابعها»: all stories in one request.
      assert.equal((await post("/api/push/follow", { subscription: raw, storyIds: [storyId, extra[1]] })).status, 204);
      assert.equal((await post("/api/push/follow", { subscription: raw, storyIds: Array(101).fill(storyId) })).status, 400);
      assert.equal((await post("/api/push/follow", { subscription: raw, storyIds: ["1", "x"] })).status, 400);
      assert.deepEqual((await (await post("/api/push/status", { subscription: raw })).json()).stories.sort(), [storyId, extra[1]].sort());
      await post("/api/push/unfollow", { subscription: raw, storyId: extra[1] });
      const status = await post("/api/push/status", { subscription: raw });
      assert.deepEqual(await status.json(), { stories: [storyId] });
      assert.equal((await post("/api/push/unsubscribe", { subscription: raw })).status, 204);
      assert.deepEqual(await followedStories(db, a), []);
      const big = await fetch(`${base}/api/push/status`, { method: "POST", headers: { "content-type": "application/json" }, body: "x".repeat(10_000) });
      assert.equal(big.status, 400);
      const worker = await fetch(`${base}/sw.js`);
      assert.equal(worker.status, 200);
      assert.match(worker.headers.get("content-type"), /javascript/);
      assert.equal(worker.headers.get("cache-control"), "no-cache");
      assert.equal((await fetch(`${base}/manifest.webmanifest`)).status, 200);
      assert.equal((await post("/api/nothing", {})).status, 405);
    } finally {
      on.close();
      off.close();
    }
  } finally {
    await db.end();
  }
});
