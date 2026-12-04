import test from "node:test";
import assert from "node:assert/strict";
import { cleanLine, cleanBrief, cleanChangeKind, cleanPriorities, linePrompt, sectionPrompt, briefPrompt, priorityPrompt, enrichDue, rankDue, prioritiesFor, claudeCaller, llmCaller, SECTIONS, CHANGE_KINDS } from "../lib/llm.js";

test("llm: a line is one short sentence, or nothing", () => {
  assert.equal(cleanLine({ line: "  تأجيل   الموعد إلى الخميس " }), "تأجيل الموعد إلى الخميس");
  assert.equal(cleanLine({ line: "" }), null);
  assert.equal(cleanLine({ line: "كلمة ".repeat(31) }), null);
  assert.equal(cleanLine(null), null);
  assert.equal(cleanLine({ line: 5 }), null);
});

test("llm: cleanBrief and cleanChangeKind reject truncated or unknown values", () => {
  assert.deepEqual(
    cleanBrief({ headline: "تعديل نظام المحاماة في المملكة", status_now: "أقر مجلس الوزراء تعديل نظام المحاماة لتنظيم عمل المكاتب الأجنبية.", key_fact: "النفاذ: يناير 2027" }),
    { headline: "تعديل نظام المحاماة في المملكة", statusNow: "أقر مجلس الوزراء تعديل نظام المحاماة لتنظيم عمل المكاتب الأجنبية.", keyFact: "النفاذ: يناير 2027" },
  );
  assert.equal(cleanBrief({ headline: "عنوان", status_now: "نص مقطوع…", key_fact: "" }), null);
  assert.equal(cleanBrief({ headline: "عنوان", status_now: "نص مقطوع...", key_fact: "" }), null);
  assert.equal(cleanBrief({ headline: "عنوان", status_now: "كلمة ".repeat(49), key_fact: "" }), null);
  assert.deepEqual(
    cleanBrief({ headline: "عنوان مقطوع…", status_now: "جملة كاملة وواضحة.", key_fact: "قيمة طويلة جدًا تتجاوز الحد المسموح به في البطاقة" }),
    { headline: null, statusNow: "جملة كاملة وواضحة.", keyFact: null },
  );
  assert.equal(cleanChangeKind("decision"), "decision");
  assert.equal(cleanChangeKind("none"), null);
  assert.equal(cleanChangeKind("unknown"), null);
  assert.ok(CHANGE_KINDS.official);
});

test("llm: the prompt carries what the reader knew (including prior summaries), oldest first, and the new article", () => {
  const p = linePrompt({
    storyTitle: "مواعيد المترو",
    earlier: [
      { source: "واس", title: "الأول", summary: "تفاصيل البيان الأول 391 مباراة و14 لقبًا" },
      { source: "سبق", title: "الثاني", line: "تمديد التشغيل حتى الواحدة" },
    ],
    article: { source: "عكاظ", title: "الثالث", summary: "مقتطف" },
  });
  assert.ok(p.indexOf("الأول") < p.indexOf("الثاني"));
  assert.ok(p.includes("391 مباراة و14 لقبًا"), "includes prior article summary so repeated stats are not called new");
  assert.ok(p.includes("تمديد التشغيل حتى الواحدة"), "includes prior extracted line when available");
  assert.ok(p.includes("الخبر الجديد من عكاظ"));
  assert.ok(p.includes("مقتطف"));
  assert.ok(linePrompt({ storyTitle: "x", earlier: [], article: { source: "a", title: "b", summary: "" } }).includes("أول خبر"));
  assert.ok(sectionPrompt({ title: "t", headlines: ["h"] }).includes("local: محلي"));
  const bp = briefPrompt({
    storyTitle: "تعديل نظام المحاماة",
    developments: [{ source: "سبق", title: "اللائحة الجديدة", summary: "بدء النفاذ مطلع يناير 2027" }],
  });
  assert.ok(bp.includes("بدء النفاذ مطلع يناير 2027"));
  assert.ok(bp.includes("status_now"));
});

test("llm: no key, no caller", async () => {
  assert.equal(await llmCaller({}), null);
});

