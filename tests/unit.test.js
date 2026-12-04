import test from "node:test";
import assert from "node:assert/strict";
import { decodeEntities, plainText, normalize, tokens } from "../lib/text.js";
import { readPublisherByline, parseFeed, safeUrl, parseSpaNews, isSpaFeed } from "../lib/feeds.js";
import { assign, isDevelopment } from "../lib/cluster.js";
import { esc, counted, outletsText, developmentsOf, storyPage, movingPage, todayPage, searchPage, archivePage, followingPage, messagePage, sitemapXml, rssXml, jsonLd, ago } from "../lib/views.js";
import { searchTerms, searchStories } from "../lib/db.js";
import { appToday, appSearch } from "../server.js";

test("entities and tags are reduced to plain text", () => {
  assert.equal(decodeEntities("&quot;أ&quot; &#1576; &#x062A; &amp;"), '"أ" ب ت &');
  assert.equal(plainText("<p>مرحبا <b>بكم</b></p><script>alert(1)</script>"), "مرحبا بكم");
  assert.equal(plainText("&lt;img src=x onerror=alert(1)&gt;نص"), "نص");
  assert.ok(plainText("كلمة ".repeat(200), 50).endsWith("…"));
});

test("Arabic normalization folds letter variants and digits", () => {
  assert.equal(normalize("إأآ ى ة 34"), "ااا ي ه 34");
  assert.deepEqual(tokens("الدفاع السورية: استشهاد 4 ضباط"), ["دفاع", "سوري", "استشهاد", "4", "ضباط"]);
  // Tanween alif and «ها» endings fold into the plain word; «وزارة» keeps its root.
  assert.deepEqual(tokens("جنيهاً عربياً الأول من نوعها"), tokens("الجنيه العربي الأول من نوعه"));
  assert.deepEqual(tokens("وزارة"), ["زاره"]);
});

test("an outlet's rewording of a story joins it (Asharq Al-Awsat and RT, 3 Dec 2026)", () => {
  const r = assign([], [
    { id: 1, title: "السعودية تُصدر جنيهاً من «الذهب البنفسجي» هو الأول من نوعه عالمياً", summary: "اعتمد خادم الحرمين الشريفين مبادرة الأمير محمد بن سلمان ولي العهد بإصدار البنك المركزي السعودي (ساما) جنيهاً عربياً سعودياً من الذهب البنفسجي النادر", publishedAt: at(8) },
    { id: 2, title: "الأول من نوعه في العالم.. إصدار تذكاري للجنيه العربي السعودي (صور)", summary: "أصدرت السعودية اليوم الخميس إصدارا تذكاريا للجنيه العربي السعودي في خطوة وصفت بأنها الأولى من نوعها عالميا.", publishedAt: at(9) },
    { id: 3, title: "الهلال يهزم الدرعية ويعزز الصدارة في دوري روشن", summary: "", publishedAt: at(10) },
  ]);
  assert.equal(r[0].newKey, r[1].newKey);
  assert.notEqual(r[0].newKey, r[2].newKey);
});

test("RSS parsing keeps safe links and plain text only", () => {
  const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
    <item><title><![CDATA[خبر <b>أول</b>]]></title><link>https://example.com/a?x=1&amp;y=2</link>
      <dc:creator>المواطن - واس</dc:creator><description><![CDATA[<p>ملخص &quot;مهم&quot;</p>]]></description><pubDate>Thu, 03 Dec 2026 10:00:00 GMT</pubDate></item>
    <item><title>رابط خطر</title><link>javascript:alert(1)</link></item>
    <item><title>بلا تاريخ</title><link>https://example.com/b</link></item>
  </channel></rss>`;
  const items = parseFeed(xml);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, "خبر أول");
  assert.equal(items[0].byline, "المواطن - واس");
  assert.equal(items[0].url, "https://example.com/a?x=1&y=2");
  assert.equal(items[0].summary, 'ملخص "مهم"');
  assert.equal(items[0].publishedAt.toISOString(), "2026-12-03T10:00:00.000Z");
  assert.equal(items[1].publishedAt, null);
  assert.equal(safeUrl("data:text/html,x"), "");
});

test("resolve a missing carrier byline from the publisher article metadata", async () => {
  const article = { sourceId: "almowaten", url: "https://www.almowaten.net/2026/12/story/" };
  const fetch = async () => new Response('<script type="application/ld+json">{"@type":"NewsArticle","author":{"name":"المواطن - واس"}}</script>');
  assert.equal(await readPublisherByline(article, fetch), "المواطن - واس");
  assert.equal(await readPublisherByline({ ...article, url: "https://other.example/news/" }, fetch), null);
});

test("Atom entries are parsed", () => {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>tag:1</id><title>عنوان</title>
    <link rel="alternate" href="https://example.com/x"/><updated>2026-12-03T10:00:00Z</updated><summary>نص</summary><author><name>المواطن - واس</name></author></entry></feed>`;
  const [item] = parseFeed(xml);
  assert.equal(item.url, "https://example.com/x");
  assert.equal(item.guid, "tag:1");
  assert.equal(item.byline, "المواطن - واس");
});

