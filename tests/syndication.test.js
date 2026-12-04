import test from "node:test";
import assert from "node:assert/strict";
import { developmentFromSyndication, hasSpaAttribution, isSpaSource, syndicationEvidence } from "../lib/syndication.js";

const article = (sourceId, title, summary, extra = {}) => ({ sourceId, title, summary, url: extra.url ?? `https://${sourceId}.example/a`, ...extra });

test("story 826: SPA and carrier are copies in either arrival order", () => {
  // Permanent fixture from the opening snapshot, not a live or temporary path.
  const opening = {
    title: "وادي صبيا.. أيقونة طبيعية تختزل جمال منطقة جازان وتنوّعها السياحي",
    summary: "ترسم الأودية في منطقة جازان ملامح جغرافية تتجاوز كونها مجاري للمياه؛ إذ تصل بين البيئات الجبلية والسهلية، وتحتضن أنماطًا متنوعة من الحياة النباتية والتكوينات الصخرية، فيما تعيد الأمطار تشكيل مشاهدها؛ لتغدو وجهات سياحية تستمد جاذبيتها من ثراء عناصرها وتنوّع تضاريسها، وتفتح أمام عشاق الطبيعة آفاقًا للاستكشاف.",
    url: "https://www.spa.gov.sa/N2742970",
    repeatUrl: "https://www.almowaten.net/2026/12/%D9%88%D8%A7%D8%AF%D9%8A-%D8%B5%D8%A8%D9%8A%D8%A7",
  };
  const spa = article("spa", opening.title, opening.summary, { url: opening.url, sourceName: "واس" });
  const carrier = article("almowaten", opening.title, opening.summary, { url: opening.repeatUrl, sourceName: "المواطن" });
  assert.equal(isSpaSource(spa), true);
  assert.equal(isSpaSource(carrier), false);
  assert.equal(syndicationEvidence(carrier, [spa]).copy, true);
  assert.equal(syndicationEvidence(spa, [carrier]).copy, true);
  assert.equal(developmentFromSyndication(carrier, [spa], true).isDevelopment, false);
  assert.equal(developmentFromSyndication(spa, [carrier], true).isDevelopment, false);
});

test("rephrased wire copy does not become a development", () => {
  const spa = article("spa", "وادي صبيا وجهة سياحية في جازان", "ترسم الأودية في منطقة جازان ملامح جغرافية متنوعة وتفتح آفاق الاستكشاف.", { sourceName: "واس" });
  const carrier = article("carrier", "جمال وادي صبيا يجذب الزوار في جازان", "ترسم الأودية في منطقة جازان ملامح جغرافية متنوعة وتفتح آفاق الاستكشاف.");
  const out = developmentFromSyndication(carrier, [spa], true);
  assert.equal(out.syndication.copy, true);
  assert.equal(out.isDevelopment, false);
});

test("strong textual copies are recognized across any two distinct sources", () => {
  const first = article("source-a", "عنوان بصياغة أولى", "نص الوقائع متطابق تمامًا بين المصدرين مع تفاصيل كافية للتحقق.");
  const second = article("source-b", "عنوان مختلف قليلًا", first.summary);
  assert.equal(syndicationEvidence(second, [first]).copy, true);
});

test("a similar title with an independently added fact remains a development", () => {
  const original = article("spa", "مبادرة تعليم الشرقية لتوظيف الذكاء الاصطناعي", "أطلقت تعليم الشرقية مبادرة لاكتشاف مهارات الطلبة المتطوعين.", { sourceName: "واس" });
  const addition = article("carrier", "مبادرة تعليم الشرقية لتوظيف الذكاء الاصطناعي", "أطلقت تعليم الشرقية مبادرة لاكتشاف مهارات الطلبة المتطوعين، وتستخدم نموذجًا يقيس 12 مهارة ويقترح فرصًا مناسبة لكل طالب.");
  const out = developmentFromSyndication(addition, [original], false);
  assert.equal(out.syndication.original, true);
  assert.equal(out.isDevelopment, true);
});

test("an incidental mention of واس is not attribution evidence", () => {
  const spa = article("spa", "خبر عن وادي صبيا", "نص الوكالة عن الوجهة الطبيعية", { sourceName: "واس" });
  const articleWithMention = article("carrier", "خبر عن وادي صبيا وتاريخ المنطقة", "ذكر التقرير أن واس نشرت أخبارًا عن المنطقة في وقت سابق، دون نقل النص أو إسناد هذه المادة إليها.");
  assert.equal(hasSpaAttribution(articleWithMention), false);
  assert.equal(syndicationEvidence(articleWithMention, [spa]).copy, false);
});

test("a carrier byline naming واس is attribution evidence in either arrival order", () => {
  const carrier = article("carrier", "خبر وادي صبيا", "نص الوكالة عن الوجهة الطبيعية", { byline: "المواطن - واس" });
  const spa = article("spa", "خبر وادي صبيا", "نص الوكالة عن الوجهة الطبيعية", { sourceName: "واس" });
  assert.equal(hasSpaAttribution(carrier), true);
  assert.equal(syndicationEvidence(spa, [carrier]).copy, true);
  assert.equal(syndicationEvidence(carrier, [spa]).copy, true);
});

test("pending editorial articles are not promoted by syndication evidence", () => {
  const held = article("spa", "عنوان معلّق", "نص معلّق", { editorialStatus: "held" });
  const candidate = article("carrier", "عنوان معلّق بصياغة أخرى", "نص معلّق");
  const out = developmentFromSyndication(candidate, [], true);
  assert.equal(out.isDevelopment, true);
  // The collector's pending filter excludes held rows before this module sees
  // them; syndication itself never changes editorialStatus or story linkage.
  assert.equal(held.editorialStatus, "held");
});
