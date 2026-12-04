// First determine which stories merit a place at all, then compose a short feed.
import { assessWholeStory } from "./newsworthiness.js";
import { normalize } from "./text.js";
import { cosine, termCounts, documentFrequencies, vectorize } from "./cluster.js";

export function selectFeed(candidates, now, limit = 12) {
  if (limit <= 0 || !candidates.length) return [];
  const terms = candidates.map((s) => termCounts(s.latest_title, s.latest_summary));
  const frequencies = documentFrequencies(terms);
  const ranked = [];
  for (const [i, story] of candidates.entries()) {
    const selection = assessWholeStory(story, now);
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
  return selected.map(({ story, selection }) => ({ ...story, selection }));
}
