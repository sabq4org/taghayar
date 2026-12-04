import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { generateKeyPairSync, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { cleanToken, apnsKind, apnsJwt, buildPayload, apnsSender, followApns, unfollowApns, followedApns, sendApnsDue } from "../lib/apns.js";
import { createPool } from "../lib/db.js";
import { createApp } from "../server.js";

const TOKEN = "ab".repeat(32);

test("apns: tokens are 64-200 hex chars, normalised to lowercase", () => {
  assert.equal(cleanToken("AB".repeat(32)), TOKEN);
  assert.equal(cleanToken("a".repeat(200)), "a".repeat(200));
  for (const bad of ["a".repeat(63), "a".repeat(201), "g".repeat(64), `${TOKEN} `, "", null, 5, {}]) assert.equal(cleanToken(bad), null, String(bad));
});

test("apns: responses map to ok, gone or temporary", () => {
  assert.equal(apnsKind(200), "ok");
  assert.equal(apnsKind(410, "Unregistered"), "gone");
  assert.equal(apnsKind(410), "gone");
  for (const r of ["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"]) assert.equal(apnsKind(400, r), "gone", r);
  assert.equal(apnsKind(400, "BadTopic"), "temporary");
  for (const s of [403, 429, 500, 503, undefined]) assert.equal(apnsKind(s, "ExpiredProviderToken"), "temporary", String(s));
});

test("apns: provider token is an ES256 JWT that verifies with the public key", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const jwt = apnsJwt({ key: pem, keyId: "ABC123DEFG", teamId: "TEAM123456", iat: 1_800_000_000 });
  const [h, c, s] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { alg: "ES256", kid: "ABC123DEFG" });
  assert.deepEqual(JSON.parse(Buffer.from(c, "base64url")), { iss: "TEAM123456", iat: 1_800_000_000 });
  const sig = Buffer.from(s, "base64url");
  assert.equal(sig.length, 64);
  assert.ok(verify("sha256", Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, sig));
});

test("apns: the sender stays off without keys, and reads the key from env or a file", async () => {
  assert.equal(await apnsSender({}), null);
  assert.equal(await apnsSender({ APNS_KEY_ID: "K", APNS_TEAM_ID: "T", APNS_BUNDLE_ID: "b" }), null);
  const pem = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" });
  assert.equal(typeof (await apnsSender({ APNS_KEY_ID: "K", APNS_TEAM_ID: "T", APNS_BUNDLE_ID: "b", APNS_KEY: pem.replace(/\n/g, "\\n") })), "function");
});

test("apns: payload stays under 4 KB with six 140-char Arabic titles", () => {
  const title = "ع".repeat(140);
  const devs = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, title: "ب".repeat(200), source_name: "المواطن", published_at: "2026-12-04T06:00:00Z", fetched_at: "2026-12-04T06:01:00Z" }));
  const story = { id: 341, title, createdAt: "2026-12-04T05:00:00Z", outlets: 4, developmentCount: 7 };
  const json = buildPayload({ story, devs, alert: { title: "ت".repeat(110), body: "ن".repeat(160) } });
  assert.ok(Buffer.byteLength(json) < 4096);
  const p = JSON.parse(json);
  assert.equal(p.devs.length, 6);
  assert.equal(p.devs[0].title.length, 140);
  assert.equal(p.storyTitle.length, 140);
  assert.equal(p.storyId, "341");
  assert.equal(p.aps["thread-id"], "story-341");
  assert.equal(p.aps.category, "STORY_UPDATE");
  assert.equal(p.startedAt, "2026-12-04T05:00:00.000Z");
});

const url = process.env.TEST_DATABASE_URL;

