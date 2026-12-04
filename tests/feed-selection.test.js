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
