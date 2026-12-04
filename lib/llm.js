// «الجديد» lines and story sections, written by Claude. Off until ANTHROPIC_API_KEY is set
// and db/schema_llm.sql is applied. The site never waits on the model: a background pass
// fills what is missing, and pages show the stored line when there is one, the headline
// otherwise.
export const MODEL = "claude-opus-5-5";

// The sections a reader can filter by. Keys are stable; labels are what the site shows.
export const SECTIONS = {
  local: "محلي",
  arab: "عربي",
  world: "دولي",
  economy: "اقتصاد",
  sports: "رياضة",
  tech: "تقنية",
  health: "صحة",
  culture: "ثقافة ومنوعات",
};

const SYSTEM = `أنت محرر في موجز «وش تغيّر؟»، وهو موجز إخباري عربي يقرؤه جمهور في السعودية أولًا.
القارئ يتابع القصة ويعود إليها، ويريد أن يعرف ما الذي أضافه كل خبر جديد إلى ما عرفه من قبل.
اكتب بعربية فصيحة بسيطة كما تكتب الصحف السعودية. لا تضف معلومة غير موجودة في النص المعطى، ولا تحكم على الخبر ولا تعلّق عليه.
إذا كان الخبر الجديد لا يضيف شيئًا إلى ما سبق، فقل ذلك بوضوح بدل أن تختلق إضافة.`;

const LINE_SCHEMA = {
  type: "object",
  properties: {
    adds_something: { type: "boolean", description: "هل يضيف الخبر معلومة لم ترد فيما سبق؟" },
    line: { type: "string", description: "جملة واحدة لا تزيد على 20 كلمة تقول ما الجديد، منسوبة إلى ما ورد في الخبر" },
  },
  required: ["adds_something", "line"],
  additionalProperties: false,
};

const SECTION_SCHEMA = {
  type: "object",
  properties: { section: { type: "string", enum: Object.keys(SECTIONS) } },
  required: ["section"],
  additionalProperties: false,
};

// The editorial judgment that decides which stories the main feed shows.
export const JUDGE_SYSTEM = `أنت رئيس تحرير موجز «وش تغيّر؟»، وهو موجز إخباري عربي يقرؤه جمهور في السعودية أولًا، ويضم الأخبار السعودية والعربية والدولية.
الواجهة قصيرة، فلا يظهر فيها إلا ما يستحق أن يتابعه القارئ ويعود إليه. احكم على القصة كلها من مجموع أخبارها، لا من آخر عنوان فقط.

lead: حدث وقع فعلًا وله أثر واضح، ومنه:
- قرار أو نظام أو لائحة صدرت أو عُدّلت أو دخلت حيز التنفيذ.
- عملية عسكرية أو أمنية أو مواجهات أو هجوم، خاصة بأرقام عن الضحايا أو الخسائر.
- ضحايا أو كارثة أو حادث كبير أو تفشٍّ صحي.
- تحول سياسي: تشكيل حكومة أو سقوطها، تنحٍّ، قطع علاقات أو إعادتها، اتفاق أو عقوبات.
- رقم اقتصادي يمس الناس: أسعار، فائدة، وظائف، تضخم، خسائر كبيرة.
- تغيير في خدمة يستخدمها الناس: رحلات، دراسة، طرق، رسوم، مواعيد.
brief: حدث حقيقي أقل أثرًا أو أضيق جمهورًا، يستحق سطرًا لا متابعة.
omit: ما لا يستحق الظهور، ومنه:
- نتائج المباريات ومعاينتها وأخبار اللاعبين والعقود والإصابات والقرعة والعقوبات الرياضية. الاستثناء حدث رياضي استثنائي: تتويج ببطولة كبرى، أو قرار يغيّر المنافسة لجمهور واسع.
- الزيارات والاجتماعات الدورية والمؤتمرات والمراسم والتهاني والتعازي والفعاليات والتكريم.
- التصريحات والتوقعات والآراء والتحليلات التي لا قرار ولا حدث وراءها.
- المنوعات والمشاهير والدراسات والنصائح الصحية والتقارير الخلفية والتاريخ والتراث.
تغطية أكثر من مصدر ترجّح أهمية الحدث لكنها وحدها لا تجعله lead.`;