test("apns: follow, send, throttle, quiet hours, 410 and expiry; app read API", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  try {
    await db.query("DROP TABLE IF EXISTS apns_follows, apns_devices, push_follows, push_subscriptions, pos_revisions, pos_values, pos_reports, story_reports, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await db.query(await readFile(new URL("../db/schema_apns.sql", import.meta.url), "utf8"));
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES ('okaz', 'عكاظ', 'https://x/rss', 'https://x'), ('sabq', 'سبق', 'https://y/rss', 'https://y')`);
    const t0 = new Date("2026-12-04T06:00:00Z"); // 09:00 Riyadh
    const { rows } = await db.query(
      `INSERT INTO stories (title, created_at, last_article_at, last_development_at) VALUES ('قصة الاختبار', $1, $1, $1) RETURNING id`,
      [t0],
    );
    const storyId = String(rows[0].id);
    let n = 0;
    const addArticle = async (at, { source = "okaz", dev = true, url = "https://x/a" } = {}) => {
      n++;
      await db.query(
        `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
         VALUES ($1, $2, $5, $3, $4, $4, $6, $7)`,
        [source, `g${n}-${source}`, `تطور ${n}`, at, url, storyId, dev],
      );
      if (dev) await db.query(`UPDATE stories SET last_development_at = greatest(last_development_at, $2), last_article_at = greatest(last_article_at, $2) WHERE id = $1`, [storyId, at]);
    };
    const addDev = (at, source) => addArticle(at, { source });
    await addDev(t0); // exists before the follow: must never alert

    const a = { token: TOKEN, sandbox: true };
    assert.equal(await followApns(db, a, storyId), true);
    assert.equal(await followApns(db, a, "999999"), false, "unknown story");
    assert.deepEqual(await followedApns(db, a), [storyId]);

    const sent = [];
    const send = async (d, payload) => sent.push({ sandbox: d.sandbox, token: d.token, ...JSON.parse(payload) });
    const at = (min) => new Date(t0.getTime() + min * 60_000);

    assert.equal((await sendApnsDue(db, { now: at(5), send })).sent, 0, "nothing new yet");
    await addDev(at(6));
    assert.equal((await sendApnsDue(db, { now: at(10), send })).sent, 1);
    assert.equal(sent[0].aps.alert.title, "تطور في: قصة الاختبار");
    assert.equal(sent[0].aps.alert.body, "تطور 2 / عكاظ");
    assert.equal(sent[0].sandbox, true);
    assert.equal(sent[0].storyId, storyId);
    assert.equal(sent[0].developmentCount, 1, "the opening is not a subsequent development");
    assert.equal(sent[0].outlets, 1);
    assert.deepEqual(sent[0].devs.map((d) => d.title), ["تطور 1", "تطور 2"], "includes the one that existed at follow time");

    // Within 30 minutes: held, then grouped into one alert.
    await addDev(at(15));
    await addDev(at(20), "sabq");
    assert.equal((await sendApnsDue(db, { now: at(25), send })).sent, 0, "throttled");
    assert.equal((await sendApnsDue(db, { now: at(41), send })).sent, 1);
    assert.equal(sent[1].aps.alert.title, "تطوران في: قصة الاختبار");
    assert.equal(sent[1].aps.alert.body, "آخرها: تطور 4 / سبق، ومصدر آخر");
    assert.equal(sent[1].outlets, 2);

    // Quiet hours: held until 07:00 Riyadh.
    await addDev(new Date("2026-12-04T22:00:00Z"));
    assert.equal((await sendApnsDue(db, { now: new Date("2026-12-04T22:30:00Z"), send })).quiet, true);
    assert.equal((await sendApnsDue(db, { now: new Date("2026-12-05T04:00:00Z"), send })).sent, 1, "morning alert");

    // Temporary errors (403 our key, 503) never cost the device; the alert is retried.
    await addDev(new Date("2026-12-05T05:00:00Z"));
    const noKey = async () => { throw Object.assign(new Error("key"), { statusCode: 403, reason: "InvalidProviderToken" }); };
    const r403 = await sendApnsDue(db, { now: new Date("2026-12-05T05:01:00Z"), send: noKey });
    assert.equal(r403.retry, 1);
    assert.equal(r403.removed, 0);
    assert.deepEqual(await followedApns(db, a), [storyId]);
    assert.equal((await sendApnsDue(db, { now: new Date("2026-12-05T05:02:00Z"), send })).sent, 1, "retried");

    // A late report (old publish date, fetched now) is what triggers the alert, so the
    // payload must carry it even when six later-published developments exist. A second
    // device takes it while the first one is still inside its 30 minutes.
    const l = { token: "12".repeat(32), sandbox: true };
    await followApns(db, l, storyId);
    n++;
    await db.query(
      `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
       VALUES ('okaz', $1, 'https://x/late', 'تطور متأخر', $2, $3, $4, true)`,
      [`late-${n}`, new Date(t0.getTime() - 3_600_000), new Date("2026-12-05T05:10:00Z"), storyId],
    );
    assert.equal((await sendApnsDue(db, { now: new Date("2026-12-05T05:11:00Z"), send })).sent, 1, "late report alerts");
    const late = sent.at(-1);
    assert.equal(late.token, l.token);
    assert.equal(late.devs.length, 6);
    assert.equal(late.devs.at(-1).title, "تطور متأخر", "newest fetch comes last");
    await unfollowApns(db, l, storyId);

    // A device Apple says is gone (410) or has a bad token (400) is removed.
    const b = { token: "cd".repeat(32), sandbox: false };
    await followApns(db, b, storyId);
    await addDev(new Date("2026-12-05T06:00:00Z"));
    const failing = async (d, payload) => {
      if (d.token === b.token) throw Object.assign(new Error("gone"), { statusCode: 410, reason: "Unregistered" });
      return send(d, payload);
    };
    const r = await sendApnsDue(db, { now: new Date("2026-12-05T06:01:00Z"), send: failing });
    assert.equal(r.sent, 1);
    assert.equal(r.removed, 1);
    assert.deepEqual(await followedApns(db, b), []);
    const c = { token: "ef".repeat(32), sandbox: false };
    await followApns(db, c, storyId);
    await addDev(new Date("2026-12-05T07:00:00Z"));
    const bad = async (d, payload) => {
      if (d.token !== c.token) return send(d, payload);
      throw Object.assign(new Error("bad"), { statusCode: 400, reason: "BadDeviceToken" });
    };
    assert.equal((await sendApnsDue(db, { now: new Date("2026-12-05T07:01:00Z"), send: bad })).removed, 1);
    assert.equal((await db.query(`SELECT 1 FROM apns_devices WHERE token = $1`, [c.token])).rowCount, 0);

    // Unfollow, then expiry after 7 days without a development.
    await unfollowApns(db, a, storyId);
    assert.deepEqual(await followedApns(db, a), []);
    await followApns(db, a, storyId);
    assert.equal((await sendApnsDue(db, { now: new Date("2026-12-13T09:00:00Z"), send })).expired, 1);
    assert.deepEqual(await followedApns(db, a), []);
    // A device following nothing for 30 days is forgotten.
    await db.query(`UPDATE apns_devices SET created_at = $1`, [new Date("2026-10-01T00:00:00Z")]);
    await sendApnsDue(db, { now: new Date("2026-12-13T09:00:00Z"), send });
    assert.equal((await db.query(`SELECT 1 FROM apns_devices`)).rowCount, 0);

    // Routes and the app read API.
    await addArticle(new Date("2026-12-05T07:30:00Z"), { source: "sabq", dev: false, url: "javascript:alert(1)" });
    await addArticle(new Date("2026-12-05T07:40:00Z"), { source: "sabq", dev: true });
    await db.query('UPDATE articles SET title = $2 WHERE story_id = $1 AND published_at = $3',
      [storyId, "وزارة التعليم تعلق الدراسة الحضورية غدا في جميع مدارس الرياض بسبب السيول", new Date("2026-12-05T07:40:00Z")]);
    const now = new Date("2026-12-05T08:00:00Z");
    const on = http.createServer(createApp({ db, apns: true, clock: () => now }));
    const off = http.createServer(createApp({ db, clock: () => now }));
    const none = http.createServer(createApp({ db: () => null }));
    await Promise.all([on, off, none].map((s) => new Promise((ok) => s.listen(0, ok))));
    try {
      const port = (s) => s.address().port;
      const post = (path, body, s = on) =>
        fetch(`http://127.0.0.1:${port(s)}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const ok = { token: "AB".repeat(32), sandbox: true };
      assert.equal((await post("/api/apns/follow", { ...ok, storyId }, off)).status, 404);
      assert.equal((await post("/api/apns/follow", { ...ok, token: "xyz", storyId })).status, 400);
      assert.equal((await post("/api/apns/follow", { token: ok.token, storyId })).status, 400, "sandbox flag required");
      assert.equal((await post("/api/apns/follow", { ...ok, storyId: "1; drop" })).status, 400);
      assert.equal((await post("/api/apns/follow", { ...ok, storyId: "999999" })).status, 404);
      assert.equal((await post("/api/apns/follow", { ...ok, storyId })).status, 204);
      assert.equal((await post("/api/apns/follow", { ...ok, storyIds: Array(101).fill(storyId) })).status, 400);
      assert.deepEqual(await (await post("/api/apns/status", ok)).json(), { stories: [storyId] });
      assert.equal((await post("/api/apns/unfollow", { ...ok, storyId })).status, 204);
      assert.deepEqual(await (await post("/api/apns/status", ok)).json(), { stories: [] });
      assert.equal((await post("/api/apns/follow", { ...ok, storyIds: [storyId] })).status, 204);
      assert.equal((await post("/api/apns/unsubscribe", ok)).status, 204);
      assert.deepEqual(await followedApns(db, { token: TOKEN }), []);

      const get = (path, s = on) => fetch(`http://127.0.0.1:${port(s)}${path}`);
      const nowRes = await get("/api/app/now");
      assert.equal(nowRes.status, 200);
      assert.equal(nowRes.headers.get("cache-control"), "no-store");
      const now1 = await nowRes.json();
      assert.equal(now1.outlets, 2);
      const s = now1.stories[0];
      assert.equal(s.id, storyId);
      assert.equal(s.outlets, 2);
      assert.equal(typeof s.developments, "number");
      assert.equal(typeof s.recentDevs, "number");
      assert.equal(s.hourly.length, 6);
      assert.equal(s.latest.source, "سبق");
      assert.equal(typeof s.latest.id, "string");
      assert.equal(s.latest.fetchedAt, "2026-12-05T07:40:00.000Z");
      assert.equal(s.lastDevelopmentAt, "2026-12-05T07:40:00.000Z");

      const st = await (await get(`/api/app/story/${storyId}`)).json();
      assert.equal(st.id, storyId);
      assert.equal(st.outlets, 2);
      assert.equal(st.createdAt, t0.toISOString());
      const times = st.developments.map((d) => d.at);
      assert.deepEqual(times, [...times].sort(), "oldest first");
      assert.ok(st.developments.every((d) => d.repeats.length === 0), "pure republications are private");
      assert.match(st.developments[0].url, /^https:\/\//);
      assert.equal(typeof st.developments[0].fetchedAt, "string");
      const missing = await get("/api/app/story/999999");
      assert.equal(missing.status, 404);
      assert.deepEqual(await missing.json(), {});
      assert.equal((await get("/api/app/story/abc")).status, 404);
      const noDb = await get("/api/app/now", none);
      assert.equal(noDb.status, 503);
      assert.deepEqual(await noDb.json(), {});
    } finally {
      on.close();
      off.close();
      none.close();
    }
  } finally {
    await db.end();
  }
});

test("app: «من غطّاها» counts every article per outlet, most first; archive pages of 30", async () => {
  const { outletMix, appArchive } = await import("../server.js");
  const a = (source_id, source_name) => ({ source_id, source_name });
  assert.deepEqual(outletMix([a("okaz", "عكاظ"), a("sabq", "سبق"), a("okaz", "عكاظ")]), [
    { name: "عكاظ", n: 2 },
    { name: "سبق", n: 1 },
  ]);
  const at = new Date("2026-12-04T06:00:00Z");
  const row = { id: 7, title: "قصة", outlets: 2, developments: 3, created_at: at, latest_title: "آخر", latest_source: "واس", latest_at: at };
  const out = appArchive({ stories: [row], total: 61, page: 2, pageSize: 30 });
  assert.equal(out.totalPages, 3);
  assert.deepEqual(out.stories[0], { id: "7", title: "قصة", outlets: 2, contributingOutlets: 2, developments: 3, createdAt: at.toISOString(), latest: { title: "آخر", source: "واس", at: at.toISOString() } });
});
