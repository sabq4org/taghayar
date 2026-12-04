// «نبض الإنفاق» pages. Every figure comes from pos-analytics; every sentence is a
// template over those figures. Charts are server-rendered SVG (no inline styles: CSP).
import { esc, num, layout, counted } from "./views.js";
import { overview, activities, cities, monthEndPattern, cityProfile, line, pct } from "./pos-analytics.js";

// ---------- number formatting (inputs in thousands) ----------
const fmt = (n, digits = 1) =>
  new Intl.NumberFormat("ar-SA-u-nu-latn", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);

export function money(k) {
  const a = Math.abs(k);
  if (a >= 1e6) return `${fmt(k / 1e6, 1)} مليار ريال`;
  if (a >= 1e3) return `${fmt(k / 1e3, a >= 1e5 ? 0 : 1)} مليون ريال`;
  return `${fmt(k, 0)} ألف ريال`;
}
export function moneyShort(k) {
  const a = Math.abs(k);
  if (a >= 1e6) return `${fmt(k / 1e6, 1)} مليار`;
  if (a >= 1e3) return `${fmt(k / 1e3, a >= 1e5 ? 0 : 1)} مليون`;
  return `${fmt(k, 0)} ألف`;
}
export function txCount(k) {
  return k >= 1e3 ? `${fmt(k / 1e3, 1)} مليون عملية` : `${fmt(k, 0)} ألف عملية`;
}
export const riyals = (r) => `${fmt(r, 1)} ريال`;

// Direction shown by sign and arrow as well as colour.
export function change(p, { suffix = "" } = {}) {
  if (p === null || p === undefined || Number.isNaN(p)) return "";
  const flat = Math.abs(p) < 0.05;
  const cls = flat ? "flat" : p > 0 ? "up" : "down";
  const arrow = flat ? "" : p > 0 ? "▲ " : "▼ ";
  return `<span class="chg ${cls}"><bdi>${arrow}${fmt(Math.abs(p), 1)}%</bdi>${suffix}</span>`;
}
// The sign and digits sit in an LTR island so "+" stays attached to the number.
function signedMoney(k) {
  const [n, ...unit] = moneyShort(Math.abs(k)).split(" ");
  const sign = k > 0 ? "+" : k < 0 ? "−" : "";
  return `<bdi dir="ltr">${sign}${esc(n)}</bdi> ${esc(unit.join(" "))}`;
}

const AR_MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const parts = (iso) => ({ y: Number(iso.slice(0, 4)), m: Number(iso.slice(5, 7)) - 1, d: Number(iso.slice(8, 10)) });
export function weekRange(start, end) {
  const a = parts(start);
  const b = parts(end);
  // Years print without a thousands separator.
  if (a.m === b.m) return `${a.d}–${b.d} ${AR_MONTHS[b.m]} ${b.y}`;
  return `${a.d} ${AR_MONTHS[a.m]} – ${b.d} ${AR_MONTHS[b.m]} ${b.y}`;
}
const dayMonth = (iso) => `${num(parts(iso).d)} ${AR_MONTHS[parts(iso).m]}`;
const weeksText = (n) => counted(n, ["أسبوع واحد", "أسبوعين", "أسابيع", "أسبوعًا"]);
const monthsText = (n) => counted(n, ["شهر واحد", "شهرين", "أشهر", "شهرًا"]);
const citiesText = (n) => counted(n, ["مدينة واحدة", "مدينتين", "مدن", "مدينة"]);
const ORDINALS = ["", "الأول", "الثاني", "الثالث", "الرابع", "الخامس", "السادس", "السابع", "الثامن", "التاسع", "العاشر"];
const ordinal = (n) => (n <= 10 ? ORDINALS[n] : `رقم ${num(n)}`);

