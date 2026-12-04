import { assessStory } from "./newsworthiness.js";

// «الجديد» lines, story sections and living editorial briefs, written by Claude.
// Off until ANTHROPIC_API_KEY is set and db/schema_llm.sql is applied. The site
// never waits on the model: a background pass fills what is missing, and pages
// show the stored editorial output when available, falling back cleanly otherwise.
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

// Structured classification of what kind of real change a development introduced.
export const CHANGE_KINDS = {
  decision: "قرار",
  official: "تأكيد رسمي",
  figure: "أرقام جديدة",
  timing: "موعد",
  impact: "تأثير ميداني",
  correction: "تصحيح أو نفي",
  detail: "تفاصيل إضافية",
};

const SYSTEM = `أنت محرر أخبار أول في موجز «وش تغيّر؟»، وهو موجز إخباري عربي يقرؤه جمهور في السعودية أولًا.
القارئ يتابع القصة ويعود إليها، ويريد أن يعرف بدقة ما الذي تغيّر فعليًا دون تكرار أو حشو.
اكتب بعربية فصيحة رشيقة ومباشرة كما تكتب الصحافة التحريرية الجادة.
قواعد صارمة:
- لا تضف أي معلومة أو رقم أو استنتاج غير موجود حرفيًا في النص المعطى.
- لا تعلّق على الخبر ولا تستخدم لغة دعائية أو مثيرة.
- إعادة صياغة البيان نفسه، أو تكرار أرقام وحقائق سبق ذكرها في مقتطف خبر سابق، أو إضافة خلفية تعريفية عامة لا تغيّر واقع القصة = لا يضيف شيئًا (adds_something: false).
- اكتب جملًا مكتملة المعنى لا تنتهي أبدًا بنقاط حذف (...).`;

const LINE_SCHEMA = {
  type: "object",
  properties: {
    adds_something: { type: "boolean", description: "هل يضيف الخبر معلومة فعلية جديدة لم ترد في عناوين أو مقتطفات الأخبار السابقة؟" },
    change_kind: {
      type: "string",
      enum: [...Object.keys(CHANGE_KINDS), "none"],
      description: "نوع الإضافة الجديدة، أو none إذا كان الخبر لا يضيف شيئًا",
    },
    line: { type: "string", description: "جملة واحدة مكتملة لا تزيد على 22 كلمة تقول ما الجديد مباشرةً بلا عبارة «أضاف الخبر»، أو نص فارغ إذا لم يضف شيئًا" },
  },
  required: ["adds_something", "change_kind", "line"],
  additionalProperties: false,
};

const SECTION_SCHEMA = {
  type: "object",
  properties: { section: { type: "string", enum: Object.keys(SECTIONS) } },
  required: ["section"],
  additionalProperties: false,
};

const PRIORITY_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string" },
          priority: { type: "integer", minimum: 1, maximum: 5 },
          why: { type: "string" },
        },
        required: ["id", "priority", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
};

const BRIEF_SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string", description: "عنوان تحريري نظيف وواضح للقصة لا يتجاوز 15 كلمة، بلا نقاط متتابعة (..) أو تنصيص زائد" },
    status_now: { type: "string", description: "جملة أو جملتان مكتملتان (حتى 38 كلمة) تلخّصان أين وصلت القصة الآن وما الأثر العملي أو النتيجة، بلا قطع ولا اختلاق" },
    key_fact: { type: "string", description: "قيمة أو موعد أو رقم محوري قصير جدًا (حتى 6 كلمات مثل «النفاذ: يناير 2027» أو «حتى 30 يونيو 2031»)، أو نص فارغ إن لم يوجد" },
  },
  required: ["headline", "status_now", "key_fact"],
  additionalProperties: false,
};

const CHANGE_KIND_COL = new WeakMap();
const BRIEFS_TABLE = new WeakMap();
const PRIORITIES_TABLE = new WeakMap();

