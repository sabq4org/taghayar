import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createPool } from "../lib/db.js";
import { listPending, resolveEditorial } from "../lib/editorial.js";

const url = process.env.TEST_DATABASE_URL;

test("editorial decisions are atomic, auditable, and single-use", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  try {
    await db.query("DROP TABLE IF EXISTS editorial_reviews, story_reports, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES ('a', 'مصدر', 'https://a.example/rss', 'https://a.example')`);
    const at = new Date("2026-12-04T06:00:00Z");
    const stories = await db.query(
      `INSERT INTO stories (title, created_at, last_article_at, last_development_at)
       VALUES ('القصة المقترحة', $1, $1, $1), ('القصة الصحيحة', $1, $1, $1) RETURNING id`, [at],
    );
    const proposed = stories.rows[0].id;
    const target = stories.rows[1].id;
    const insert = async (guid, story = proposed) => (await db.query(
      `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at,
          story_id, editorial_proposed_story_id, is_development, editorial_status,
          editorial_original_fetched_at)
       VALUES ('a', $1, 'https://a.example/x', $2, $3, $3, NULL, $4, true, 'held', $3)
       RETURNING id`, [guid, guid, at, story])).rows[0].id;
    const corrected = await insert("correct-me");
    const approved = await insert("approve-me");
    const rejected = await insert("reject-me");
    assert.equal((await listPending(db)).length, 3);
    const c = await resolveEditorial(db, corrected, "correct", { storyId: target, reviewer: "tester" });
    assert.equal(c.status, "approved");
    assert.equal(c.storyId, String(target));
    const row = (await db.query("SELECT story_id, editorial_proposed_story_id, editorial_status, fetched_at, editorial_original_fetched_at FROM articles WHERE id = $1", [corrected])).rows[0];
    assert.equal(String(row.story_id), String(target));
    assert.equal(row.editorial_proposed_story_id, null);
    assert.equal(row.editorial_status, "approved");
    assert.ok(row.fetched_at > at);
    assert.equal(row.editorial_original_fetched_at.toISOString(), at.toISOString());
    await resolveEditorial(db, approved, "approve", { reviewer: "tester" });
    await resolveEditorial(db, rejected, "reject", { reviewer: "tester" });
    await assert.rejects(() => resolveEditorial(db, rejected, "approve", { reviewer: "tester" }), /not pending/);
    const audits = await db.query("SELECT action, target_story_id, original_fetched_at FROM editorial_reviews ORDER BY id");
    assert.deepEqual(audits.rows.map((x) => x.action), ["correct", "approve", "reject"]);
    assert.equal(audits.rows[0].original_fetched_at.toISOString(), at.toISOString());
  } finally {
    await db.end();
  }
});
