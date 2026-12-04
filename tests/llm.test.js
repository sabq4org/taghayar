import test from "node:test";
import assert from "node:assert/strict";
import { cleanLine, linePrompt, sectionPrompt, enrichDue, claudeCaller, llmCaller, SECTIONS } from "../lib/llm.js";

test("llm: a line is one short sentence, or nothing", () => {
  assert.equal(cleanLine({ line: "  تأجيل   الموعد إلى الخميس " }), "تأجيل الموعد إلى الخميس");
  assert.equal(cleanLine({ line: "" }), null);
  assert.equal(cleanLine({ line: "كلمة ".repeat(31) }), null);
  assert.equal(cleanLine(null), null);
  assert.equal(cleanLine({ line: 5 }), null);
});

test("llm: the prompt carries what the reader knew, oldest first, and the new article", () => {
  const p = linePrompt({
    storyTitle: "مواعيد المترو",
    earlier: [{ source: "واس", title: "الأول" }, { source: "سبق", title: "الثاني" }],
    article: { source: "عكاظ", title: "الثالث", summary: "مقتطف" },
  });
  assert.ok(p.indexOf("الأول") < p.indexOf("الثاني"));
  assert.ok(p.includes("الخبر الجديد من عكاظ"));
  assert.ok(p.includes("مقتطف"));
  assert.ok(linePrompt({ storyTitle: "x", earlier: [], article: { source: "a", title: "b", summary: "" } }).includes("أول خبر"));
  assert.ok(sectionPrompt({ title: "t", headlines: ["h"] }).includes("local: محلي"));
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
function fakePool({ devs = [], earlier = [], stories = [] }) {
  const inserts = [];
  const pool = {
    inserts,
    connect: async () => ({ query: pool.query, release: () => {} }),
    query: async (sql, args) => {
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return inserts.push([sql]), { rows: [] };
      if (sql.includes("to_regclass('public.story_verdicts')")) return { rows: [{ verdicts: true, push: true, apns: true }] };
      if (sql.includes("INSERT INTO article_lines")) return inserts.push(["line", ...args]), { rows: [] };
      if (sql.includes("INSERT INTO story_sections")) return inserts.push(["section", ...args]), { rows: [] };
      if (sql.includes("SET is_development = false")) return inserts.push(["demote", ...args]), { rows: [] };
      if (sql.includes("SET last_development_at")) return inserts.push(["story", ...args]), { rows: [] };
      if (sql.includes("NOT EXISTS (SELECT 1 FROM article_lines")) return { rows: devs };
      if (sql.includes("(a.published_at, a.id) <")) return { rows: earlier };
      if (sql.includes("NOT EXISTS (SELECT 1 FROM story_sections")) return { rows: stories };
      throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
    },
  };
  return pool;
}

test("llm: one pass stores lines and sections, keeps unusable lines as empty, skips failures", async () => {
  const pool = fakePool({
    devs: [
      { id: 1, story_id: 9, title: "t1", summary: "", source: "واس", story_title: "s" },
      { id: 2, story_id: 9, title: "t2", summary: "", source: "سبق", story_title: "s" },
      { id: 3, story_id: 9, title: "t3", summary: "", source: "عكاظ", story_title: "s" },
    ],
    earlier: [{ title: "newer", source: "a" }, { title: "older", source: "b" }],
    stories: [{ id: 9, title: "s", headlines: ["h"] }, { id: 10, title: "u", headlines: null }],
  });
  const prompts = [];
  const answers = [
    { adds_something: true, line: "موعد جديد" },
    { adds_something: false, line: "" },
    null,
    { section: "economy" },
    { section: "nonsense" },
  ];
  const r = await enrichDue(pool, { call: async (req) => (prompts.push(req.prompt), answers.shift()) });
  assert.deepEqual(r, { lines: 2, sections: 1, failed: 2, demoted: 1 });
  assert.deepEqual(pool.inserts, [
    ["line", 1, "موعد جديد", true, "claude-opus-5-5"],
    ["BEGIN"],
    ["line", 2, null, false, "claude-opus-5-5"],
    ["demote", 2],
    ["story", 9],
    ["COMMIT"],
    ["section", 9, "economy", "claude-opus-5-5"],
  ]);
  assert.ok(prompts[0].indexOf("older") < prompts[0].indexOf("newer"), "earlier developments are shown oldest first");
  assert.ok(Object.keys(SECTIONS).includes("economy"));
});

test("llm: a thrown request counts as a failure and the pass goes on", async () => {
  const pool = fakePool({ devs: [{ id: 1, story_id: 9, title: "t", summary: "", source: "a", story_title: "s" }], stories: [] });
  const r = await enrichDue(pool, { call: async () => { throw new Error("overloaded"); } });
  assert.deepEqual(r, { lines: 0, sections: 0, failed: 1, demoted: 0 });
});

test("llm: «لا جديد» on a story's first article keeps it, and the quick pass skips sections", async () => {
  const pool = fakePool({ devs: [{ id: 1, story_id: 9, title: "t", summary: "", source: "a", story_title: "s" }], earlier: [], stories: [{ id: 9, title: "s", headlines: ["h"] }] });
  const r = await enrichDue(pool, { call: async () => ({ adds_something: false, line: "لا جديد" }), sections: false });
  assert.deepEqual(r, { lines: 1, sections: 0, failed: 0, demoted: 0 });
  assert.deepEqual(pool.inserts, [["line", 1, "لا جديد", false, "claude-opus-5-5"]]);
});

test("llm: pages show the stored line, the section links, and the headline when there is no line", async () => {
  const { movingPage, storyPage } = await import("../lib/views.js");
  const now = new Date("2026-12-04T09:00:00Z");
  const base = {
    title: "قصة", created_at: now, last_development_at: now, outlets: 3, developments: 2, recent_devs: 1, repeats_since: 0,
    latest_id: 5, latest_title: "العنوان", latest_source: "واس", latest_at: now, devs_fetched_at: now, hourly: [0, 0, 0, 0, 0, 1],
  };
  const stories = [
    { ...base, id: 1, latest_line: "تأجيل إلى <الخميس>", section: "local" },
    { ...base, id: 2, latest_line: null, section: "world" },
  ];
  const html = movingPage({ stories: [stories[0]], allStories: stories, outlets: 14, now, baseUrl: "https://taghayar.com", sections: SECTIONS, section: "local" });
  assert.ok(html.includes("تأجيل إلى &lt;الخميس&gt;"));
  assert.ok(html.includes('href="/?section=local" aria-current="true"'));
  assert.ok(html.includes('href="/?section=world"'));
  assert.ok(!html.includes('href="/?section=sports"'), "sections with no stories are left out");
  const plain = movingPage({ stories: [stories[1]], outlets: 14, now, baseUrl: "https://taghayar.com" });
  assert.ok(plain.includes("العنوان"));
  assert.ok(!plain.includes('class="sections"'));

  const articles = [
    { id: 1, title: "أ", summary: "", url: "https://x.sa/1", published_at: now, fetched_at: now, is_development: true, source_id: "spa", source_name: "واس", new_line: "ما أضافه الأول" },
    { id: 2, title: "ب", summary: "", url: "https://x.sa/2", published_at: now, fetched_at: now, is_development: true, source_id: "sabq", source_name: "سبق", new_line: null },
  ];
  const page = storyPage({ story: { id: 1, title: "قصة", created_at: now }, articles, outlets: 14, now, baseUrl: "https://taghayar.com" });
  assert.doesNotMatch(page, /<b>ما أضافه:<\/b> ما أضافه الأول/);
  assert.equal(page.split('class="added"').length - 1, 0);
  assert.ok(page.includes('data-outlet="spa"'));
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