const VERDICT_SCHEMA = {
  type: "object",
  properties: {
    tier: { type: "string", enum: ["lead", "brief", "omit"] },
    reason: { type: "string", description: "سبب الحكم في عبارة قصيرة لا تزيد على 12 كلمة" },
  },
  required: ["tier", "reason"],
  additionalProperties: false,
};
export const TIERS = VERDICT_SCHEMA.properties.tier.enum;

// One structured request. Returns the parsed object, or null when the model declined
// or the output could not be read; the caller simply tries again on a later pass.
export function claudeCaller(client) {
  return async ({ prompt, schema, system = SYSTEM }) => {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 2000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      system,
      messages: [{ role: "user", content: prompt }],
    });
    if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") return null;
    const text = response.content.find((b) => b.type === "text")?.text;
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };
}

// The caller for this process, or null without a key. The SDK loads only when a key is set.
export async function llmCaller(env = process.env) {
  if (!env.ANTHROPIC_API_KEY) return null;
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  return claudeCaller(new Anthropic({ apiKey: env.ANTHROPIC_API_KEY }));
}

export async function llmTablesReady(pool) {
  const { rows } = await pool.query(
    `SELECT to_regclass('public.article_lines') IS NOT NULL AND to_regclass('public.story_sections') IS NOT NULL AS ok`,
  );
  return rows[0].ok === true;
}

const clip = (s, n) => (String(s || "").length > n ? `${String(s).slice(0, n)}…` : String(s || ""));

export function linePrompt({ storyTitle, earlier, article }) {
  const before = earlier.length
    ? earlier.map((e, i) => `${i + 1}. (${e.source}) ${e.title}`).join("\n")
    : "لا شيء، هذا أول خبر في القصة.";
  return `القصة: ${storyTitle}

ما عرفه القارئ قبل هذا الخبر، من الأقدم إلى الأحدث:
${before}

الخبر الجديد من ${article.source}:
العنوان: ${article.title}
المقتطف: ${clip(article.summary, 600) || "لا يوجد"}

${earlier.length
    ? "اكتب في line جملة واحدة تقول ما الذي أضافه هذا الخبر إلى ما سبق. ابدأ بالمعلومة نفسها، لا بعبارة «أضاف الخبر»."
    : "هذا أول خبر في القصة، فاكتب في line جملة واحدة تلخص ما حدث: من فعل ماذا، ومتى أو كم إن ورد ذلك."}
لا تنقل عنوان الناشر كما هو، فالقارئ يرى هنا موجزك لا العنوان. خذ المعلومة من المقتطف إن وُجد، ولا تضف ما ليس فيه.`;
}

export function sectionPrompt({ title, headlines }) {
  const keys = Object.entries(SECTIONS).map(([k, v]) => `${k}: ${v}`).join("\n");
  return `صنّف هذه القصة في قسم واحد.
local للشأن السعودي الداخلي، وarab لشؤون الدول العربية الأخرى، وworld لما سواها. اختر اقتصاد أو رياضة أو تقنية أو صحة أو ثقافة إذا كان هذا موضوع القصة أينما وقعت.

${keys}

القصة: ${title}
${headlines.map((h) => `- ${h}`).join("\n")}`;
}

export function verdictPrompt({ title, outlets, reports }) {
  const list = reports.map((r, i) => `${i + 1}. (${r.source}) ${r.title}${r.summary ? `\n   ${clip(r.summary, 300)}` : ""}`).join("\n");
  return `احكم على هذه القصة: هل تظهر في واجهة الموجز؟

القصة: ${title}
عدد المصادر التي غطتها: ${outlets}
أخبارها من الأقدم إلى الأحدث:
${list}`;
}