// ---------- generated sentences ----------
export function readingSentences(o, acts) {
  const out = [];
  const dir = o.valueChange >= 0 ? "بزيادة" : "بانخفاض";
  out.push(
    `دُفع عبر أجهزة نقاط البيع ${money(o.value)} في أسبوع ${weekRange(o.week, o.end)}، ${dir} ${fmt(Math.abs(o.valueChange), 1)}% عن الأسبوع السابق.`,
  );
  // Describe the average ticket by its own direction, then state both changes as numbers,
  // so the sentence stays true whichever way value and count moved.
  if (o.ticketChange !== null && Math.abs(o.ticketChange) >= 0.5) {
    const dirWord = o.ticketChange > 0 ? "ارتفع" : "انخفض";
    const v = `قيمة المدفوعات ${o.valueChange >= 0 ? "زادت" : "نقصت"} ${fmt(Math.abs(o.valueChange), 1)}%`;
    const c = `${o.countChange >= 0 ? "زاد" : "نقص"} عددها ${fmt(Math.abs(o.countChange), 1)}%`;
    out.push(`${dirWord} متوسط قيمة العملية الواحدة من ${riyals(o.prevTicket)} إلى ${riyals(o.ticket)}، لأن ${v} بينما ${c}.`);
  } else {
    out.push(`بقي متوسط قيمة العملية الواحدة قرب ${riyals(o.ticket)}.`);
  }
  const movers = acts.filter((a) => a.delta !== null).sort((a, b) => b.delta - a.delta);
  const up = movers[0];
  const down = movers.at(-1);
  if (up && up.delta > 0) {
    let s = `أكبر إضافة بالريال جاءت من ${up.label} (زيادة ${moneyShort(up.delta)} ريال)`;
    if (down && down.delta < 0) s += `، وأكبر تراجع من ${down.label} (نقص ${moneyShort(Math.abs(down.delta))} ريال)`;
    out.push(`${s}.`);
  }
  return out;
}

// ---------- charts ----------
const W = 720;

function trendChart(ds, pattern) {
  const pts = line(ds, "total:total").filter(Boolean);
  const H = 220;
  const top = 18;
  const bottom = 30;
  const gutter = 70; // right-hand strip for the axis labels
  const plot = W - gutter;
  const max = Math.max(...pts.map((p) => p.value)) * 1.08;
  const step = plot / pts.length;
  const bw = Math.max(4, step - 4);
  const y = (v) => top + (H - top - bottom) * (1 - v / max);
  const gridVals = [5e6, 10e6, 15e6].filter((v) => v < max);
  // RTL: the oldest week sits next to the axis on the right.
  const left = (i) => plot - (i + 1) * step;
  const bars = pts
    .map((p, i) => {
      const x = left(i) + (step - bw) / 2;
      const isEnd = pattern.endWeeks.has(p.week);
      const isLast = i === pts.length - 1;
      const yy = y(p.value);
      const h = H - bottom - yy;
      return `<g class="bar${isEnd ? " end" : ""}${isLast ? " last" : ""}"><title>${esc(`${weekRange(p.week, p.end)}: ${money(p.value)}`)}</title>
<rect x="${x.toFixed(1)}" y="${yy.toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3"/>
<rect class="hit" x="${left(i).toFixed(1)}" y="${top}" width="${step.toFixed(1)}" height="${H - top - bottom}"/></g>`;
    })
    .join("");
  const months = [];
  pts.forEach((p, i) => {
    const prev = pts[i - 1];
    if (!prev || prev.week.slice(5, 7) !== p.week.slice(5, 7)) {
      months.push(`<text x="${(left(i) + step / 2).toFixed(1)}" y="${H - 10}" class="axis" text-anchor="middle">${esc(AR_MONTHS[parts(p.week).m])}</text>`);
    }
  });
  const grid = gridVals
    .map((v) => `<line x1="0" x2="${plot}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="grid"/><text x="${W - 2}" y="${(y(v) + 4).toFixed(1)}" class="axis" text-anchor="end">${esc(moneyShort(v))}</text>`)
    .join("");
  const last = pts.at(-1);
  const callout = `<text x="${(left(pts.length - 1) + 2).toFixed(1)}" y="${(y(last.value) - 6).toFixed(1)}" class="callout" text-anchor="start">${esc(moneyShort(last.value))}</text>`;
  return `<svg class="chart" direction="ltr" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`إجمالي الإنفاق الأسبوعي عبر نقاط البيع، ${weeksText(pts.length)}`)}">${grid}${bars}${months.join("")}<line x1="0" x2="${plot}" y1="${H - bottom}" y2="${H - bottom}" class="base"/>${callout}</svg>`;
}

