// Read-only extraction of a reproducible editorial-review sample.
// Usage: node scripts/editorial-review/extract.mjs [limit]
// The launch configuration supplies DATABASE_URL; it is never printed.
import fs from "node:fs";
import pg from "pg";
import { MATCH_THRESHOLD, novelty } from "../../lib/cluster.js";
import { evaluateEditorialCandidate } from "../../lib/editorial.js";

const limit = Number(process.argv[2] ?? 100);
if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Choose an integer from 1 to 100.");
const cfg = JSON.parse(fs.readFileSync(".claude/launch.json", "utf8"));
const engine = cfg.configurations.find((x) => x.name === "taghayar-engine");
const connectionString = engine?.env?.DATABASE_URL;
if (!connectionString) throw new Error("taghayar-engine DATABASE_URL is missing from .claude/launch.json");

const pool = new pg.Pool({ connectionString, max: 2, connectionTimeoutMillis: 3000 });
const client = await pool.connect();
const query = (sql, params = []) => client.query(sql, params).then((r) => r.rows);

try {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const candidates = await query(
    `SELECT a.id, coalesce(a.editorial_proposed_story_id, a.story_id) AS story_id, a.source_id, src.name AS source_name, a.title, a.summary, a.url,
            a.published_at, a.fetched_at, a.is_development, a.match_score,
            a.editorial_status, a.editorial_reason,
            st.title AS story_title,
            count(DISTINCT all_a.source_id)::int AS outlets,
            count(*) FILTER (WHERE all_a.is_development)::int AS development_count
       FROM articles a
       JOIN stories st ON st.id = coalesce(a.editorial_proposed_story_id, a.story_id)
       JOIN sources src ON src.id = a.source_id
       JOIN articles all_a ON all_a.story_id = coalesce(a.editorial_proposed_story_id, a.story_id)
      WHERE a.is_development AND a.editorial_status IN ('approved', 'held')
      GROUP BY a.id, a.story_id, a.source_id, src.name, a.title, a.summary, a.url,
              a.published_at, a.fetched_at, a.is_development, a.match_score,
              a.editorial_status, a.editorial_reason, st.title
      HAVING count(DISTINCT all_a.source_id) >= 2
         AND count(*) FILTER (WHERE all_a.is_development
                              AND (all_a.published_at, all_a.id) < (a.published_at, a.id)) > 0
      ORDER BY a.fetched_at DESC, a.id DESC
      LIMIT $1`,
    [limit],
  );

  const records = [];
  for (const c of candidates) {
    const prior = await query(
      `SELECT a.id, a.source_id, s.name AS source_name, a.title, a.summary, a.url,
              a.published_at, a.fetched_at, a.is_development, a.match_score
         FROM articles a JOIN sources s ON s.id = a.source_id
        WHERE a.story_id = $1 AND (a.published_at, a.id) < ($2, $3)
        ORDER BY a.published_at DESC, a.id DESC
        LIMIT 8`,
      [c.story_id, c.published_at, c.id],
    );
    const priorTitles = prior.map((p) => p.title);
    const noveltyEvidence = novelty(c.title, priorTitles);
    const gate = evaluateEditorialCandidate(c, prior, { matchScore: c.match_score });
    records.push({
      candidate: {
        articleId: String(c.id), storyId: String(c.story_id), sourceId: c.source_id,
        source: c.source_name, title: c.title, summary: c.summary, url: c.url,
        publishedAt: new Date(c.published_at).toISOString(), fetchedAt: new Date(c.fetched_at).toISOString(),
        matchScore: c.match_score == null ? null : Number(c.match_score),
        editorialStatus: c.editorial_status,
        editorialReason: c.editorial_reason,
      },
      story: { id: String(c.story_id), title: c.story_title, outlets: c.outlets, developmentCount: c.development_count },
      preliminary: {
        // This is evidence for the editor, not an approval. The membership score
        // is the best candidate score, including when the article started a new story.
        membership: c.match_score == null ? "no_score" : c.match_score >= MATCH_THRESHOLD ? "engine_passed_threshold" : "below_threshold",
        noveltyFreshWords: noveltyEvidence.fresh,
        noveltyShare: noveltyEvidence.share,
        gate: { status: gate.status, reasons: gate.reasons, sameEvent: gate.sameEvent, novel: gate.novel },
        note: "Engine evidence only; no semantic judgment is made by this extractor.",
      },
      priorContext: prior.reverse().map((p) => ({
        articleId: String(p.id), sourceId: p.source_id, source: p.source_name, title: p.title,
        summary: p.summary, url: p.url, publishedAt: new Date(p.published_at).toISOString(),
        fetchedAt: new Date(p.fetched_at).toISOString(), isDevelopment: p.is_development,
        matchScore: p.match_score == null ? null : Number(p.match_score),
      })),
      review: {
        questionStoryMembership: "",
        questionWhatWasAdded: "",
        editorDecision: "",
        editorNotes: "",
      },
      alert: { state: "candidate_only", evidence: "Delivery tables are not queried; this sample makes no send claim." },
    });
  }
  const output = {
    generatedAt: new Date().toISOString(),
    source: "local launch configuration / PostgreSQL on localhost:5499",
    readOnly: true,
    sampleSize: records.length,
    criteria: "is_development=true, at least one earlier development in the same story, story covered by at least two distinct sources, newest fetched_at first",
    caveats: [
      "This extraction queries only article/story data and makes no delivery claim.",
      "The two editorial questions and decision fields are intentionally blank for human review.",
    ],
    records,
  };
  process.stdout.write(JSON.stringify(output, null, 2) + "\n");
} finally {
  await client.query("ROLLBACK").catch(() => {});
  client.release();
  await pool.end();
}
