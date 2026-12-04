// Compare publications already proposed for the same event. An explicit credit
// can establish ownership. A matching headline alone cannot establish it.
import { normalize, tokens } from "./text.js";

const clean = (text) => normalize(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const sourceId = (a) => a.sourceId ?? a.source_id;
const textWords = (a) => new Set(tokens(`${a.title ?? ""} ${a.summary ?? ""}`));
const spaNames = ["واس", clean("وكالة الأنباء السعودية")];

export function isSpaSource(article) {
  return sourceId(article) === "spa" || spaNames.includes(clean(article.sourceName));
}

function credits(article, names) {
  const byline = clean(article.byline);
  const lead = clean(article.summary);
  return names.some((name) => name && (
    ` ${byline} `.includes(` ${name} `) ||
    ["بحسب", "نقلا عن", "وفقا لما اوردته"].some((prefix) => ` ${lead} `.includes(` ${prefix} ${name} `))
  ));
}

export const hasSpaAttribution = (article) => credits(article, spaNames);

function creditsSource(article, source) {
  return isSpaSource(source) ? hasSpaAttribution(article) : credits(article, [clean(source.sourceName)]);
}

function similarity(left, right) {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared++;
  return shared / (left.size + right.size - shared);
}

// For an assignment missed by headline clustering, require a substantial verbatim lead.
export function syndicationFingerprint(article) {
  const lead = clean(article.summary);
  return lead.length >= 70 && tokens(lead).length >= 10 ? lead : null;
}

const factVerb = /اعلن|اوضح|اضاف|بلغ|ارتفع|انخفض|اسفر|يشمل|يقيس|يبدا|حدد|خصص|اكد|افاد|اغلق|افتتح|رصد/u;
function addedFact(article, oldWords) {
  return [article.title, ...(article.summary ?? "").split(/[.،؛!?؟]/u)].some((clause) => {
    const normalized = clean(clause);
    if (!factVerb.test(normalized)) return false;
    const fresh = tokens(normalized).filter((word) => !oldWords.has(word));
    const measurement = fresh.some((word) => /^\d+$/.test(word) && !/^(?:14|19|20)\d\d$/.test(word));
    return measurement || (fresh.length >= 4 && fresh.some((word) => factVerb.test(word)));
  });
}

export function syndicationEvidence(candidate, peers) {
  const body = clean(candidate.summary);
  const title = clean(candidate.title);
  const words = textWords(candidate);
  let best = null;
  for (const peer of peers) {
    if (sourceId(peer) === sourceId(candidate)) continue;
    const prior = clean(peer.summary);
    const priorWords = textWords(peer);
    const score = similarity(words, priorWords);
    const sameTitle = title.length >= 20 && title === clean(peer.title);
    const sameLead = body.length >= 24 && body === prior;
    const close = sameLead || (sameTitle && (!body || !prior)) ||
      (body && prior && (score >= 0.88 || (sameTitle && (body.startsWith(prior) || prior.startsWith(body)))));
    const newFact = (sameTitle || score >= 0.35) && addedFact(candidate, priorWords);
    const peerAdded = addedFact(peer, words);
    const attributed = creditsSource(candidate, peer) && (sameTitle || score >= 0.55);
    const copy = !newFact && Boolean(close || attributed);
    if (!copy && !newFact) continue;
    // Replace only a published contribution proven to be a copy of this article.
    const canonical = copy && close && !peerAdded && peer.isDevelopment !== false && creditsSource(peer, candidate);
    const rank = canonical ? 3 : copy ? 2 : 1;
    if (!best || rank > best.rank || (rank === best.rank && score > best.score)) {
      best = { rank, score, peerId: peer.id, exactText: Boolean(close), canonical, copy };
    }
  }
  return { copy: best?.copy === true, original: best?.copy === false, evidence: best };
}

export function developmentFromSyndication(candidate, peers, baseDevelopment) {
  const syndication = syndicationEvidence(candidate, peers);
  const canonical = syndication.evidence?.canonical === true;
  return { isDevelopment: canonical || (!syndication.copy && (baseDevelopment || syndication.original)), canonical, syndication };
}