// A verdict for every story with a development in the day that has none yet, or whose
// latest development came after its verdict. Shown or not, the feed never waits on it.
export async function judgeDue(pool, { call, now = new Date(), limit = 20 } = {}) {
  const done = { judged: 0, failed: 0 };
  const { rows: stories } = await pool.query(
    `SELECT st.id, st.title, latest.id AS latest_id, latest.outlets
       FROM stories st
       JOIN LATERAL (
         SELECT (array_agg(a.id ORDER BY a.published_at DESC, a.id DESC))[1] AS id,
                count(DISTINCT a.source_id)::int AS outlets, max(a.published_at) AS at
           FROM articles a WHERE a.story_id = st.id AND a.is_development AND a.published_at <= $1
       ) latest ON latest.at > $1::timestamptz - interval '24 hours'
       LEFT JOIN story_verdicts v ON v.story_id = st.id
      WHERE st.last_development_at > $1::timestamptz - interval '24 hours'
        AND (v.story_id IS NULL OR v.article_id IS DISTINCT FROM latest.id)
      ORDER BY latest.at DESC
      LIMIT $2`,
    [now, limit],
  );
  for (const s of stories) {
    const { rows: reports } = await pool.query(
      `SELECT * FROM (
         SELECT a.title, a.summary, a.published_at, a.id, src.name AS source
           FROM articles a JOIN sources src ON src.id = a.source_id
          WHERE a.story_id = $1 AND a.is_development AND a.published_at <= $2
          ORDER BY a.published_at DESC, a.id DESC LIMIT 6) x
        ORDER BY published_at, id`,
      [s.id, now],
    );
    const out = await safeCall(call, {
      prompt: verdictPrompt({ title: s.title, outlets: s.outlets, reports }),
      schema: VERDICT_SCHEMA,
      system: JUDGE_SYSTEM,
    });
    if (!out || !TIERS.includes(out.tier)) {
      done.failed++;
      continue;
    }
    await pool.query(
      `INSERT INTO story_verdicts (story_id, article_id, tier, reason, model) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (story_id) DO UPDATE SET article_id = EXCLUDED.article_id, tier = EXCLUDED.tier,
         reason = EXCLUDED.reason, model = EXCLUDED.model, created_at = now()`,
      [s.id, s.latest_id, out.tier, String(out.reason || "").slice(0, 200), MODEL],
    );
    done.judged++;
  }
  return done;
}

export async function verdictsReady(pool) {
  const { rows } = await pool.query(`SELECT to_regclass('public.story_verdicts') IS NOT NULL AS ok`);
  return rows[0].ok === true;
}

// Stored verdicts for these stories: Map(storyId -> { tier, reason }).
export async function verdictsFor(db, storyIds) {
  const ids = [...new Set(storyIds.map(String))];
  if (!ids.length) return new Map();
  const { rows } = await db.query(`SELECT story_id, tier, reason FROM story_verdicts WHERE story_id = ANY($1::bigint[])`, [ids]);
  return new Map(rows.map((r) => [String(r.story_id), { tier: r.tier, reason: r.reason }]));
}

