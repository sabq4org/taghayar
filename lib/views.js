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

const shareDate = new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Riyadh",
});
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
const dayHeadingFmt = new Intl.DateTimeFormat("ar-SA-u-ca-gregory-nu-latn", {
  weekday: "long",
  day: "numeric",
  month: "long",
  timeZone: "Asia/Riyadh",
});
const dayKeyFmt = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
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

function realDevelopmentCount(story) {
  const count = Number(story.developments) || 0;
  return Math.max(0, count - (story.opening_included === false ? 0 : 1));
}

// The publisher's own lead, as the feed gave it: whitespace folded, clipped at a word,
// and dropped when it only repeats the headline.
export function appSummary(summary, title, max = 320) {
  const s = String(summary ?? "").replace(/\s+/g, " ").trim();
  if (!s || s === String(title ?? "").trim()) return null;
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trim()}…`;
}

export const SITE_NAME = "وش تغيّر؟";

const cleanBase = (u) => String(u || "").replace(/\/+$/, "");

function trimDesc(text, max = 160) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trim()}…`;
}

// JSON for a <script type="application/ld+json"> block. esc() would corrupt the JSON,
// so only the characters that could end the block or open a tag are escaped.
export function jsonLd(data) {
  return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");
}

function structuredScripts(structured) {
  if (!structured) return "";
  const list = Array.isArray(structured) ? structured : [structured];
  return list
    .filter(Boolean)
    .map((item) => `<script type="application/ld+json">${jsonLd(item)}</script>`)
    .join("\n");
}

// Share preview tags. Crawlers need absolute URLs, so they come from the canonical's origin.
function shareTags({ title, description, canonical, ogType = "website", publishedTime = null, modifiedTime = null }) {
  const origin = URL.canParse(canonical) ? new URL(canonical).origin : "";
  if (!origin || origin === "null") return "";
  const ogImage = `${origin}/static/og-card.png`;
  const articleMeta =
    ogType === "article"
      ? `${publishedTime ? `\n<meta property="article:published_time" content="${esc(new Date(publishedTime).toISOString())}">` : ""}${modifiedTime ? `\n<meta property="article:modified_time" content="${esc(new Date(modifiedTime).toISOString())}">` : ""}`
      : "";
  return `<meta property="og:type" content="${esc(ogType)}">
<meta property="og:site_name" content="${esc(SITE_NAME)}">
<meta property="og:locale" content="ar_SA">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${esc(ogImage)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(SITE_NAME)}">${articleMeta}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${esc(ogImage)}">`;
}

// noindex: pages search engines should not list (personal, thin or error pages);
// links on them are still followed.
export function layout({
  title,
  description,
  body,
  outlets,
  active,
  canonical,
  styles = [],
  noindex = false,
  structured = null,
  ogType = "website",
  publishedTime = null,
  modifiedTime = null,
  prevUrl = null,
  nextUrl = null,
}) {
  const origin = URL.canParse(canonical) ? new URL(canonical).origin : "";
  const hasOrigin = Boolean(origin) && origin !== "null";
  return `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#f9faf6">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="robots" content="${noindex ? "noindex" : "max-image-preview:large"}">
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ""}
${prevUrl ? `<link rel="prev" href="${esc(prevUrl)}">` : ""}
${nextUrl ? `<link rel="next" href="${esc(nextUrl)}">` : ""}
${hasOrigin ? `<link rel="alternate" type="application/rss+xml" title="${esc(SITE_NAME)}" href="${esc(`${origin}/rss.xml`)}">` : ""}
${shareTags({ title, description, canonical, ogType, publishedTime, modifiedTime })}
${structuredScripts(structured)}
<link rel="preload" href="/assets/plex-regular.woff2?v=${assetVersion}" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/assets/plex-bold.woff2?v=${assetVersion}" as="font" type="font/woff2" crossorigin>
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
    <a href="/archive" class="${active === "archive" ? "on" : ""}"${active === "archive" ? ' aria-current="page"' : ""}>الأرشيف</a>
    <a href="/following" class="${active === "following" ? "on" : ""}"${active === "following" ? ' aria-current="page"' : ""}>أتابعها<span class="count" data-new-count hidden></span></a>
  </nav>
  <span class="edition">${esc(outletsText(outlets))} / تحديث كل 5 دقائق</span>
</div></header>
<main class="wrap" id="main" tabindex="-1">
${body}
</main>
<footer class="footer"><div><span class="brand small" aria-label="وش تغيّر؟"><span class="mark" aria-hidden="true"></span>وش تغيّر<span class="question">؟</span></span>
<span>نعرض العنوان ومقتطفًا قصيرًا ورابطًا إلى الناشر. النص الكامل لدى مصدره.</span></div>
<nav class="footer-links" aria-label="روابط مساعدة"><a href="/archive">الأرشيف</a><a href="/rss.xml">RSS</a></nav></footer>
</body>
</html>`;
}

