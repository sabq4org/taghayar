// Pure calculations over stored SAMA POS weeks. No I/O; every sentence the page
// shows is built from these numbers by templates in pos-views.js.
//
// Units as stored: tx_value in thousands of riyals, tx_count in thousands of
// transactions, so value / count is riyals per transaction.

const day = (iso) => Number(String(iso).slice(8, 10));
const month = (iso) => String(iso).slice(0, 7);
export const pct = (cur, prev) => (prev ? (cur / prev - 1) * 100 : null);

// rows: [{ week_start, week_end, dim, key, parent, label_ar, tx_count, tx_value }]
export function buildDataset(rows) {
  const weeks = [...new Set(rows.map((r) => iso(r.week_start)))].sort();
  const series = new Map(); // "dim:key" -> Map(week -> row)
  const meta = new Map();
  for (const r of rows) {
    const id = `${r.dim}:${r.key}`;
    if (!series.has(id)) series.set(id, new Map());
    const w = iso(r.week_start);
    series.get(id).set(w, { week: w, end: iso(r.week_end), value: Number(r.tx_value), count: Number(r.tx_count) });
    meta.set(id, { dim: r.dim, key: r.key, parent: r.parent ?? null, label: r.label_ar });
  }
  return { weeks, series, meta };
}

function iso(d) {
  return d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10);
}

export function point(ds, id, week) {
  return ds.series.get(id)?.get(week) ?? null;
}

export function line(ds, id) {
  return ds.weeks.map((w) => point(ds, id, w));
}

export const ticket = (p) => (p && p.count ? p.value / p.count : null);

// Headline figures for the latest week, with the trailing context.
export function overview(ds) {
  const last = ds.weeks.at(-1);
  const prev = ds.weeks.at(-2);
  const cur = point(ds, "total:total", last);
  const before = point(ds, "total:total", prev);
  const all = line(ds, "total:total").filter(Boolean);
  const sorted = [...all].sort((a, b) => b.value - a.value);
  const rank = sorted.findIndex((p) => p.week === last) + 1;
  const trailing = all.slice(-9, -1);
  const trailingAvg = trailing.reduce((s, p) => s + p.value, 0) / (trailing.length || 1);
  return {
    week: last,
    end: cur.end,
    prevWeek: prev,
    value: cur.value,
    count: cur.count,
    ticket: ticket(cur),
    prevValue: before?.value ?? null,
    prevCount: before?.count ?? null,
    prevTicket: ticket(before),
    valueChange: pct(cur.value, before?.value),
    countChange: pct(cur.count, before?.count),
    ticketChange: pct(ticket(cur), ticket(before)),
    rank,
    weeksCount: all.length,
    firstWeek: all[0].week,
    vsTrailing: pct(cur.value, trailingAvg),
    trailingWeeks: trailing.length,
  };
}

// The children of a parent sum to it, so shares and contributions use top-level rows only.
export function activities(ds, week = ds.weeks.at(-1)) {
  const prev = ds.weeks[ds.weeks.indexOf(week) - 1];
  const total = point(ds, "total:total", week);
  const out = [];
  for (const [id, m] of ds.meta) {
    if (m.dim !== "activity" || m.parent) continue;
    const cur = point(ds, id, week);
    if (!cur) continue;
    const before = prev ? point(ds, id, prev) : null;
    out.push({
      id,
      key: m.key,
      label: m.label,
      value: cur.value,
      count: cur.count,
      ticket: ticket(cur),
      change: pct(cur.value, before?.value),
      delta: before ? cur.value - before.value : null,
      share: (cur.value / total.value) * 100,
    });
  }
  return out.sort((a, b) => b.value - a.value);
}

