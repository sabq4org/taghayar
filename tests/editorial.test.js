import test from "node:test";
import assert from "node:assert/strict";
import { evaluateEditorialCandidate, enforceEditorialPolicy, placeEvidence, placeConflict, noveltyEvidence } from "../lib/editorial.js";
import { isDevelopment } from "../lib/cluster.js";

const article = (title, summary = "") => ({ title, summary });

test("editorial gate approves a strong same-event update with a new number", () => {
  const previous = [article("دوريات الأمن تضبط مقيمة لممارستها التسول في الرياض")];
  const out = evaluateEditorialCandidate(article("دوريات الأمن تضبط مقيمة وتحيل 3 مخالفين للنيابة في الرياض"), previous, { matchScore: 0.72 });
  assert.equal(out.status, "approved");
  assert.equal(out.sameEvent.value, "yes");
  assert.deepEqual(out.evidence.novelty.newNumbers, ["3"]);
});

test("Grand Mosque and Prophet Mosque sermon reports are held as a conflict", () => {
  const previous = [article("إمام المسجد الحرام يلقي خطبة الجمعة عن التقوى")];
  const current = article("إمام المسجد النبوي يلقي خطبة الجمعة عن بر الوالدين");
  assert.deepEqual(placeEvidence(current).places, ["prophet_mosque"]);
  assert.ok(placeConflict(current, previous));
  const out = evaluateEditorialCandidate(current, previous, { matchScore: 0.76 });
  assert.equal(out.status, "held");
  assert.ok(out.reasons.includes("place_conflict"));
  const repeatGate = evaluateEditorialCandidate(current, previous, { matchScore: 0.76, requireNovelty: false });
  assert.equal(repeatGate.status, "held", "place conflicts are held even when lexical novelty calls it a repeat");
});

test("explicit joint coverage does not trigger a blind place veto", () => {
  const previous = [article("خطبتي الجمعة في المسجد الحرام والمسجد النبوي تتناولان فضل الصدق")];
  const current = article("خطب الجمعة في المسجدين تتناولان فضل الصدق وتحثان على التراحم");
  assert.equal(placeConflict(current, previous), null);
  const out = evaluateEditorialCandidate(current, previous, { matchScore: 0.69 });
  assert.equal(out.status, "approved");
});

test("near repeats and uncertain linkage are held, not delivered as new", () => {
  const previous = [article("موسكو تستدعي سفيري فرنسا وبريطانيا على خلفية محادثة ماكرون")];
  const repeated = evaluateEditorialCandidate(article("موسكو تستدعي سفيري فرنسا وبريطانيا بسبب محادثة ماكرون"), previous, { matchScore: 0.8 });
  assert.equal(repeated.status, "held");
  assert.ok(repeated.reasons.includes("near_repeat") || repeated.reasons.includes("novelty_unverified"));

  const uncertain = evaluateEditorialCandidate(article("خبر مختلف عن واقعة أخرى"), previous, { matchScore: 0.22 });
  assert.equal(uncertain.status, "held");
  assert.ok(uncertain.reasons.includes("different_event") || uncertain.reasons.includes("ambiguous_event"));
});

test("legacy lexical baseline remains available for comparison", () => {
  const prev = ["«الدفاع السعودية»: استشهاد وإصابة ضباط سوريين خلال تدريب بحري مشترك"];
  assert.equal(isDevelopment("استشهاد وإصابة ضباط سوريين خلال تدريب بحري مشترك", prev), false);
  assert.equal(isDevelopment("الدفاع السورية: استشهاد 4 ضباط", prev), true);
  assert.ok(noveltyEvidence(article("الدفاع السورية: استشهاد 4 ضباط"), [article(prev[0])]).newNumbers.includes("4"));
});

test("strict pilot holds only contextual auto-approved developments", () => {
  const gate = evaluateEditorialCandidate(article("الدفاع السورية: استشهاد 4 ضباط"), [article("الدفاع السورية تعلن إصابة ضابط")], { matchScore: 0.75 });
  assert.equal(enforceEditorialPolicy(gate, { reviewAll: true, isDevelopment: true, hasPrevious: true }).status, "held");
  assert.ok(enforceEditorialPolicy(gate, { reviewAll: true, isDevelopment: true, hasPrevious: true }).reasons.includes("manual_review"));
  assert.equal(enforceEditorialPolicy(gate, { reviewAll: true, isDevelopment: true, hasPrevious: false }).status, "approved");
  assert.equal(enforceEditorialPolicy(gate, { reviewAll: true, isDevelopment: false, hasPrevious: true }).status, "approved");
});
