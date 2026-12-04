import test from "node:test";
import assert from "node:assert/strict";
import { filterItemsSince } from "../lib/feeds.js";
import { parseNewsStartAt, storeItems } from "../lib/collector.js";

const now = new Date("2026-12-04T12:00:00Z");
const item = (guid, publishedAt) => ({
  guid,
  url: `https://example.com/${guid}`,
  title: guid,
  summary: "",
  publishedAt,
});

test("NEWS_START_AT keeps only dated items from the collection epoch", () => {
  const startAt = parseNewsStartAt("2026-12-04T00:00:00Z");
  const kept = filterItemsSince([
    item("old", new Date("2026-12-03T23:59:59Z")),
    item("at-start", startAt),
    item("new", new Date("2026-12-04T11:00:00Z")),
    item("undated", null),
  ], startAt);
  assert.deepEqual(kept.map((it) => it.guid), ["at-start", "new"]);
  assert.equal(parseNewsStartAt(""), null);
  assert.throws(() => parseNewsStartAt("not-a-date"), /NEWS_START_AT/);
});

test("storeItems applies the fresh epoch without changing legacy behavior", async () => {
  const inserted = [];
  const db = {
    async query(sql, params) {
      if (sql.includes("INSERT INTO articles")) {
        inserted.push(params);
        return { rowCount: 1 };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
  const startAt = new Date("2026-12-04T00:00:00Z");
  const items = [
    item("old", new Date("2026-12-03T23:00:00Z")),
    item("new", new Date("2026-12-04T01:00:00Z")),
    item("undated", null),
  ];

  assert.equal(await storeItems(db, "source", items, now, { startAt }), 1);
  assert.equal(inserted[0][1], "new");

  inserted.length = 0;
  assert.equal(await storeItems(db, "source", [item("legacy-undated", null)], now), 1);
  assert.equal(inserted[0][1], "legacy-undated");
});