export function cities(ds, week = ds.weeks.at(-1)) {
  const idx = ds.weeks.indexOf(week);
  const prev = ds.weeks[idx - 1];
  const total = point(ds, "total:total", week);
  const totalBefore = prev ? point(ds, "total:total", prev) : null;
  const nationalDelta = totalBefore ? total.value - totalBefore.value : null;
  const list = [];
  for (const [id, m] of ds.meta) {
    if (m.dim !== "city") continue;
    const cur = point(ds, id, week);
    if (!cur) continue;
    const before = prev ? point(ds, id, prev) : null;
    const delta = before ? cur.value - before.value : null;
    list.push({
      id,
      key: m.key,
      label: m.label,
      other: m.key === "others",
      value: cur.value,
      count: cur.count,
      ticket: ticket(cur),
      change: pct(cur.value, before?.value),
      delta,
      shareOfChange: nationalDelta && delta !== null ? (delta / nationalDelta) * 100 : null,
      share: (cur.value / total.value) * 100,
      trend: ds.weeks.slice(Math.max(0, idx - 11), idx + 1).map((w) => point(ds, id, w)?.value ?? null),
    });
  }
  list.sort((a, b) => b.value - a.value);
  // Rank among named cities ("Others" is a remainder, not a city).
  let r = 0;
  for (const c of list) c.rank = c.other ? null : ++r;
  if (prev) {
    const prevOrder = list
      .filter((c) => !c.other)
      .map((c) => ({ key: c.key, v: point(ds, c.id, prev)?.value ?? -1 }))
      .sort((a, b) => b.v - a.v)
      .map((c) => c.key);
    for (const c of list) if (!c.other) c.prevRank = prevOrder.indexOf(c.key) + 1;
  }
  return list;
}

// Does the last week of each month carry the month's peak? Counted, not assumed.
// A week belongs to the month it starts in; only months with four or more weeks count.
export function monthEndPattern(ds) {
  const byMonth = new Map();
  for (const p of line(ds, "total:total").filter(Boolean)) {
    const m = month(p.week);
    if (!byMonth.has(m)) byMonth.set(m, []);
    byMonth.get(m).push(p);
  }
  let months = 0;
  let peaksAtEnd = 0;
  const endWeeks = new Set();
  const endValues = [];
  const otherValues = [];
  for (const [, weeks] of byMonth) {
    for (const p of weeks) (day(p.week) >= 22 ? endValues : otherValues).push(p.value);
    for (const p of weeks) if (day(p.week) >= 22) endWeeks.add(p.week);
    if (weeks.length < 4) continue;
    months++;
    const top = weeks.reduce((a, b) => (b.value > a.value ? b : a));
    if (day(top.week) >= 22) peaksAtEnd++;
  }
  const avg = (xs) => xs.reduce((s, x) => s + x, 0) / (xs.length || 1);
  return {
    months,
    peaksAtEnd,
    endWeeks,
    lift: endValues.length && otherValues.length ? pct(avg(endValues), avg(otherValues)) : null,
  };
}

export function cityProfile(ds, key) {
  const id = `city:${key}`;
  if (!ds.series.has(id)) return null;
  const list = cities(ds);
  const now = list.find((c) => c.key === key);
  const pts = line(ds, id);
  const national = line(ds, "total:total");
  // Weekly spending swings with the month (payday weeks run ~17% higher), so growth
  // is compared on 4-week moving averages, each indexed to 100 at its first window.
  const roll = (arr, i) => {
    if (i < 3) return null;
    const w = arr.slice(i - 3, i + 1);
    return w.every(Boolean) ? w.reduce((s, p) => s + p.value, 0) / 4 : null;
  };
  // A city with fewer than four consecutive weeks has no growth line yet.
  const first = ds.weeks.findIndex((w, i) => roll(pts, i) !== null && roll(national, i) !== null);
  const base = first >= 0 ? roll(pts, first) : null;
  const nbase = first >= 0 ? roll(national, first) : null;
  const indexed = ds.weeks.map((w, i) => {
    const c = roll(pts, i);
    const n = roll(national, i);
    return {
      week: w,
      city: c !== null && base ? (c / base) * 100 : null,
      national: n !== null && nbase ? (n / nbase) * 100 : null,
      value: pts[i]?.value ?? null,
      end: pts[i]?.end ?? null,
      ticket: ticket(pts[i]),
    };
  });
  const firstWindow = first >= 0 ? { start: ds.weeks[first - 3], end: point(ds, "total:total", ds.weeks[first])?.end ?? null } : null;
  const lastWindow = { start: ds.weeks.at(-4), end: point(ds, "total:total", ds.weeks.at(-1))?.end ?? null };
  const valid = pts.filter(Boolean);
  const best = valid.reduce((a, b) => (b.value > a.value ? b : a));
  const worst = valid.reduce((a, b) => (b.value < a.value ? b : a));
  const nationalTicket = ticket(national.at(-1));
  return {
    ...now,
    indexed,
    firstWindow,
    lastWindow,
    best,
    worst,
    weeksCount: valid.length,
    nationalTicket,
    citiesCount: list.filter((c) => !c.other).length,
  };
}