test("llm: the caller asks Claude for structured output with fallbacks, and reads only a clean answer", async () => {
  const sent = [];
  const reply = (r) => ({ beta: { messages: { create: async (body) => (sent.push(body), r) } } });
  const ok = await claudeCaller(reply({ stop_reason: "end_turn", content: [{ type: "text", text: '{"section":"local"}' }] }))({ prompt: "p", schema: {} });
  assert.deepEqual(ok, { section: "local" });
  assert.equal(sent[0].model, "claude-opus-5-5");
  assert.equal(sent[0].fallbacks, "default");
  assert.equal(sent[0].output_config.format.type, "json_schema");
  for (const r of [
    { stop_reason: "refusal", content: [] },
    { stop_reason: "max_tokens", content: [{ type: "text", text: '{"sec' }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "not json" }] },
  ]) {
    assert.equal(await claudeCaller(reply(r))({ prompt: "p", schema: {} }), null);
  }
});

// A pool that answers enrichDue's queries from fixtures and records the inserts.
function fakePool({ devs = [], earlier = [], stories = [], briefCandidates = [], storyDevs = [], hasChangeKind = true, hasBriefs = true }) {
  const inserts = [];
  const queries = [];
  const pool = {
    inserts,
    queries,
    connect: async () => ({ query: pool.query, release: () => {} }),
    query: async (sql, args) => {
      queries.push({ sql, args });
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return inserts.push([sql]), { rows: [] };
      if (sql.includes("information_schema.columns")) return { rows: [{ ok: hasChangeKind }] };
      if (sql.includes("to_regclass('public.story_briefs')")) return { rows: [{ ok: hasBriefs }] };
      if (sql.includes("to_regclass('public.story_verdicts')")) return { rows: [{ verdicts: true, push: true, apns: true }] };
      if (sql.includes("INSERT INTO article_lines")) return inserts.push(["line", ...args]), { rows: [] };
      if (sql.includes("INSERT INTO story_sections")) return inserts.push(["section", ...args]), { rows: [] };
      if (sql.includes("INSERT INTO story_briefs")) return inserts.push(["brief", ...args]), { rows: [] };
      if (sql.includes("SET is_development = false")) return inserts.push(["demote", ...args]), { rows: [] };
      if (sql.includes("SET last_development_at")) return inserts.push(["story", ...args]), { rows: [] };
      if (sql.includes("NOT EXISTS (SELECT 1 FROM article_lines")) return { rows: devs };
      if (sql.includes("(a.fetched_at, a.published_at, a.id) <")) return { rows: earlier };
      if (sql.includes("NOT EXISTS (SELECT 1 FROM story_sections")) return { rows: stories };
      if (sql.includes("LEFT JOIN story_briefs b")) return { rows: briefCandidates };
      if (sql.includes("ORDER BY a.fetched_at ASC, a.published_at ASC")) return { rows: storyDevs };
      throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
    },
  };
  return pool;
}

test("llm: one pass stores lines with change_kind, sections and living briefs; keeps legacy schema safe", async () => {
  const pool = fakePool({
    devs: [
      { id: 1, story_id: 9, title: "t1", summary: "", source: "واس", story_title: "s", fetched_at: "2026-12-04T13:10:00Z", published_at: "2026-12-04T13:01:00Z" },
      { id: 2, story_id: 9, title: "t2", summary: "", source: "سبق", story_title: "s", fetched_at: "2026-12-04T13:11:00Z", published_at: "2026-12-04T13:02:00Z" },
      { id: 3, story_id: 9, title: "t3", summary: "", source: "عكاظ", story_title: "s", fetched_at: "2026-12-04T13:12:00Z", published_at: "2026-12-04T13:03:00Z" },
    ],
    earlier: [{ title: "newer", summary: "تفاصيل أحدث", source: "a" }, { title: "older", summary: "تفاصيل أقدم", source: "b" }],
    stories: [{ id: 9, title: "s", headlines: ["h"] }, { id: 10, title: "u", headlines: null }],
    briefCandidates: [{ id: 9, title: "s", latest_dev_id: 1 }],
    storyDevs: [{ id: 1, title: "t1", summary: "ملخص", line: "موعد جديد", source: "واس" }],
  });
  const prompts = [];
  const answers = [
    { adds_something: true, change_kind: "timing", line: "موعد جديد" },
    { adds_something: false, change_kind: "none", line: "" },
    null,
    { section: "economy" },
    { section: "nonsense" },
    { headline: "عنوان تحريري نظيف", status_now: "تم تحديد الموعد الجديد رسميًا.", key_fact: "الموعد: الخميس" },
  ];
  const r = await enrichDue(pool, { call: async (req) => (prompts.push(req.prompt), answers.shift()), storyIds: ["9"] });
  assert.deepEqual(r, { lines: 2, sections: 1, briefs: 1, failed: 2, demoted: 1 });
  assert.deepEqual(pool.inserts, [
    ["line", 1, "موعد جديد", true, "timing", "claude-opus-5-5"],
    ["BEGIN"],
    ["line", 2, null, false, null, "claude-opus-5-5"],
    ["demote", 2],
    ["story", 9],
    ["COMMIT"],
    ["section", 9, "economy", "claude-opus-5-5"],
    ["brief", 9, "عنوان تحريري نظيف", "تم تحديد الموعد الجديد رسميًا.", "الموعد: الخميس", 1, "claude-opus-5-5"],
  ]);
  assert.ok(prompts[0].indexOf("older") < prompts[0].indexOf("newer"), "earlier developments are shown oldest first");
  assert.ok(prompts[0].includes("تفاصيل أقدم"), "earlier summaries reach Claude");
  assert.ok(Object.keys(SECTIONS).includes("economy"));
});

