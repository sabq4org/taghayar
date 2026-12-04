// Joins stories that word overlap left apart. Clustering (lib/cluster.js) compares
// headlines word by word, so two outlets that describe one continuing event in different
// words («اعتصامات لمؤيدي حزب الله» and «أنصار حزب الله يطلقون ألعابًا نارية») start two
// stories. This pass shows Claude each story that received a new article, with the few
// active stories closest to it in wording, and asks whether it is one of them.
//
// A merge moves the newer story's articles and followers into the older story, which
// keeps its id, title and links. The newer story stays as an empty row, so every link to
// it can redirect (story_links.same_as) and nothing that references it breaks.
import { termCounts, documentFrequencies, vectorize, cosine } from "./cluster.js";
import { knownIdsColumn } from "./follow-ids.js";

export const CANDIDATE_FLOOR = 0.12; // below this, today's hand-checked pairs were all unrelated
export const MAX_CANDIDATES = 5;

export const LINK_SYSTEM = `أنت محرر في موجز «وش تغيّر؟». الموجز يجمع أخبار المصادر المختلفة عن الحدث نفسه في قصة واحدة يتابعها القارئ.
مهمتك أن تقرر هل القصة الجديدة هي القصة نفسها لإحدى القصص المرشحة، أي الحدث نفسه أو امتداده المباشر: تطوراته، ونتائجه، وردود الفعل الرسمية عليه.
اجمعهما إذا كان القارئ الذي يتابع إحداهما يتوقع أن يجد أخبار الأخرى فيها. مثال: مواجهات أنصار حزب الله مع الأمن في بيروت، والاعتصامات في الأيام نفسها ضد الحكومة، قصة واحدة.
لا تجمعهما لمجرد أن البلد أو الشخص أو المجال واحد. مثال: مباراتان في الدوري نفسه قصتان، وتصريحان لرئيس وزراء عن موضوعين مختلفين قصتان، وخبر عن أسعار الغذاء وخبر عن أسعار اللحوم قصتان ما لم يكونا التقرير نفسه.
ولا تجمعهما لأنهما عن الطرفين أنفسهم في حرب أو نزاع واحد: معركتان في جبهتين أو حادثتان في يومين قصتان. مثال: أسر عناصر حوثية في جبهة دحيضة، وخسائر الحوثيين في تعز خلال شهرين، قصتان.
وتقديم مباراة قادمة وحصيلة مواجهات سابقة بين الفريقين ليسا تطورًا لقصة، فلا تجمعهما إلا إذا كانا عن المباراة نفسها بعد انتهائها.
إذا ترددت فلا تجمع.`;

// Active stories whose articles come closest in wording to the target's articles.
// `articles`: [{ storyId, title, summary }] for every active story.
export function candidatesFor(targetId, articles, { floor = CANDIDATE_FLOOR, max = MAX_CANDIDATES } = {}) {
  const counts = articles.map((a) => termCounts(a.title, a.summary));
  const df = documentFrequencies(counts);
  const vectors = counts.map((c) => vectorize(c, df, articles.length));
  const target = vectors.filter((_, i) => String(articles[i].storyId) === String(targetId));
  const best = new Map();
  articles.forEach((a, i) => {
    if (String(a.storyId) === String(targetId)) return;
    let score = 0;
    for (const t of target) score = Math.max(score, cosine(t, vectors[i]));
    if (score > (best.get(String(a.storyId)) ?? 0)) best.set(String(a.storyId), score);
  });
  return [...best].filter(([, s]) => s >= floor).sort((x, y) => y[1] - x[1]).slice(0, max)
    .map(([storyId, score]) => ({ storyId, score: Math.round(score * 100) / 100 }));
}

const clip = (s, n) => (String(s || "").length > n ? `${String(s).slice(0, n)}…` : String(s || ""));
const describe = (headlines) => headlines.map((h) => `- (${h.source}) ${h.title}${h.summary ? `: ${clip(h.summary, 200)}` : ""}`).join("\n");

export function linkPrompt({ target, candidates }) {
  return `القصة الجديدة:
${describe(target.headlines)}

القصص المرشحة:
${candidates.map((c) => `القصة ${c.storyId}:\n${describe(c.headlines)}`).join("\n\n")}

اختر في match رقم القصة المرشحة التي هي القصة نفسها، أو none إن لم تكن أي منها.`;
}

export function linkSchema(candidateIds) {
  return {
    type: "object",
    properties: {
      match: { type: "string", enum: ["none", ...candidateIds.map(String)] },
      reason: { type: "string", description: "السبب في عبارة قصيرة لا تزيد على 15 كلمة" },
    },
    required: ["match", "reason"],
    additionalProperties: false,
  };
}