function row(s, now) {
  const developmentCount = realDevelopmentCount(s);
  const hasRealDevelopment = developmentCount > 0;
  // A story that has only its first report shows the headline, the publisher's lead and
  // where it began. A counter of developments would read zero on every such card.
  if (!hasRealDevelopment) {
    const lead = appSummary(s.latest_summary, s.latest_title || s.title, 210);
    return `<article class="row start">
  <div>
    <h3><a href="/story/${esc(s.id)}">${esc(s.title)}</a></h3>
    ${lead ? `<p class="excerpt">${esc(lead)}</p>` : ""}
    <div class="meta">بداية القصة في ${esc(s.latest_source)} / ${esc(ago(s.created_at, now))}${Number(s.outlets) > 1 ? ` / ${esc(outletsText(s.outlets))}` : ""}</div>
  </div>
  <button class="btn secondary follow" type="button" data-follow="${esc(s.id)}" data-latest="${esc(new Date(s.devs_fetched_at).getTime())}" aria-pressed="false">تابع القصة</button>
</article>`;
  }
  const openingRecent = s.opening_included !== false && new Date(s.created_at).getTime() > new Date(now).getTime() - 2 * 60 * 60 * 1000;
  const recentDevelopments = Math.max(0, (Number(s.recent_devs) || 0) - (openingRecent ? 1 : 0));
  const moving = recentDevelopments > 0;
  // The «الجديد» line Claude wrote for the latest development, or its headline until then.
  const what = s.latest_line || s.latest_title;
  const delta = moving
    ? `<b>الجديد:</b> ${esc(what)} <span class="by">في ${esc(s.latest_source)} / ${esc(ago(s.latest_at, now))}</span>`
    : s.repeats_since > 0
      ? `لا جديد منذ ${esc(ago(s.last_development_at, now).replace(/^قبل /, ""))}. وصلت ${esc(counted(s.repeats_since, ["نسخة واحدة", "نسختان", "نسخ", "نسخة"]))} أخرى دون معلومة إضافية، فجمعناها هنا. <span class="by">آخر تطور: ${esc(s.latest_title)}</span>`
      : `<b>آخر تطور:</b> ${esc(what)} <span class="by">في ${esc(s.latest_source)} / ${esc(ago(s.latest_at, now))}</span>`;
  const pulse = moving
    ? `<strong>${esc(num(recentDevelopments))}</strong><span>${recentDevelopments === 1 ? "تطور" : recentDevelopments === 2 ? "تطوران" : "تطورات"} في آخر ساعتين</span>`
    : `<strong>${esc(num(0))}</strong><span>تطورات في آخر ساعتين</span>`;
  return `<article class="row${moving ? "" : " quiet"}">
  <div class="pulse">${pulse}${moving ? sparkline(s.hourly) : ""}</div>
  <div>
    <h3><a href="/story/${esc(s.id)}">${esc(s.title)}</a></h3>
    <div class="delta">${delta}</div>
  <div class="meta">${esc(outletsText(s.outlets))} / بدأت ${esc(ago(s.created_at, now))} / ${esc(devsText(developmentCount))}</div>
  </div>
  <button class="btn secondary follow" type="button" data-follow="${esc(s.id)}" data-latest="${esc(new Date(s.devs_fetched_at).getTime())}" aria-pressed="false">تابع القصة</button>
</article>`;
}