// 10×10 grid: each square is one riyal of every hundred.
const WAFFLE_SLOTS = 6;
function waffle(acts) {
  const named = acts.filter((a) => a.key !== "others").slice(0, WAFFLE_SLOTS);
  const rest = 100 - named.reduce((s, a) => s + a.share, 0);
  const groups = [...named.map((a, i) => ({ label: a.label, share: a.share, cls: `s${i + 1}` })), { label: "بقية الأنشطة", share: rest, cls: "s0" }];
  // Largest-remainder rounding so the squares add up to exactly 100.
  const floors = groups.map((g) => Math.floor(g.share));
  let left = 100 - floors.reduce((s, x) => s + x, 0);
  groups
    .map((g, i) => ({ i, r: g.share - floors[i] }))
    .sort((a, b) => b.r - a.r)
    .forEach(({ i }) => {
      if (left > 0) {
        floors[i]++;
        left--;
      }
    });
  const cells = [];
  groups.forEach((g, gi) => {
    for (let k = 0; k < floors[gi]; k++) cells.push(g);
  });
  const size = 22;
  const gap = 3;
  const squares = cells
    .map((g, i) => {
      const col = i % 10;
      const row = Math.floor(i / 10);
      const x = (9 - col) * (size + gap); // fill right to left
      return `<rect x="${x}" y="${row * (size + gap)}" width="${size}" height="${size}" rx="3" class="${g.cls}"><title>${esc(`${g.label}: ${fmt(g.share, 1)} ريال من كل 100`)}</title></rect>`;
    })
    .join("");
  const total = 10 * (size + gap) - gap;
  const legend = groups
    .map((g, gi) => `<li><span class="sw ${g.cls}" aria-hidden="true"></span><span class="lbl">${esc(g.label)}</span><b>${esc(fmt(g.share, 1))}</b> <small>ريال</small></li>`)
    .join("");
  return `<div class="waffle"><svg viewBox="0 0 ${total} ${total}" width="${total}" height="${total}" role="img" aria-label="توزيع كل 100 ريال على الأنشطة">${squares}</svg><ul class="legend">${legend}</ul></div>`;
}

function contributions(acts) {
  const rows = acts.filter((a) => a.delta !== null).sort((a, b) => b.delta - a.delta);
  const max = Math.max(...rows.map((a) => Math.abs(a.delta)), 1);
  return `<ol class="contrib">${rows
    .map((a) => {
      const w = (Math.abs(a.delta) / max) * 100;
      return `<li><span class="lbl">${esc(a.label)}</span><span class="track"><svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect x="${(100 - w).toFixed(1)}" width="${w.toFixed(1)}" height="10" rx="2" class="${a.delta >= 0 ? "up" : "down"}"/></svg></span><span class="val">${signedMoney(a.delta)} ${change(a.change)}</span></li>`;
    })
    .join("")}</ol>`;
}

function sparkline(values) {
  const vs = values.filter((v) => v !== null);
  if (vs.length < 2) return "";
  const min = Math.min(...vs);
  const max = Math.max(...vs);
  const w = 90;
  const h = 24;
  const n = values.length;
  const pts = values
    .map((v, i) => (v === null ? null : `${(w - (i / (n - 1)) * w).toFixed(1)},${(h - 2 - ((v - min) / (max - min || 1)) * (h - 4)).toFixed(1)}`))
    .filter(Boolean);
  const [lx, ly] = pts.at(-1).split(",");
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true"><polyline points="${pts.join(" ")}"/><circle cx="${lx}" cy="${ly}" r="2.5"/></svg>`;
}

