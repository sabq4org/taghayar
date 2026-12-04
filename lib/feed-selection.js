// First determine which stories merit a place at all, then compose a short feed.
import { assessStory } from "./newsworthiness.js";
import { normalize } from "./text.js";
import { cosine, termCounts, documentFrequencies, vectorize } from "./cluster.js";

const rank = { omit: 0, brief: 1, lead: 2 };

// A story keeps the best verdict any of its reports in the window earned. Judging
// only the latest headline made a lead vanish as soon as a vaguer follow-up came in.
export function assessCandidate(story, now) {
  let best = assessStory(story, now);
  for (const report of story.reports || []) {
    const verdict = assessStory({ ...story, latest_title: report.title, latest_summary: report.summary,
      latest_source_id: report.source_id, outlets: Math.max(report.outlets || 1, 1) }, now);
    if (rank[verdict.tier] > rank[best.tier] || (verdict.tier === best.tier && verdict.score > best.score)) best = verdict;
  }
  return best;
}

export function selectFeed(candidates, now, limit = 12) {
  if (limit <= 0 || !candidates.length) return [];
  const terms = candidates.map((s) => termCounts(s.latest_title, s.latest_summary));
  const frequencies = documentFrequencies(terms);
  const ranked = [];
  for (const [i, story] of candidates.entries()) {
    const selection = assessCandidate(story, now);
    if (selection.tier === "omit") continue;
    const title = normalize(story.title).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    ranked.push({ story, selection, title, vector: vectorize(terms[i], frequencies, terms.length) });
  }
  ranked.sort((a, b) => b.selection.score - a.selection.score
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
      const score = candidate.selection.score - Math.min(10, 3 * repetitions);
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
  return selected.map(({ story: { reports, ...story }, selection }) => ({ ...story, selection }));
}