// Section filter above the rows, once stories carry sections. `sections` maps key -> label.
function sectionNav(stories, sections, current) {
  if (!sections) return "";
  const present = new Set(stories.map((s) => s.section).filter(Boolean));
  if (!present.size) return "";
  const link = (key, label) =>
    `<a href="${key ? `/?section=${esc(key)}` : "/"}"${key === current ? ' aria-current="true"' : ""}>${esc(label)}</a>`;
  const chips = Object.entries(sections).filter(([k]) => present.has(k) || k === current).map(([k, v]) => link(k, v));
  return `<nav class="sections" aria-label="الأقسام">${link("", "الكل")}${chips.join("")}</nav>`;
}

export function movingPage({ stories, outlets, now, baseUrl, sections = null, section = "", allStories = stories }) {
  const base = cleanBase(baseUrl);
  const body = `<h1>الأخبار التي تتحرك الآن</h1>
<p class="lead">نجمع نسخ الخبر الواحد من ${esc(outletsText(outlets))}، ونعرض لك ما استجدّ فقط.</p>
<section class="since" id="since" aria-labelledby="since-title" hidden>
  <div class="since-head"><h2 id="since-title">منذ زيارتك الأخيرة</h2></div>
  <ul data-since-list></ul>
  <a class="since-more" href="/following" data-since-more hidden>عرض كل المتابعات</a>
</section>
<div class="feed-top"><h2>يتحرك الآن</h2><span class="sort">الأهم أولًا</span></div>
${sectionNav(allStories, sections, section)}
${stories.length ? `<div class="rows">${stories.map((s) => row(s, now)).join("")}</div>` : '<div class="empty-box"><h2>لا قصص جديدة الآن</h2><p>نتحقق من الأخبار كل خمس دقائق.</p></div>'}
<div class="feed-more"><a class="btn secondary" href="/archive">تصفح أرشيف القصص</a></div>`;
  return layout({
    title: "وش تغيّر؟ | الأخبار التي تتحرك الآن",
    description: "قصص الأخبار التي تتطور الآن، مع الجديد فقط في كل قصة ومصدره.",
    body,
    outlets,
    active: "now",
    canonical: `${base}/`,
    structured: {
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: SITE_NAME,
      url: `${base}/`,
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
  const beforeOpening = [];
  for (const a of articles) {
    if (a.is_development) {
      devs.push({ ...a, repeats: devs.length ? [] : beforeOpening.splice(0) });
    } else if (devs.length) {
      devs.at(-1).repeats.push(a);
    } else {
      beforeOpening.push(a);
    }
  }
  // Preserve the old all-repeats behavior: without a marked development, the
  // first article is still the neutral opening and the rest remain its copies.
  if (!devs.length && beforeOpening.length) {
    devs.push({ ...beforeOpening.shift(), repeats: beforeOpening });
  }
  return devs;
}

export function storyPage({ story, articles, outlets, now, baseUrl }) {
  const devs = developmentsOf(articles);
  const opening = devs.reduce((first, d) => d.fetched_at < first.fetched_at ? d : first);
  const realDevs = devs.filter((d) => d !== opening);
  const hasRealDevelopment = realDevs.length > 0;
  const latest = hasRealDevelopment ? realDevs.at(-1) : opening;
  const seenUpTo = Math.max(...devs.map((d) => new Date(d.fetched_at).getTime()));
  const outletCounts = new Map();
  for (const a of devs) {
    const e = outletCounts.get(a.source_id) ?? { name: a.source_name, n: 0 };
    e.n++;
    outletCounts.set(a.source_id, e);
  }
  const mix = [...outletCounts.values()].sort((a, b) => b.n - a.n);
  const maxN = Math.max(1, ...mix.map((m) => m.n));
  const outletTotal = outletCounts.size;
  const reportMarkup = (d, anchor) => {
    const shareTitle = d === opening ? d.title : (d.new_line || d.title);
    const label = d === opening ? "شارك بداية القصة" : "شارك هذا التطور";
    const reportLabel = d === opening ? "أبلغ عن بداية القصة" : "أبلغ عن هذا التطور";
    return `<div class="dev-report"><a href="#${esc(anchor)}" data-share-dev data-share-text="${esc(`${shareTitle} — ${d.source_name}، ${shareDate.format(new Date(d.published_at))}`)}">${label}</a><span data-share-status role="status"></span><button class="linkish" type="button" data-report="${esc(story.id)}" data-article="${esc(d.id)}">${reportLabel}</button><span class="report-done" data-report-done hidden role="status">شكرًا، وصلنا بلاغك.</span><span class="report-error" data-report-error hidden role="alert">تعذّر إرسال البلاغ. حاول مرة أخرى.</span></div>`;
  };
  const sourceMarkup = (d, href) => `<div class="srcs"><span>في <b>${esc(d.source_name)}</b></span>${href ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer"${d.source_id ? ` data-outlet="${esc(d.source_id)}"` : ""}>اقرأ لدى المصدر ↗</a>` : ""}</div>`;
  const timelineDev = (d) => {
      const href = safeHref(d.url);
      const anchor = `dev-${d.id}`;
      const isOpening = d === opening;
      return `<article class="dev${isOpening ? " opening" : ""}" id="${esc(anchor)}" data-dev-at="${esc(new Date(d.fetched_at).getTime())}"${isOpening ? ` data-opening="true"` : ""}>
  <div class="time"><time datetime="${esc(new Date(d.published_at).toISOString())}">${esc(clock(d.published_at, now))}</time> <span class="tag" hidden>منذ قراءتك</span></div>
  <h3>${esc(d.title)}</h3>
  ${!isOpening && d.new_line ? `<p class="added"><b>ما أضافه:</b> ${esc(d.new_line)}</p>` : ""}
  ${sourceMarkup(d, href)}
  ${reportMarkup(d, anchor)}
</article>`;
    };
  const older = devs.filter((d) => d !== latest).reverse();
  let lastDay = "";
  const timeline = older.map((d) => {
    const day = dayKeyFmt.format(new Date(d.published_at));
    const heading = day === lastDay ? "" : `<h3 class="day-heading">${esc(dayHeadingFmt.format(new Date(d.published_at)))}</h3>`;
    lastDay = day;
    return heading + timelineDev(d);
  }).join("");
  const latestAnchor = `dev-${latest.id}`;
  const latestHref = safeHref(latest.url);
  const latestCard = `<section class="now ${hasRealDevelopment ? "latest-dev" : "opening-card"}" id="${esc(latestAnchor)}" data-dev-at="${esc(new Date(latest.fetched_at).getTime())}"${latest === opening ? ` data-opening="true"` : ""} aria-label="${hasRealDevelopment ? "آخر ما ورد" : "بداية القصة"}">
      <div class="label">${hasRealDevelopment ? "آخر ما ورد" : "بداية القصة"} <span class="tag" hidden>منذ قراءتك</span></div>
      <p>${esc(latest.title)}</p>
      ${hasRealDevelopment && latest.new_line ? `<p class="now-sum"><b>ما أضافه:</b> ${esc(latest.new_line)}</p>` : ""}
      ${latest.summary && latest.summary !== latest.title && latest.summary !== latest.new_line ? `<p class="now-sum">${esc(latest.summary)}</p>` : ""}
      ${sourceMarkup(latest, latestHref)}
      ${reportMarkup(latest, latestAnchor)}
      <div class="when">${hasRealDevelopment ? `آخر تطور ${esc(ago(latest.published_at, now))}` : `بدأت ${esc(ago(latest.published_at, now))}`} / ${esc(outletsText(outletTotal))} / ${hasRealDevelopment ? esc(devsText(realDevs.length)) : "لم يرد تطور جديد بعد."}</div>
    </section>`;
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
    ${latestCard}
    ${older.length ? `<section class="tl" aria-labelledby="tl-title"><h2 id="tl-title">تسلسل القصة</h2>${timeline}</section>` : ""}
  </div>
  <div class="side">
    <section class="box"><h2>من غطّاها</h2><div class="mix">${mix
      .map(
        (m) =>
          `<div><span>${esc(m.name)}</span><svg class="bar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="8" rx="4" class="track"/><rect x="${100 - Math.round((m.n / maxN) * 100)}" width="${Math.round((m.n / maxN) * 100)}" height="8" rx="4" class="fill"/></svg><b>${esc(num(m.n))}</b></div>`,
      )
      .join("")}</div></section>
    <section class="box"><h2>كيف جمعنا القصة؟</h2>
      <p>نعرض الخبر الأول ثم ما تضيفه المصادر من معلومات جديدة. نقل الخبر نفسه لا يُحتسب تطورًا. الفرز آلي وقد يخطئ.</p>
      <button class="btn secondary" type="button" data-report="${esc(story.id)}">أبلغ عن خبر في غير مكانه</button>
      <div class="done" data-report-done role="status" hidden>شكرًا، وصلنا بلاغك.</div>
      <div class="report-error" data-report-error role="alert" hidden>تعذّر إرسال البلاغ. حاول مرة أخرى.</div>
    </section>
  </div>
</div>`;
  const base = cleanBase(baseUrl);
  const canonical = `${base}/story/${story.id}`;
  const first = devs[0];
  const rawDesc =
    hasRealDevelopment && latest.summary && latest.summary.trim() && latest.summary.trim() !== latest.title.trim()
      ? `${latest.title} — ${latest.summary}`
      : hasRealDevelopment
        ? `آخر ما ورد في قصة ${story.title} (${outletsText(outletTotal)}، ${devsText(realDevs.length)})`
        : `بداية القصة: ${latest.title} (${opening.source_name})`;
  const description = trimDesc(rawDesc, 160);
  const structured = [
    {
      "@context": "https://schema.org",
      "@type": "NewsArticle",
      headline: story.title,
      description,
      inLanguage: "ar",
      datePublished: new Date(first.published_at).toISOString(),
      ...(hasRealDevelopment ? { dateModified: new Date(latest.published_at).toISOString() } : {}),
      mainEntityOfPage: { "@type": "WebPage", "@id": canonical },
      image: [`${base}/static/og-card.png`],
      publisher: {
        "@type": "Organization",
        name: SITE_NAME,
        url: `${base}/`,
        logo: { "@type": "ImageObject", url: `${base}/static/icon-512.png`, width: 512, height: 512 },
      },
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "يتحرك الآن", item: `${base}/` },
        { "@type": "ListItem", position: 2, name: story.title, item: canonical },
      ],
    },
  ];
  return layout({
    title: `${story.title} | وش تغيّر؟`,
    description,
    body,
    outlets,
    active: "",
    canonical,
    ogType: "article",
    publishedTime: first.published_at,
    modifiedTime: hasRealDevelopment ? latest.published_at : null,
    structured,
    // A story from one outlet is that outlet's headline and nothing more: only stories
    // that several outlets covered are worth listing. db.indexableStories() uses the same rule.
    noindex: outletTotal < STORY_MIN_OUTLETS,
  });
}

export function archivePage({ stories, page, totalPages, total, outlets, now, baseUrl }) {
  const base = cleanBase(baseUrl);
  const canonical = page > 1 ? `${base}/archive?page=${page}` : `${base}/archive`;
  const prevUrl = page > 2 ? `${base}/archive?page=${page - 1}` : page === 2 ? `${base}/archive` : null;
  const nextUrl = page < totalPages ? `${base}/archive?page=${page + 1}` : null;
  const list = stories.length
    ? `<div class="rows">${stories
        .map(
          (s) => `<article class="row quiet">
  <div class="pulse"><strong>${esc(num(realDevelopmentCount(s)))}</strong><span>${realDevelopmentCount(s) === 1 ? "تطور" : realDevelopmentCount(s) === 2 ? "تطوران" : "تطورات"}</span></div>
  <div>
    <h3><a href="/story/${esc(s.id)}">${esc(s.title)}</a></h3>
    <div class="delta">${Number(s.developments) > 1 ? `<b>آخر تطور:</b> ${esc(s.latest_title)} <span class="by">في ${esc(s.latest_source)} / <time datetime="${esc(new Date(s.latest_at).toISOString())}">${esc(clock(s.latest_at, now))}</time></span>` : `<b>بداية القصة:</b> ${esc(s.latest_title)} <span class="by">في ${esc(s.latest_source)} / <time datetime="${esc(new Date(s.latest_at).toISOString())}">${esc(clock(s.latest_at, now))}</time></span>`}</div>
    <div class="meta">${esc(outletsText(s.outlets))} / بدأت ${esc(ago(s.created_at, now))} / ${esc(devsText(realDevelopmentCount(s)))}</div>
  </div>
  <a class="btn secondary" href="/story/${esc(s.id)}">اقرأ القصة</a>
</article>`,
        )
        .join("")}</div>`
    : '<div class="empty-box"><h2>لا قصص في الأرشيف بعد</h2><p>تظهر هنا كل قصة غطّاها مصدران أو أكثر.</p><a class="btn primary" href="/">يتحرك الآن</a></div>';
  const pager =
    totalPages > 1
      ? `<nav class="pager" aria-label="تصفح الأرشيف">
  ${prevUrl ? `<a class="btn secondary" href="${esc(prevUrl.slice(base.length))}" rel="prev">الأحدث</a>` : "<span></span>"}
  <span class="pager-info">صفحة ${esc(num(page))} من ${esc(num(totalPages))}</span>
  ${nextUrl ? `<a class="btn secondary" href="${esc(nextUrl.slice(base.length))}" rel="next">الأقدم</a>` : "<span></span>"}
</nav>`
      : "";
  const body = `<div class="crumb"><a href="/">يتحرك الآن</a></div>
<h1>أرشيف القصص</h1>
<p class="lead">${total ? `${esc(counted(total, ["قصة واحدة", "قصتان", "قصص", "قصة"]))} غطّاها مصدران أو أكثر، مرتبة من الأحدث.` : "كل قصة غطّاها مصدران أو أكثر، مرتبة من الأحدث."}</p>
${list}
${pager}`;
  const title = page > 1 ? `أرشيف القصص — صفحة ${num(page)} | وش تغيّر؟` : "أرشيف القصص | وش تغيّر؟";
  const description = "أرشيف القصص الإخبارية التي غطّتها عدة مصادر، مع تسلسل التطورات والمصادر لكل قصة.";
  return layout({
    title,
    description,
    body,
    outlets,
    active: "archive",
    canonical,
    prevUrl,
    nextUrl,
    structured: [
      {
        "@context": "https://schema.org",
        "@type": "CollectionPage",
        name: title,
        url: canonical,
        inLanguage: "ar",
        description,
      },
      {
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "يتحرك الآن", item: `${base}/` },
          { "@type": "ListItem", position: 2, name: "الأرشيف", item: `${base}/archive` },
        ],
      },
    ],
  });
}

export function followingPage({ outlets, baseUrl }) {
  const base = cleanBase(baseUrl);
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
    canonical: base ? `${base}/following` : "",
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
// Preserves YYYY-MM-DD date-only strings and writes full ISO-8601 UTC timestamps otherwise.
export function sitemapXml(urls) {
  const stamp = (d) => (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : new Date(d).toISOString());
  const items = urls.map(
    (u) => `<url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${stamp(u.lastmod)}</lastmod>` : ""}</url>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${items.join("\n")}\n</urlset>\n`;
}