test("SPA (واس) news JSON: section label and dateline dropped, Arabic only, safe ids", () => {
  const json = JSON.stringify({ data: [
    { uuid: "N2742911", locale: "ar", title: "سياسي / اهتمامات الصحف السودانية", published_at: 1796365844,
      content: "الخرطوم 24 جمادى الآخرة 1448 هـ الموافق  04 ديسمبر 2026 م واس\n    \u200bسلّطت الصحف السودانية الضوء" },
    { uuid: "N1", locale: "ar", title: "سياحة وترفيه / موسم الرياض", content: "<p>نص بلا تاريخ</p>" },
    { uuid: "N2", locale: "en", title: "Weather Forecast for Friday", published_at: 1796356504 },
    { uuid: "../x", locale: "ar", title: "معرّف غير صالح" },
  ], message: "" });
  const items = parseSpaNews(json);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, "اهتمامات الصحف السودانية");
  assert.equal(items[0].url, "https://www.spa.gov.sa/N2742911");
  assert.equal(items[0].guid, "N2742911");
  assert.equal(items[0].summary, "\u200bسلّطت الصحف السودانية الضوء".replace("\u200b", ""));
  assert.equal(items[0].publishedAt.toISOString(), "2026-12-04T06:30:44.000Z");
  assert.equal(items[1].title, "موسم الرياض");
  assert.equal(items[1].summary, "نص بلا تاريخ");
  assert.equal(items[1].publishedAt, null);
  assert.ok(isSpaFeed("https://portalapi.spa.gov.sa/api/v1/news?by_latest=1"));
  assert.ok(!isSpaFeed("https://sabq.org/api/rss/articles"));
});

const at = (h) => new Date(Date.UTC(2026, 11, 3, h));

test("similar headlines from different outlets share a story; unrelated ones do not", () => {
  const incoming = [
    { id: 1, title: "دوريات الأمن تضبط مقيمة لممارستها التسول في الرياض", summary: "", publishedAt: at(8) },
    { id: 2, title: "دوريات الأمن بمنطقة الرياض تضبط مقيمة لممارستها التسول", summary: "", publishedAt: at(9) },
    { id: 3, title: "الهلال يهزم الدرعية ويعزز الصدارة في دوري روشن", summary: "", publishedAt: at(10) },
  ];
  const r = assign([], incoming);
  assert.equal(r[0].newKey, r[1].newKey);
  assert.notEqual(r[0].newKey, r[2].newKey);
});

test("existing stories keep their ids", () => {
  const pool = [{ id: 10, storyId: 77, title: "وزير المالية السوري يرفض سداد ديون بلاده لروسيا", summary: "" }];
  const [r] = assign(pool, [
    { id: 11, title: "وزير المالية السوري يرفض سداد ديون نظام الأسد لروسيا وإيران", summary: "", publishedAt: at(12) },
  ]);
  assert.equal(r.storyId, 77);
});

test("anchor check prevents single-linkage story drift via a bridging article", () => {
  // Real failure mode: a bridging report linking a missile interception to oil prices
  // must not pull subsequent pure oil/gold market reports into the missile story.
  const pool = [
    {
      id: 1,
      storyId: 20,
      title: "السعودية.. اعتراض صاروخ استهدف الرياض وسقوط شظايا على برج",
      summary: "أعلن الدفاع المدني السعودي اعتراض صاروخ استهدف مدينة الرياض وسقوط شظايا على أحد الأبراج دون إصابات.",
    },
    {
      id: 2,
      storyId: 20,
      title: "التحالف يعترض صاروخا نحو الرياض وأسعار النفط تقفز والذهب يرتفع",
      summary: "ارتفعت أسعار النفط والذهب في الأسواق العالمية عقب اعتراض صاروخ استهدف الرياض وتصاعد التوتر.",
    },
  ];
  const [market, followUp] = assign(pool, [
    {
      id: 3,
      title: "الذهب يتراجع والدولار يهيمن.. والنفط يواصل الانحدار وسط وفرة الإمدادات",
      summary: "تراجعت أسعار الذهب والنفط في التعاملات العالمية مع صعود الدولار وتوقعات وفرة الإمدادات.",
      publishedAt: at(13),
    },
    {
      id: 4,
      title: "الدفاع المدني بالرياض: لا إصابات جراء سقوط شظايا الصاروخ على البرج",
      summary: "أكد الدفاع المدني مباشرة موقع سقوط الشظايا في الرياض وعدم تسجيل أي إصابات بشرية.",
      publishedAt: at(14),
    },
  ]);
  assert.equal(market.storyId, null, "unrelated market article must not drift into the missile story");
  assert.equal(followUp.storyId, 20, "real follow-up connected to the anchor still joins the story");
});