function cityTable(list, o) {
  const named = list.filter((c) => !c.other);
  const other = list.find((c) => c.other);
  const maxShare = Math.max(...named.map((c) => Math.abs(c.shareOfChange ?? 0)), 1);
  const row = (c) => {
    const w = Math.abs(c.shareOfChange ?? 0) / maxShare * 100;
    const moved = c.prevRank && c.rank ? c.prevRank - c.rank : 0;
    return `<tr>
  <td class="rk">${c.rank ? esc(num(c.rank)) : ""}${moved ? `<small class="${moved > 0 ? "up" : "down"}"><bdi>${moved > 0 ? "▲" : "▼"}${esc(num(Math.abs(moved)))}</bdi></small>` : ""}</td>
  <th scope="row">${c.other ? esc(c.label) : `<a href="/spending/city/${esc(c.key)}">${esc(c.label)}</a>`}</th>
  <td class="num">${esc(moneyShort(c.value))}</td>
  <td class="num">${change(c.change)}</td>
  <td class="bar-cell"><span>${c.shareOfChange === null ? "" : `<bdi>${esc(fmt(c.shareOfChange, 1))}%</bdi>`}</span><svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect x="${(100 - w).toFixed(1)}" width="${w.toFixed(1)}" height="8" rx="2" class="${(c.delta ?? 0) >= 0 ? "up" : "down"}"/></svg></td>
  <td class="num">${esc(fmt(c.ticket, 0))}</td>
  <td class="sp">${sparkline(c.trend)}</td>
</tr>`;
  };
  const head = `<thead><tr><th scope="col">#</th><th scope="col">المدينة</th><th scope="col">الإنفاق</th><th scope="col">التغير</th><th scope="col">نصيبها من تغيّر المملكة</th><th scope="col">متوسط العملية <small>ريال</small></th><th scope="col">آخر 12 أسبوعًا</th></tr></thead>`;
  return `<div class="table-wrap"><table class="cities">${head}<tbody>${named.slice(0, 15).map(row).join("")}</tbody></table></div>
<details class="more-cities"><summary>بقية المدن (${esc(citiesText(named.length - 15))}) ومجموع المدن غير المدرجة</summary>
<div class="table-wrap"><table class="cities">${head}<tbody>${named.slice(15).map(row).join("")}${other ? row(other) : ""}</tbody></table></div></details>
<p class="note">نصيب المدينة من تغيّر المملكة = تغيّر إنفاق المدينة بالريال ÷ تغيّر الإجمالي الوطني بالريال. متوسط العملية = القيمة ÷ عدد العمليات. المتوسط الوطني هذا الأسبوع ${esc(riyals(o.ticket))}.</p>`;
}

function highlights(list, o) {
  const named = list.filter((c) => !c.other && c.delta !== null);
  const cards = [];
  // In a week where spending fell, the "biggest addition" may not exist; say what did happen.
  const byDelta = [...named].sort((a, b) => b.delta - a.delta);
  const top = byDelta[0];
  const bottom = byDelta.at(-1);
  if (top && top.delta > 0) {
    cards.push(`<div class="hl"><small>أكبر إضافة بالريال</small><strong>${esc(top.label)}</strong><span>${signedMoney(top.delta)} ريال${top.shareOfChange !== null && top.shareOfChange > 0 ? `، أي <bdi>${esc(fmt(top.shareOfChange, 1))}%</bdi> من تغيّر المملكة` : ""}</span></div>`);
  } else if (bottom && bottom.delta < 0) {
    cards.push(`<div class="hl"><small>أكبر تراجع بالريال</small><strong>${esc(bottom.label)}</strong><span>${signedMoney(bottom.delta)} ريال</span></div>`);
  }
  // Growth only among cities spending at least 100 million a week, so tiny bases don't win.
  const large = named.filter((c) => c.value >= 1e5 && c.change !== null);
  const byChange = [...large].sort((a, b) => b.change - a.change);
  if (byChange[0] && byChange[0].change > 0) {
    cards.push(`<div class="hl"><small>أسرع نمو بين المدن الكبيرة</small><strong>${esc(byChange[0].label)}</strong><span>${change(byChange[0].change)} عن الأسبوع السابق</span><em>بين المدن التي يتجاوز إنفاقها 100 مليون ريال أسبوعيًا</em></div>`);
  } else if (byChange[0]) {
    cards.push(`<div class="hl"><small>أقل تراجع بين المدن الكبيرة</small><strong>${esc(byChange[0].label)}</strong><span>${change(byChange[0].change)} عن الأسبوع السابق</span><em>بين المدن التي يتجاوز إنفاقها 100 مليون ريال أسبوعيًا</em></div>`);
  }
  const priciest = [...large].sort((a, b) => b.ticket - a.ticket)[0];
  if (priciest) {
    cards.push(`<div class="hl"><small>أعلى متوسط لقيمة العملية</small><strong>${esc(priciest.label)}</strong><span>${esc(riyals(priciest.ticket))} مقابل ${esc(riyals(o.ticket))} للمملكة</span><em>بين المدن نفسها</em></div>`);
  }
  return `<div class="highlights">${cards.join("")}</div>`;
}

