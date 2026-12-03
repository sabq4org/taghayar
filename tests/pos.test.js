import test from "node:test";
import assert from "node:assert/strict";
import {
  rowsFromItems,
  parseReport,
  validateReport,
  reportRecords,
  nestActivities,
  parseWeekDate,
  parseListing,
  slug,
} from "../lib/pos.js";
import { buildDataset, overview, cities, activities, monthEndPattern, cityProfile } from "../lib/pos-analytics.js";
import { spendingPage, cityPage, money, readingSentences, weekRange } from "../lib/pos-views.js";

// A pdf.js text item at (x, y).
const it = (str, x, y) => ({ str, transform: [1, 0, 0, 1, x, y] });
const NUMX = [219, 265, 321, 367, 423, 469, 525, 571, 631, 680];
const numRow = (values, y) => values.map((v, i) => it(String(v), NUMX[i], y));
const header = (y) => [
  it("01 Nov,26 - 07 Nov,26", 219, y),
  it("08 Nov,26 - 14 Nov,26", 321, y),
  it("15 Nov,26 - 21 Nov,26", 423, y),
  it("22 Nov,26 - 28 Nov,26", 525, y),
];
// [count w1, value w1, …, count w4, value w4, count change %, value change %]
const row = (c, v) => [...c.flatMap((x, i) => [x, v[i]]), +((c[3] / c[2] - 1) * 100).toFixed(1), +((v[3] / v[2] - 1) * 100).toFixed(1)];

function fakeReport({ cityOverride } = {}) {
  const transport = row([30, 30, 30, 33], [3000, 3000, 3000, 3300]);
  const airlines = row([10, 10, 10, 11], [1000, 1000, 1000, 1100]);
  const rentals = row([20, 20, 20, 22], [2000, 2000, 2000, 2200]);
  const food = row([70, 70, 70, 77], [7000, 7000, 7000, 7700]);
  const total = row([100, 100, 100, 110], [10000, 10000, 10000, 11000]);
  const riyadh = cityOverride ?? row([60, 60, 60, 66], [6000, 6000, 6000, 6600]);
  const jeddah = row([40, 40, 40, 44], [4000, 4000, 4000, 4400]);
  const page1 = [
    it("Table 1: By Activities", 28, 869),
    ...header(825),
    ...numRow(transport, 769),
    it("Transportation", 83, 765),
    ...numRow(airlines, 746),
    it("Airlines", 95, 741),
    ...numRow(rentals, 722),
    it("Auto & Equipment Rentals", 63, 717),
    ...numRow(food, 698),
    it("Food & Beverages", 58, 693),
    ...numRow(total, 674),
    it("Total", 90, 669),
  ];
  const page2 = [
    it("Table 2.1: By Cities", 28, 869),
    ...header(825),
    it("Riyadh", 99, 769),
    it("الرياض", 130, 769),
    ...numRow(riyadh, 769),
    it("Jeddah", 99, 746),
    it("جدة", 130, 746),
    ...numRow(jeddah, 746),
    it("2", 691, 746), // a stray footnote marker beside a figure
  ];
  return [rowsFromItems(page1), rowsFromItems(page2)];
}

test("weeks, activities with parents, and cities are read from the PDF rows", () => {
  const r = parseReport(fakeReport());
  assert.deepEqual(r.weeks[3], { start: "2026-11-22", end: "2026-11-28" });
  assert.deepEqual(
    r.activities.map((a) => [a.key, a.parent]),
    [
      ["transportation", null],
      ["transportation/airlines", "transportation"],
      ["transportation/auto-and-equipment-rentals", "transportation"],
      ["food-and-beverages", null],
    ],
  );
  assert.deepEqual(r.cities.map((c) => c.label), ["Riyadh", "Jeddah"]);
  assert.equal(r.cities[1].values.length, 10, "the footnote marker is ignored");
});

test("a report that disagrees with itself is rejected", () => {
  const ok = parseReport(fakeReport());
  // validateReport also wants a realistic number of rows; check only arithmetic here.
  const arithmetic = (p) => p.filter((x) => !/only \d+/.test(x));
  assert.deepEqual(arithmetic(validateReport(ok)), []);
  const bad = parseReport(fakeReport({ cityOverride: row([60, 60, 60, 66], [6000, 6000, 6000, 6900]) }));
  assert.ok(arithmetic(validateReport(bad)).some((p) => p.startsWith("cities column 7")));
});

test("records carry Arabic names from the fixed table, not the PDF text", () => {
  const recs = reportRecords(parseReport(fakeReport()));
  assert.equal(recs.length, 4 * (1 + 4 + 2));
  assert.equal(recs.find((r) => r.key === "riyadh").labelAr, "الرياض");
  assert.equal(recs.find((r) => r.key === "transportation/airlines").labelAr, "الطيران");
});