test("appSummary ends cleanly on a complete sentence before falling back to ellipsis", async () => {
  const { appSummary } = await import("../lib/views.js");
  const text = "نشرت جريدة أم القرى اللائحة التنفيذية لنظام المشتريات الحكومية الجديد ويبدأ العمل بها في يناير 2027. وحددت اللائحة مهلًا جديدة لصرف مستحقات المتعاقدين ومنعت الجهات المتأخرة في السداد من الترسية دون موافقة وزارة المالية وفق ضوابط تفصيلية مطولة.";
  const clipped = appSummary(text, "عنوان مختلف", 150);
  assert.equal(clipped, "نشرت جريدة أم القرى اللائحة التنفيذية لنظام المشتريات الحكومية الجديد ويبدأ العمل بها في يناير 2027.");
  assert.ok(!clipped.endsWith("…"));
});

test("development detection: repeats vs new information", () => {
  const prev = ["«الدفاع السعودية»: استشهاد وإصابة ضباط سوريين خلال تدريب بحري مشترك"];
  assert.equal(isDevelopment("استشهاد وإصابة ضباط سوريين خلال تدريب بحري مشترك", prev), false);
  assert.equal(isDevelopment("الدفاع السورية: استشهاد 4 ضباط", prev), true);
  assert.equal(isDevelopment("أي عنوان", []), true);
});

test("Arabic counting forms", () => {
  assert.equal(outletsText(1), "مصدر واحد");
  assert.equal(outletsText(2), "مصدران");
  assert.equal(outletsText(5), "5 مصادر");
  assert.equal(outletsText(12), "12 مصدرًا");
  assert.equal(counted(3, ["a", "b", "c", "d"]), "3 c");
  const now = new Date("2026-12-03T12:00:00Z");
  assert.equal(ago(new Date("2026-12-03T11:58:00Z"), now), "قبل دقيقتين");
  assert.equal(ago(new Date("2026-12-03T09:00:00Z"), now), "قبل 3 ساعات");
});

test("repeats attach to the development before them", () => {
  const devs = developmentsOf([
    { id: 1, is_development: true },
    { id: 2, is_development: false },
    { id: 3, is_development: true },
    { id: 4, is_development: false },
  ]);
  assert.deepEqual(devs.map((d) => [d.id, d.repeats.map((r) => r.id)]), [[1, [2]], [3, [4]]]);
});

test("repeats fetched before the first marked development attach to the opening", () => {
  const devs = developmentsOf([
    { id: 1, is_development: false },
    { id: 2, is_development: false },
    { id: 3, is_development: true },
    { id: 4, is_development: false },
  ]);
  assert.deepEqual(devs.map((d) => [d.id, d.repeats.map((r) => r.id)]), [[3, [1, 2, 4]]]);
});

test("pages escape feed text and drop unsafe links", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  const evil = '<script>alert("x")</script>';
  const html = storyPage({
    story: { id: 5, title: evil },
    articles: [
      { id: 1, title: evil, summary: evil, url: "javascript:alert(1)", published_at: now, fetched_at: now, is_development: true, source_id: "a", source_name: evil },
    ],
    outlets: 3,
    now,
    baseUrl: "https://taghayar.com",
  });
  assert.ok(!html.includes("<script>alert"));
  assert.ok(!html.includes("javascript:"));
  assert.ok(html.includes(esc(evil)));
  const empty = movingPage({ stories: [], outlets: 12, now, baseUrl: "https://taghayar.com" });
  assert.ok(empty.includes("لا قصص جديدة الآن"));
});

test("story page renders the latest development once and keeps every development anchor", () => {
  const at = (iso) => new Date(iso);
  const articles = [
    { id: 11, title: "التطور الأول", summary: "ملخص أول", url: "https://a.example/1", published_at: at("2026-12-02T20:00:00Z"), fetched_at: at("2026-12-02T20:01:00Z"), is_development: true, source_id: "a", source_name: "مصدر أ" },
    { id: 12, title: "نسخة التطور الأول", summary: "", url: "https://b.example/1", published_at: at("2026-12-02T20:10:00Z"), fetched_at: at("2026-12-02T20:11:00Z"), is_development: false, source_id: "b", source_name: "مصدر ب" },
    { id: 13, title: "التطور الأوسط", summary: "ملخص أوسط", url: "https://b.example/2", published_at: at("2026-12-03T20:00:00Z"), fetched_at: at("2026-12-03T20:01:00Z"), is_development: true, source_id: "b", source_name: "مصدر ب" },
    { id: 14, title: "نسخة التطور الأوسط", summary: "", url: "https://a.example/2", published_at: at("2026-12-03T20:10:00Z"), fetched_at: at("2026-12-03T20:11:00Z"), is_development: false, source_id: "a", source_name: "مصدر أ" },
    { id: 15, title: "التطور الأخير", summary: "ملخص أخير", url: "https://b.example/3", published_at: at("2026-12-04T20:00:00Z"), fetched_at: at("2026-12-04T20:01:00Z"), is_development: true, source_id: "b", source_name: "مصدر ب" },
    { id: 16, title: "نسخة التطور الأخير", summary: "", url: "https://a.example/3", published_at: at("2026-12-04T20:10:00Z"), fetched_at: at("2026-12-04T20:11:00Z"), is_development: false, source_id: "a", source_name: "مصدر أ" },
  ];
  const html = storyPage({ story: { id: 7, title: "قصة" }, articles, outlets: 2, now: at("2026-12-04T12:00:00Z"), baseUrl: "https://taghayar.com" });
  assert.equal((html.match(/id="dev-15"/g) || []).length, 1, "latest anchor appears once");
  assert.match(html, /<article class="ev latest" id="dev-15"/);
  // One sequence, newest first, closed by the first report.
  const at15 = html.indexOf('id="dev-15"'), at13 = html.indexOf('id="dev-13"'), at11 = html.indexOf('id="dev-11"');
  assert.ok(at15 < at13 && at13 < at11);
  assert.match(html, /<article class="ev opening" id="dev-11"[^>]*data-opening="true"/);
  assert.match(html, /ما أضافته المصادر/);
  assert.match(html, /الجمعة/);
  assert.match(html, /id="dev-11"/);
  assert.match(html, /شارك هذا التطور/);
  assert.match(html, /أبلغ عن هذا التطور/);
  assert.doesNotMatch(html, /نسخة التطور الأخير/);
  assert.match(html, /الأربعاء/);
  assert.match(html, /الخميس/);
});

