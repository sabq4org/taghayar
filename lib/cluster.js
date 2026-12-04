// Groups articles into stories by headline/summary overlap (TF-IDF cosine),
// and decides whether an article adds something new to its story.
//
// Threshold calibrated on a 3 Dec 2026 snapshot of 12 feeds (658 articles):
// hand-labelled cross-outlet pairs scored 35/36 same-story at >= 0.35,
// 11/12 at 0.25–0.35 and 6/12 at 0.18–0.25.
import { tokens } from "./text.js";

export const MATCH_THRESHOLD = 0.3;
// Minimum similarity to the story's opening anchor when matching via a later member.
// Prevents single-linkage drift where a bridging article pulls unrelated topics into a story.
export const ANCHOR_THRESHOLD = 0.12;
export const NOVELTY_THRESHOLD = 0.4;

// Title words count twice; only the first 30 summary words count, so long
// descriptions don't drown the headline.
export function termCounts(title, summary) {
  const tf = new Map();
  for (const w of tokens(title)) tf.set(w, (tf.get(w) || 0) + 2);
  for (const w of tokens(summary).slice(0, 30)) tf.set(w, (tf.get(w) || 0) + 1);
  return tf;
}

export function documentFrequencies(countsList) {
  const df = new Map();
  for (const tf of countsList) for (const w of tf.keys()) df.set(w, (df.get(w) || 0) + 1);
  return df;
}

export function vectorize(tf, df, n) {
  const v = new Map();
  let norm = 0;
  for (const [w, c] of tf) {
    const x = c * Math.log(1 + n / (df.get(w) || 1));
    v.set(w, x);
    norm += x * x;
  }
  norm = Math.sqrt(norm) || 1;
  for (const [w, x] of v) v.set(w, x / norm);
  return v;
}

export function cosine(a, b) {
  const [small, large] = a.size < b.size ? [a, b] : [b, a];
  let sum = 0;
  for (const [w, x] of small) {
    const y = large.get(w);
    if (y) sum += x * y;
  }
  return sum;
}

// Share of the headline's words that no earlier headline in the story used.
// Numbers count as words, so "4 officers" after "officers" is new.
export function novelty(title, previousTitles) {
  const seen = new Set(previousTitles.flatMap((t) => tokens(t)));
  const words = [...new Set(tokens(title))];
  if (!words.length) return { share: 0, fresh: 0 };
  const fresh = words.filter((w) => !seen.has(w)).length;
  return { share: fresh / words.length, fresh };
}

// A headline-only approximation until a language model writes the "what's new" line:
// enough unseen words, or a number nobody in the story reported before.
export function isDevelopment(title, previousTitles) {
  if (!previousTitles.length) return true;
  const seen = new Set(previousTitles.flatMap((t) => tokens(t)));
  if (tokens(title).some((w) => /^\d/.test(w) && !seen.has(w))) return true;
  const { share, fresh } = novelty(title, previousTitles);
  return share >= NOVELTY_THRESHOLD && fresh >= 2;
}

// Assigns new articles, oldest first, to existing stories or new ones.
// `pool` = recent articles already in stories: [{ id, storyId, title, summary }]
// `incoming` = new articles: [{ id, title, summary, publishedAt }]
// Returns [{ id, storyId | null (new story), score }] in processing order.
// Existing assignments never change, so story ids stay stable for followers.
export function assign(pool, incoming, threshold = MATCH_THRESHOLD) {
  const all = [...pool, ...incoming];
  const counts = all.map((a) => termCounts(a.title, a.summary));
  const df = documentFrequencies(counts);
  const vectors = counts.map((tf) => vectorize(tf, df, all.length));

  const members = [];
  const anchors = new Map();
  for (let i = 0; i < pool.length; i++) {
    const a = pool[i];
    const clusterKey = `story:${a.storyId}`;
    const isAnchor = !anchors.has(clusterKey);
    if (isAnchor) anchors.set(clusterKey, vectors[i]);
    members.push({ storyId: a.storyId, key: null, clusterKey, vec: vectors[i], isAnchor });
  }
  const order = incoming
    .map((a, i) => ({ a, vec: vectors[pool.length + i] }))
    .sort((x, y) => (x.a.publishedAt ?? 0) - (y.a.publishedAt ?? 0));

  const results = [];
  let nextKey = 0;
  for (const { a, vec } of order) {
    let best = null;
    let bestScore = 0;
    for (const m of members) {
      const s = cosine(vec, m.vec);
      if (s <= bestScore) continue;
      if (s >= threshold && !m.isAnchor) {
        const anchorVec = anchors.get(m.clusterKey);
        if (anchorVec && cosine(vec, anchorVec) < ANCHOR_THRESHOLD) continue;
      }
      bestScore = s;
      best = m;
    }
    if (best && bestScore >= threshold) {
      results.push({ id: a.id, storyId: best.storyId, newKey: best.key, score: bestScore });
      members.push({ storyId: best.storyId, key: best.key, clusterKey: best.clusterKey, vec, isAnchor: false });
    } else {
      const key = `new-${nextKey++}`;
      const clusterKey = `new:${key}`;
      anchors.set(clusterKey, vec);
      results.push({ id: a.id, storyId: null, newKey: key, score: bestScore });
      members.push({ storyId: null, key, clusterKey, vec, isAnchor: true });
    }
  }
  return results;
}
