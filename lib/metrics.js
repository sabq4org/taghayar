// Trial measures (PRODUCT.md, «قرار التوسع»): did followers come back and read what was new?
// Daily counters, nothing per reader. Off until db/schema_metrics.sql is applied.

// What a client may report. alert_sent is counted by the server itself.
export const KINDS = new Set([
  "alert_opened", // the reader tapped a follow alert
  "dev_read", // older clients did not report where the reader marked developments as read
  "dev_read_story",
  "dev_read_alert",
  "story_opened", // a story page was opened
  "followed", // «تابع القصة»
  "source_clicked", // a link to the publisher was opened (with its outlet)
]);
const PLATFORMS = new Set(["ios", "web"]);

export async function metricsTablesReady(pool) {
  const { rows } = await pool.query(`SELECT to_regclass('public.metric_counts') IS NOT NULL AS ok`);
  return rows[0].ok === true;
}

// The Riyadh calendar day for a moment (UTC+3, no daylight saving).
export function riyadhDay(at = new Date()) {
  return new Date(new Date(at).getTime() + 3 * 3600_000).toISOString().slice(0, 10);
}

// A client event, checked. Returns null when it is not one we count.
export function cleanEvent(body) {
  if (!body || typeof body !== "object") return null;
  const kind = String(body.kind ?? "");
  const platform = String(body.platform ?? "");
  if (!KINDS.has(kind) || !PLATFORMS.has(platform)) return null;
  let outlet = "";
  if (kind === "source_clicked") {
    outlet = String(body.outlet ?? "");
    if (!/^[a-z0-9-]{1,40}$/.test(outlet)) return null;
  }
  return { kind, platform, outlet };
}

export async function countEvent(db, { kind, platform, outlet = "" }, { at = new Date(), by = 1 } = {}) {
  if (!by) return;
  await db.query(
    `INSERT INTO metric_counts (day, kind, platform, outlet, n) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (day, kind, platform, outlet) DO UPDATE SET n = metric_counts.n + EXCLUDED.n`,
    [riyadhDay(at), kind, platform, outlet, by],
  );
}

// The last `days` days, newest first, one row per day with the counts and the alert open rate.
export async function metricsReport(db, { now = new Date(), days = 30 } = {}) {
  const since = riyadhDay(new Date(new Date(now).getTime() - (days - 1) * 86_400_000));
  const { rows } = await db.query(
    `SELECT day::text AS day, kind, platform, outlet, n FROM metric_counts WHERE day >= $1 ORDER BY day DESC`,
    [since],
  );
  return summarize(rows);
}

export function summarize(rows) {
  const byDay = new Map();
  const outlets = new Map();
  for (const r of rows) {
    const d = byDay.get(r.day) ?? { day: r.day, alert_sent: 0, alert_opened: 0, dev_read: 0, dev_read_story: 0, dev_read_alert: 0, story_opened: 0, followed: 0, source_clicked: 0, ios: 0, web: 0 };
    d[r.kind] = (d[r.kind] ?? 0) + Number(r.n);
    if (r.platform === "ios" || r.platform === "web") d[r.platform] += Number(r.n);
    byDay.set(r.day, d);
    if (r.kind === "source_clicked" && r.outlet) outlets.set(r.outlet, (outlets.get(r.outlet) ?? 0) + Number(r.n));
  }
  const daysOut = [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
  for (const d of daysOut) d.open_rate = d.alert_sent ? d.alert_opened / d.alert_sent : null;
  const total = { alert_sent: 0, alert_opened: 0, dev_read: 0, dev_read_story: 0, dev_read_alert: 0 };
  for (const day of daysOut) {
    for (const kind of Object.keys(total)) total[kind] += day[kind];
  }
  total.open_rate = total.alert_sent ? total.alert_opened / total.alert_sent : null;
  return { days: daysOut, total, outlets: [...outlets].sort((a, b) => b[1] - a[1]) };
}

const pct = (x) => (x == null ? "—" : `${(x * 100).toFixed(0)}%`);

// The internal page: a table a person reads, no charts. `esc` and `layout` come from views.js.
export function metricsPage({ report, layout, esc, outletNames = {} }) {
  const { days, total, outlets } = report;
  const row = (d) =>
    `<tr><td>${esc(d.day)}</td><td>${d.alert_sent}</td><td>${d.alert_opened}</td><td>${pct(d.open_rate)}</td><td>${d.dev_read_story}</td><td>${d.dev_read_alert}</td><td>${d.dev_read}</td><td>${d.story_opened}</td><td>${d.followed}</td><td>${d.source_clicked}</td></tr>`;
  const body = `<h1>قياس التجربة</h1>
<p class="lead">معدل فتح التنبيه في آخر 30 يومًا <strong>${pct(total.open_rate)}</strong>، أي ${total.alert_opened} فتحًا من ${total.alert_sent} تنبيهًا.</p>
<p>علّم القراء التطورات كمقروءة من صفحة القصة ${total.dev_read_story} مرة، ومن التنبيه ${total.dev_read_alert} مرة. تأكيدات القراءة من إصدارات سابقة بموضع غير محدد بلغت ${total.dev_read}.</p>
<p>العدّ يومي بتوقيت الرياض، ولا يُحفظ أي شيء عن القارئ أو جهازه.</p>
<div class="table-wrap"><table><thead><tr><th>اليوم</th><th>تنبيهات أُرسلت</th><th>تنبيهات فُتحت</th><th>معدل فتح التنبيه</th><th>قرأت من القصة</th><th>قرأتها من التنبيه</th><th>قراءة غير محددة الموضع</th><th>فتح قصة</th><th>متابعة</th><th>نقرات إلى الناشر</th></tr></thead>
<tbody>${days.map(row).join("") || `<tr><td colspan="10">لا قياسات بعد.</td></tr>`}</tbody></table></div>
<h2>النقرات إلى الناشرين</h2>
<div class="table-wrap"><table><thead><tr><th>الناشر</th><th>النقرات</th></tr></thead>
<tbody>${outlets.map(([id, n]) => `<tr><td>${esc(outletNames[id] ?? id)}</td><td>${n}</td></tr>`).join("") || `<tr><td colspan="2">لا نقرات بعد.</td></tr>`}</tbody></table></div>`;
  return layout({ title: "قياس التجربة | وش تغيّر؟", description: "قياس داخلي", body, outlets: 0, active: "", noindex: true, styles: ["/static/spending.css"] });
}