async function headlinesOf(db, storyId) {
  const { rows } = await db.query(
    `SELECT a.title, a.summary, src.name AS source FROM articles a JOIN sources src ON src.id = a.source_id
      WHERE a.story_id = $1 AND a.is_development ORDER BY a.published_at DESC, a.id DESC LIMIT 4`,
    [storyId],
  );
  return rows.reverse();
}

// One pass. With `merge` false the decisions are only recorded, so they can be checked
// before any story is joined.
export async function linkDue(pool, { call, now = new Date(), limit = 20, merge = false } = {}) {
  const done = { checked: 0, matched: 0, merged: 0, failed: 0 };
  const { rows: articles } = await pool.query(
    `SELECT a.story_id AS "storyId", a.title, a.summary FROM articles a
      WHERE a.story_id IS NOT NULL AND a.is_development
        AND a.story_id IN (SELECT id FROM stories WHERE last_article_at > $1::timestamptz - interval '48 hours')
        AND a.published_at <= $1`,
    [now],
  );
  const { rows: due } = await pool.query(
    `SELECT st.id, st.created_at, latest.id AS latest_id
       FROM stories st
       JOIN LATERAL (SELECT a.id FROM articles a WHERE a.story_id = st.id AND a.is_development AND a.published_at <= $1
                      ORDER BY a.fetched_at DESC, a.id DESC LIMIT 1) latest ON true
       LEFT JOIN story_links l ON l.story_id = st.id
      WHERE st.last_article_at > $1::timestamptz - interval '24 hours'
        AND (l.story_id IS NULL OR (l.merged_at IS NULL AND l.article_id IS DISTINCT FROM latest.id))
      ORDER BY st.last_article_at DESC
      LIMIT $2`,
    [now, limit],
  );
  const gone = new Set();
  for (const s of due) {
    if (gone.has(String(s.id))) continue;
    const candidates = candidatesFor(s.id, articles).filter((c) => !gone.has(c.storyId));
    let match = null, reason = null;
    if (candidates.length) {
      const target = { headlines: await headlinesOf(pool, s.id) };
      const shown = [];
      for (const c of candidates) shown.push({ ...c, headlines: await headlinesOf(pool, c.storyId) });
      const ids = shown.filter((c) => c.headlines.length).map((c) => c.storyId);
      if (ids.length && target.headlines.length) {
        let out = null;
        try {
          out = await call({ prompt: linkPrompt({ target, candidates: shown.filter((c) => c.headlines.length) }), schema: linkSchema(ids), system: LINK_SYSTEM });
        } catch (err) {
          console.error(JSON.stringify({ level: "error", event: "link", message: err.message }));
        }
        if (!out || !(out.match === "none" || ids.includes(out.match))) {
          done.failed++;
          continue;
        }
        if (out.match !== "none") match = out.match;
        reason = String(out.reason || "").slice(0, 200);
      }
    }
    done.checked++;
    if (!match) {
      await record(pool, { storyId: s.id, articleId: s.latest_id, sameAs: null, reason });
      continue;
    }
    done.matched++;
    // The older story keeps its id, so links and followers already pointing at it stay valid.
    const { rows: pair } = await pool.query(`SELECT id, created_at FROM stories WHERE id = ANY($1::bigint[])`, [[s.id, match]]);
    const [older, newer] = pair.sort((x, y) => new Date(x.created_at) - new Date(y.created_at) || Number(x.id) - Number(y.id)).map((r) => String(r.id));
    if (!merge) {
      // Both stories are marked checked up to their latest article, so neither is asked
      // about again until it gets news. The pair is kept on the newer one.
      let articleId = s.latest_id;
      if (newer !== String(s.id)) {
        const { rows: last } = await pool.query(
          `SELECT id FROM articles WHERE story_id = $1 AND is_development ORDER BY fetched_at DESC, id DESC LIMIT 1`,
          [newer],
        );
        articleId = last[0]?.id ?? null;
        await record(pool, { storyId: s.id, articleId: s.latest_id, sameAs: null, reason: `مطابقة للقصة ${newer}: ${reason ?? ""}`.slice(0, 200) });
      }
      await record(pool, { storyId: newer, articleId, sameAs: older, reason });
      continue;
    }
    await mergeStories(pool, { from: newer, into: older, reason });
    gone.add(newer);
    done.merged++;
  }
  return done;
}

async function record(db, { storyId, articleId, sameAs, reason, merged = false }) {
  await db.query(
    `INSERT INTO story_links (story_id, article_id, same_as, reason, merged_at) VALUES ($1, $2, $3, $4, CASE WHEN $5::boolean THEN now() END)
     ON CONFLICT (story_id) DO UPDATE SET article_id = EXCLUDED.article_id, same_as = EXCLUDED.same_as,
       reason = EXCLUDED.reason, merged_at = EXCLUDED.merged_at, checked_at = now()`,
    [storyId, articleId, sameAs, reason, merged],
  );
}