test("llm: legacy schema without change_kind or story_briefs still works without error", async () => {
  const pool = fakePool({
    devs: [{ id: 1, story_id: 9, title: "t1", summary: "", source: "واس", story_title: "s", fetched_at: "2026-12-04T13:10:00Z", published_at: "2026-12-04T13:01:00Z" }],
    earlier: [],
    stories: [{ id: 9, title: "s", headlines: ["h"] }],
    hasChangeKind: false,
    hasBriefs: false,
  });
  const answers = [
    { adds_something: true, change_kind: "decision", line: "قرار جديد" },
    { section: "local" },
  ];
  const r = await enrichDue(pool, { call: async () => answers.shift() });
  assert.deepEqual(r, { lines: 1, sections: 1, briefs: 0, failed: 0, demoted: 0 });
  assert.deepEqual(pool.inserts, [
    ["line", 1, "قرار جديد", true, "claude-opus-5-5"],
    ["section", 9, "local", "claude-opus-5-5"],
  ]);
});

test("llm: a thrown request counts as a failure and the pass goes on", async () => {
  const pool = fakePool({ devs: [{ id: 1, story_id: 9, title: "t", summary: "", source: "a", story_title: "s" }], stories: [] });
  const r = await enrichDue(pool, { call: async () => { throw new Error("overloaded"); } });
  assert.deepEqual(r, { lines: 0, sections: 0, briefs: 0, failed: 1, demoted: 0 });
});

test("llm: «لا جديد» on a story's first article keeps it, and the quick pass skips sections and briefs", async () => {
  const pool = fakePool({
    devs: [{ id: 1, story_id: 9, title: "t", summary: "", source: "a", story_title: "s" }],
    earlier: [],
    stories: [{ id: 9, title: "s", headlines: ["h"] }],
    briefCandidates: [{ id: 9, title: "s", latest_dev_id: 1 }],
  });
  const r = await enrichDue(pool, { call: async () => ({ adds_something: false, change_kind: "none", line: "لا جديد" }), sections: false });
  assert.deepEqual(r, { lines: 1, sections: 0, briefs: 0, failed: 0, demoted: 0 });
  assert.deepEqual(pool.inserts, [["line", 1, "لا جديد", false, null, "claude-opus-5-5"]]);
});

