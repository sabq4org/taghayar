// Server-rendered pages. Every value from feeds or the database goes through esc().

export function esc(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

export const safeHref = (value) => {
  try {
    const url = new URL(String(value));
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
};

// Static files are cached for an hour; the version stamp changes when they change.
let assetVersion = "dev";
// The spending tab appears only once its tables exist.
let spendingEnabled = false;
// VAPID public key once follow alerts are on; the page script reads it from <body>.
let pushKey = "";
export function setPushKey(key) {
  pushKey = /^[A-Za-z0-9_-]{40,120}$/.test(String(key ?? "")) ? key : "";
}
export const setSpendingEnabled = (on) => {
  spendingEnabled = Boolean(on);
};
export const setAssetVersion = (v) => {
  assetVersion = encodeURIComponent(v);
};

const nf = new Intl.NumberFormat("ar-SA-u-nu-latn");
export const num = (n) => nf.format(n);

// Arabic number agreement: 1, 2, 3–10, 11+ take different forms.
export function counted(n, [one, two, few, many]) {
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${num(n)} ${few}`;
  return `${num(n)} ${many}`;
}

export const outletsText = (n) => counted(n, ["مصدر واحد", "مصدران", "مصادر", "مصدرًا"]);
export const devsText = (n) => counted(n, ["تطور واحد", "تطوران", "تطورات", "تطورًا"]);

export function ago(date, now) {
  const mins = Math.max(0, Math.round((now - new Date(date)) / 60000));
  if (mins < 1) return "الآن";
  if (mins < 60) return `قبل ${counted(mins, ["دقيقة", "دقيقتين", "دقائق", "دقيقة"])}`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `قبل ${counted(hours, ["ساعة", "ساعتين", "ساعات", "ساعة"])}`;
  const days = Math.round(hours / 24);
  return `قبل ${counted(days, ["يوم", "يومين", "أيام", "يومًا"])}`;
}

const clockFmt = new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Riyadh",
});
const dayFmt = new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", {
  day: "numeric",
  month: "long",
  timeZone: "Asia/Riyadh",
});
export function clock(date, now) {
  const d = new Date(date);
  const sameDay = dayFmt.format(d) === dayFmt.format(now);
  return sameDay ? clockFmt.format(d) : `${dayFmt.format(d)}، ${clockFmt.format(d)}`;
}

function sparkline(hourly) {
  const values = (hourly ?? []).map((v) => Number(v) || 0);
  if (!values.length) return "";
  const max = Math.max(1, ...values);
  const bars = values
    .map((v, i) => {
      const h = Math.max(2, Math.round((v / max) * 22));
      // RTL: the newest hour sits on the left.
      const x = (values.length - 1 - i) * 9;
      return `<rect x="${x}" y="${22 - h}" width="6" height="${h}" rx="1" class="${i >= values.length - 2 && v ? "hot" : ""}"/>`;
    })
    .join("");
  return `<svg class="bars" viewBox="0 0 ${values.length * 9 - 3} 22" width="${values.length * 9 - 3}" height="22" aria-hidden="true">${bars}</svg>`;
}

export const SITE_NAME = "وش تغيّر؟";

// JSON for a <script type="application/ld+json"> block. esc() would corrupt the JSON,
// so only the characters that could end the block or open a tag are escaped.
export function jsonLd(data) {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

// Share preview tags. Crawlers need absolute URLs, so they come from the canonical's origin.
function shareTags({ title, description, canonical }) {
  const origin = URL.canParse(canonical) ? new URL(canonical).origin : "";
  if (!origin || origin === "null") return "";
  return `<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(SITE_NAME)}">
<meta property="og:locale" content="ar_SA">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${esc(`${origin}/static/icon-512.png`)}">
<meta property="og:image:width" content="512">
<meta property="og:image:height" content="512">
<meta property="og:image:alt" content="${esc(SITE_NAME)}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">`;
}

// noindex: pages search engines should not list (personal, thin or error pages);
// links on them are still followed.
export function layout({ title, description, body, outlets, active, canonical, styles = [], noindex = false, structured = null }) {
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#f9faf6">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${noindex ? '<meta name="robots" content="noindex">' : ""}
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ""}
${shareTags({ title, description, canonical })}
${structured ? `<script type="application/ld+json">${jsonLd(structured)}</script>` : ""}
<link rel="icon" href="/static/favicon.svg?v=${assetVersion}" type="image/svg+xml">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">
<link rel="stylesheet" href="/styles.css?v=${assetVersion}">
<link rel="stylesheet" href="/static/feed.css?v=${assetVersion}">
${styles.map((href) => `<link rel="stylesheet" href="${href}?v=${assetVersion}">`).join("\n")}
<script src="/static/app.js?v=${assetVersion}" defer></script>
</head>
<body${pushKey ? ` data-push-key="${esc(pushKey)}"` : ""}>
<a class="skip" href="#main">انتقل إلى المحتوى</a>
<header class="masthead"><div class="mast-inner">
  <a class="brand" href="/" aria-label="وش تغيّر؟، الرئيسية"><span class="mark" aria-hidden="true"></span>وش تغيّر<span class="question">؟</span></a>
  <nav class="m-nav" aria-label="التنقل الرئيسي">
    <a href="/" class="${active === "now" ? "on" : ""}"${active === "now" ? ' aria-current="page"' : ""}>يتحرك الآن</a>
    ${spendingEnabled ? `<a href="/spending" class="${active === "spending" ? "on" : ""}"${active === "spending" ? ' aria-current="page"' : ""}>نبض الإنفاق</a>` : ""}
    <a href="/following" class="${active === "following" ? "on" : ""}"${active === "following" ? ' aria-current="page"' : ""}>أتابعها<span class="count" data-new-count hidden></span></a>
  </nav>
  <span class="edition">${esc(outletsText(outlets))} / تحديث كل 5 دقائق</span>
</div></header>
<main class="wrap" id="main" tabindex="-1">
${body}
</main>
<footer class="footer"><div><span class="brand small"><span class="mark" aria-hidden="true"></span>وش تغيّر؟</span>
<span>نعرض العنوان ومقتطفًا قصيرًا ورابطًا إلى الناشر. النص الكامل لدى مصدره.</span></div></footer>
</body>
</html>`;
}

function row(s, now) {
  const moving = s.recent_devs > 0;
  const delta = moving
    ? `<b>الجديد:</b> ${esc(s.latest_title)} <span class="by">في ${esc(s.latest_source)} / ${esc(ago(s.latest_at, now))}</span>`
    : s.repeats_since > 0
      ? `لا جديد منذ ${esc(ago(s.last_development_at, now).replace(/^قبل /, ""))}. وصلت ${esc(counted(s.repeats_since, ["نسخة واحدة", "نسختان", "نسخ", "نسخة"]))} أخرى دون معلومة إضافية، فجمعناها هنا. <span class="by">آخر تطور: ${esc(s.latest_title)}</span>`
      : `<b>آخر تطور:</b> ${esc(s.latest_title)} <span class="by">في ${esc(s.latest_source)} / ${esc(ago(s.latest_at, now))}</span>`;
  const pulse = moving
    ? `<strong>${esc(num(s.recent_devs))}</strong><span>${s.recent_devs === 1 ? "تطور" : s.recent_devs === 2 ? "تطوران" : "تطورات"} في آخر ساعتين</span>`
    : `<strong>${esc(num(0))}</strong><span>تطورات في آخر ساعتين</span>`;
  return `<article class="row${moving ? "" : " quiet"}">
  <div class="pulse">${pulse}${moving ? sparkline(s.hourly) : ""}</div>
  <div>
    <h3><a href="/story/${esc(s.id)}">${esc(s.title)}</a></h3>
    <div class="delta">${delta}</div>
    <div class="meta">${esc(outletsText(s.outlets))} / بدأت ${esc(ago(s.created_at, now))} / ${esc(devsText(s.developments))}</div>
  </div>
  <button class="btn secondary follow" type="button" data-follow="${esc(s.id)}" data-latest="${esc(new Date(s.devs_fetched_at).getTime())}" aria-pressed="false">تابع القصة</button>
</article>`;
}

export function movingPage({ stories, outlets, now, baseUrl }) {
  const body = `<h1>الأخبار التي تتحرك الآن</h1>
<p class="lead">نجمع نسخ الخبر الواحد من ${esc(outletsText(outlets))}، ونعرض لك ما استجدّ فقط.</p>
<section class="since" id="since" aria-labelledby="since-title" hidden>
  <div class="since-head"><h2 id="since-title">منذ زيارتك الأخيرة</h2></div>
  <ul data-since-list></ul>
</section>
<div class="feed-top"><h2>يتحرك الآن</h2><span class="sort">الترتيب حسب عدد التطورات في آخر ساعتين</span></div>
${stories.length ? `<div class="rows">${stories.map((s) => row(s, now)).join("")}</div>` : '<div class="empty-box"><h2>لا قصص بعد</h2><p>لم تصل أخبار من مصدرين أو أكثر عن حدث واحد خلال آخر يوم. نجمع الأخبار كل خمس دقائق.</p></div>'}`;
  return layout({
    title: "وش تغيّر؟ | الأخبار التي تتحرك الآن",
    description: "قصص الأخبار التي تتطور الآن، مع الجديد فقط في كل قصة ومصدره.",
    body,
    outlets,
    active: "now",
    canonical: `${baseUrl}/`,
    structured: {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: SITE_NAME,
      url: `${baseUrl}/`,
      inLanguage: "ar",
      description: "قصص الأخبار التي تتطور الآن، مع الجديد فقط في كل قصة ومصدره.",
    },
  });
}

// Stories covered by fewer outlets than this stay out of search results and the sitemap.
export const STORY_MIN_OUTLETS = 2;

// Groups articles into developments; repeats attach to the development before them.
export function developmentsOf(articles) {
  const devs = [];
  for (const a of articles) {
    if (a.is_development || !devs.length) devs.push({ ...a, repeats: [] });
    else devs.at(-1).repeats.push(a);
  }
  return devs;
}

export function storyPage({ story, articles, outlets, now, baseUrl }) {
  const devs = developmentsOf(articles);
  const latest = devs.at(-1);
  const seenUpTo = Math.max(...devs.map((d) => new Date(d.fetched_at).getTime()));
  const outletCounts = new Map();
  for (const a of articles) {
    const e = outletCounts.get(a.source_id) ?? { name: a.source_name, n: 0 };
    e.n++;
    outletCounts.set(a.source_id, e);
  }
  const mix = [...outletCounts.values()].sort((a, b) => b.n - a.n);
  const maxN = Math.max(1, ...mix.map((m) => m.n));
  const timeline = devs
    .slice()
    .reverse()
    .map((d) => {
      const href = safeHref(d.url);
      const repeatOutlets = new Set(d.repeats.map((r) => r.source_name));
      const repeats = d.repeats.length
        ? `<details class="dup"><summary>و${esc(counted(d.repeats.length, ["نسخة أخرى", "نسختان أخريان", "نسخ أخرى", "نسخة أخرى"]))} من ${esc(outletsText(repeatOutlets.size))} جمعناها هنا</summary><ul>${d.repeats
            .map((r) => {
              const rh = safeHref(r.url);
              return `<li>${rh ? `<a href="${esc(rh)}" target="_blank" rel="noopener noreferrer">${esc(r.source_name)}</a>` : esc(r.source_name)}: ${esc(r.title)}</li>`;
            })
            .join("")}</ul></details>`
        : "";
      return `<article class="dev" data-dev-at="${esc(new Date(d.fetched_at).getTime())}">
  <div class="time"><time datetime="${esc(new Date(d.published_at).toISOString())}">${esc(clock(d.published_at, now))}</time> <span class="tag" hidden>منذ قراءتك</span></div>
  <h3>${esc(d.title)}</h3>
  <div class="srcs"><span>في <b>${esc(d.source_name)}</b></span>${href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">اقرأ لدى المصدر ↗</a>` : ""}</div>
  ${repeats}
</article>`;
    })
    .join("");
  const outletTotal = outletCounts.size;
  const body = `<div class="crumb"><a href="/">يتحرك الآن</a></div>
<div class="story-head" data-story="${esc(story.id)}" data-latest="${esc(seenUpTo)}">
  <h1>${esc(story.title)}</h1>
  <div class="follow-head">
    <button class="btn secondary" type="button" data-follow="${esc(story.id)}" data-latest="${esc(seenUpTo)}" aria-pressed="false">تابع القصة</button>
    <span>نعلّم لك الجديد في هذه القصة عند عودتك إلى الموقع.</span>
  </div>
  <div class="push-slot" data-push-slot hidden aria-live="polite"></div>
</div>
<div class="story-grid">
  <div>
    <section class="now" aria-label="آخر ما ورد">
      <div class="label">آخر ما ورد</div>
      <p>${esc(latest.title)}</p>
      ${latest.summary ? `<p class="now-sum">${esc(latest.summary)}</p>` : ""}
      <div class="when">آخر تطور ${esc(ago(latest.published_at, now))} / ${esc(outletsText(outletTotal))} / ${esc(devsText(devs.length))}</div>
    </section>
    <section class="tl" aria-labelledby="tl-title"><h2 id="tl-title">تسلسل القصة</h2>${timeline}</section>
  </div>
  <div class="side">
    <section class="box"><h2>من غطّاها</h2><div class="mix">${mix
      .map(
        (m) =>
          `<div><span>${esc(m.name)}</span><svg class="bar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="8" rx="4" class="track"/><rect x="${100 - Math.round((m.n / maxN) * 100)}" width="${Math.round((m.n / maxN) * 100)}" height="8" rx="4" class="fill"/></svg><b>${esc(num(m.n))}</b></div>`,
      )
      .join("")}</div></section>
    <section class="box"><h2>كيف جمعنا القصة؟</h2>
      <p>نضع الخبر هنا إذا تشابه عنوانه وملخصه مع أخبار القصة. الخبر الذي يضيف كلمات أو أرقامًا جديدة يصير تطورًا، والتكرار يُضاف نسخةً تحته. الفرز آلي وقد يخطئ.</p>
      <button class="btn secondary" type="button" data-report="${esc(story.id)}">أبلغ عن خبر في غير مكانه</button>
      <div class="done" data-report-done role="status" hidden>شكرًا، وصلنا بلاغك.</div>
    </section>
  </div>
</div>`;
  return layout({
    title: `${story.title} | وش تغيّر؟`,
    description: `آخر ما ورد: ${latest.title}`,
    body,
    outlets,
    active: "",
    canonical: `${baseUrl}/story/${story.id}`,
    // A story from one outlet is that outlet's headline and nothing more: only stories
    // that several outlets covered are worth listing. db.indexableStories() uses the same rule.
    noindex: outletTotal < STORY_MIN_OUTLETS,
  });
}

export function followingPage({ outlets, baseUrl }) {
  const body = `<h1>أتابعها</h1>
<p class="lead">القصص التي اخترت متابعتها، والجديد فيها منذ آخر زيارة.</p>
<section class="push-device" data-push-device hidden aria-live="polite"></section>
<div class="rows" data-following-list></div>
<div class="empty-box" data-following-empty hidden><h2>لا تتابع قصة بعد</h2><p>افتح قصة من «يتحرك الآن» واضغط «تابع القصة». تُحفظ متابعاتك في هذا المتصفح، بلا حساب ولا بريد.</p><a class="btn primary" href="/">يتحرك الآن</a></div>`;
  // The list lives in each reader's browser, so the page is empty to a crawler.
  return layout({
    title: "أتابعها | وش تغيّر؟",
    description: "القصص التي تتابعها.",
    body,
    outlets,
    active: "following",
    canonical: baseUrl ? `${baseUrl}/following` : "",
    noindex: true,
  });
}

export function messagePage({ title, text, outlets = 0 }) {
  return layout({
    title: `${title} | وش تغيّر؟`,
    description: text,
    body: `<h1>${esc(title)}</h1><p class="lead">${esc(text)}</p><a class="btn primary" href="/">يتحرك الآن</a>`,
    outlets,
    active: "",
    noindex: true,
  });
}

// urls: [{ loc, lastmod? }] with absolute locs.
export function sitemapXml(urls) {
  const day = (d) => new Date(d).toISOString().slice(0, 10);
  const items = urls.map(
    (u) => `<url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${day(u.lastmod)}</lastmod>` : ""}</url>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items.join("\n")}\n</urlset>\n`;
}
