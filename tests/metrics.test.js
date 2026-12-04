import test from "node:test";
import assert from "node:assert/strict";
import { cleanEvent, riyadhDay, summarize, metricsPage, countEvent } from "../lib/metrics.js";

test("metrics: only known kinds and platforms are counted", () => {
  assert.deepEqual(cleanEvent({ kind: "alert_opened", platform: "ios" }), { kind: "alert_opened", platform: "ios", outlet: "" });
  assert.deepEqual(cleanEvent({ kind: "source_clicked", platform: "web", outlet: "sabq" }), { kind: "source_clicked", platform: "web", outlet: "sabq" });
  assert.deepEqual(cleanEvent({ kind: "dev_read", platform: "ios", outlet: "ignored" }).outlet, "");
  for (const kind of ["dev_read_alert", "dev_read_story"]) {
    assert.deepEqual(cleanEvent({ kind, platform: "ios" }), { kind, platform: "ios", outlet: "" });
  }
  for (const bad of [null, {}, { kind: "alert_sent", platform: "ios" }, { kind: "dev_read", platform: "server" },
    { kind: "source_clicked", platform: "web" }, { kind: "source_clicked", platform: "web", outlet: "<x>" }]) {
    assert.equal(cleanEvent(bad), null, JSON.stringify(bad));
  }
});

test("metrics: days are Riyadh calendar days", () => {
  assert.equal(riyadhDay("2026-12-03T20:59:00Z"), "2026-12-03");
  assert.equal(riyadhDay("2026-12-03T21:00:00Z"), "2026-12-04");
});

test("metrics: the open rate is opened alerts over sent alerts", () => {
  const r = summarize([
    { day: "2026-12-03", kind: "alert_sent", platform: "ios", outlet: "", n: 8 },
    { day: "2026-12-03", kind: "alert_sent", platform: "web", outlet: "", n: 2 },
    { day: "2026-12-03", kind: "alert_opened", platform: "ios", outlet: "", n: 4 },
    { day: "2026-12-04", kind: "dev_read_story", platform: "web", outlet: "", n: 7 },
    { day: "2026-12-03", kind: "dev_read_alert", platform: "ios", outlet: "", n: 2 },
    { day: "2026-12-04", kind: "dev_read", platform: "ios", outlet: "", n: 3 },
    { day: "2026-12-04", kind: "source_clicked", platform: "web", outlet: "okaz", n: 2 },
    { day: "2026-12-04", kind: "source_clicked", platform: "ios", outlet: "sabq", n: 5 },
  ]);
  assert.deepEqual(r.days.map((d) => d.day), ["2026-12-04", "2026-12-03"]);
  assert.equal(r.days[1].open_rate, 0.4);
  assert.equal(r.days[0].open_rate, null);
  assert.deepEqual(r.total, { alert_sent: 10, alert_opened: 4, dev_read: 3, dev_read_story: 7, dev_read_alert: 2, open_rate: 0.4 });
  assert.deepEqual(r.outlets, [["sabq", 5], ["okaz", 2]]);
});

test("metrics: counting adds to the day's row", async () => {
  const calls = [];
  await countEvent({ query: async (sql, args) => calls.push(args) }, { kind: "followed", platform: "ios" }, { at: "2026-12-04T10:00:00Z" });
  await countEvent({ query: async () => assert.fail("no write for zero") }, { kind: "alert_sent", platform: "ios" }, { by: 0 });
  assert.deepEqual(calls, [["2026-12-04", "followed", "ios", "", 1]]);
});

test("metrics: the page escapes outlet names and shows the rate", () => {
  const report = summarize([
    { day: "2026-12-04", kind: "alert_sent", platform: "ios", outlet: "", n: 4 },
    { day: "2026-12-04", kind: "alert_opened", platform: "ios", outlet: "", n: 1 },
    { day: "2026-12-04", kind: "source_clicked", platform: "web", outlet: "x", n: 1 },
  ]);
  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const html = metricsPage({ report, esc, layout: ({ body }) => body, outletNames: { x: "<b>" } });
  assert.ok(html.includes("25%"));
  assert.ok(html.includes("&#60;b&#62;"));
  assert.ok(!html.includes("<b>"));
});