test("llm: pages show the stored line, change kind, living brief, section links, and clean fallbacks", async () => {
  const { movingPage, storyPage } = await import("../lib/views.js");
  const now = new Date("2026-12-04T09:00:00Z");
  const base = {
    title: "قصة", created_at: now, last_development_at: now, outlets: 3, developments: 2, recent_devs: 1, repeats_since: 0,
    latest_id: 5, latest_title: "العنوان", latest_source: "واس", latest_at: now, devs_fetched_at: now, hourly: [0, 0, 0, 0, 0, 1],
  };
  const stories = [
    { ...base, id: 1, brief_headline: "عنوان تحريري", key_fact: "النفاذ: يناير 2027", latest_line: "تأجيل إلى <الخميس>", latest_change_kind: "timing", section: "local" },
    { ...base, id: 2, latest_line: null, section: "world" },
  ];
  const html = movingPage({ stories: [stories[0]], allStories: stories, outlets: 14, now, baseUrl: "https://taghayar.com", sections: SECTIONS, section: "local" });
  assert.ok(html.includes("عنوان تحريري"));
  assert.ok(html.includes("النفاذ: يناير 2027"));
  assert.ok(html.includes('<span class="delta-kind">موعد</span>'));
  assert.ok(html.includes("تأجيل إلى &lt;الخميس&gt;"));
  assert.ok(html.includes('href="/?section=local" aria-current="true"'));
  assert.ok(html.includes('href="/?section=world"'));
  assert.ok(!html.includes('href="/?section=sports"'), "sections with no stories are left out");
  const plain = movingPage({ stories: [stories[1]], outlets: 14, now, baseUrl: "https://taghayar.com" });
  assert.ok(plain.includes("العنوان"));
  assert.ok(!plain.includes('class="sections"'));

  const articles = [
    { id: 1, title: "أ", summary: "", url: "https://x.sa/1", published_at: now, fetched_at: now, is_development: true, source_id: "spa", source_name: "واس", new_line: "ما أضافه الأول" },
    { id: 2, title: "ب", summary: "", url: "https://x.sa/2", published_at: new Date(now.getTime() + 60_000), fetched_at: new Date(now.getTime() + 60_000), is_development: true, source_id: "sabq", source_name: "سبق", new_line: "أقر المجلس اللائحة التنفيذية", change_kind: "decision" },
  ];
  const page = storyPage({
    story: { id: 1, title: "قصة", brief_headline: "اللائحة التنفيذية للمشتريات الحكومية", status_now: "يبدأ العمل باللائحة مطلع يناير 2027 مع ضوابط لصرف المستحقات.", key_fact: "النفاذ: يناير 2027", section: "local", created_at: now },
    articles,
    outlets: 14,
    now,
    baseUrl: "https://taghayar.com",
  });
  assert.ok(page.includes("<h1>اللائحة التنفيذية للمشتريات الحكومية</h1>"));
  assert.ok(page.includes("الخلاصة الآن"));
  assert.ok(page.includes("يبدأ العمل باللائحة مطلع يناير 2027 مع ضوابط لصرف المستحقات."));
  assert.ok(page.includes('<span class="key-fact">النفاذ: يناير 2027</span>'));
  assert.ok(page.includes('<span class="ev-kind">قرار</span>'));
  assert.ok(page.includes('<a href="/?section=local">محلي</a>'));
  assert.doesNotMatch(page, /<b>ما أضافه:<\/b> ما أضافه الأول/);
  assert.equal(page.split('class="added"').length - 1, 0);
  assert.ok(page.includes('data-outlet="spa"'));
});

test("llm: reader priority keeps only known stories and a short reason", () => {
  const kept = cleanPriorities({
    items: [
      { id: "7", priority: 5, why: "تعليق الدراسة يمس مدارس الرياض" },
      { id: "99", priority: 5, why: "خارج القائمة" },
      { id: "7", priority: 1, why: "مكرر" },
      { id: "8", priority: 9, why: "خارج المدى" },
      { id: "4", priority: 2, why: "سبب مقطوع…" },
    ],
  }, ["7", "8", "4"]);
  assert.deepEqual(kept, [
    { id: "7", priority: 5, why: "تعليق الدراسة يمس مدارس الرياض" },
    { id: "4", priority: 2, why: null },
  ]);
  assert.equal(cleanPriorities(null, ["7"]).length, 0);
});