function dataCard({ latestReport, reportsCount, revisions, weeksCount, firstWeek, lastWeek }) {
  const href = latestReport?.url?.startsWith("https://") ? latestReport.url : "";
  return `<section class="box datacard" aria-labelledby="dc-title">
  <h2 id="dc-title">بطاقة البيانات</h2>
  <dl>
    <div><dt>المصدر</dt><dd>البنك المركزي السعودي، تقرير «عمليات نقاط البيع الأسبوعية»${href ? ` / <a href="${esc(href)}" target="_blank" rel="noopener noreferrer">آخر تقرير ↗</a>` : ""}</dd></div>
    <div><dt>ما يقيسه</dt><dd>قيمة وعدد المدفوعات الإلكترونية عبر أجهزة نقاط البيع، حسب النشاط والمدينة. لا يدخل فيه ما يُدفع نقدًا أو خارج هذه الأجهزة.</dd></div>
    <div><dt>الفترة</dt><dd>${esc(weeksText(weeksCount))}، من ${esc(dayMonth(firstWeek))} حتى ${esc(weekRange(lastWeek.week, lastWeek.end))}. كل أسبوع من الأحد إلى السبت.</dd></div>
    <div><dt>الوحدات</dt><dd>يُنشر الرقم بآلاف الريالات وآلاف العمليات، ونقرّبه هنا إلى الملايين والمليارات.</dd></div>
    <div><dt>المراجعات</dt><dd>كل تقرير يعيد نشر الأسابيع الثلاثة السابقة. ${revisions ? `عدّل البنك ${esc(counted(revisions, ["رقمًا واحدًا", "رقمين", "أرقام", "رقمًا"]))} في تقارير لاحقة، ونعرض أحدث قيمة.` : `قارنّا ${esc(num(reportsCount))} تقريرًا متداخلًا، ولم يتغير فيها أي رقم منشور سابقًا.`}</dd></div>
    <div><dt>التحقق</dt><dd>لا نقبل تقريرًا إلا إذا ساوى مجموع المدن ومجموع الأنشطة فيه الإجمالي، وطابقت نسب التغير المنشورة حسابنا.</dd></div>
  </dl>
</section>`;
}

const STYLES = ["/static/spending.css"];