test("helpers: dates, slugs, listing", () => {
  assert.equal(parseWeekDate("01 Nov,26"), "2026-11-01");
  assert.equal(parseWeekDate("bad"), null);
  assert.equal(slug("Restaurants & Cafés"), "restaurants-and-cafes");
  assert.equal(slug("Al-Majma'a"), "al-majma-a");
  const html = `<a href="/ar-sa/Statistics/Indices/POS/Report_28th_Nov_2026.pdf">x</a><a href="https://www.sama.gov.sa/ar-sa/Statistics/Indices/POS/Report_28th_Nov_2026.pdf">dup</a>
    javascript:RefreshPageTo(event, &quot;/ar-sa/Statistics/Indices/Pages/POS.aspx?Paged=TRUE&amp;p_ID=344&amp;PageFirstRow=11&quot;);`;
  const { reports, nextUrl } = parseListing(html);
  assert.deepEqual(reports.map((r) => r.url), ["https://www.sama.gov.sa/ar-sa/Statistics/Indices/POS/Report_28th_Nov_2026.pdf"]);
  assert.equal(nextUrl, "https://www.sama.gov.sa/ar-sa/Statistics/Indices/Pages/POS.aspx?Paged=TRUE&p_ID=344&PageFirstRow=11");
});

test("nesting needs the children to add up in every week", () => {
  const rows = [
    { label: "A", values: [10, 100, 10, 100, 10, 100, 10, 100, 0, 0] },
    { label: "B", values: [4, 40, 4, 40, 4, 40, 4, 40, 0, 0] },
    { label: "C", values: [6, 60, 6, 60, 6, 61, 6, 70, 0, 0] }, // matches week 1 only
  ];
  assert.ok(nestActivities(rows).every((r) => r.parent === null));
});

// ---------- analytics over a synthetic year ----------
function dataset() {
  const rows = [];
  const weeks = [];
  for (let i = 0; i < 9; i++) {
    const d = new Date(Date.UTC(2026, 3, 5 + i * 7));
    const e = new Date(d.getTime() + 6 * 864e5);
    weeks.push([d.toISOString().slice(0, 10), e.toISOString().slice(0, 10)]);
  }
  weeks.forEach(([s, e], i) => {
    const end = Number(s.slice(8)) >= 22;
    const total = end ? 12000 : 10000 + i * 10;
    const riyadh = Math.round(total * 0.6) + (i === 8 ? 300 : 0);
    const rest = total + (i === 8 ? 300 : 0) - riyadh;
    const add = (dim, key, label, value, count, parent = null) =>
      rows.push({ week_start: s, week_end: e, dim, key, parent, label_ar: label, tx_value: value, tx_count: count });
    add("total", "total", "الإجمالي", total + (i === 8 ? 300 : 0), 200);
    add("city", "riyadh", "الرياض", riyadh, 100);
    add("city", "others", "مدن أخرى", rest, 100);
    add("activity", "food", "الأطعمة <b>", total * 0.7 + (i === 8 ? 300 : 0), 140);
    add("activity", "fuel", "محطات الوقود", total * 0.3, 60);
  });
  return buildDataset(rows);
}

test("overview, shares and contributions are computed from stored numbers", () => {
  const ds = dataset();
  const o = overview(ds);
  assert.equal(o.week, "2026-05-31");
  assert.equal(o.weeksCount, 9);
  assert.ok(Math.abs(o.ticket - o.value / o.count) < 1e-9);
  const acts = activities(ds);
  assert.ok(Math.abs(acts.reduce((s, a) => s + a.share, 0) - 100) < 1e-6);
  const cs = cities(ds);
  const riyadh = cs.find((c) => c.key === "riyadh");
  assert.equal(riyadh.rank, 1);
  assert.equal(cs.find((c) => c.key === "others").rank, null, "the remainder is not ranked");
  const sumShare = cs.reduce((s, c) => s + (c.shareOfChange ?? 0), 0);
  assert.ok(Math.abs(sumShare - 100) < 1e-6, "city shares of the national change add to 100");
});

test("the month-end pattern is counted, not assumed", () => {
  const p = monthEndPattern(dataset());
  assert.equal(p.months, 2); // April (4 weeks) and May (5 weeks)
  assert.equal(p.peaksAtEnd, 2);
  assert.ok(p.lift > 0);
});

test("generated sentences match the numbers", () => {
  const ds = dataset();
  const o = overview(ds);
  const s = readingSentences(o, activities(ds));
  assert.ok(s[0].includes(money(o.value)));
  assert.ok(s[0].includes(weekRange(o.week, o.end)));
  assert.match(s[0], o.valueChange >= 0 ? /بزيادة/ : /بانخفاض/);
});

test("pages render, escape labels and give the waffle exactly 100 squares", () => {
  const ds = dataset();
  const html = spendingPage({ ds, meta: { latestReport: { url: "javascript:alert(1)" }, reportsCount: 3, revisions: 0 }, outlets: 12, baseUrl: "https://taghayar.com" });
  assert.ok(!html.includes("الأطعمة <b>"));
  assert.ok(html.includes("الأطعمة &lt;b&gt;"));
  assert.ok(!html.includes("javascript:"));
  const waffle = html.slice(html.indexOf('class="waffle"'), html.indexOf("</svg>", html.indexOf('class="waffle"')));
  assert.equal((waffle.match(/<rect /g) || []).length, 100);
  assert.ok(cityPage({ ds, key: "riyadh", outlets: 12, baseUrl: "x" }).includes("الرياض"));
  assert.equal(cityPage({ ds, key: "nowhere", outlets: 12, baseUrl: "x" }), null);
  assert.ok(cityProfile(ds, "riyadh").indexed.at(-1).city > 0);
});