// Which stories get a «الجديد» line for each development: a reader may see them, so the
// publisher's headline should not stand in for what changed. That is a story two outlets
// share, one the editorial verdict puts in the feed (lead or brief), or one someone follows,
// since every alert carries the line. Followed stories come first in a pass: their alerts
// wait for the line. Tables that are not migrated yet are left out of the test.
export async function lineScope(db) {
  const { rows } = await db.query(
    `SELECT to_regclass('public.story_verdicts') IS NOT NULL AS verdicts,
            to_regclass('public.push_follows') IS NOT NULL AS push,
            to_regclass('public.apns_follows') IS NOT NULL AS apns`,
  );
  const has = rows[0] ?? {};
  const follows = [
    has.push && ((id) => `EXISTS (SELECT 1 FROM push_follows pf WHERE pf.story_id = ${id})`),
    has.apns && ((id) => `EXISTS (SELECT 1 FROM apns_follows af WHERE af.story_id = ${id})`),
  ].filter(Boolean);
  // An ORDER BY term: followed stories first, or nothing when no follows table exists
  // (a bare constant is not a valid sort key).
  const followedFirst = (id) => (follows.length ? `(${follows.map((f) => f(id)).join(" OR ")}) DESC, ` : "");
  const where = (id) => `(${[
    `(SELECT count(DISTINCT x.source_id) FROM articles x WHERE x.story_id = ${id} AND x.is_development) >= 2`,
    ...(has.verdicts ? [`EXISTS (SELECT 1 FROM story_verdicts sv WHERE sv.story_id = ${id} AND sv.tier <> 'omit')`] : []),
    ...follows.map((f) => f(id)),
  ].join(" OR ")})`;
  return { where, followedFirst };
}

// One background pass: lines for recent developments of the stories in lineScope, then sections.
// `limit` caps the requests per pass, so a backlog drains over several passes; `sections: false`
// writes lines only (the quick pass before alerts).
// A development Claude finds adds nothing to what came before («لا جديد») stops being a
// development: it joins the story as a copy, and the story's last development moves back.
export async function enrichDue(pool, { call, now = new Date(), limit = 20, sections = true } = {}) {
  const done = { lines: 0, sections: 0, failed: 0, demoted: 0 };
  const scope = await lineScope(pool);
  const { rows: devs } = await pool.query(
    `SELECT a.id, a.story_id, a.title, a.summary, a.published_at, src.name AS source, st.title AS story_title
       FROM articles a
       JOIN stories st ON st.id = a.story_id
       JOIN sources src ON src.id = a.source_id
      WHERE a.is_development AND a.published_at > $1::timestamptz - interval '24 hours'
        AND a.published_at <= $1::timestamptz
        AND NOT EXISTS (SELECT 1 FROM article_lines l WHERE l.article_id = a.id)
        AND ${scope.where("a.story_id")}
      ORDER BY ${scope.followedFirst("a.story_id")}a.published_at DESC
      LIMIT $2`,
    [now, limit],
  );
  for (const d of devs) {
    const { rows: earlier } = await pool.query(
      `SELECT a.title, s.name AS source FROM articles a JOIN sources s ON s.id = a.source_id
        WHERE a.story_id = $1 AND a.is_development AND (a.published_at, a.id) < ($2, $3)
        ORDER BY a.published_at DESC, a.id DESC LIMIT 8`,
      [d.story_id, d.published_at, d.id],
    );
    const out = await safeCall(call, {
      prompt: linePrompt({ storyTitle: d.story_title, earlier: earlier.reverse(), article: d }),
      schema: LINE_SCHEMA,
    });
    const line = cleanLine(out);
    if (out === null) {
      done.failed++;
      continue;
    }
    const copy = out.adds_something === false && earlier.length > 0;
    const save = (db) => db.query(
      `INSERT INTO article_lines (article_id, line, adds_something, model) VALUES ($1, $2, $3, $4)
       ON CONFLICT (article_id) DO NOTHING`,
      [d.id, line, Boolean(out.adds_something), MODEL],
    );
    if (copy) {
      // The verdict and the demotion land together: a stored line takes the article out of
      // later passes, so a half-done demotion could never be repaired.
      await inTransaction(pool, async (db) => { await save(db); await demote(db, d); });
      done.demoted++;
    } else {
      await save(pool);
    }
    done.lines++;
  }
  if (!sections) return done;

  const { rows: stories } = await pool.query(
    `SELECT st.id, st.title,
            (SELECT array_agg(t) FROM (SELECT a.title AS t FROM articles a WHERE a.story_id = st.id
                                        ORDER BY a.published_at DESC LIMIT 4) x) AS headlines
       FROM stories st
      WHERE st.last_article_at > $1::timestamptz - interval '24 hours'
        AND NOT EXISTS (SELECT 1 FROM story_sections s WHERE s.story_id = st.id)
        AND (SELECT count(DISTINCT x.source_id) FROM articles x WHERE x.story_id = st.id AND x.is_development) >= 2
      ORDER BY st.last_article_at DESC
      LIMIT $2`,
    [now, limit],
  );
  for (const s of stories) {
    const out = await safeCall(call, { prompt: sectionPrompt({ title: s.title, headlines: s.headlines ?? [] }), schema: SECTION_SCHEMA });
    if (!out || !Object.hasOwn(SECTIONS, out.section)) {
      done.failed++;
      continue;
    }
    await pool.query(
      `INSERT INTO story_sections (story_id, section, model) VALUES ($1, $2, $3) ON CONFLICT (story_id) DO NOTHING`,
      [s.id, out.section, MODEL],
    );
    done.sections++;
  }
  return done;
}