export function rssXml({ stories, baseUrl, now }) {
  const base = cleanBase(baseUrl);
  const lastBuild = stories.length ? new Date(stories[0].latest_at).toUTCString() : new Date(now).toUTCString();
  const items = stories
    .map((s) => {
      const link = `${base}/story/${s.id}`;
      const desc = s.latest_summary
        ? `${s.latest_title} — ${s.latest_summary}`
        : `آخر تطور في ${s.latest_source}: ${s.latest_title} (${outletsText(s.outlets)}، ${devsText(s.developments)})`;
      return `<item>
  <title>${esc(s.title)}</title>
  <link>${esc(link)}</link>
  <guid isPermaLink="true">${esc(link)}</guid>
  <pubDate>${new Date(s.latest_at).toUTCString()}</pubDate>
  <description>${esc(trimDesc(desc, 280))}</description>
</item>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>${esc(SITE_NAME)}</title>
  <link>${esc(`${base}/`)}</link>
  <description>قصص الأخبار التي تتطور الآن، مع الجديد فقط في كل قصة ومصدره.</description>
  <language>ar</language>
  <lastBuildDate>${lastBuild}</lastBuildDate>
  <atom:link href="${esc(`${base}/rss.xml`)}" rel="self" type="application/rss+xml"/>
${items}
</channel>
</rss>
`;
}
