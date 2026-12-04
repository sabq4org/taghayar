// Runs only with TEST_DATABASE_URL (a disposable database; tables are dropped).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { createPool } from "../lib/db.js";
import { storeReport } from "../lib/pos-collector.js";
import { createApp } from "../server.js";

const url = process.env.TEST_DATABASE_URL;

const weeks = [
  { start: "2026-11-01", end: "2026-11-07" },
  { start: "2026-11-08", end: "2026-11-14" },
  { start: "2026-11-15", end: "2026-11-21" },
  { start: "2026-11-22", end: "2026-11-28" },
];
const v = (a, b, c, d) => [10, a, 10, b, 10, c, 10, d, 0, 0];
const report = (lastRiyadh) => ({
  weeks,
  total: { label: "Total", values: v(1000, 1000, 1000, 900 + lastRiyadh) },
  activities: [{ label: "Food & Beverages", key: "food-and-beverages", parent: null, values: v(1000, 1000, 1000, 900 + lastRiyadh) }],
  cities: [
    { label: "Riyadh", values: v(600, 600, 600, lastRiyadh) },
    { label: "Jeddah", values: v(400, 400, 400, 900 - 500) },
  ],
});

test("spending: storage, revisions and pages", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const db = createPool(url);
  try {
    await db.query("DROP TABLE IF EXISTS pos_revisions, pos_values, pos_reports, story_reports, articles, stories, sources CASCADE");
    await db.query(await readFile(new URL("../db/schema.sql", import.meta.url), "utf8"));
    await db.query(await readFile(new URL("../db/schema_pos.sql", import.meta.url), "utf8"));

    const client = await db.connect();
    try {
      assert.equal(await storeReport(client, "https://www.sama.gov.sa/a.pdf", report(500), "2026-11-30"), 0);
      // A later report restates the last week with a different figure: logged, newest wins.
      const revised = await storeReport(client, "https://www.sama.gov.sa/b.pdf", report(520), "2026-12-07");
      assert.equal(revised, 3, "total, activity and Riyadh changed");
      // An older report loaded afterwards (archive backfill) must not roll figures back.
      // Covers 25 Oct – 21 Nov: overlaps three stored weeks, and its 15 Nov total (1380)
      // differs from the stored one (1000), which would be a fake revision without the guard.
      const older = report(480);
      older.weeks = [{ start: "2026-10-25", end: "2026-10-31" }, ...weeks.slice(0, 3)];
      older.cities[0].values = v(600, 600, 600, 600);
      assert.equal(await storeReport(client, "https://www.sama.gov.sa/older.pdf", older, "2026-11-23"), 0, "no fake revisions");
    } finally {
      client.release();
    }
    const { rows } = await db.query(
      "SELECT tx_value FROM pos_values WHERE week_start = '2026-11-22' AND dim = 'city' AND key = 'riyadh'",
    );
    assert.equal(Number(rows[0].tx_value), 520);

    const on = http.createServer(createApp({ db, spending: true }));
    const off = http.createServer(createApp({ db, spending: false }));
    await Promise.all([new Promise((r) => on.listen(0, r)), new Promise((r) => off.listen(0, r))]);
    try {
      const base = `http://127.0.0.1:${on.address().port}`;
      const page = await fetch(`${base}/spending`);
      assert.equal(page.status, 200);
      const html = await page.text();
      assert.ok(html.includes("نبض الإنفاق"));
      assert.ok(html.includes("عدّل البنك 3 أرقام"), "the data card reports the revisions");
      assert.equal((await fetch(`${base}/spending/city/riyadh`)).status, 200);
      assert.equal((await fetch(`${base}/spending/city/nowhere`)).status, 404);
      assert.equal((await fetch(`${base}/spending/city/..%2f..%2fetc`)).status, 404);
      assert.equal((await fetch(`http://127.0.0.1:${off.address().port}/spending`)).status, 404, "hidden until enabled");
    } finally {
      on.close();
      off.close();
    }
  } finally {
    await db.end();
  }
});

test("withLock: one holder at a time, released when the run ends", { skip: !url && "TEST_DATABASE_URL not set" }, async () => {
  const { withLock } = await import("../lib/db.js");
  const db = createPool(url);
  try {
    let inner;
    const outer = await withLock(db, 991, async () => {
      inner = await withLock(db, 991, async () => "should not run");
      return "ran";
    });
    assert.deepEqual(outer, { locked: true, result: "ran" });
    assert.deepEqual(inner, { locked: false });
    assert.deepEqual(await withLock(db, 991, async () => 1), { locked: true, result: 1 }, "released afterwards");
    await assert.rejects(withLock(db, 991, async () => { throw new Error("boom"); }), /boom/);
    assert.deepEqual(await withLock(db, 991, async () => 2), { locked: true, result: 2 }, "released after a failure");
  } finally {
    await db.end();
  }
});