test("the opening development is neutral until a real development exists", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const html = storyPage({
    story: { id: 8, title: "قصة الافتتاح" },
    articles: [
      { id: 21, title: "الافتتاحية", summary: "ملخص الافتتاحية", url: "https://a.example/1", published_at: now, fetched_at: now, is_development: true, source_id: "a", source_name: "مصدر أ", new_line: "صياغة تحليلية" },
      { id: 22, title: "نسخة الافتتاحية", summary: "", url: "https://b.example/1", published_at: now, fetched_at: now, is_development: false, source_id: "b", source_name: "مصدر ب" },
    ],
    outlets: 2,
    now,
    baseUrl: "https://taghayar.com",
  });
  assert.match(html, /<article class="ev opening" id="dev-21"/);
  assert.match(html, /ما ورد حتى الآن/);
  assert.match(html, /لم يرد تطور جديد بعد/);
  assert.match(html, /بداية القصة/);
  assert.doesNotMatch(html, /ما أضافه/);
  assert.doesNotMatch(html, /آخر تطور/);
  assert.doesNotMatch(html, /article:modified_time/);
  assert.doesNotMatch(html, /نسخة الافتتاحية/);
  assert.match(html, /data-report="8" data-article="21"/);
  assert.match(html, /href="#dev-21"/);
  assert.match(html, /قصة الافتتاح/);
});

test("moving and archive cards keep an opening neutral", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const story = {
    id: 31, title: "قصة قائمة", created_at: now, last_development_at: now,
    outlets: 2, developments: 1, recent_devs: 1, repeats_since: 0,
    latest_id: 301, latest_title: "عنوان الافتتاح", latest_source: "مصدر أ",
    latest_at: now, devs_fetched_at: now, hourly: [0, 0, 0, 0, 0, 1],
  };
  const moving = movingPage({ stories: [story], outlets: 2, now, baseUrl: "https://taghayar.com" });
  assert.match(moving, /بداية القصة في مصدر أ/);
  assert.doesNotMatch(moving, /الجديد:/);
  const archive = archivePage({ stories: [story], page: 1, totalPages: 1, total: 1, outlets: 2, now, baseUrl: "https://taghayar.com" });
  assert.match(archive, /بداية القصة:/);
  assert.doesNotMatch(archive, /آخر تطور:/);
});

test("search engines list only stories several outlets covered", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  const art = (id, source_id) => ({ id, title: `خبر ${id}`, summary: `ملخص ${id}`, url: "https://example.com/a", published_at: now, fetched_at: now, is_development: id === 1, source_id, source_name: source_id });
  const page = (articles) => storyPage({ story: { id: 9, title: "قصة" }, articles, outlets: 12, now, baseUrl: "https://taghayar.com" });
  const single = page([art(1, "a"), art(2, "a")]);
  assert.ok(single.includes('<meta name="robots" content="noindex">'), "one outlet: noindex");
  const shared = page([art(1, "a"), art(2, "b")]);
  assert.ok(shared.includes('<meta name="robots" content="noindex">'), "a repeat-only second outlet does not make the story indexable");
  assert.ok(shared.includes('<link rel="canonical" href="https://taghayar.com/story/9">'));
  assert.ok(shared.includes('<meta property="og:type" content="article">'));
  assert.ok(shared.includes('<meta property="og:url" content="https://taghayar.com/story/9">'));
  assert.ok(shared.includes('<meta property="og:image" content="https://taghayar.com/static/og-card.png">'));
  assert.ok(shared.includes('<meta name="twitter:card" content="summary_large_image">'));
  const ldBlocks = [...shared.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1]));
  assert.equal(ldBlocks.find((b) => b["@type"] === "NewsArticle")?.headline, "قصة");
  assert.equal(ldBlocks.find((b) => b["@type"] === "BreadcrumbList")?.itemListElement.length, 2);
  assert.ok(followingPage({ outlets: 3, baseUrl: "https://taghayar.com" }).includes('content="noindex"'), "personal page");
  assert.ok(messagePage({ title: "لم نجد هذه الصفحة", text: "x" }).includes('content="noindex"'), "error page");
});