export function spendingPage({ ds, meta, outlets, baseUrl }) {
  const o = overview(ds);
  const acts = activities(ds);
  const list = cities(ds);
  const pattern = monthEndPattern(ds);
  const sentences = readingSentences(o, acts);
  const rankText =
    o.rank === 1 ? `الأعلى بين ${weeksText(o.weeksCount)}` : `${ordinal(o.rank)} بين ${weeksText(o.weeksCount)}`;
  const patternText =
    pattern.months >= 3 && pattern.peaksAtEnd >= pattern.months - 1
      ? `<p class="pattern"><b>نمط يتكرر:</b> في ${esc(num(pattern.peaksAtEnd))} من ${esc(monthsText(pattern.months))} كان أعلى أسبوع إنفاق هو الأسبوع الأخير من الشهر، وهي الفترة التي تُصرف فيها رواتب موظفي الدولة يوم 27. متوسط هذه الأسابيع أعلى بـ<bdi>${esc(fmt(pattern.lift, 1))}%</bdi> من بقية الأسابيع.</p>`
      : "";
  const body = `<div class="sp-head">
  <h1>نبض الإنفاق</h1>
  <p class="lead">كيف يتحرك الإنفاق عبر نقاط البيع في مدن المملكة، أسبوعًا بأسبوع، من تقارير البنك المركزي السعودي.</p>
</div>
<section class="pulse-hero" data-spending-week="${esc(o.week)}" aria-labelledby="hero-title">
  <div class="ph-main">
    <div class="ph-label" id="hero-title">أسبوع ${esc(weekRange(o.week, o.end))} <span class="tag" data-new-week hidden>أسبوع جديد منذ زيارتك</span></div>
    <strong class="ph-value">${esc(money(o.value))}</strong>
    <div class="ph-change">${change(o.valueChange)} <span>عن الأسبوع السابق</span></div>
    <div class="ph-reading">${sentences.map((s) => `<p>${esc(s)}</p>`).join("")}</div>
  </div>
  <div class="ph-stats">
    <div><small>عدد العمليات</small><b>${esc(txCount(o.count))}</b>${change(o.countChange)}</div>
    <div><small>متوسط قيمة العملية</small><b>${esc(riyals(o.ticket))}</b><span>كان ${esc(riyals(o.prevTicket))}</span></div>
    <div><small>ترتيب الأسبوع</small><b>${esc(rankText)}</b><span>${o.vsTrailing === null ? "" : `${change(o.vsTrailing)} عن متوسط آخر ${esc(num(o.trailingWeeks))} أسابيع`}</span></div>
  </div>
</section>

<section class="panel-s" aria-labelledby="trend-title">
  <div class="sec-head"><h2 id="trend-title">الإنفاق أسبوعًا بأسبوع</h2>
  <ul class="key"><li><span class="sw end" aria-hidden="true"></span>الأسبوع الأخير من الشهر</li><li><span class="sw other" aria-hidden="true"></span>بقية الأسابيع</li></ul></div>
  ${trendChart(ds, pattern)}
  ${patternText}
  <details class="as-table"><summary>عرض الأرقام في جدول</summary><div class="table-wrap"><table><thead><tr><th>الأسبوع</th><th>الإنفاق</th><th>العمليات</th><th>متوسط العملية</th></tr></thead><tbody>${line(ds, "total:total")
    .filter(Boolean)
    .reverse()
    .map((p) => `<tr><td>${esc(weekRange(p.week, p.end))}</td><td>${esc(money(p.value))}</td><td>${esc(txCount(p.count))}</td><td>${esc(riyals(p.value / p.count))}</td></tr>`)
    .join("")}</tbody></table></div></details>
</section>

<div class="two-col">
  <section class="panel-s" aria-labelledby="waffle-title"><h2 id="waffle-title">أين يذهب كل 100 ريال؟</h2>
    <p class="sub">توزيع إنفاق الأسبوع على الأنشطة. كل مربع ريال واحد.</p>${waffle(acts)}</section>
  <section class="panel-s" aria-labelledby="contrib-title"><h2 id="contrib-title">من صنع التغيّر؟</h2>
    <p class="sub">تغيّر إنفاق كل نشاط بالريال عن الأسبوع السابق، مرتبًا من الأكبر إضافة إلى الأكبر تراجعًا.</p>${contributions(acts)}</section>
</div>

<section class="panel-s" aria-labelledby="cities-title">
  <h2 id="cities-title">أين تحرّك الإنفاق؟</h2>
  ${highlights(list, o)}
  ${cityTable(list, o)}
</section>

${dataCard({ ...meta, weeksCount: o.weeksCount, firstWeek: o.firstWeek, lastWeek: { week: o.week, end: o.end } })}`;
  return layout({
    title: "نبض الإنفاق | وش تغيّر؟",
    description: `${weekRange(o.week, o.end)}: ${money(o.value)} عبر نقاط البيع، ${o.valueChange >= 0 ? "بزيادة" : "بانخفاض"} ${fmt(Math.abs(o.valueChange), 1)}% عن الأسبوع السابق.`,
    body,
    outlets,
    active: "spending",
    canonical: `${baseUrl}/spending`,
    styles: STYLES,
    structured: datasetLd({ o, meta, baseUrl }),
  });
}

// schema.org Dataset, so the weekly series can surface in dataset search. Only facts
// the stored reports carry: who publishes them, which weeks, which report.
function datasetLd({ o, meta, baseUrl }) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  const report = meta?.latestReport?.url?.startsWith("https://") ? meta.latestReport.url : null;
  return {
    "@context": "https://schema.org",
    "@type": "Dataset",
    name: "نبض الإنفاق: عمليات نقاط البيع الأسبوعية في السعودية",
    description:
      "قيمة وعدد عمليات نقاط البيع في المملكة العربية السعودية أسبوعًا بأسبوع، موزعة على المدن والأنشطة، من تقرير البنك المركزي السعودي الأسبوعي «عمليات نقاط البيع».",
    url: `${base}/spending`,
    inLanguage: "ar",
    isAccessibleForFree: true,
    dateModified: o.end,
    keywords: ["نقاط البيع", "البنك المركزي السعودي", "الإنفاق الاستهلاكي", "السعودية", "ساما"],
    creator: { "@type": "Organization", name: "البنك المركزي السعودي" },
    temporalCoverage: `${o.firstWeek}/${o.end}`,
    spatialCoverage: { "@type": "Place", name: "المملكة العربية السعودية" },
    ...(report ? { isBasedOn: report } : {}),
  };
}

// City pages that render, for the sitemap. "Others" is a remainder, not a city.
export function cityKeys(ds) {
  return [...ds.meta.values()]
    .filter((m) => m.dim === "city" && m.key !== "others" && cityProfile(ds, m.key))
    .map((m) => m.key);
}

