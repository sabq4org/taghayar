// Conservative, deterministic checks that sit between clustering and delivery.
// They are deliberately explainable: an editor can see why a candidate was held
// and can override it after opening the source.
import { normalize, tokens } from "./text.js";

export const EDITORIAL_STATUSES = Object.freeze(["approved", "held", "rejected"]);
export const EDITORIAL_MATCH_THRESHOLD = 0.3;

const PLACES = Object.freeze({
  grand_mosque: ["المسجد الحرام", "الحرم المكي", "الحرم المكي الشريف", "البيت الحرام", "الكعبة"],
  prophet_mosque: ["المسجد النبوي", "الحرم النبوي", "المدينة المنورة"],
});
const SERMON_WORDS = /خطبه|خطبتي|خطب|جمعه|امام|أئمه|يصلي|صلاه|منبر|موعظه/u;
const JOINT_WORDS = /الحرمين|الحرمان|المسجدين|المسجد الحرام والمسجد النبوي|المسجد النبوي والمسجد الحرام|خطبتي(?:\s+ال)?جمعه/u;
const RECURRING_SINGLE_PLACE = /زلزال|هزه|مباراه|مواجهه|حريق|انفجار|اغتيال|اعصار|فيضانات|مهرجان|انتخابات/u;
const LOCATIONS = ["الرياض", "جده", "مكه", "المدينه", "الدمام", "الطائف", "ابها", "القاهره", "بيروت", "غزه", "لندن", "باريس", "واشنطن", "موسكو", "طوكيو", "كوينزلاند", "بابوا"];

const textOf = (a) => `${a?.title ?? ""} ${a?.summary ?? ""}`.trim();
const normalizedText = (a) => normalize(textOf(a));

function placeHits(article) {
  const text = normalizedText(article);
  return Object.entries(PLACES)
    .filter(([, aliases]) => aliases.some((alias) => text.includes(normalize(alias))))
    .map(([id]) => id);
}

export function placeEvidence(article) {
  const text = normalizedText(article);
  return {
    places: placeHits(article),
    joint: JOINT_WORDS.test(text),
    sermon: SERMON_WORDS.test(text),
  };
}

// A place mismatch is only treated as a conflict for sermon-like material. This
// avoids the unsafe shortcut "different place means different story": one report
// may explicitly cover both holy mosques, and the same incident can have several
// locations.
export function placeConflict(article, previous) {
  const current = placeEvidence(article);
  if (current.joint || current.places.length < 1) return null;
  for (const old of previous) {
    const prior = placeEvidence(old);
    if (prior.joint || prior.places.length < 1) continue;
    const different = current.places.some((p) => !prior.places.includes(p));
    if (!different || !(current.sermon || prior.sermon)) continue;
    return {
      code: "place_conflict",
      current: current.places,
      previous: prior.places,
      detail: "المكان مختلف في مادة تتحدث عن خطبة أو صلاة؛ يلزم تحقق المحرر",
    };
  }
  return null;
}

export function locationConflict(article, previous) {
  const currentText = normalizedText(article);
  if (!RECURRING_SINGLE_PLACE.test(currentText)) return null;
  const current = LOCATIONS.filter((name) => currentText.includes(normalize(name)));
  if (current.length !== 1) return null;
  for (const old of previous) {
    const priorText = normalizedText(old);
    if (!RECURRING_SINGLE_PLACE.test(priorText)) continue;
    const prior = LOCATIONS.filter((name) => priorText.includes(normalize(name)));
    if (prior.length === 1 && prior[0] !== current[0]) {
      return { code: "location_conflict", current: current[0], previous: prior[0], detail: "الموقع مختلف في واقعة متكررة المكان" };
    }
  }
  return null;
}

function setFor(article) {
  return new Set(tokens(textOf(article)));
}

export function overlap(a, b) {
  const left = setFor(a);
  const right = setFor(b);
  if (!left.size || !right.size) return 0;
  let common = 0;
  for (const word of left) if (right.has(word)) common++;
  return common / Math.min(left.size, right.size);
}

export function noveltyEvidence(article, previous) {
  const current = setFor(article);
  const seen = new Set(previous.flatMap((p) => [...setFor(p)]));
  const fresh = [...current].filter((word) => !seen.has(word));
  const numbers = [...current].filter((word) => /^\d/.test(word));
  const priorNumbers = new Set(previous.flatMap((p) => [...setFor(p)].filter((word) => /^\d/.test(word))));
  const newNumbers = numbers.filter((word) => !priorNumbers.has(word));
  const nearestRepeat = previous.reduce((max, p) => Math.max(max, overlap(article, p)), 0);
  return {
    fresh,
    freshCount: fresh.length,
    freshShare: current.size ? fresh.length / current.size : 0,
    newNumbers,
    nearestRepeat,
    nearRepeat: nearestRepeat >= 0.86 && newNumbers.length === 0,
  };
}