test("llm: rankDue stores a priority for a story the gate already accepted, and skips a fresh one", async () => {
  const now = new Date("2026-12-04T10:00:00Z");
  const lead = {
    id: 7,
    title: "تعليق الدراسة الحضورية في مدارس الرياض بسبب السيول",
    latest_title: "تعليق الدراسة الحضورية في مدارس الرياض بسبب السيول",
    latest_summary: "تفاصيل",
    latest_id: 70,
    latest_source_id: "spa",
    latest_at: now,
    outlets: 2,
    developments: 2,
  };
  const noise = {
    id: 8,
    title: "جهة تحصل على شهادة بيئة عمل متميزة",
    latest_title: "جهة تحصل على شهادة بيئة عمل متميزة",
    latest_summary: "",
    latest_id: 80,
    latest_source_id: "spa",
    latest_at: now,
    outlets: 3,
  };
  const prompts = [];
  const inserts = [];
  let stored = [];
  const pool = {
    query: async (sql, args) => {
      if (sql.includes("to_regclass('public.story_priorities')")) return { rows: [{ ok: true }] };
      if (sql.includes("to_regclass('public.story_briefs')")) return { rows: [{ ok: true }] };
      if (sql.includes("FROM story_priorities")) return { rows: stored };
      if (sql.includes("FROM story_briefs")) return { rows: [{ story_id: 7, headline: "تعليق الدراسة في الرياض", status_now: "الدراسة الحضورية معلقة." }] };
      if (sql.includes("FROM article_lines")) return { rows: [{ article_id: 70, line: "تعليق الدراسة الحضورية في الرياض." }] };
      if (sql.includes("INSERT INTO story_priorities")) {
        inserts.push(args);
        return { rows: [] };
      }
      throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
    },
  };
  const call = async ({ prompt }) => {
    prompts.push(prompt);
    return { items: [{ id: "7", priority: 5, why: "تعليق الدراسة يمس مدارس الرياض" }, { id: "8", priority: 5, why: "لا يدخل" }] };
  };
  const first = await rankDue(pool, { call, now, candidates: [noise, lead] });
  assert.deepEqual(first, { ranked: 1, failed: 0 });
  assert.equal(inserts.length, 1);
  assert.deepEqual(inserts[0].slice(0, 4), [7, 5, "تعليق الدراسة يمس مدارس الرياض", 70]);
  assert.ok(prompts[0].includes("تعليق الدراسة في الرياض"));
  assert.ok(prompts[0].includes("تعليق الدراسة الحضورية في الرياض."));
  assert.ok(!prompts[0].includes("id=8"));
  stored = [{ story_id: 7, based_on_dev_id: 70 }];
  const second = await rankDue(pool, { call, now, candidates: [lead] });
  assert.deepEqual(second, { ranked: 0, failed: 0 });
  assert.equal(prompts.length, 1);
  const missing = { query: async (sql) => ({ rows: [{ ok: sql.includes("story_priorities") ? false : true }] }) };
  assert.deepEqual(await rankDue(missing, { call, now, candidates: [lead] }), { ranked: 0, failed: 0 });
  assert.equal((await prioritiesFor(missing, [7])).size, 0);
});

test("llm: the judge stores one verdict per story, renews it, and skips unusable answers", async () => {
  const { judgeDue, verdictPrompt, JUDGE_SYSTEM } = await import("../lib/llm.js");
  const inserts = [];
  const pool = {
    query: async (sql, args) => {
      if (sql.includes("LEFT JOIN story_verdicts")) return { rows: [
        { id: 7, title: "القوات اليمنية تنفذ 792 عملية", latest_id: 70, outlets: 2 },
        { id: 8, title: "الاتحاد يتعادل مع الخليج", latest_id: 80, outlets: 2 },
        { id: 9, title: "x", latest_id: 90, outlets: 1 },
      ] };
      if (sql.includes("LIMIT 6")) return { rows: [{ title: "أول", summary: "", source: "سبق" }, { title: "ثان", summary: "مقتطف", source: "عاجل" }] };
      if (sql.includes("INSERT INTO story_verdicts")) return inserts.push(args), { rows: [] };
      throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
    },
  };
  const reqs = [];
  const answers = [{ tier: "lead", reason: "عملية عسكرية بأرقام" }, { tier: "omit", reason: "نتيجة مباراة" }, { tier: "maybe", reason: "" }];
  const r = await judgeDue(pool, { call: async (req) => (reqs.push(req), answers.shift()) });
  assert.deepEqual(r, { judged: 2, failed: 1 });
  assert.deepEqual(inserts, [
    [7, 70, "lead", "عملية عسكرية بأرقام", "claude-opus-5-5"],
    [8, 80, "omit", "نتيجة مباراة", "claude-opus-5-5"],
  ]);
  assert.equal(reqs[0].system, JUDGE_SYSTEM);
  assert.ok(reqs[0].prompt.includes("عدد المصادر التي غطتها: 2"));
  assert.ok(reqs[0].prompt.indexOf("أول") < reqs[0].prompt.indexOf("ثان"));
  assert.ok(verdictPrompt({ title: "t", outlets: 1, reports: [{ source: "s", title: "h", summary: "" }] }).includes("(s) h"));
});

test("llm: lineScope covers shared, judged and followed stories, and never sorts by a bare constant", async () => {
  const { lineScope } = await import("../lib/llm.js");
  const scopeFor = (has) => lineScope({ query: async () => ({ rows: [has] }) });
  const all = await scopeFor({ verdicts: true, push: true, apns: true });
  assert.match(all.where("a.story_id"), /story_verdicts[\s\S]*push_follows[\s\S]*apns_follows/);
  assert.match(all.followedFirst("a.story_id"), /^\(EXISTS[\s\S]*\) DESC, $/);
  const bare = await scopeFor({ verdicts: false, push: false, apns: false });
  assert.equal(bare.followedFirst("a.story_id"), "");
  assert.doesNotMatch(bare.where("a.story_id"), /story_verdicts|push_follows|apns_follows/);
});