function indexChart(profile) {
  const pts = profile.indexed.filter((p) => p.city !== null && p.national !== null);
  const H = 230;
  const top = 16;
  const bottom = 28;
  const vals = pts.flatMap((p) => [p.city, p.national]);
  const min = Math.min(...vals, 100) * 0.97;
  const max = Math.max(...vals, 100) * 1.03;
  const gutter = 44;
  const step = (W - gutter) / Math.max(1, pts.length - 1);
  const x = (i) => W - gutter - i * step;
  const y = (v) => top + (H - top - bottom) * (1 - (v - min) / (max - min));
  const path = (k) => pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(" ");
  const months = [];
  pts.forEach((p, i) => {
    if (i && pts[i - 1].week.slice(5, 7) !== p.week.slice(5, 7)) {
      months.push(`<text x="${x(i).toFixed(1)}" y="${H - 8}" class="axis" text-anchor="middle">${esc(AR_MONTHS[parts(p.week).m])}</text>`);
    }
  });
  const dots = pts
    .map((p, i) => `<g><title>${esc(`${dayMonth(p.week)}: ${profile.label} ${fmt(p.city, 0)} / المملكة ${fmt(p.national, 0)}`)}</title><rect class="hit" x="${(x(i) - step / 2).toFixed(1)}" y="${top}" width="${step.toFixed(1)}" height="${H - top - bottom}"/></g>`)
    .join("");
  const last = pts.at(-1);
  return `<svg class="chart" direction="ltr" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`نمو إنفاق ${profile.label} مقارنة بالمملكة، مؤشر 100 = أول أربعة أسابيع`)}">
<line x1="0" x2="${W - gutter}" y1="${y(100).toFixed(1)}" y2="${y(100).toFixed(1)}" class="grid"/><text x="${W - 2}" y="${(y(100) + 4).toFixed(1)}" class="axis" text-anchor="end">100</text>
<path d="${path("national")}" class="ln national"/><path d="${path("city")}" class="ln city"/>
<circle cx="${x(pts.length - 1).toFixed(1)}" cy="${y(last.city).toFixed(1)}" r="4" class="pt city"/>
<circle cx="${x(pts.length - 1).toFixed(1)}" cy="${y(last.national).toFixed(1)}" r="4" class="pt national"/>
${months.join("")}${dots}</svg>`;
}