test("structured data stays valid JSON and cannot close its script block", () => {
  const evil = '</script><script>alert("x")</script> & "quotes"';
  const out = jsonLd({ name: evil });
  assert.ok(!out.includes("</script"));
  assert.ok(!out.includes("<"));
  assert.equal(JSON.parse(out).name, evil);
  const now = new Date("2026-12-03T12:00:00Z");
  const home = movingPage({ stories: [], outlets: 12, now, baseUrl: "https://taghayar.com/" });
  assert.ok(home.includes('<link rel="canonical" href="https://taghayar.com/">'), "trailing slash on baseUrl normalized");
  assert.ok(home.includes('data-theme-toggle'));
  assert.ok(home.includes("الوضع الليلي"));
  assert.ok(home.includes("الوضع النهاري"));
  assert.ok(home.includes('<link rel="alternate" type="application/rss+xml"'));
  const block = home.match(/<script type="application\/ld\+json">(.*?)<\/script>/s);
  assert.ok(block, "home page carries WebSite data");
  assert.equal(JSON.parse(block[1])["@type"], "WebSite");
});

test("the sitemap escapes its URLs and preserves full ISO timestamps and date-only strings", () => {
  const xml = sitemapXml([
    { loc: "https://taghayar.com/" },
    { loc: "https://taghayar.com/spending", lastmod: "2026-11-28" },
    { loc: "https://taghayar.com/story/1?a=1&b=2", lastmod: "2026-12-03T23:30:00Z" },
  ]);
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(xml.includes("<loc>https://taghayar.com/spending</loc><lastmod>2026-11-28</lastmod>"));
  assert.ok(xml.includes("<loc>https://taghayar.com/story/1?a=1&amp;b=2</loc><lastmod>2026-12-03T23:30:00.000Z</lastmod>"));
  assert.ok(xml.includes("<url><loc>https://taghayar.com/</loc></url>"));
});

test("archive page and RSS feed render valid pagination, metadata and XML", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  const stories = [
    {
      id: 42,
      title: "خبر مهم & عاجل",
      created_at: now,
      outlets: 3,
      developments: 2,
      latest_title: "تطور جديد",
      latest_summary: "تفاصيل إضافية عن الخبر.",
      latest_source: "واس",
      latest_at: now,
    },
  ];
  const p2 = archivePage({ stories, page: 2, totalPages: 3, total: 75, outlets: 10, now, baseUrl: "https://taghayar.com" });
  assert.ok(p2.includes('<link rel="canonical" href="https://taghayar.com/archive?page=2">'));
  assert.ok(p2.includes('<link rel="prev" href="https://taghayar.com/archive">'));
  assert.ok(p2.includes('<link rel="next" href="https://taghayar.com/archive?page=3">'));
  assert.ok(p2.includes('href="/story/42"'));
  const rss = rssXml({ stories, baseUrl: "https://taghayar.com", now });
  assert.ok(rss.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(rss.includes("<title>خبر مهم &amp; عاجل</title>"));
  assert.ok(rss.includes("<link>https://taghayar.com/story/42</link>"));
  assert.ok(rss.includes('href="https://taghayar.com/rss.xml" rel="self"'));
});

test("without a database the server keeps serving the static demo and survives odd paths", async () => {
  const { createApp, clientIp } = await import("../server.js");
  const http = await import("node:http");
  const server = http.createServer(createApp({ db: () => null }));
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    assert.equal(home.headers.get("x-robots-tag"), "noindex, nofollow");
    const etag = home.headers.get("etag");
    assert.ok(etag, "200 response carries an ETag");
    assert.ok((await home.text()).includes('<script src="data.js"'));
    // Conditional request with matching ETag returns 304 Not Modified.
    const notMod = await fetch(`${base}/`, { headers: { "if-none-match": etag } });
    assert.equal(notMod.status, 304);
    // Sitemap and RSS return 503 with Retry-After when DB is unavailable.
    const sm = await fetch(`${base}/sitemap.xml`);
    assert.equal(sm.status, 503);
    assert.equal(sm.headers.get("retry-after"), "60");
    assert.equal((await fetch(`${base}/rss.xml`)).status, 503);
    // Trailing slashes redirect 301 to the canonical path.
    const redir = await fetch(`${base}/spending/?x=1`, { redirect: "manual" });
    assert.equal(redir.status, 301);
    assert.equal(redir.headers.get("location"), "/spending?x=1");
    // Versioned static assets get immutable caching and WOFF2 / OG card are served.
    const fontRes = await fetch(`${base}/assets/plex-regular.woff2?v=abc`);
    assert.equal(fontRes.status, 200);
    assert.equal(fontRes.headers.get("content-type"), "font/woff2");
    assert.equal(fontRes.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal((await fetch(`${base}/static/og-card.png`)).status, 200);
    // Compression works for compressible assets >= 1 KB.
    const cssRes = await new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/styles.css", headers: { "accept-encoding": "gzip" } }, (res) => {
        res.resume();
        resolve(res);
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(cssRes.headers["content-encoding"], "gzip");
    assert.equal((await fetch(`${base}/data.js`)).status, 200);
    assert.equal((await fetch(`${base}/story/1`)).status, 404);
    // A raw "//" request line once threw outside the error handler and killed the process.
    const raw = await new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "//", method: "GET" }, (res) => resolve(res.statusCode));
      req.on("error", reject);
      req.end();
    });
    assert.ok(raw >= 400);
    assert.equal((await fetch(`${base}/healthz`)).status, 200, "still alive");
    const robotsTxt = await (await fetch(`${base}/robots.txt`)).text();
    assert.match(robotsTxt, /^Sitemap: https:\/\/taghayar\.com\/sitemap\.xml$/m);
    assert.match(robotsTxt, /^Disallow: \/healthz$/m);
  } finally {
    server.close();
  }
  assert.equal(clientIp({ headers: { "x-forwarded-for": "6.6.6.6, 1.2.3.4" }, socket: {} }), "1.2.3.4");
  assert.equal(clientIp({ headers: { "x-real-ip": "9.9.9.9", "x-forwarded-for": "6.6.6.6" }, socket: {} }), "9.9.9.9");
});

