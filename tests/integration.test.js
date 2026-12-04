// Runs only when TEST_DATABASE_URL points to an empty, disposable database.
//   TEST_DATABASE_URL=postgres://user@127.0.0.1:5432/taghayar_test npm test
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createPool, upsertSources } from "../lib/db.js";
import { storeItems, assignStories, collectOnce } from "../lib/collector.js";
import { createApp } from "../server.js";

const url = process.env.TEST_DATABASE_URL;

test("end to end: feeds → stories → pages", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  try {
    await db.query("DROP TABLE IF EXISTS story_reports, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await upsertSources(db, [
      { id: "a", name: "مصدر أ", feed_url: "https://a.example/rss", homepage: "https://a.example" },
      { id: "b", name: "مصدر ب", feed_url: "https://b.example/rss", homepage: "https://b.example" },
    ]);
    const now = new Date("2026-12-03T12:00:00Z");
    const t = (m) => new Date(now.getTime() - m * 60_000);
    await storeItems(db, "a", [
      { guid: "a1", url: "https://a.example/1", title: "دوريات الأمن تضبط مقيمة لممارستها التسول في الرياض", summary: "", publishedAt: t(90) },
      { guid: "a2", url: "https://a.example/2", title: "خبر قديم جدًا", summary: "", publishedAt: t(60 * 72) },
    ], now);
    await storeItems(db, "b", [
      { guid: "b1", url: "https://b.example/1", title: "دوريات الأمن بمنطقة الرياض تضبط مقيمة لممارستها التسول", summary: "", publishedAt: t(80) },
      { guid: "b2", url: "https://b.example/2", title: "دوريات الأمن تضبط مقيمة تمارس التسول في الرياض وتحيل 3 مخالفين للنيابة", summary: "", publishedAt: t(30) },
      { guid: "b3", url: "javascript:alert(1)", title: "<b>عنوان</b>", summary: "", publishedAt: new Date(now.getTime() + 3600e3) },
    ], now);

    const { rows: kept } = await db.query("SELECT guid, published_at FROM articles ORDER BY guid");
    assert.deepEqual(kept.map((r) => r.guid), ["a1", "b1", "b2", "b3"], "items older than 48h are dropped");
    assert.equal(kept[3].published_at.getTime(), now.getTime(), "future dates are clamped");

    const client = await db.connect();
    let summary;
    try {
      summary = await assignStories(client, now);
    } finally {
      client.release();
    }
    assert.equal(summary.assigned, 4);
    const { rows: grouped } = await db.query(
      "SELECT story_id, count(*)::int n, count(*) FILTER (WHERE is_development)::int d FROM articles GROUP BY story_id ORDER BY n DESC",
    );
    assert.equal(grouped[0].n, 3, "the three versions share one story");
    assert.equal(grouped[0].d, 2, "the version with a new number is a development, the plain repeat is not");

    // A single originating report with a concrete consequence can lead the feed.
    await db.query(`INSERT INTO sources (id,name,feed_url,homepage,active)
      VALUES ('spa','واس','https://spa.gov.sa','https://spa.gov.sa',false)`);
    const urgentTitle = "تعليق الدراسة الحضورية في جميع مدارس الرياض بسبب السيول";
    await storeItems(db, "spa", [{ guid: "closure", url: "https://www.spa.gov.sa/test", title: urgentTitle,
      summary: "أعلنت وزارة التعليم تعليق الدراسة الحضورية غدًا في جميع مدارس منطقة الرياض وتحويلها عن بعد بسبب السيول.", publishedAt: t(120) }], now);
    const assignClient = await db.connect();
    try { await assignStories(assignClient, now); } finally { assignClient.release(); }

    const server = http.createServer(createApp({ db, baseUrl: "https://taghayar.com", clock: () => now, editorialKey: "fixture-editor" }));
    await new Promise((r) => server.listen(0, r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const home = await fetch(`${base}/`);
      const homeHtml = await home.text();
      assert.equal(home.status, 200);
      assert.match(home.headers.get("content-security-policy"), /script-src 'self'/);
      assert.ok(homeHtml.includes(urgentTitle));
      assert.ok(!homeHtml.includes("دوريات الأمن"));
      const mainFeed = await (await fetch(base + "/api/app/now")).json();
      assert.equal(mainFeed.selectionVersion, 1);
      assert.equal(mainFeed.stories[0].title, urgentTitle);
      assert.equal(mainFeed.stories[0].developments, 1);
      assert.equal(mainFeed.stories[0].outlets, 1);

      const desk = `${base}/internal/editorial`;
      const auth = { authorization: "Basic " + Buffer.from("editor:fixture-editor").toString("base64") };
      assert.equal((await fetch(desk)).status, 401);
      const reviewPage = await fetch(desk, { headers: auth });
      assert.equal(reviewPage.status, 200);
      assert.match(await reviewPage.text(), /مراجعة التطورات/);
      assert.equal(reviewPage.headers.get("cache-control"), "no-store");
      assert.equal((await fetch(desk, { method: "POST", headers: auth })).status, 403);

      const storyId = grouped[0].story_id;
      const story = await (await fetch(`${base}/story/${storyId}`)).text();
      assert.ok(story.includes("وتحيل 3 مخالفين"));
      assert.ok(!story.includes("نسخة أخرى"));
      assert.match(story, /data-report="\d+" data-article="\d+"/);

      const api = await (await fetch(`${base}/api/stories?ids=${storyId},abc,99999`)).json();
      assert.equal(api.length, 1);
      assert.equal(api[0].developments.length, 2);
      assert.deepEqual(api[0].developments.map(d => d.isOpening), [false, true]);
      assert.ok(api[0].developments.every((d) => !Number.isNaN(Date.parse(d.fetchedAt))));

      const { rows: devRows } = await db.query(
        "SELECT id FROM articles WHERE story_id = $1 AND is_development ORDER BY published_at, id",
        [storyId],
      );
      assert.ok(devRows.length >= 1);
      for (const { id } of devRows) {
        assert.ok(story.includes(`id="dev-${id}"`), "shared link lands on its development");
        assert.ok(story.includes(`href="#dev-${id}" data-share-dev`));
      }
      assert.ok(api[0].developments.every((d) => d.source === "مصدر أ" || d.source === "مصدر ب"));

      // Replay the initial state of the story, before outlet B contributed its own fact.
      const second = devRows[1].id;
      await db.query("UPDATE articles SET is_development = false WHERE id = $1", [second]);
      const json = async (path) => (await fetch(base + path)).json();
      const opening = await json(`/api/app/story/${storyId}`);
      assert.equal(opening.outlets, 1);
      assert.deepEqual(opening.outletMix, [{ name: "مصدر أ", n: 1 }]);
      assert.equal(opening.developments.length, 1);
      assert.deepEqual(opening.developments[0].repeats, []);
      for (const path of ["/api/app/now", "/api/app/archive"]) {
        assert.ok(!(await json(path)).stories.some(s => s.id === String(storyId)));
      }
      const openingPage = await (await fetch(base + "/story/" + storyId)).text();
      assert.match(openingPage, /بداية القصة/);
      assert.ok(!openingPage.includes("مصدر ب"));
      await db.query("UPDATE articles SET is_development = true WHERE id = $1", [second]);
      const updated = await json(`/api/app/story/${storyId}`);
      assert.equal(updated.outlets, 2);
      assert.equal(updated.developments.length, 2);
      assert.ok(!(await json("/api/app/now")).stories.some(s => s.id === String(storyId)), "routine policing remains in the archive");
      assert.ok((await json("/api/app/archive")).stories.some(s => s.id === String(storyId) && s.contributingOutlets === 2));

      const articleId = String(devRows[0].id);
      assert.equal((await fetch(`${base}/api/stories/${storyId}/report`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ articleId }),
      })).status, 204);
      assert.equal((await fetch(`${base}/api/stories/${storyId}/report`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ articleId: "999999" }),
      })).status, 404);
      assert.equal((await fetch(`${base}/api/stories/${storyId}/report`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      })).status, 400);
      const otherStoryArticle = await db.query("SELECT id FROM articles WHERE story_id <> $1 LIMIT 1", [storyId]);
      const repeat = await db.query("SELECT id FROM articles WHERE story_id = $1 AND NOT is_development LIMIT 1", [storyId]);
      for (const { rows } of [otherStoryArticle, repeat]) {
        const rejected = await fetch(`${base}/api/stories/${storyId}/report`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ articleId: rows[0].id }),
        });
        assert.equal(rejected.status, 404);
      }
      // The legacy story-level contract remains valid and stores article_id=NULL.
      assert.equal((await fetch(`${base}/api/stories/${storyId}/report`, { method: "POST" })).status, 204);
      assert.equal((await fetch(`${base}/api/stories/${storyId}/report`, {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "not-json",
      })).status, 400);
      assert.equal((await fetch(`${base}/api/stories/99999/report`, { method: "POST" })).status, 404);
      const reports = await db.query("SELECT article_id FROM story_reports ORDER BY id");
      assert.deepEqual(reports.rows.map((r) => r.article_id), [articleId, null]);
      assert.equal((await fetch(`${base}/story/99999`)).status, 404);
      assert.equal((await fetch(`${base}/story/1abc`)).status, 404);
      assert.equal((await fetch(`${base}/`, { method: "DELETE" })).status, 405);
      assert.equal((await fetch(`${base}/static/../server.js`)).status, 404);
      assert.equal((await fetch(`${base}/static/app.js`)).status, 200);
    } finally {
      server.close();
    }

    // The collector skips a source whose feed fails and keeps the others.
    const fake = async (u) =>
      u.startsWith("https://a.")
        ? new Response("boom", { status: 500 })
        : new Response(`<rss><channel><item><title>خبر جديد تماما عن موضوع آخر</title><link>https://b.example/9</link><pubDate>Thu, 03 Dec 2026 11:30:00 GMT</pubDate></item></channel></rss>`, { status: 200 });
    const run = await collectOnce(db, { now, fetchImpl: fake });
    assert.equal(run.perSource.a, "HTTP 500");
    assert.equal(run.perSource.b, 1);

    // Undated items are skipped on a source's first fetch so they cannot flood the front page.
    await db.query("UPDATE sources SET last_fetched_at = NULL WHERE id = 'b'");
    const undated = async () =>
      new Response(`<rss><channel><item><title>عنوان بلا تاريخ</title><link>https://b.example/10</link></item></channel></rss>`, { status: 200 });
    const first = await collectOnce(db, { now, fetchImpl: undated });
    assert.equal(first.perSource.b, 0);
  } finally {
    await db.end();
  }
});
