import test from "node:test";
import assert from "node:assert/strict";
import { editorialAdjustment, selectFeed } from "../lib/feed-selection.js";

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

test("a stored reader priority reorders leads and cannot admit an omitted story", () => {
  assert.equal(editorialAdjustment(5), 6);
  assert.equal(editorialAdjustment(1), -6);
  assert.equal(editorialAdjustment(3), 0);
  assert.equal(editorialAdjustment(null), 0);
  const schools = "تعليق الدراسة الحضورية في مدارس الرياض بسبب السيول";
  const volcano = "إجلاء السكان بعد ثوران بركان في جزيرة";
  assert.equal(selectFeed([row(1, schools), row(2, volcano)], now)[0].id, 1);
  const ranked = selectFeed([
    row(1, schools, { editorial_priority: 1 }),
    row(2, volcano, { editorial_priority: 5 }),
    row(3, "جهة تحصل على شهادة بيئة عمل متميزة", { editorial_priority: 5, outlets: 4 }),
  ], now);
  assert.deepEqual(ranked.map((s) => s.id), [2, 1]);
  assert.deepEqual(ranked.map((s) => s.selection.tier), ["lead", "lead"]);
});

test("a different event attached to an important opening cannot borrow its weight", () => {
  const mix = row(41, "اعتراض صاروخ في الرياض", { latest_title: "الذهب يتراجع مع ارتفاع سعر الدولار" });
  const quake = row(42, "زلزال بقوة 5.7 يهز تركيا", { latest_title: "زلزال بقوة 5.3 يضرب سواحل كوينزلاند الأسترالية" });
  assert.deepEqual(selectFeed([mix, quake], now), []);
});

test("a lead keeps its place when a vaguer follow-up becomes the latest report", () => {
  const story = row(30, "مجلس الوزراء يقر قانون حماية البيانات", {
    latest_title: "وزير يتحدث عن القانون", outlets: 2,
    reports: [
      { title: "مجلس الوزراء يقر قانون حماية البيانات", summary: "", source_id: "spa", outlets: 1 },
      { title: "وزير يتحدث عن القانون", summary: "", source_id: "sabq", outlets: 2 },
    ],
  });
  const [kept] = selectFeed([story], now);
  assert.equal(kept?.id, 30);
  assert.equal(kept.selection.tier, "lead");
  assert.equal(kept.latest_title, "وزير يتحدث عن القانون");
  assert.equal("reports" in kept, false);
  assert.equal(selectFeed([{ ...story, reports: [story.reports[1]] }], now).length, 0);
});

test("Claude's verdict decides the tier; the rules decide while a story awaits one", async () => {
  const yemen = row(40, "القوات اليمنية تنفذ 792 عملية ضد الحوثيين وتحيّد 81 قيادياً", { outlets: 2 });
  const match = row(41, "مجلس الوزراء يقر قانون حماية البيانات");
  assert.equal(selectFeed([yemen], now).length, 0);
  const verdicts = new Map([["40", { tier: "lead", reason: "عملية عسكرية بأرقام" }], ["41", { tier: "omit", reason: "x" }]]);
  const picked = selectFeed([yemen, match], now, 12, verdicts);
  assert.deepEqual(picked.map((s) => s.id), [40]);
  assert.equal(picked[0].selection.reason, "عملية عسكرية بأرقام");
  assert.deepEqual(selectFeed([match], now, 12, new Map()).map((s) => s.id), [41]);
});

test("an earlier lead does not carry a story over a latest report about another event", () => {
  const mix = row(42, "اعتراض صاروخ في الرياض", { latest_title: "الذهب يتراجع مع ارتفاع سعر الدولار", reports: [
    { title: "اعتراض صاروخ في الرياض", summary: "", source_id: "spa", outlets: 1 },
    { title: "الذهب يتراجع مع ارتفاع سعر الدولار", summary: "", source_id: "spa", outlets: 1 },
  ] });
  assert.equal(selectFeed([mix], now).length, 0);
});

test("the selected stories are shown newest development first, whatever their importance", () => {
  const older = new Date(now.getTime() - 3 * 3600e3);
  const fresh = new Date(now.getTime() - 30 * 60e3);
  // The Saudi rule scores higher (local) but moved three hours ago; the other moved 30 minutes ago.
  const rule = row(61, "مجلس الوزراء يقر قانون حماية البيانات في المملكة", { latest_at: older });
  const quake = row(62, "إجلاء السكان بعد ثوران بركان في جزيرة", { latest_at: fresh });
  const feed = selectFeed([rule, quake], now);
  assert.deepEqual(feed.map((s) => s.id), [62, 61]);
  assert.ok(feed[1].selection.score > feed[0].selection.score, "importance still scored the rule higher");
});