async function hasChangeKindColumn(db) {
  if (CHANGE_KIND_COL.has(db)) return CHANGE_KIND_COL.get(db);
  const { rows } = await db.query(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'article_lines' AND column_name = 'change_kind'
     ) AS ok`,
  );
  const ok = rows[0]?.ok === true;
  CHANGE_KIND_COL.set(db, ok);
  return ok;
}

async function hasBriefsTable(db) {
  if (BRIEFS_TABLE.has(db)) return BRIEFS_TABLE.get(db);
  const { rows } = await db.query(`SELECT to_regclass('public.story_briefs') IS NOT NULL AS ok`);
  const ok = rows[0]?.ok === true;
  BRIEFS_TABLE.set(db, ok);
  return ok;
}

async function hasPrioritiesTable(db) {
  if (PRIORITIES_TABLE.has(db)) return PRIORITIES_TABLE.get(db);
  const { rows } = await db.query(`SELECT to_regclass('public.story_priorities') IS NOT NULL AS ok`);
  const ok = rows[0]?.ok === true;
  PRIORITIES_TABLE.set(db, ok);
  return ok;
}

// One structured request. Returns the parsed object, or null when the model declined
// or the output could not be read; the caller simply tries again on a later pass.
export function claudeCaller(client) {
  return async ({ prompt, schema }) => {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 2000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema", schema } },
      system: SYSTEM,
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
    ? earlier
        .map((e, i) => {
          const detail = e.line || (e.summary && e.summary !== e.title ? clip(e.summary, 280) : "");
          return `${i + 1}. (${e.source}) ${e.title}${detail ? `\n   المعروف منه: ${detail}` : ""}`;
        })
        .join("\n")
    : "لا شيء، هذا أول خبر في القصة.";
  const kinds = Object.entries(CHANGE_KINDS).map(([k, v]) => `${k}: ${v}`).join("، ");
  return `القصة: ${storyTitle}

ما عرفه القارئ بالفعل قبل هذا الخبر (من الأقدم إلى الأحدث):
${before}

الخبر الجديد من ${article.source}:
العنوان: ${article.title}
المقتطف: ${clip(article.summary, 600) || "لا يوجد"}

افحص ما ورد أعلاه بدقة:
1. إذا كان الخبر الجديد يعيد صياغة البيان أو الواقعة نفسها أو يكرر أرقامًا وتفاصيل وردت بالفعل في «المعروف منه» سابقًا، فاجعل adds_something = false وchange_kind = "none" وline = "".
2. إذا أضاف معلومة فعلية جديدة لم ترد من قبل، فاكتبها في line بجملة واحدة مباشرة تبدأ بالمعلومة نفسها (لا تبدأ بـ «أضاف الخبر» أو «ذكر المصدر»)، وحدد change_kind من: (${kinds}).`;
}

export function sectionPrompt({ title, headlines }) {
  const keys = Object.entries(SECTIONS).map(([k, v]) => `${k}: ${v}`).join("\n");
  return `صنّف هذه القصة في قسم واحد.
local للشأن السعودي الداخلي، وarab لشؤون الدول العربية الأخرى، وworld لما سواها. اختر اقتصاد أو رياضة أو تقنية أو صحة أو ثقافة إذا كان هذا موضوع القصة أينما وقعت.

${keys}

القصة: ${title}
${headlines.map((h) => `- ${h}`).join("\n")}`;
}

export function briefPrompt({ storyTitle, developments }) {
  const items = developments
    .map((d, i) => {
      const body = d.line || (d.summary && d.summary !== d.title ? clip(d.summary, 360) : "");
      return `${i + 1}. (${d.source}) ${d.title}${body ? `\n   النص: ${body}` : ""}`;
    })
    .join("\n");
  return `القصة الأصلية: ${storyTitle}

المواد المعتمدة في القصة من الأقدم إلى الأحدث:
${items}

اكتب مخرجًا تحريريًا موجزًا ودقيقًا يعتمد فقط على ما ورد أعلاه:
- headline: عنوان تحريري واضح ومباشر للقصة (حتى 15 كلمة) بلا نقاط متتابعة (..) ولا علامات تنصيص زائدة، يعكس جوهر القصة الحالي.
- status_now: جملة أو جملتان مكتملتان (حتى 38 كلمة) تلخّصان الوضع الحالي للقصة بوضوح دون تكرار العنوان حرفيًا ودون نقاط حذف.
- key_fact: إذا كانت هناك قيمة محورية واحدة واضحة (مثل موعد نفاذ، مدة عقد، نسبة، عدد، أو قرار فاصل) اكتبها في 2–6 كلمات (مثل «النفاذ: يناير 2027» أو «التراجع للشهر الثاني»)، وإلا فاتركها فارغة "".`;
}

// One background pass: lines for recent developments of shared stories, then sections and living briefs.
// `limit` caps the requests per pass, so a backlog drains over several passes; `sections: false`
// writes lines only (the quick pass before alerts).
// `storyIds` lets the caller prioritize stories currently selected for the main feed (including
// strong single-source leads) so they receive sections and clean editorial briefs too.
// A development Claude finds adds nothing to what came before («لا جديد») stops being a
// development: it joins the story as a copy, and the story's last development moves back.
export async function enrichDue(
  pool,
  { call, now = new Date(), limit = 20, sections = true, briefs = sections, storyIds = [] } = {},
) {
  const done = { lines: 0, sections: 0, briefs: 0, failed: 0, demoted: 0 };
  const featured = [...new Set(storyIds.map(String).filter((id) => /^\d{1,15}$/.test(id)))];
  const withChangeKind = await hasChangeKindColumn(pool);
  const { rows: devs } = await pool.query(
    `SELECT a.id, a.story_id, a.title, a.summary, a.published_at, a.fetched_at, src.name AS source, st.title AS story_title
       FROM articles a
       JOIN stories st ON st.id = a.story_id
       JOIN sources src ON src.id = a.source_id
      WHERE a.is_development AND a.published_at > $1::timestamptz - interval '24 hours'
        AND a.published_at <= $1::timestamptz
        AND NOT EXISTS (SELECT 1 FROM article_lines l WHERE l.article_id = a.id)
        AND (
          (SELECT count(DISTINCT x.source_id) FROM articles x WHERE x.story_id = a.story_id AND x.is_development) >= 2
          OR (a.story_id = ANY($3::bigint[]) AND (SELECT count(*) FROM articles x WHERE x.story_id = a.story_id AND x.is_development) >= 2)
        )
      ORDER BY a.fetched_at DESC, a.published_at DESC
      LIMIT $2`,
    [now, limit, featured],
  );
  for (const d of devs) {
    // Compare against articles already received before this one (matching the opening rule
    // in views.js and Models.swift), and pass their summaries/lines so Claude sees every fact
    // already disclosed to the reader.
    const { rows: earlier } = await pool.query(
      `SELECT a.title, a.summary, l.line, s.name AS source
         FROM articles a
         JOIN sources s ON s.id = a.source_id
         LEFT JOIN article_lines l ON l.article_id = a.id
        WHERE a.story_id = $1 AND a.is_development
          AND (a.fetched_at, a.published_at, a.id) < ($2, $3, $4)
        ORDER BY a.fetched_at DESC, a.published_at DESC, a.id DESC LIMIT 8`,
      [d.story_id, d.fetched_at ?? d.published_at, d.published_at, d.id],
    );
    const out = await safeCall(call, {
      prompt: linePrompt({ storyTitle: d.story_title, earlier: earlier.reverse(), article: d }),
      schema: LINE_SCHEMA,
    });
    if (out === null) {
      done.failed++;
      continue;
    }
    const line = cleanLine(out);
    const changeKind = out.adds_something ? cleanChangeKind(out.change_kind) : null;
    const copy = out.adds_something === false && earlier.length > 0;
    const save = (db) =>
      withChangeKind
        ? db.query(
            `INSERT INTO article_lines (article_id, line, adds_something, change_kind, model) VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (article_id) DO NOTHING`,
            [d.id, line, Boolean(out.adds_something), changeKind, MODEL],
          )
        : db.query(
            `INSERT INTO article_lines (article_id, line, adds_something, model) VALUES ($1, $2, $3, $4)
             ON CONFLICT (article_id) DO NOTHING`,
            [d.id, line, Boolean(out.adds_something), MODEL],
          );
    if (copy) {
      // The verdict and the demotion land together: a stored line takes the article out of
      // later passes, so a half-done demotion could never be repaired.
      await inTransaction(pool, async (db) => {
        await save(db);
        await demote(db, d);
      });
      done.demoted++;
    } else {
      await save(pool);
    }
    done.lines++;
  }
  if (!sections && !briefs) return done;

  if (sections) {
    const { rows: stories } = await pool.query(
      `SELECT st.id, st.title,
              (SELECT array_agg(t) FROM (SELECT a.title AS t FROM articles a WHERE a.story_id = st.id AND a.is_development
                                          ORDER BY a.published_at DESC LIMIT 4) x) AS headlines
         FROM stories st
        WHERE st.last_article_at > $1::timestamptz - interval '24 hours'
          AND NOT EXISTS (SELECT 1 FROM story_sections s WHERE s.story_id = st.id)
          AND (
            st.id = ANY($3::bigint[])
            OR (SELECT count(DISTINCT x.source_id) FROM articles x WHERE x.story_id = st.id AND x.is_development) >= 2
          )
        ORDER BY (st.id = ANY($3::bigint[])) DESC, st.last_article_at DESC
        LIMIT $2`,
      [now, limit, featured],
    );
    for (const s of stories) {
      const out = await safeCall(call, {
        prompt: sectionPrompt({ title: s.title, headlines: s.headlines ?? [] }),
        schema: SECTION_SCHEMA,
      });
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
  }

  if (briefs && (await hasBriefsTable(pool))) {
    const briefLimit = Math.min(limit, 12);
    const { rows: candidates } = await pool.query(
      `SELECT st.id, st.title, latest.latest_dev_id
         FROM stories st
         JOIN LATERAL (
           SELECT (array_agg(a.id ORDER BY a.fetched_at DESC, a.published_at DESC, a.id DESC))[1] AS latest_dev_id,
                  count(DISTINCT a.source_id)::int AS outlets
             FROM articles a
            WHERE a.story_id = st.id AND a.is_development AND a.published_at <= $1::timestamptz
         ) latest ON latest.latest_dev_id IS NOT NULL
         LEFT JOIN story_briefs b ON b.story_id = st.id
        WHERE st.last_development_at > $1::timestamptz - interval '24 hours'
          AND (st.id = ANY($3::bigint[]) OR latest.outlets >= 2)
          AND (b.story_id IS NULL OR b.based_on_dev_id <> latest.latest_dev_id)
        ORDER BY (st.id = ANY($3::bigint[])) DESC, st.last_development_at DESC
        LIMIT $2`,
      [now, briefLimit, featured],
    );
    for (const st of candidates) {
      const { rows: storyDevs } = await pool.query(
        `SELECT a.id, a.title, a.summary, l.line, s.name AS source
           FROM articles a
           JOIN sources s ON s.id = a.source_id
           LEFT JOIN article_lines l ON l.article_id = a.id
          WHERE a.story_id = $1 AND a.is_development AND a.published_at <= $2::timestamptz
          ORDER BY a.fetched_at ASC, a.published_at ASC, a.id ASC
          LIMIT 8`,
        [st.id, now],
      );
      if (!storyDevs.length) continue;
      const out = await safeCall(call, {
        prompt: briefPrompt({ storyTitle: st.title, developments: storyDevs }),
        schema: BRIEF_SCHEMA,
      });
      const brief = cleanBrief(out);
      if (!brief) {
        done.failed++;
        continue;
      }
      await pool.query(
        `INSERT INTO story_briefs (story_id, headline, status_now, key_fact, based_on_dev_id, model, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (story_id) DO UPDATE
            SET headline = EXCLUDED.headline,
                status_now = EXCLUDED.status_now,
                key_fact = EXCLUDED.key_fact,
                based_on_dev_id = EXCLUDED.based_on_dev_id,
                model = EXCLUDED.model,
                updated_at = now()`,
        [st.id, brief.headline, brief.statusNow, brief.keyFact, st.latest_dev_id, MODEL],
      );
      done.briefs++;
    }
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

export function cleanChangeKind(kind) {
  return typeof kind === "string" && Object.hasOwn(CHANGE_KINDS, kind) ? kind : null;
}

// A usable line: one sentence, no more than about 30 words. Anything else is dropped,
// and the page keeps the headline.
export function cleanLine(out) {
  if (!out || typeof out.line !== "string") return null;
  const line = out.line.replace(/\s+/g, " ").trim();
  if (!line || line.split(" ").length > 30) return null;
  return line;
}

export function priorityPrompt(stories) {
  const body = stories
    .map((s) => {
      const known = s.latest_line || s.status_now || (s.latest_summary && s.latest_summary !== s.latest_title ? clip(s.latest_summary, 280) : "");
      return `id=${s.id}
العنوان: ${s.brief_headline || s.title}
آخر تطور: ${s.latest_title}${known ? `\nالمعلوم: ${known}` : ""}
عدد المصادر: ${s.outlets ?? 1}`;
    })
    .join("\n\n");
  return `رتّب هذه القصص حسب أهميتها لقارئ في السعودية يتابع موجزًا قصيرًا.
الأولوية عدد من 1 إلى 5:
5: تمس حياته اليومية أو سلامته، أو قرار رسمي سعودي يجب أن يعرفه الآن.
4: تطور وطني أو إقليمي مهم.
3: خبر جدير بالمتابعة دون استعجال.
2: مفيد كإشارة قصيرة.
1: خبر أجنبي هامشي أو بعيد عن اهتمام هذا القارئ.
لا تخترع واقعة. why جملة قصيرة من النص المعطى فقط (حتى 12 كلمة).
أعد فقط المعرفات المعطاة أعلاه.

${body}`;
}

// Keeps only priorities for ids the caller actually sent, with a short reason.
export function cleanPriorities(out, allowedIds) {
  if (!out || !Array.isArray(out.items)) return [];
  const allowed = new Set(allowedIds.map(String));
  const seen = new Set();
  const items = [];
  for (const item of out.items) {
    const id = String(item?.id ?? "");
    const priority = Number(item?.priority);
    if (!allowed.has(id) || seen.has(id) || !Number.isInteger(priority) || priority < 1 || priority > 5) continue;
    seen.add(id);
    const whyRaw = typeof item.why === "string" ? item.why.replace(/\s+/g, " ").trim() : "";
    const why = whyRaw && whyRaw.split(" ").length <= 16 && whyRaw.length <= 120 && !/(?:…|\.\.\.)$/.test(whyRaw) ? whyRaw : null;
    items.push({ id, priority, why });
  }
  return items;
}

// Stored reader priorities: Map(storyId -> 1..5). Empty when the table is not applied yet.
export async function prioritiesFor(db, storyIds) {
  const ids = [...new Set(storyIds.map(String))].filter((id) => /^\d{1,15}$/.test(id));
  if (!ids.length || !(await hasPrioritiesTable(db))) return new Map();
  const { rows } = await db.query(
    `SELECT story_id, priority FROM story_priorities WHERE story_id = ANY($1::bigint[])`,
    [ids],
  );
  return new Map(rows.map((r) => [String(r.story_id), Number(r.priority)]));
}

// One background pass over stories that already cleared the deterministic gate.
// A missing table, or a priority still tied to the current development, does no work.
export async function rankDue(pool, { call, now = new Date(), candidates = [], limit = 16 } = {}) {
  if (!candidates.length || !(await hasPrioritiesTable(pool))) return { ranked: 0, failed: 0 };
  const eligible = candidates
    .filter((story) => assessStory(story, now).tier !== "omit")
    .sort((a, b) => assessStory(b, now).score - assessStory(a, now).score
      || String(a.id).localeCompare(String(b.id), "en", { numeric: true }))
    .slice(0, 24);
  if (!eligible.length) return { ranked: 0, failed: 0 };
  const { rows: stored } = await pool.query(
    `SELECT story_id, based_on_dev_id FROM story_priorities WHERE story_id = ANY($1::bigint[])`,
    [eligible.map((s) => s.id)],
  );
  const fresh = new Map(stored.map((r) => [String(r.story_id), String(r.based_on_dev_id)]));
  const stale = eligible.filter((s) => fresh.get(String(s.id)) !== String(s.latest_id)).slice(0, limit);
  if (!stale.length) return { ranked: 0, failed: 0 };
  const prepared = await withEditorialText(pool, stale);
  const out = await safeCall(call, {
    prompt: priorityPrompt(prepared),
    schema: PRIORITY_SCHEMA,
  });
  const items = cleanPriorities(out, prepared.map((s) => s.id));
  if (!items.length) return { ranked: 0, failed: 1 };
  const byId = new Map(prepared.map((s) => [String(s.id), s]));
  for (const item of items) {
    const story = byId.get(item.id);
    await pool.query(
      `INSERT INTO story_priorities (story_id, priority, why, based_on_dev_id, model, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (story_id) DO UPDATE
          SET priority = EXCLUDED.priority,
              why = EXCLUDED.why,
              based_on_dev_id = EXCLUDED.based_on_dev_id,
              model = EXCLUDED.model,
              updated_at = now()`,
      [story.id, item.priority, item.why, story.latest_id, MODEL],
    );
  }
  return { ranked: items.length, failed: items.length < stale.length ? 1 : 0 };
}

async function withEditorialText(pool, stories) {
  const briefs = (await hasBriefsTable(pool))
    ? await pool.query(
        `SELECT story_id, headline, status_now FROM story_briefs WHERE story_id = ANY($1::bigint[])`,
        [stories.map((s) => s.id)],
      )
    : { rows: [] };
  const lines = await pool.query(
    `SELECT article_id, line FROM article_lines WHERE article_id = ANY($1::bigint[]) AND line IS NOT NULL`,
    [stories.map((s) => s.latest_id)],
  );
  const briefBy = new Map(briefs.rows.map((r) => [String(r.story_id), r]));
  const lineBy = new Map(lines.rows.map((r) => [String(r.article_id), r.line]));
  return stories.map((s) => {
    const brief = briefBy.get(String(s.id));
    return {
      ...s,
      brief_headline: brief?.headline ?? null,
      status_now: brief?.status_now ?? null,
      latest_line: lineBy.get(String(s.latest_id)) ?? null,
    };
  });
}

// Validates a living story brief from Claude. Rejects truncated or overly long outputs.
export function cleanBrief(out) {
  if (!out || typeof out !== "object") return null;
  const statusNow = typeof out.status_now === "string" ? out.status_now.replace(/\s+/g, " ").trim() : "";
  if (!statusNow || statusNow.split(" ").length > 48 || /(?:…|\.\.\.)$/.test(statusNow)) return null;
  const rawHeadline = typeof out.headline === "string" ? out.headline.replace(/\s+/g, " ").trim() : "";
  const headline = rawHeadline && rawHeadline.split(" ").length <= 20 && !/(?:…|\.\.\.)$/.test(rawHeadline) ? rawHeadline : null;
  const rawFact = typeof out.key_fact === "string" ? out.key_fact.replace(/\s+/g, " ").trim() : "";
  const keyFact = rawFact && rawFact.split(" ").length <= 8 && rawFact.length <= 60 ? rawFact : null;
  return { headline, statusNow, keyFact };
}

// Stored lines for these articles: Map(articleId -> { line, addsSomething, changeKind }).
export async function linesFor(db, articleIds) {
  const ids = [...new Set(articleIds.map(String))];
  if (!ids.length) return new Map();
  const withChangeKind = await hasChangeKindColumn(db);
  const { rows } = await db.query(
    withChangeKind
      ? `SELECT article_id, line, adds_something, change_kind FROM article_lines WHERE article_id = ANY($1::bigint[]) AND line IS NOT NULL`
      : `SELECT article_id, line, adds_something, NULL::text AS change_kind FROM article_lines WHERE article_id = ANY($1::bigint[]) AND line IS NOT NULL`,
    [ids],
  );
  return new Map(
    rows.map((r) => [
      String(r.article_id),
      { line: r.line, addsSomething: r.adds_something, changeKind: cleanChangeKind(r.change_kind) },
    ]),
  );
}

// Stored sections for these stories: Map(storyId -> key).
export async function sectionsFor(db, storyIds) {
  const ids = [...new Set(storyIds.map(String))];
  if (!ids.length) return new Map();
  const { rows } = await db.query(`SELECT story_id, section FROM story_sections WHERE story_id = ANY($1::bigint[])`, [ids]);
  return new Map(rows.map((r) => [String(r.story_id), r.section]));
}

// Stored editorial briefs for these stories: Map(storyId -> { headline, statusNow, keyFact }).
export async function briefsFor(db, storyIds) {
  const ids = [...new Set(storyIds.map(String))];
  if (!ids.length || !(await hasBriefsTable(db))) return new Map();
  const { rows } = await db.query(
    `SELECT story_id, headline, status_now, key_fact FROM story_briefs WHERE story_id = ANY($1::bigint[])`,
    [ids],
  );
  return new Map(
    rows.map((r) => [String(r.story_id), { headline: r.headline ?? null, statusNow: r.status_now, keyFact: r.key_fact ?? null }]),
  );
}

// Adds latest_line, latest_change_kind, section, and editorial brief fields to movingNow rows, in place.
export async function enrichMoving(db, stories) {
  const storyIds = stories.map((s) => s.id);
  const [lines, sections, briefs] = await Promise.all([
    linesFor(db, stories.map((s) => s.latest_id)),
    sectionsFor(db, storyIds),
    briefsFor(db, storyIds),
  ]);
  for (const s of stories) {
    const line = lines.get(String(s.latest_id));
    const brief = briefs.get(String(s.id));
    s.latest_line = line?.line ?? null;
    s.latest_change_kind = line?.changeKind ?? null;
    s.section = sections.get(String(s.id)) ?? null;
    s.brief_headline = brief?.headline ?? null;
    s.status_now = brief?.statusNow ?? null;
    s.key_fact = brief?.keyFact ?? null;
  }
  return stories;
}

// Adds new_line, change_kind, section, and editorial brief fields to a story, in place.
export async function enrichStory(db, found) {
  const [lines, sections, briefs] = await Promise.all([
    linesFor(db, found.articles.map((a) => a.id)),
    sectionsFor(db, [found.story.id]),
    briefsFor(db, [found.story.id]),
  ]);
  for (const a of found.articles) {
    const info = lines.get(String(a.id));
    a.new_line = info?.line ?? null;
    a.change_kind = info?.changeKind ?? null;
  }
  const brief = briefs.get(String(found.story.id));
  found.story.section = sections.get(String(found.story.id)) ?? null;
  found.story.brief_headline = brief?.headline ?? null;
  found.story.status_now = brief?.statusNow ?? null;
  found.story.key_fact = brief?.keyFact ?? null;
  return found;
}
