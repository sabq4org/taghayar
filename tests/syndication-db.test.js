import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createPool } from "../lib/db.js";
import { assignStories, storeItems } from "../lib/collector.js";

const url = process.env.TEST_DATABASE_URL;

async function assign(db, now, options = {}) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await assignStories(client, now, options);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

test("explicit carrier attribution transfers the opener without a new fetched cursor", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  try {
    await db.query("DROP TABLE IF EXISTS editorial_reviews, story_reports, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES
      ('almowaten', 'المواطن', 'https://www.almowaten.net/feed/', 'https://www.almowaten.net'),
      ('spa', 'واس', 'https://spa.gov.sa/rss', 'https://spa.gov.sa')`);
    const published = new Date("2026-12-04T10:00:00Z");
    const carrierFetched = new Date("2026-12-04T10:01:00Z");
    const spaFetched = new Date("2026-12-04T10:05:00Z");
    const title = "وادي صبيا.. أيقونة طبيعية تختزل جمال منطقة جازان وتنوّعها السياحي";
    const summary = "ترسم الأودية في منطقة جازان ملامح جغرافية تتجاوز كونها مجاري للمياه؛ إذ تصل بين البيئات الجبلية والسهلية، وتحتضن أنماطًا متنوعة من الحياة النباتية والتكوينات الصخرية، فيما تعيد الأمطار تشكيل مشاهدها لتغدو وجهات سياحية.";

    await storeItems(db, "almowaten", [{ guid: "carrier-first", url: "https://www.almowaten.net/story/", title, summary, publishedAt: published }], carrierFetched);
    await assign(db, carrierFetched);
    const first = (await db.query("SELECT id, story_id, is_development, fetched_at FROM articles WHERE guid = 'carrier-first'")).rows[0];
    assert.equal(first.is_development, true);

    await storeItems(db, "spa", [{ guid: "spa-later", url: "https://spa.gov.sa/N2742970", title, summary, publishedAt: published }], spaFetched);
    await assign(db, spaFetched, {
      reviewAll: true,
      fetchImpl: async (url) => {
        assert.equal(url, "https://www.almowaten.net/story/");
        return new Response('<script type="application/ld+json">{"@type":"NewsArticle","author":{"name":"المواطن - واس"}}</script>');
      },
    });
    const rows = (await db.query("SELECT id, source_id, story_id, is_development, fetched_at, feed_byline, editorial_original_fetched_at FROM articles ORDER BY id")).rows;
    assert.equal(String(rows[0].story_id), String(rows[1].story_id), "same story is retained");
    assert.equal(rows[0].feed_byline, "المواطن - واس");
    assert.equal(rows[1].editorial_original_fetched_at.toISOString(), spaFetched.toISOString());
    assert.equal(rows[0].is_development, false, "carrier copy is demoted");
    assert.equal(rows[1].is_development, true, "credited SPA article becomes opener");
    assert.equal(rows[1].fetched_at.toISOString(), rows[0].fetched_at.toISOString(), "no new notification cursor");
  } finally {
    await db.end();
  }
});

test("SPA first remains the opener when the carrier arrives later", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  try {
    await db.query("DROP TABLE IF EXISTS editorial_reviews, story_reports, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES
      ('wire', 'المواطن', 'https://wire.example/rss', 'https://wire.example'),
      ('spa', 'واس', 'https://spa.gov.sa/rss', 'https://spa.gov.sa')`);
    const published = new Date("2026-12-04T10:00:00Z");
    const spaFetched = new Date("2026-12-04T10:01:00Z");
    const carrierFetched = new Date("2026-12-04T10:05:00Z");
    const title = "مبادرة تعليم الشرقية لتوظيف الذكاء الاصطناعي";
    const summary = "أطلقت تعليم الشرقية مبادرة لاكتشاف مهارات الطلبة المتطوعين وتوجيههم إلى فرص مناسبة.";
    await storeItems(db, "spa", [{ guid: "spa-first", url: "https://spa.gov.sa/a", title, summary, publishedAt: published }], spaFetched);
    await assign(db, spaFetched);
    await storeItems(db, "wire", [{ guid: "carrier-later", url: "https://wire.example/a", title, summary, publishedAt: published }], carrierFetched);
    await assign(db, carrierFetched);
    const rows = (await db.query("SELECT source_id, story_id, is_development FROM articles ORDER BY id")).rows;
    assert.equal(String(rows[0].story_id), String(rows[1].story_id));
    assert.equal(rows[0].is_development, true);
    assert.equal(rows[1].is_development, false);
  } finally {
    await db.end();
  }
});

test("a reviewed carrier opener is not rewritten by automatic attribution", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  try {
    await db.query("DROP TABLE IF EXISTS editorial_reviews, story_reports, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES
      ('wire', 'المواطن', 'https://wire.example/rss', 'https://wire.example'),
      ('spa', 'واس', 'https://spa.gov.sa/rss', 'https://spa.gov.sa')`);
    const published = new Date("2026-12-04T10:00:00Z");
    const firstFetched = new Date("2026-12-04T10:01:00Z");
    const laterFetched = new Date("2026-12-04T10:05:00Z");
    const title = "خبر أصلي يثبت قرارًا ميدانيًا";
    const summary = "أعلنت الجهة قرارًا ميدانيًا واضحًا ونشرت تفاصيله في بيان رسمي.";
    await storeItems(db, "wire", [{ guid: "reviewed-wire", url: "https://wire.example/a", title, summary, byline: "المواطن - واس", publishedAt: published }], firstFetched);
    await assign(db, firstFetched);
    await db.query("UPDATE articles SET editorial_reviewed_at = now() WHERE guid = 'reviewed-wire'");
    await storeItems(db, "spa", [{ guid: "reviewed-spa", url: "https://spa.gov.sa/a", title, summary, publishedAt: published }], laterFetched);
    await assign(db, laterFetched);
    const rows = (await db.query("SELECT guid, is_development, fetched_at FROM articles ORDER BY id")).rows;
    assert.equal(rows[0].is_development, true);
    assert.equal(rows[1].is_development, false);
    assert.equal(rows[1].fetched_at.toISOString(), laterFetched.toISOString());
  } finally {
    await db.end();
  }
});