export function sameEventEvidence(article, previous, matchScore = null) {
  if (!previous.length) return { value: "yes", score: 1, basis: "first_article" };
  const maxOverlap = previous.reduce((max, p) => Math.max(max, overlap(article, p)), 0);
  const titleOverlap = previous.reduce((max, p) => Math.max(max,
    overlap({ title: article?.title ?? "" }, { title: p?.title ?? "" })), 0);
  const anchor = previous[0];
  const anchorOverlap = overlap({ title: article?.title ?? "" }, { title: anchor?.title ?? "" });
  const score = matchScore != null && Number.isFinite(Number(matchScore)) ? Number(matchScore) : maxOverlap;
  // The cluster score includes summaries and can be inflated by generic words.
  // A modest title anchor is therefore required before a candidate is trusted.
  if (score >= EDITORIAL_MATCH_THRESHOLD && maxOverlap >= 0.2 && titleOverlap >= 0.28
      && (anchorOverlap >= 0.16 || titleOverlap >= 0.5)) {
    return { value: "yes", score, titleOverlap, anchorOverlap, basis: "cluster_title_and_anchor" };
  }
  if (score < EDITORIAL_MATCH_THRESHOLD * 0.75 || maxOverlap < 0.12 || titleOverlap < 0.12
      || (anchorOverlap < 0.08 && titleOverlap < 0.28)) {
    return { value: "no", score, titleOverlap, anchorOverlap, basis: "weak_overlap" };
  }
  return { value: "ambiguous", score, titleOverlap, anchorOverlap, basis: "borderline_overlap" };
}

/**
 * Decide whether a cluster candidate is safe for public "new" and delivery.
 * Held candidates retain only their proposed story ID until a reviewer decides.
 */
export function evaluateEditorialCandidate(article, previous = [], { matchScore = null, requireNovelty = true } = {}) {
  const sameEvent = sameEventEvidence(article, previous, matchScore);
  const novelty = noveltyEvidence(article, previous);
  const conflict = placeConflict(article, previous) ?? locationConflict(article, previous);
  const reasons = [];

  if (!previous.length) {
    return {
      status: "approved", sameEvent, novel: "yes",
      reasons: [], evidence: { novelty, conflict: null },
    };
  }
  if (conflict) reasons.push(conflict.code);
  if (sameEvent.value !== "yes") reasons.push(sameEvent.value === "no" ? "different_event" : "ambiguous_event");
  if (novelty.nearRepeat) reasons.push("near_repeat");
  const novel = novelty.newNumbers.length > 0 || (novelty.freshCount >= 2 && novelty.freshShare >= 0.25);
  if (requireNovelty && !novel) reasons.push("novelty_unverified");

  // Any doubt is held. This is intentionally stricter than the clustering
  // threshold; the editor can approve a false negative, while a false positive
  // is visible to readers and both notification channels.
  const status = sameEvent.value === "yes" && (!requireNovelty || novel) && !conflict && (!requireNovelty || !novelty.nearRepeat) ? "approved" : "held";
  return {
    status, sameEvent, novel: novel ? "yes" : "no",
    reasons: [...new Set(reasons)], evidence: { novelty, conflict },
  };
}

// Optional pilot mode: only developments that already have story context are
// held for a human. Openers and ordinary repeats retain the normal flow.
export function enforceEditorialPolicy(gate, { reviewAll = false, isDevelopment = false, hasPrevious = false } = {}) {
  if (!reviewAll || !isDevelopment || !hasPrevious || gate.status !== "approved") return gate;
  return { ...gate, status: "held", reasons: [...new Set([...(gate.reasons ?? []), "manual_review"])] };
}

function positiveInteger(value, name) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) throw new Error(`${name} must be a positive integer`);
  return n;
}

/** Return the oldest held candidates first, with enough context for a reviewer. */
export async function listPending(db, { limit = 100, offset = 0 } = {}) {
  const pageSize = Math.min(500, Math.max(1, positiveInteger(limit, "limit")));
  const skip = Math.max(0, Number.isSafeInteger(Number(offset)) ? Number(offset) : 0);
  const { rows } = await db.query(
    `SELECT a.id AS "articleId", coalesce(a.editorial_proposed_story_id, a.story_id) AS "storyId",
            a.editorial_proposed_story_id AS "proposedStoryId", a.source_id AS "sourceId",
            src.name AS source, a.title, a.summary, a.url,
            a.published_at AS "publishedAt", a.fetched_at AS "fetchedAt",
            a.editorial_original_fetched_at AS "originalFetchedAt",
            a.is_development AS "isDevelopment", a.match_score AS "matchScore",
            a.editorial_status AS "editorialStatus", a.editorial_reason AS "editorialReason",
            st.title AS "storyTitle"
       FROM articles a
       LEFT JOIN stories st ON st.id = coalesce(a.editorial_proposed_story_id, a.story_id)
       JOIN sources src ON src.id = a.source_id
      WHERE a.editorial_status = 'held'
      ORDER BY a.fetched_at ASC, a.id ASC
      LIMIT $1 OFFSET $2`,
    [pageSize, skip],
  );
  return rows;
}

