import test from "node:test";
import assert from "node:assert/strict";
import { selectFeed } from "../lib/feed-selection.js";

const now = new Date("2026-12-04T10:00:00Z");
function row(id, title, extra = {}) {
  return { id, title, latest_title: title, latest_summary: "", latest_source_id: "spa",
    latest_at: now, outlets: 1, developments: 1, ...extra };
}
const leads = [
  "تعليق الدراسة الحضورية في مدارس الرياض بسبب السيول",
  "البنك المركزي يخفض سعر الفائدة",
  "مجلس الوزراء يقر قانون حماية البيانات",
  "إجلاء السكان بعد ثوران بركان في جزيرة",
  "وزارة الصحة تعلن اعتماد لقاح للملاريا",
].map((title, i) => row(i + 1, title));
const briefs = [
  "فتح باب التسجيل اليوم لمعرض الكتاب في جدة",
  "شهب تعبر سماء مكة مساء اليوم",
].map((title, i) => row(i + 10, title));

test("an impactful single-source lead can beat fresh, widely repeated publicity", () => {
  const noise = row(15, "جهة تحصل على شهادة بيئة عمل متميزة", { outlets: 9, developments: 25 });
  assert.deepEqual(selectFeed([noise, leads[0]], now).map(s => s.id), [1]);
  assert.equal(selectFeed([noise], now).length, 0);
});

test("the main feed spaces useful briefs, caps its size and does not fill a quiet day", () => {
  assert.equal(selectFeed(briefs, now).length, 1);
  assert.deepEqual(selectFeed([leads[0], ...briefs], now).map(s => s.selection.tier), ["lead", "brief"]);
  const all = [...briefs, ...leads];
  const ranked = selectFeed(all, now);
  assert.deepEqual(ranked.map(s => s.selection.tier), ["lead","lead","lead","lead","brief","lead"]);
  assert.deepEqual(ranked.map(s => s.id), selectFeed(all.reverse(), now).map(s => s.id));
  assert.equal(selectFeed(all, now, 4).length, 4);
  assert.equal(selectFeed(all, now, 0).length, 0);
  assert.equal(selectFeed([leads[0], { ...leads[0], id: 22 }], now).length, 1);
});

test("a different event attached to an important opening cannot borrow its weight", () => {
  const mix = row(41, "اعتراض صاروخ في الرياض", { latest_title: "الذهب يتراجع مع ارتفاع سعر الدولار" });
  const quake = row(42, "زلزال بقوة 5.7 يهز تركيا", { latest_title: "زلزال بقوة 5.3 يضرب سواحل كوينزلاند الأسترالية" });
  assert.deepEqual(selectFeed([mix, quake], now), []);
});

test("a story stays in the feed when its latest headline alone would not qualify", () => {
  // The opening qualified; the follow-up is worded as a forecast, which assessed alone is omitted.
  const lead = "تعليق الدراسة الحضورية في مدارس الرياض بسبب السيول";
  const followUp = "الأرصاد تتوقع استمرار الأمطار حتى الأحد";
  const story = row(51, lead, {
    latest_title: followUp,
    recent_developments: [
      { title: followUp, summary: "", source_id: "spa" },
      { title: lead, summary: "", source_id: "spa" },
    ],
  });
  assert.equal(selectFeed([row(52, lead, { latest_title: followUp })], now).length, 0, "the latest headline alone is omitted");
  const picked = selectFeed([story], now);
  assert.deepEqual(picked.map((s) => s.id), [51]);
  assert.equal(picked[0].selection.tier, "lead");
  assert.equal(picked[0].latest_title, followUp, "the card still shows the latest development");
});

test("an article from another event still keeps the story out, whatever came before", () => {
  const mix = row(53, "اعتراض صاروخ في الرياض", {
    latest_title: "الذهب يتراجع مع ارتفاع سعر الدولار",
    recent_developments: [
      { title: "الذهب يتراجع مع ارتفاع سعر الدولار", summary: "", source_id: "spa" },
      { title: "اعتراض صاروخ في الرياض", summary: "", source_id: "spa" },
    ],
  });
  assert.deepEqual(selectFeed([mix], now), []);
});

const url = process.env.TEST_DATABASE_URL;

test("movingNow keeps a story whose opening qualifies after a follow-up that alone would not", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const { readFile } = await import("node:fs/promises");
  const { createPool, movingNow } = await import("../lib/db.js");
  const db = createPool(url);
  try {
    await db.query("DROP TABLE IF EXISTS editorial_reviews, article_lines, story_sections, push_follows, push_subscriptions, apns_follows, apns_devices, pos_revisions, pos_values, pos_reports, story_reports, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await db.query(`INSERT INTO sources (id, name, feed_url, homepage) VALUES ('spa', 'واس', 'https://x/rss', 'https://x'), ('sabq', 'سبق', 'https://y/rss', 'https://y')`);
    const t0 = new Date("2026-12-04T08:00:00Z");
    const at = (min) => new Date(t0.getTime() + min * 60_000);
    const lead = "تعليق الدراسة الحضورية في مدارس الرياض بسبب السيول";
    const followUp = "الأرصاد تتوقع استمرار الأمطار حتى الأحد";
    const { rows: [st] } = await db.query(
      `INSERT INTO stories (title, created_at, last_article_at, last_development_at) VALUES ($1, $2, $3, $3) RETURNING id`,
      [lead, t0, at(30)],
    );
    for (const [guid, source, title, min] of [["a", "spa", lead, 0], ["b", "sabq", followUp, 30]]) {
      await db.query(
        `INSERT INTO articles (source_id, guid, url, title, published_at, fetched_at, story_id, is_development)
         VALUES ($1, $2, 'https://x/a', $3, $4, $4, $5, true)`,
        [source, guid, title, at(min), st.id],
      );
    }
    const feed = await movingNow(db, at(40));
    assert.deepEqual(feed.map((s) => String(s.id)), [String(st.id)]);
    assert.equal(feed[0].latest_title, followUp);
    assert.equal(feed[0].recent_developments.length, 2);
  } finally {
    await db.end();
  }
});
