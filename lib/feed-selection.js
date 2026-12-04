// First determine which stories merit a place at all, then compose a short feed.
import { assessStory } from "./newsworthiness.js";
import { normalize } from "./text.js";
import { cosine, termCounts, documentFrequencies, vectorize } from "./cluster.js";

// A stored reader-priority nudges order inside a tier. Missing or invalid values
// leave the deterministic score untouched, so older rows and tests stay stable.
export function editorialAdjustment(priority) {
  const n = Number(priority);
  if (!Number.isInteger(n) || n < 1 || n > 5) return 0;
  return (n - 3) * 3;
}

const rank = { omit: 0, brief: 1, lead: 2 };

// A story keeps the best verdict any of its reports in the window earned. Judging
// only the latest headline made a lead vanish as soon as a vaguer follow-up came in.
// These say the latest report is about something else than the story it joined, so an
// earlier verdict must not carry the story over it.
const MISMATCH = new Set(["تعذر ربط الهزة الأخيرة بموقع القصة", "آخر مادة مالية لا تثبت تطور الحدث الأمني الوارد في عنوان القصة"]);

export function assessCandidate(story, now) {
  let best = assessStory(story, now);
  if (MISMATCH.has(best.reason)) return best;
  for (const report of story.reports || []) {
    const verdict = assessStory({ ...story, latest_title: report.title, latest_summary: report.summary,
      latest_source_id: report.source_id, outlets: Math.max(report.outlets || 1, 1) }, now);
    if (rank[verdict.tier] > rank[best.tier] || (verdict.tier === best.tier && verdict.score > best.score)) best = verdict;
  }
  return best;
}

// Claude's verdict, when there is one, decides the tier; the rules still order stories
// within a tier when they agree, and decide alone while a story awaits its first verdict.
export function judgeCandidate(story, now, verdict) {
  const rules = assessCandidate(story, now);
  if (!verdict || MISMATCH.has(rules.reason)) return rules;
  if (verdict.tier === "omit") return { tier: "omit", score: 0, reason: verdict.reason, by: "claude" };
  if (verdict.tier === rules.tier) return { ...rules, reason: verdict.reason || rules.reason, by: "claude" };
  const age = (new Date(now) - new Date(story.latest_at)) / 3_600_000;
  const freshness = age >= 0 && age < 24 ? 4 * (1 - age / 24) : 0;
  const corroboration = Math.min(3, Math.max(0, (Number(story.outlets) || 1) - 1));
  const base = verdict.tier === "lead" ? 75 : 55;
  return { tier: verdict.tier, score: Math.round((base + corroboration + freshness) * 10) / 10,
    reason: verdict.reason, topic: rules.topic || "general", by: "claude" };
}

export function selectFeed(candidates, now, limit = 12, verdicts = null) {
  if (limit <= 0 || !candidates.length) return [];
  const terms = candidates.map((s) => termCounts(s.latest_title, s.latest_summary));
  const frequencies = documentFrequencies(terms);
  const ranked = [];
  for (const [i, story] of candidates.entries()) {
    const selection = judgeCandidate(story, now, verdicts?.get(String(story.id)));
    if (selection.tier === "omit") continue;
    const title = normalize(story.title).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    ranked.push({ story, selection, title, vector: vectorize(terms[i], frequencies, terms.length) });
  }
  const rankScore = (candidate) => candidate.selection.score + editorialAdjustment(candidate.story.editorial_priority);
  ranked.sort((a, b) => rankScore(b) - rankScore(a)
    || new Date(b.story.latest_at) - new Date(a.story.latest_at)
    || String(a.story.id).localeCompare(String(b.story.id), "en", { numeric: true }));
  const selected = [], topicCounts = new Map();
  function take(tier) {
    let best, bestScore = -Infinity;
    for (const candidate of ranked) {
      if (candidate.selection.tier !== tier) continue;
      if (selected.some((s) => s.title === candidate.title ||
        (s.selection.topic === candidate.selection.topic && cosine(s.vector, candidate.vector) >= 0.42))) continue;
      // Diversify close calls, without forcing a less important topic into the feed.
      const repetitions = topicCounts.get(candidate.selection.topic) || 0;
      const score = rankScore(candidate) - Math.min(10, 3 * repetitions);
      if (score > bestScore) { best = candidate; bestScore = score; }
    }
    if (!best) return false;
    selected.push(best);
    topicCounts.set(best.selection.topic, (topicCounts.get(best.selection.topic) || 0) + 1);
    return true;
  }
  let hasBrief = false;
  if (!take("lead")) take("brief");
  else {
    let leads = 1;
    while (selected.length < limit) {
      if (leads === 4) {
        if (take("brief")) hasBrief = true;
        leads = 0;
      }
      if (selected.length === limit || !take("lead")) break;
      leads++;
    }
    if (!hasBrief && selected.length < limit) take("brief");
  }
  // Importance decides which stories make the feed and which lead; the reader sees them
  // newest development first, so a story that moved minutes ago is never under one that
  // moved hours ago. The sort is stable, so equal times keep the selection order.
  return selected
    .map(({ story: { reports, ...story }, selection }) => ({ ...story, selection }))
    .sort((a, b) => new Date(b.latest_at) - new Date(a.latest_at));
}
