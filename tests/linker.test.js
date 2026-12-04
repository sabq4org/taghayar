import test from "node:test";
import assert from "node:assert/strict";
import { candidatesFor, linkPrompt, linkSchema, linkDue, mergeStories, resolveStories, mergedInto, LINK_SYSTEM } from "../lib/linker.js";

const articles = [
  { storyId: 961, title: "اعتصامات لمؤيدي حزب الله في لبنان مع تصاعد المواجهة بين الحزب والحكومة", summary: "" },
  { storyId: 976, title: "لليلة الثالثة.. شاهد أنصار حزب الله يطلقون ألعابًا نارية باتجاه الأمن في بيروت", summary: "" },
  { storyId: 976, title: "بيروت.. مواجهات بين أنصار \"حزب الله\" والجيش قرب السراي الحكومي", summary: "" },
  { storyId: 1065, title: "الاتحاد يتعادل مع الخليج في مباراة مثيرة", summary: "" },
  { storyId: 1012, title: "\"الفاو\" تعلن تراجع أسعار الغذاء العالمية للشهر الثاني على التوالي", summary: "" },
];

test("linker: the closest active stories in wording are the candidates, the story itself never", () => {
  const c = candidatesFor(961, articles);
  assert.equal(c[0].storyId, "976");
  assert.ok(c.every((x) => x.storyId !== "961"));
  assert.ok(!c.some((x) => x.storyId === "1065"), "an unrelated match is below the floor");
  assert.equal(candidatesFor(961, articles, { max: 0 }).length, 0);
});

test("linker: the prompt shows both sides and the answer can only name a candidate or none", () => {
  const p = linkPrompt({ target: { headlines: [{ source: "سبق", title: "أ", summary: "" }] },
    candidates: [{ storyId: "976", headlines: [{ source: "عاجل", title: "ب", summary: "مقتطف" }] }] });
  assert.ok(p.includes("القصة 976") && p.includes("(سبق) أ") && p.includes("(عاجل) ب: مقتطف"));
  assert.deepEqual(linkSchema(["976", "1"]).properties.match.enum, ["none", "976", "1"]);
});

function fakePool({ due, answer }) {
  const log = [];
  const client = { query: async (sql, args) => (log.push([sql.trim().split(/\s+/).slice(0, 3).join(" "), args]), (sql.includes("to_regclass") || sql.includes("information_schema")) ? { rows: [{ ok: true }] } : { rows: [] }), release: () => {} };
  return {
    log,
    connect: async () => client,
    query: async (sql, args) => {
      if (sql.includes('AS "storyId"')) return { rows: articles };
      if (sql.includes("LEFT JOIN story_links")) return { rows: due };
      if (sql.includes("LIMIT 4")) return { rows: articles.filter((a) => String(a.storyId) === String(args[0])).map((a) => ({ ...a, source: "س" })) };
      if (sql.includes("SELECT id, created_at FROM stories")) return { rows: [{ id: 961, created_at: "2026-12-04T13:00:00Z" }, { id: 976, created_at: "2026-12-04T13:20:00Z" }] };
      if (sql.includes("SELECT id FROM articles WHERE story_id = $1 AND is_development")) return { rows: [{ id: 7 }] };
      if (sql.includes("INSERT INTO story_links")) return log.push(["record", args]), { rows: [] };
      throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
    },
  };
}

test("linker: in shadow mode a match is recorded on the newer story, both count as checked, and nothing moves", async () => {
  const pool = fakePool({ due: [{ id: 961, latest_id: 1 }] });
  const reqs = [];
  const r = await linkDue(pool, { call: async (req) => (reqs.push(req), { match: "976", reason: "مواجهات بيروت نفسها" }) });
  assert.deepEqual(r, { checked: 1, matched: 1, merged: 0, failed: 0 });
  assert.equal(reqs[0].system, LINK_SYSTEM);
  assert.deepEqual(pool.log, [
    ["record", [961, 1, null, "مطابقة للقصة 976: مواجهات بيروت نفسها", false]],
    ["record", ["976", 7, "961", "مواجهات بيروت نفسها", false]],
  ]);
});

test("linker: merging moves articles and followers to the older story in one transaction", async () => {
  const pool = fakePool({ due: [{ id: 961, latest_id: 1 }] });
  const r = await linkDue(pool, { merge: true, call: async () => ({ match: "976", reason: "x" }) });
  assert.equal(r.merged, 1);
  const steps = pool.log.map(([s]) => s);
  assert.equal(steps[0], "BEGIN");
  assert.equal(steps.at(-1), "COMMIT");
  assert.deepEqual(pool.log[1], ["INSERT INTO story_link_moves", ["976", "961"]]);
  assert.deepEqual(pool.log[2], ["UPDATE articles SET", ["976", "961"]]);
  assert.ok(steps.includes("DELETE FROM article_lines"));
  assert.ok(steps.includes("DELETE FROM apns_follows"));
});

test("linker: an answer outside the candidates is a failure, and none is recorded as checked", async () => {
  let pool = fakePool({ due: [{ id: 961, latest_id: 1 }] });
  assert.deepEqual(await linkDue(pool, { call: async () => ({ match: "5", reason: "" }) }), { checked: 0, matched: 0, merged: 0, failed: 1 });
  pool = fakePool({ due: [{ id: 961, latest_id: 1 }] });
  assert.deepEqual(await linkDue(pool, { call: async () => ({ match: "none", reason: "مختلفة" }) }), { checked: 1, matched: 0, merged: 0, failed: 0 });
  assert.deepEqual(pool.log, [["record", [961, 1, null, "مختلفة", false]]]);
});

test("linker: a failed merge rolls back", async () => {
  const client = { query: async (sql) => { if (sql.startsWith("UPDATE articles")) throw new Error("boom"); return { rows: [] }; }, release: () => {} };
  const seen = [];
  const pool = { connect: async () => ({ ...client, query: async (sql, a) => (seen.push(sql.trim().split(" ")[0]), client.query(sql, a)) }) };
  await assert.rejects(mergeStories(pool, { from: 2, into: 1 }), /boom/);
  assert.deepEqual(seen, ["BEGIN", "INSERT", "UPDATE", "ROLLBACK"]);
});

test("linker: merged ids resolve through chains, others to themselves", async () => {
  const links = [{ id: "3", into: "2" }, { id: "2", into: "1" }];
  const db = { query: async (sql, [ids]) => ({ rows: links.filter((l) => ids.includes(l.id)) }) };
  const at = await resolveStories(db, ["3", "2", "9"]);
  assert.deepEqual([...at], [["3", "1"], ["2", "1"], ["9", "9"]]);
  assert.equal(await mergedInto(db, "9"), null);
  assert.equal(await mergedInto(db, "3"), "1");
  const broken = { query: async () => { throw new Error("no table"); } };
  assert.deepEqual([...(await resolveStories(broken, ["5"]))], [["5", "5"]]);
});