test("a story with only its first report shows the lead, not a zero counter", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const first = {
    id: 41, title: "تعديل نظام المحاماة", created_at: new Date("2026-12-04T11:09:00Z"), last_development_at: now,
    outlets: 1, developments: 1, recent_devs: 1, repeats_since: 0, latest_id: 401,
    latest_title: "تعديل نظام المحاماة", latest_summary: "قرر مجلس الوزراء   تعديل نظام المحاماة في المملكة <b>.",
    latest_source: "أخبار 24", latest_at: now, devs_fetched_at: now, hourly: [0, 0, 0, 0, 0, 1],
  };
  const card = (story) => movingPage({ stories: [story], outlets: 17, now, baseUrl: "https://taghayar.com" }).match(/<article class="row[\s\S]*?<\/article>/)[0];
  const html = card(first);
  assert.match(html, /^<article class="row start">/);
  assert.doesNotMatch(html, /class="pulse"|آخر ساعتين|تطورًا|class="delta"/);
  assert.match(html, /<p class="excerpt">قرر مجلس الوزراء تعديل نظام المحاماة في المملكة &lt;b&gt;\.<\/p>/);
  assert.match(html, /<div class="meta">بداية القصة في أخبار 24 \/ قبل 51 دقيقة<\/div>/);
  assert.match(html, /data-follow="41" data-latest="\d+"/);
  // No lead, or one that only repeats the headline: the headline and the source line stand alone.
  assert.doesNotMatch(card({ ...first, latest_summary: first.latest_title }), /class="excerpt"/);
  assert.doesNotMatch(card({ ...first, latest_summary: null }), /class="excerpt"/);
  // A long lead is clipped at a word.
  const long = card({ ...first, latest_summary: "كلمة ".repeat(80) });
  assert.match(long, /<p class="excerpt">(?:كلمة ?){30,42}…<\/p>/);
  // Reprints by other outlets are named; a real development brings the counter back.
  assert.match(card({ ...first, outlets: 3 }), /بداية القصة في أخبار 24 \/ قبل 51 دقيقة \/ 3 مصادر/);
  const moved = card({ ...first, outlets: 2, developments: 2, recent_devs: 2, latest_title: "إضافة من مصدر ثان", latest_source: "المواطن" });
  assert.match(moved, /^<article class="row">/);
  assert.match(moved, /class="pulse"><strong>1<\/strong><span>تطور في آخر ساعتين/);
  assert.match(moved, /<b>الجديد:<\/b> إضافة من مصدر ثان/);
  const resting = card({ ...first, outlets: 2, developments: 2, recent_devs: 0, created_at: new Date("2026-12-03T08:00:00Z"), latest_title: "إضافة أقدم" });
  assert.match(resting, /^<article class="row still">/);
  assert.doesNotMatch(resting, /class="pulse"|آخر ساعتين/);
  assert.match(resting, /class="delta"/);
  assert.match(resting, /<b>آخر تطور:<\/b> إضافة أقدم/);
});