async function inTransaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await fn(client);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// The article becomes a copy under the story, as the collector files repeats.
async function demote(pool, d) {
  await pool.query(`UPDATE articles SET is_development = false WHERE id = $1`, [d.id]);
  await pool.query(
    `UPDATE stories SET last_development_at = coalesce(
       (SELECT max(published_at) FROM articles WHERE story_id = $1 AND is_development), created_at)
      WHERE id = $1`,
    [d.story_id],
  );
}

async function safeCall(call, req) {
  try {
    return await call(req);
  } catch (err) {
    console.error(JSON.stringify({ level: "error", event: "llm", message: err.message }));
    return null;
  }
}

// A usable line: one sentence, no more than about 30 words. Anything else is dropped,
// and the page keeps the headline.
export function cleanLine(out) {
  if (!out || typeof out.line !== "string") return null;
  const line = out.line.replace(/\s+/g, " ").trim();
  if (!line || line.split(" ").length > 30) return null;
  return line;
}

// Stored lines for these articles: Map(articleId -> { line, addsSomething }).
export async function linesFor(db, articleIds) {
  const ids = [...new Set(articleIds.map(String))];
  if (!ids.length) return new Map();
  const { rows } = await db.query(
    `SELECT article_id, line, adds_something FROM article_lines WHERE article_id = ANY($1::bigint[]) AND line IS NOT NULL`,
    [ids],
  );
  return new Map(rows.map((r) => [String(r.article_id), { line: r.line, addsSomething: r.adds_something }]));
}

// Stored sections for these stories: Map(storyId -> key).
export async function sectionsFor(db, storyIds) {
  const ids = [...new Set(storyIds.map(String))];
  if (!ids.length) return new Map();
  const { rows } = await db.query(`SELECT story_id, section FROM story_sections WHERE story_id = ANY($1::bigint[])`, [ids]);
  return new Map(rows.map((r) => [String(r.story_id), r.section]));
}

// Adds latest_line and section to movingNow rows, in place.
export async function enrichMoving(db, stories) {
  const [lines, sections] = await Promise.all([linesFor(db, stories.map((s) => s.latest_id)), sectionsFor(db, stories.map((s) => s.id))]);
  for (const s of stories) {
    s.latest_line = lines.get(String(s.latest_id))?.line ?? null;
    s.section = sections.get(String(s.id)) ?? null;
  }
  return stories;
}

// Adds new_line to a story's articles and section to the story, in place.
export async function enrichStory(db, found) {
  const [lines, sections] = await Promise.all([linesFor(db, found.articles.map((a) => a.id)), sectionsFor(db, [found.story.id])]);
  for (const a of found.articles) a.new_line = lines.get(String(a.id))?.line ?? null;
  found.story.section = sections.get(String(found.story.id)) ?? null;
  return found;
}