/**
 * Record an explicit editor decision. Possession of DATABASE_URL is the CLI's
 * authentication boundary; the reviewer name is retained for the audit trail.
 * `correct` requires a target story and links the article atomically.
 */
export async function resolveEditorial(db, articleId, action, { storyId = null, reviewer = "cli", note = null } = {}) {
  const id = positiveInteger(articleId, "articleId");
  if (!["approve", "reject", "correct"].includes(action)) throw new Error("action must be approve, reject, or correct");
  const by = String(reviewer || "").trim();
  if (!by || by.length > 200) throw new Error("reviewer is required and must be at most 200 characters");
  const requestedTarget = action === "correct" ? positiveInteger(storyId, "storyId") : null;
  const remark = note == null ? null : String(note).trim().slice(0, 2000);
  const client = typeof db.connect === "function" ? await db.connect() : db;
  let own = client !== db;
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      `SELECT id, story_id, editorial_proposed_story_id, editorial_status, published_at,
              fetched_at, editorial_original_fetched_at, is_development
         FROM articles WHERE id = $1 FOR UPDATE`, [id],
    );
    if (!rows.length) throw new Error(`article ${id} was not found`);
    const article = rows[0];
    if (article.editorial_status !== "held") {
      throw new Error(`article ${id} is not pending (status: ${article.editorial_status})`);
    }
    const target = requestedTarget ?? (article.editorial_proposed_story_id ?? article.story_id ?? null);
    if (action !== "reject" && target == null) throw new Error(`article ${id} has no proposed story; use correct with a storyId`);
    if (target != null) {
      const found = await client.query(`SELECT id FROM stories WHERE id = $1 FOR UPDATE`, [target]);
      if (!found.rowCount) throw new Error(`story ${target} was not found`);
    }
    // Held rows keep the proposed story outside story_id. Preserve that
    // proposal in the audit trail and when recomputing story timestamps.
    const previousStory = article.story_id ?? article.editorial_proposed_story_id ?? null;
    const nextStatus = action === "reject" ? "rejected" : "approved";
    const nextDevelopment = action !== "reject";
    await client.query(
      `UPDATE articles
          SET story_id = CASE WHEN $4 = 'approved' THEN $2::bigint ELSE NULL END,
              editorial_proposed_story_id = CASE WHEN $4 = 'approved' THEN NULL ELSE $2::bigint END,
              is_development = $3, editorial_status = $4,
              fetched_at = CASE WHEN $4 = 'approved' THEN now() ELSE fetched_at END,
              editorial_original_fetched_at = coalesce(editorial_original_fetched_at, fetched_at),
              editorial_available_at = CASE WHEN $4 = 'approved' THEN now() ELSE NULL END,
              editorial_reviewed_at = now(), editorial_reviewed_by = $5,
              editorial_review_note = $6
        WHERE id = $1`,
      [id, target, nextDevelopment, nextStatus, by, remark],
    );
    if (previousStory != null) {
      await client.query(
        `UPDATE stories SET last_article_at = coalesce((SELECT max(published_at) FROM articles WHERE story_id = $1), created_at),
             last_development_at = coalesce((SELECT max(published_at) FROM articles WHERE story_id = $1 AND is_development AND editorial_status = 'approved'), created_at)
           WHERE id = $1`, [previousStory],
      );
    }
    if (nextStatus === "approved" && target != null && target !== previousStory) {
      await client.query(
        `UPDATE stories SET last_article_at = greatest(last_article_at, $2),
             last_development_at = CASE WHEN $3 THEN greatest(last_development_at, $2) ELSE last_development_at END
           WHERE id = $1`, [target, article.published_at, nextDevelopment],
      );
    }
    await client.query(
      `INSERT INTO editorial_reviews
        (article_id, previous_story_id, action, target_story_id, previous_status, original_fetched_at, reviewer, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, previousStory, action, target, article.editorial_status,
        article.editorial_original_fetched_at ?? article.fetched_at, by, remark],
    );
    await client.query("COMMIT");
    return { articleId: String(id), action, status: nextStatus, storyId: target == null ? null : String(target) };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    if (own) client.release();
  }
}