test("a story entry says what its report added and keeps what the client script reads", () => {
  const at = (iso) => new Date(iso);
  const now = at("2026-12-04T14:00:00Z");
  const a = (id, extra) => ({ id, summary: "", url: `https://x.example/${id}`, is_development: true, source_id: "s" + id, source_name: "مصدر " + id, new_line: null, ...extra });
  const articles = [
    a(1, { title: "عنوان القصة", summary: "مقدمة الخبر الأول كما كتبها الناشر.", published_at: at("2026-12-04T13:04:00Z"), fetched_at: at("2026-12-04T13:05:00Z") }),
    a(2, { title: "عنوان ثانٍ", new_line: "أضاف المصدر الثاني رقمًا.", published_at: at("2026-12-04T13:01:00Z"), fetched_at: at("2026-12-04T13:06:00Z") }),
    a(3, { title: "عنوان ثالث", summary: "مقتطف الخبر الثالث.", new_line: "أضاف المصدر الثالث تاريخًا.", source_id: "s2", source_name: "مصدر 2", published_at: at("2026-12-04T13:08:00Z"), fetched_at: at("2026-12-04T13:09:00Z") }),
    a(4, { title: "بلا رابط", url: "javascript:alert(1)", published_at: at("2026-12-04T13:02:00Z"), fetched_at: at("2026-12-04T13:07:00Z") }),
  ].sort((x, y) => x.published_at - y.published_at);
  const html = storyPage({ story: { id: 5, title: "عنوان القصة" }, articles, outlets: 17, now, baseUrl: "https://taghayar.com" });
  const card = (id) => html.match(new RegExp(`<article class="ev[^"]*" id="dev-${id}"[\\s\\S]*?</article>`))[0];

  // The first report is the earliest one received, shown by its lead; its headline is the page title already.
  assert.match(card(1), /<b class="ev-label">بداية القصة<\/b>/);
  assert.match(card(1), /<p class="ev-main">مقدمة الخبر الأول كما كتبها الناشر\.<\/p>/);
  assert.match(card(1), /<b>مصدر 1<\/b> اقرأ لدى المصدر/);
  // A later report is shown by what it added, with its own headline beside the source.
  assert.match(card(2), /<p class="ev-main">أضاف المصدر الثاني رقمًا\.<\/p>/);
  assert.match(card(2), /data-outlet="s2"><b>مصدر 2<\/b> عنوان ثانٍ/);
  assert.doesNotMatch(card(2), /ev-label|ev-more/);
  // The latest one is labelled and carries the publisher's excerpt as well.
  assert.match(card(3), /<b class="ev-label">آخر ما ورد<\/b><time[^>]*>قبل 52 دقيقة \/ /);
  assert.match(card(3), /<p class="ev-more">مقتطف الخبر الثالث\.<\/p>/);
  // No line from Claude and an unsafe link: the headline alone, and the source without a link.
  assert.match(card(4), /<p class="ev-main">بلا رابط<\/p>/);
  assert.match(card(4), /<div class="ev-src"><b>مصدر 4<\/b><\/div>/);
  assert.doesNotMatch(html, /javascript:/);

  // Order: latest, then earlier additions newest first, then the first report.
  const order = [...html.matchAll(/id="dev-(\d+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ["3", "4", "2", "1"]);
  // What public/app.js reads.
  assert.match(html, /<div class="story-top" data-story="5" data-latest="\d+">/);
  assert.match(html, /data-follow="5" data-latest="\d+" aria-pressed="false">تابع القصة/);
  assert.match(html, /<div class="push-slot" data-push-slot hidden/);
  assert.equal((html.match(/<span class="tag" hidden>منذ قراءتك<\/span>/g) || []).length, 4);
  assert.match(card(1), /data-opening="true"/);
  assert.match(card(2), /<div class="ev-tools"><a href="#dev-2" aria-label="شارك هذا التطور" data-share-dev data-share-text="[^"]+">مشاركة<\/a><span data-share-status role="status"><\/span><button class="linkish" type="button" aria-label="أبلغ عن هذا التطور" data-report="5" data-article="2">بلاغ<\/button><span class="report-done" data-report-done hidden/);
  assert.match(card(1), /aria-label="شارك بداية القصة"/);
  // Facts under the title, and sources as names with a count only above one.
  assert.match(html, /<span class="facts">بدأت قبل 56 دقيقة \/ 3 مصادر \/ 3 تطورات<\/span>/);
  assert.match(html, /<ul class="outlets-list"><li>مصدر 2 <span>خبران<\/span><\/li><li>مصدر 4<\/li><li>مصدر 1<\/li><\/ul>/);
  assert.match(html, /<button class="linkish" type="button" data-report="5">أبلغ عن خبر في غير مكانه<\/button>\s*<div class="done" data-report-done/);
});

test("search matches an editorial brief only after that table exists", async () => {
  const sqlFor = async (ok) => {
    let sql = "";
    const db = {
      query: async (text) => {
        sql = text;
        if (text.includes("to_regclass")) return { rows: [{ ok }] };
        return { rows: [] };
      },
    };
    await searchStories(db, "المشتريات", new Date("2026-12-04T10:00:00Z"));
    return sql;
  };
  assert.match(await sqlFor(true), /story_briefs/);
  assert.doesNotMatch(await sqlFor(false), /story_briefs/);
});

test("searchTerms normalizes Arabic variants, digits, punctuation, and caps length", () => {
  assert.deepEqual(searchTerms("  حسابُ المواطن — دفعة ١٢! "), ["حساب", "المواطن", "دفعه", "12"]);
  assert.deepEqual(searchTerms("إقتصاد أرامكو أرامكو"), ["اقتصاد", "ارامكو"]);
  assert.deepEqual(searchTerms("أ ب ج د ه و ز ح ط ي"), []);
  assert.equal(searchTerms("واحد اثنان ثلاثة أربعة خمسة ستة سبعة ثمانية").length, 6);
});

test("todayPage and movingPage render the 60-second briefing cleanly", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const make = (id, extra = {}) => ({
    id,
    title: `قصة ${id}`,
    brief_headline: `عنوان تحريري ${id}`,
    status_now: `الخلاصة الآن للقصة ${id}.`,
    key_fact: id === 1 ? "3.4 مليارات ريال" : null,
    section: "local",
    created_at: new Date("2026-12-04T09:00:00Z"),
    last_development_at: now,
    outlets: 3,
    developments: id === 1 ? 3 : 1,
    recent_devs: 1,
    repeats_since: 0,
    latest_id: 100 + id,
    latest_title: `تطور ${id}`,
    latest_line: id === 1 ? "أُودع الدعم في حسابات المستفيدين." : null,
    latest_change_kind: id === 1 ? "figure" : null,
    latest_summary: `ملخص ${id}`,
    latest_source: "واس",
    latest_at: now,
    latest_fetched_at: now,
    devs_fetched_at: now,
    hourly: [0, 0, 0, 0, 0, 1],
    ...extra,
  });
  const stories = [make(1), make(2)];
  const home = movingPage({ stories, allStories: stories, outlets: 17, now, baseUrl: "https://taghayar.com" });
  assert.match(home, /class="today-strip" href="\/today"/);
  assert.match(home, /خلاصة اليوم في دقيقة/);
  const singleHome = movingPage({ stories: [make(1)], allStories: [make(1)], outlets: 17, now, baseUrl: "https://taghayar.com" });
  assert.doesNotMatch(singleHome, /class="today-strip"/);

  const html = todayPage({ stories, outlets: 17, now, baseUrl: "https://taghayar.com" });
  assert.match(html, /<h1>خلاصة اليوم في دقيقة<\/h1>/);
  assert.match(html, /<div class="brief-num" aria-hidden="true">01<\/div>/);
  assert.match(html, /<div class="brief-num" aria-hidden="true">02<\/div>/);
  assert.match(html, /عنوان تحريري 1/);
  assert.match(html, /3\.4 مليارات ريال/);
  assert.match(html, /الخلاصة الآن للقصة 1\./);
  assert.match(html, /<span class="delta-kind">أرقام جديدة<\/span>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/taghayar\.com\/today">/);

  const api = appToday(stories, 17, now);
  assert.equal(api.date, "2026-12-04");
  assert.equal(api.storiesCount, 2);
  assert.equal(api.developmentsCount, 2);
  assert.equal(api.stories[0].title, "عنوان تحريري 1");
  assert.equal(api.stories[0].brief, "الخلاصة الآن للقصة 1.");
  assert.equal(api.stories[0].keyFact, "3.4 مليارات ريال");
});

test("searchPage, archivePage search form, and appSearch work cleanly", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const hit = {
    id: 7,
    title: "أرامكو تعلن مراجعة أسعار الديزل",
    brief_headline: "أرامكو تعدّل أسعار الديزل السنوية",
    status_now: "دخلت الأسعار الجديدة حيز التنفيذ اليوم.",
    key_fact: "تحديث سنوي",
    outlets: 4,
    developments: 2,
    created_at: new Date("2026-12-04T08:00:00Z"),
    latest_title: "تفاصيل الأسعار الجديدة",
    latest_line: "بدأ تطبيق التسعيرة الجديدة في المحطات.",
    latest_change_kind: "figure",
    latest_source: "واس",
    latest_at: now,
  };
  const page = searchPage({ query: "ارامكو", stories: [hit], outlets: 17, now, baseUrl: "https://taghayar.com" });
  assert.match(page, /<meta name="robots" content="noindex">/);
  assert.match(page, /action="\/search"/);
  assert.match(page, /أرامكو تعدّل أسعار الديزل السنوية/);
  assert.match(page, /دخلت الأسعار الجديدة حيز التنفيذ اليوم\./);
  assert.match(page, /تحديث سنوي/);

  const empty = searchPage({ query: "كلمةغيرموجودة", stories: [], outlets: 17, now, baseUrl: "https://taghayar.com" });
  assert.match(empty, /لا نتائج لـ «كلمةغيرموجودة»/);

  const arch = archivePage({ stories: [hit], page: 1, totalPages: 1, total: 1, outlets: 17, now, baseUrl: "https://taghayar.com" });
  assert.match(arch, /<form class="search-form" action="\/search"/);

  const json = appSearch({ query: "ارامكو", stories: [hit] });
  assert.equal(json.query, "ارامكو");
  assert.equal(json.total, 1);
  assert.equal(json.stories[0].title, "أرامكو تعدّل أسعار الديزل السنوية");
  assert.equal(json.stories[0].brief, "دخلت الأسعار الجديدة حيز التنفيذ اليوم.");
  assert.equal(json.stories[0].keyFact, "تحديث سنوي");
});
