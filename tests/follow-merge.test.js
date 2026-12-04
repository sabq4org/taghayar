import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createPool } from "../lib/db.js";
import { createApp } from "../server.js";
import { mergeStories } from "../lib/linker.js";

const url = process.env.TEST_DATABASE_URL;
const schema = (f) => readFile(new URL(`../db/${f}`, import.meta.url), "utf8");

// The iPhone app keeps followed ids on the device and syncs with the server as
// ios/Taghayar/AppModel.swift runAlertSyncLoop does: local follows are the truth.
async function sync(post, dev, local) {
  const status = await (await post("/api/apns/status", dev)).json();
  const actual = new Set(status.stories);
  for (const id of actual) if (!local.has(id)) await post("/api/apns/unfollow", { ...dev, storyId: id });
  for (const id of local) if (!actual.has(id)) await post("/api/apns/follow", { ...dev, storyId: id, mode: status.modes?.[id] ?? "instant" });
  return status;
}

test("follows: a merge moves followers to the older story and devices keep the ids they hold", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  const server = http.createServer(createApp({ db, apns: true, apnsDaily: true, push: true }));
  await new Promise((ok) => server.listen(0, ok));
  const post = (path, body) => fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  try {
    await db.query("DROP TABLE IF EXISTS story_link_moves, story_links, story_verdicts, story_sections, article_lines, apns_follows, apns_devices, push_follows, push_subscriptions, pos_revisions, pos_values, pos_reports, editorial_reviews, story_reports, articles, stories, sources CASCADE");
    for (const f of ["schema.sql", "schema_apns.sql", "migration_apns_daily.sql", "schema_push.sql", "schema_llm.sql"]) await db.query(await schema(f));
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES ('sabq', 'سبق', 'https://y/rss', 'https://y')`);
    const t0 = new Date("2026-12-04T10:00:00Z");
    const ids = [];
    for (const [i, title] of ["اعتصامات في بيروت", "مواجهات قرب السراي"].entries()) {
      const at = new Date(t0.getTime() + i * 20 * 60_000);
      const { rows } = await db.query(`INSERT INTO stories (title, created_at, last_article_at, last_development_at) VALUES ($1, $2, $2, $2) RETURNING id::text`, [title, at]);
      ids.push(rows[0].id);
      await db.query(
        `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development) VALUES ('sabq', $1, 'https://y/a', $2, $3, $3, $4, true)`,
        [`g${i}`, title, at, rows[0].id],
      );
    }
    const [older, newer] = ids;
    const onlyNewer = { token: "aa".repeat(32), sandbox: true };
    const both = { token: "bb".repeat(32), sandbox: true };
    assert.equal((await post("/api/apns/follow", { ...onlyNewer, storyId: newer, mode: "daily" })).status, 204);
    assert.equal((await post("/api/apns/follow", { ...both, storyId: older })).status, 204);
    assert.equal((await post("/api/apns/follow", { ...both, storyId: newer })).status, 204);
    const web = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "BNcR".padEnd(87, "a"), auth: "x".repeat(22) } };
    assert.equal((await post("/api/push/follow", { subscription: web, storyId: newer })).status, 204);

    await mergeStories(db, { from: newer, into: older, reason: "الحدث نفسه" });

    const { rows: moved } = await db.query(`SELECT story_id::text, known_ids::text[] FROM apns_follows ORDER BY device_id`);
    assert.deepEqual(moved, [{ story_id: older, known_ids: [newer] }, { story_id: older, known_ids: [older, newer].sort() }]);

    // Each device is told the ids it holds, with their modes, so its sync changes nothing.
    let s = await sync(post, onlyNewer, new Set([newer]));
    assert.deepEqual(s.stories, [newer]);
    assert.equal(s.modes[newer], "daily");
    s = await sync(post, both, new Set([older, newer]));
    assert.deepEqual(s.stories.sort(), [older, newer].sort());
    assert.deepEqual((await sync(post, onlyNewer, new Set([newer]))).stories, [newer], "stable across syncs");
    assert.deepEqual((await (await post("/api/push/status", { subscription: web })).json()).stories, [newer]);
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM apns_follows`)).rows[0].n, 2, "no duplicate rows");

    // Changing the mode under the old id reaches the moved row.
    assert.equal((await post("/api/apns/mode", { ...onlyNewer, storyId: newer, mode: "instant" })).status, 204);
    assert.equal((await (await post("/api/apns/status", onlyNewer)).json()).modes[newer], "instant");

    // Unfollowing one held id keeps the other; unfollowing the last removes the row.
    await post("/api/apns/unfollow", { ...both, storyId: newer });
    assert.deepEqual((await (await post("/api/apns/status", both)).json()).stories, [older]);
    await post("/api/apns/unfollow", { ...onlyNewer, storyId: newer });
    assert.deepEqual((await (await post("/api/apns/status", onlyNewer)).json()).stories, []);
    await post("/api/push/unfollow", { subscription: web, storyId: newer });
    assert.deepEqual((await (await post("/api/push/status", { subscription: web })).json()).stories, []);

    // A device that follows the old id after the merge is followed on the older story under that id.
    const late = { token: "cc".repeat(32), sandbox: false };
    assert.equal((await post("/api/apns/follow", { ...late, storyId: newer })).status, 204);
    assert.deepEqual((await (await post("/api/apns/status", late)).json()).stories, [newer]);
    assert.deepEqual((await db.query(`SELECT story_id::text FROM apns_follows f JOIN apns_devices d ON d.id = f.device_id WHERE d.token = $1`, [late.token])).rows, [{ story_id: older }]);
  } finally {
    server.close();
    await db.end();
  }
});