async function columnExists(db, table, column) {
  const { rows } = await db.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2) AS ok`,
    [table, column],
  );
  return rows[0].ok === true;
}

// Everything happens in one transaction, so a failed merge leaves both stories as they were.
export async function mergeStories(pool, { from, into, reason = null }) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    // Each moved article keeps a record of where it came from, so a wrong merge can be undone.
    await db.query(
      `INSERT INTO story_link_moves (article_id, from_story_id, into_story_id)
       SELECT id, $1, $2 FROM articles WHERE story_id = $1 OR editorial_proposed_story_id = $1`,
      [from, into],
    );
    await db.query(`UPDATE articles SET story_id = $2 WHERE story_id = $1`, [from, into]);
    // The «الجديد» lines of moved developments were written without the older story; the
    // next pass writes them again and files a moved report that adds nothing as a copy.
    await db.query(`DELETE FROM article_lines WHERE article_id IN (SELECT article_id FROM story_link_moves WHERE from_story_id = $1)`, [from]);
    await db.query(`UPDATE articles SET editorial_proposed_story_id = $2 WHERE editorial_proposed_story_id = $1`, [from, into]);
    // Followers of the newer story follow the older one from now on. Alerts start from
    // now, so joining an older story does not replay its history to them.
    // Their devices still hold the newer id, so each moved row keeps it (lib/follow-ids.js).
    for (const [table, who] of [["apns_follows", "device_id"], ["push_follows", "subscription_id"]]) {
      const { rows } = await db.query(`SELECT to_regclass('public.${table}') IS NOT NULL AS ok`);
      if (!rows[0].ok) continue;
      const mode = (await columnExists(db, table, "mode")) ? ", mode" : "";
      if (await knownIdsColumn(db, table)) {
        await db.query(
          `INSERT INTO ${table} AS f (${who}, story_id, notified_up_to${mode}, known_ids)
           SELECT ${who}, $2, now()${mode}, coalesce(known_ids, ARRAY[story_id]) FROM ${table} WHERE story_id = $1
           ON CONFLICT (${who}, story_id) DO UPDATE SET known_ids = (
             SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(coalesce(f.known_ids, ARRAY[f.story_id]) || EXCLUDED.known_ids) x)`,
          [from, into],
        );
      } else {
        await db.query(
          `INSERT INTO ${table} (${who}, story_id, notified_up_to${mode})
           SELECT ${who}, $2, now()${mode} FROM ${table} WHERE story_id = $1
           ON CONFLICT DO NOTHING`,
          [from, into],
        );
      }
      await db.query(`DELETE FROM ${table} WHERE story_id = $1`, [from]);
    }
    await db.query(
      `UPDATE stories SET
         last_article_at = (SELECT max(published_at) FROM articles WHERE story_id = $1),
         last_development_at = coalesce((SELECT max(published_at) FROM articles WHERE story_id = $1 AND is_development), created_at)
       WHERE id = $1`,
      [into],
    );
    // Both verdicts and the older section were about half the story; they are made again.
    await db.query(`DELETE FROM story_verdicts WHERE story_id = ANY($1::bigint[])`, [[from, into]]);
    await db.query(`DELETE FROM story_sections WHERE story_id = $1`, [from]);
    await record(db, { storyId: from, articleId: null, sameAs: into, reason, merged: true });
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    db.release();
  }
}

// Where each of these stories lives now: Map(id -> id), following chains of merges.
// Ids that were never merged map to themselves. Clients keep followed ids on the device,
// so every endpoint that takes a story id resolves it first.
export async function resolveStories(db, storyIds) {
  const out = new Map(storyIds.map((id) => [String(id), String(id)]));
  let open = [...new Set(out.values())];
  for (let hop = 0; hop < 5 && open.length; hop++) {
    const { rows } = await db.query(
      `SELECT story_id::text AS id, same_as::text AS into FROM story_links
        WHERE story_id = ANY($1::bigint[]) AND merged_at IS NOT NULL AND same_as IS NOT NULL`,
      [open],
    ).catch(() => ({ rows: [] }));
    if (!rows.length) break;
    const next = new Map(rows.map((r) => [r.id, r.into]));
    for (const [id, at] of out) if (next.has(at)) out.set(id, next.get(at));
    open = [...new Set(rows.map((r) => r.into))];
  }
  return out;
}

// Where a merged story now lives, or null.
export async function mergedInto(db, storyId) {
  const at = (await resolveStories(db, [storyId])).get(String(storyId));
  return at !== String(storyId) ? at : null;
}

export async function linksReady(pool) {
  const { rows } = await pool.query(`SELECT to_regclass('public.story_links') IS NOT NULL AS ok`);
  return rows[0].ok === true;
}