export function cityPage({ ds, key, outlets, baseUrl }) {
  // "Others" is SAMA's remainder of unlisted cities, not a city with a rank.
  if (key === "others") return null;
  const p = cityProfile(ds, key);
  if (!p) return null;
  const o = overview(ds);
  const lastIdx = p.indexed.length - 1;
  const hasGrowth = Boolean(p.firstWindow) && p.indexed[lastIdx].city !== null && p.indexed[lastIdx].national !== null;
  const cityGrowth = hasGrowth ? p.indexed[lastIdx].city - 100 : 0;
  const natGrowth = hasGrowth ? p.indexed[lastIdx].national - 100 : 0;
  const faster = cityGrowth > natGrowth;
  const reading = [
    p.change === null
      ? `أُنفق في ${p.label} ${money(p.value)} عبر نقاط البيع في أسبوع ${weekRange(o.week, o.end)}، وهو ${fmt(p.share, 1)}% من إنفاق المملكة.`
      : `أُنفق في ${p.label} ${money(p.value)} عبر نقاط البيع في أسبوع ${weekRange(o.week, o.end)}، ${p.change >= 0 ? "بزيادة" : "بانخفاض"} ${fmt(Math.abs(p.change), 1)}% عن الأسبوع السابق، وهو ${fmt(p.share, 1)}% من إنفاق المملكة.`,
    hasGrowth && `متوسط إنفاقها الأسبوعي في آخر أربعة أسابيع ${cityGrowth >= 0 ? "أعلى" : "أقل"} بـ${fmt(Math.abs(cityGrowth), 1)}% من متوسط أول أربعة أسابيع (${weekRange(p.firstWindow.start, p.firstWindow.end)})، مقابل ${fmt(Math.abs(natGrowth), 1)}% ${natGrowth >= 0 ? "زيادة" : "نقصًا"} للمملكة، أي أن تغيّرها ${faster ? "أفضل" : "أضعف"} من المتوسط الوطني.`,
    `متوسط قيمة العملية فيها ${riyals(p.ticket)}، مقابل ${riyals(p.nationalTicket)} للمملكة.`,
  ].filter(Boolean);
  const bars = (() => {
    const vals = p.indexed.filter((q) => q.value !== null);
    const H = 150;
    const max = Math.max(...vals.map((q) => q.value)) * 1.08;
    const step = W / vals.length;
    const bw = Math.max(4, step - 4);
    return `<svg class="chart small" direction="ltr" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`إنفاق ${p.label} الأسبوعي`)}">${vals
      .map((q, i) => {
        const h = (H - 20) * (q.value / max);
        return `<g class="bar${i === vals.length - 1 ? " last" : ""}"><title>${esc(`${dayMonth(q.week)}: ${money(q.value)}`)}</title><rect x="${(W - (i + 1) * step + (step - bw) / 2).toFixed(1)}" y="${(H - 20 - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3"/></g>`;
      })
      .join("")}<line x1="0" x2="${W}" y1="${H - 20}" y2="${H - 20}" class="base"/></svg>`;
  })();
  const base = String(baseUrl || "").replace(/\/+$/, "");
  const canonical = `${base}/spending/city/${key}`;
  const body = `<div class="crumb"><a href="/spending">نبض الإنفاق</a> / المدن</div>
<div class="sp-head"><h1>نبض الإنفاق في ${esc(p.label)}</h1></div>
<section class="pulse-hero city">
  <div class="ph-main">
    <div class="ph-label">أسبوع ${esc(weekRange(o.week, o.end))}</div>
    <strong class="ph-value">${esc(money(p.value))}</strong>
    <div class="ph-change">${change(p.change)} <span>عن الأسبوع السابق</span></div>
    <div class="ph-reading">${reading.map((s) => `<p>${esc(s)}</p>`).join("")}</div>
  </div>
  <div class="ph-stats">
    <div><small>الترتيب بين المدن</small><b>${esc(ordinal(p.rank))} من ${esc(num(p.citiesCount))}</b>${p.prevRank && p.prevRank !== p.rank ? `<span>كان ${esc(ordinal(p.prevRank))}</span>` : "<span>لم يتغير</span>"}</div>
    <div><small>أعلى أسبوع</small><b>${esc(money(p.best.value))}</b><span>${p.best.week === o.week ? "هذا الأسبوع" : esc(weekRange(p.best.week, p.best.end))}</span></div>
    <div><small>أدنى أسبوع</small><b>${esc(money(p.worst.value))}</b><span>${esc(weekRange(p.worst.week, p.worst.end))}</span></div>
  </div>
</section>
${hasGrowth ? `<section class="panel-s" aria-labelledby="idx-title">
  <div class="sec-head"><h2 id="idx-title">هل تنمو أسرع من المملكة؟</h2>
  <ul class="key"><li><span class="sw city" aria-hidden="true"></span>${esc(p.label)}</li><li><span class="sw national" aria-hidden="true"></span>المملكة</li></ul></div>
  <p class="sub">متوسط متحرك لأربعة أسابيع، حتى لا تطغى ذروة آخر الشهر على الاتجاه. الخطان على مقياس واحد: 100 = أول أربعة أسابيع لكل منهما، وفوق 100 يعني إنفاقًا أعلى من البداية.</p>
  ${indexChart(p)}
</section>` : ""}
<section class="panel-s" aria-labelledby="wk-title"><h2 id="wk-title">إنفاق ${esc(p.label)} أسبوعًا بأسبوع</h2>${bars}</section>
<p class="note">المصدر: البنك المركزي السعودي، تقرير «عمليات نقاط البيع الأسبوعية». <a href="/spending">تفاصيل البيانات وطريقة التحقق</a>.</p>`;
  const description = `إنفاق ${p.label} عبر نقاط البيع: ${money(p.value)} في أسبوع ${weekRange(o.week, o.end)}.`;
  return layout({
    title: `${p.label}: نبض الإنفاق | وش تغيّر؟`,
    description,
    body,
    outlets,
    active: "spending",
    canonical,
    styles: STYLES,
    structured: [
      {
        "@context": "https://schema.org",
        "@type": "WebPage",
        name: `نبض الإنفاق في ${p.label}`,
        description,
        url: canonical,
        inLanguage: "ar",
        dateModified: o.end,
      },
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "يتحرك الآن", item: `${base}/` },
          { "@type": "ListItem", position: 2, name: "نبض الإنفاق", item: `${base}/spending` },
          { "@type": "ListItem", position: 3, name: p.label, item: canonical },
        ],
      },
    ],
  });
}

export { pct };
