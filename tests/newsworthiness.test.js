import test from "node:test";
import assert from "node:assert/strict";
import { assessStory } from "../lib/newsworthiness.js";
import { selectFeed } from "../lib/feed-selection.js";

const now = "2026-12-04T12:00:00Z";
const story = (latest_title, latest_summary = "", extra = {}) => ({
  title: latest_title,
  latest_title,
  latest_summary,
  latest_source_id: "sabq",
  latest_at: "2026-12-04T11:45:00Z",
  outlets: 1,
  developments: 1,
  recent_devs: 1,
  ...extra,
});

test("material national security event is a lead", () => {
  const out = assessStory(story(
    "استهداف صاروخي يصيب مبنى مكتبيًا في الرياض ويؤدي إلى إصابة عدد من الأشخاص",
    "أعلنت الجهات المختصة إصابة عدد من الأشخاص وإخلاء المبنى.",
    { latest_source_id: "spa", outlets: 4 },
  ), now);
  assert.equal(out.tier, "lead");
  assert.match(out.reason, /أثر عام/);
});

test("material global economy update is a lead even with one source", () => {
  const out = assessStory(story(
    "منظمة التعاون الاقتصادي تخفض توقعات النمو العالمي إلى 2.9%",
    "الخفض يعكس تباطؤ الاقتصاد العالمي وتحذيرًا من أثره على الأسواق، بحسب المنظمة.",
    { latest_source_id: "reuters" },
  ), now);
  assert.equal(out.tier, "lead");
  assert.match(out.reason, /اقتصادي/);
});

test("official safety warning with concrete instructions is a useful brief", () => {
  const out = assessStory(story(
    "الدفاع المدني يحذر من إشعال الفحم داخل المنازل",
    "دعا السكان إلى التهوية وإبعاد الفحم عن الأطفال وإطفائه قبل النوم.",
    { latest_source_id: "spa" },
  ), now);
  assert.equal(out.tier, "brief");
  assert.match(out.reason, /مصدر مؤسسي/);
});

test("timed local science event is a brief, not a lead", () => {
  const out = assessStory(story(
    "محطة الفضاء الدولية تعبر سماء جدة مساء اليوم وتُرى بالعين المجردة",
    "يمكن رؤيتها لمدة 6 دقائق بدءًا من الساعة 6:27 مساءً وفق الجمعية الفلكية.",
    { latest_source_id: "spa" },
  ), now);
  assert.equal(out.tier, "brief");
  assert.match(out.reason, /محلية|علمية/);
});

test("training evacuation is not an active disaster", () => {
  const out = assessStory(story(
    "الدفاع المدني ينفذ تجربة إخلاء في مدرسة بالرياض",
    "التجربة التدريبية تحاكي حريقًا وتهدف إلى رفع الجاهزية.",
    { latest_source_id: "spa", outlets: 5, developments: 8, recent_devs: 8 },
  ), now);
  assert.equal(out.tier, "omit");
  assert.match(out.reason, /تجربة أو تدريب/);
});

test("secondary quote does not become an official event", () => {
  const out = assessStory(story(
    "تقرير: وزارة الصحة تعلن إغلاق مستشفى في جدة",
    "نقلت صحيفة محلية عن مصدر أن الوزارة ستغلق المستشفى الأسبوع المقبل.",
    { latest_source_id: "sabq" },
  ), now);
  assert.notEqual(out.tier, "lead");
  assert.match(out.reason, /نقل ثانوي/);
});

test("routine ceremony, speculation, and ordinary policing are omitted", () => {
  for (const title of [
    "اللجنة المنظمة تحصل على شهادة بيئة عمل متميزة",
    "مسؤول يتوقع فوز الفريق في المباراة المقبلة",
    "الشرطة تضبط مخالفًا لنظام البيئة في المدينة",
    "لا صحة لشائعة إخلاء مستشفى في الرياض",
  ]) {
    const out = assessStory(story(title, "تصريح عام بلا إجراء جديد."), now);
    assert.equal(out.tier, "omit", title);
  }
});

test("source count and duplicate development counts do not manufacture importance", () => {
  const one = assessStory(story("ميدان محلي يقيم سباقًا عاديًا غدًا", "خمسة أشواط ضمن الموسم."), now);
  const many = assessStory(story("ميدان محلي يقيم سباقًا عاديًا غدًا", "خمسة أشواط ضمن الموسم.", { outlets: 20, developments: 99, recent_devs: 99 }), now);
  assert.equal(one.tier, "omit");
  assert.equal(many.tier, "omit");
  assert.ok(many.score - one.score <= 4);
});

test("meta-media interest is not a news event", () => {
  const out = assessStory(story(
    "اهتمامات الصحف الباكستانية",
    "عرض لأبرز ما تناولته الصحف دون قرار أو أثر جديد.",
  ), now);
  assert.equal(out.tier, "omit");
});

test("a question about a possible future claim is speculation, not a lead", () => {
  const out = assessStory(story(
    "ما احتمالات مطالبة روسيا بتعويضات؟",
    "تحليل لاحتمالات قانونية دون إعلان مطالبة أو إجراء رسمي.",
  ), now);
  assert.equal(out.tier, "omit");
});

test("an ordinary foreign market close stays omitted even with a precise SPA percentage", () => {
  const out = assessStory(story(
    "البورصة الباكستانية تغلق على تراجع",
    "هبط مؤشر بورصة كراتشي بنسبة (0.26%).",
    { id: 954, latest_source_id: "spa" },
  ), now);
  assert.equal(out.tier, "omit");
});

test("a routine Saudi market close is omitted", () => {
  const out = assessStory(story(
    "السوق السعودية تغلق على ارتفاع",
    "أنهى المؤشر جلسة اليوم بارتفاع محدود، دون قرار أو أثر جديد.",
    { latest_source_id: "spa" },
  ), now);
  assert.equal(out.tier, "omit");
});

test("a regulator suspending trading market-wide is a lead", () => {
  const out = assessStory(story(
    "بورصة كراتشي تعلن تعليق التداول في السوق بعد هبوط المؤشر",
    "أعلنت البورصة تعليق التداول في السوق عقب الهبوط الحاد للمؤشر.",
    { latest_source_id: "spa" },
  ), now);
  assert.equal(out.tier, "lead");
  assert.match(out.reason, /تعليق التداول|تغيير يؤثر/);
});

test("an unrelated percentage in the summary cannot upgrade an ordinary close", () => {
  const out = assessStory(story(
    "الأسهم الأسترالية تغلق على ارتفاع",
    "أعلنت شركة محلية نمو إيراداتها 0.26% خلال الربع الماضي، دون نتيجة جديدة لجلسة السوق.",
    { latest_source_id: "spa" },
  ), now);
  assert.equal(out.tier, "omit");
});

test("a single weak foreign close leaves the feed empty", () => {
  const close = story(
    "البورصة الباكستانية تغلق على تراجع",
    "هبط مؤشر بورصة كراتشي بنسبة (0.26%).",
    { id: 954, latest_source_id: "spa" },
  );
  assert.deepEqual(selectFeed([close], now), []);
});

test("SPA attribution alone does not make a routine ceremony important", () => {
  const out = assessStory(story(
    "تعليم نجران ينظم ملتقى اليوم العالمي للأشخاص ذوي الإعاقة",
    "ملتقى توعوي بمشاركة المجتمعين المحلي والتعليمي وأسرهم.",
    { latest_source_id: "spa" },
  ), now);
  assert.equal(out.tier, "omit");
});


test("a term inside a longer word is not that term", () => {
  const assess = (title, extra) => assessStory(story(title, "", { outlets: 2, ...extra }), now);
  // «تنفي» in «التنفيذ», «يدين» in «للمستفيدين»: neither is a denial or a condemnation.
  assert.equal(assess("تعديل رسوم التأشيرات يدخل حيز التنفيذ غدًا").tier, "lead");
  assert.equal(assess("بدء صرف المعاشات للمستفيدين اليوم").tier, "lead");
  assert.doesNotMatch(assess("الرئيس التنفيذي للشركة يعرض خطة التوسع").reason, /منفي/);
  // «مطار» in «الأمطار» is not an airport, and «يجب» in «يجبر» is not a proposal.
  assert.equal(assess("إلغاء فعالية ترفيهية في القاهرة بسبب الأمطار").tier, "omit");
  assert.doesNotMatch(assess("حريق يجبر السلطات على إخلاء حي سكني في أثينا").reason, /مقترح/);
  // «جدة» in «النجدة» does not make a shipment seized abroad a local one.
  assert.equal(assess("شرطة النجدة تضبط شحنة تهريب 5 أطنان من الحشيش في القاهرة").tier, "omit");
});

test("foreign places that share a Saudi name earn no local weight", () => {
  const score = (title) => assessStory(story(title, "", { latest_source_id: "bbc", outlets: 2 }), now).score;
  assert.equal(score("المملكة المتحدة ترفع سعر الفائدة إلى 5%"), score("بريطانيا ترفع سعر الفائدة إلى 5%"));
  assert.equal(score("قصف على القدس الشرقية يوقع 5 قتلى"), score("قصف على القدس يوقع 5 قتلى"));
  assert.equal(score("اشتباكات الطائفية تتسبب في مقتل 12 شخصا في الهند"), score("اشتباكات عرقية تتسبب في مقتل 12 شخصا في الهند"));
  assert.ok(score("قصف على المنطقة الشرقية يوقع 5 قتلى") > score("قصف على القدس الشرقية يوقع 5 قتلى"));
});

test("the same interception is a lead in either wording", () => {
  for (const title of [
    "الدفاعات الجوية تعترض وتدمر صاروخ كروز حوثيًا بمنطقة الرياض",
    "اعتراض وتدمير صاروخ كروز حوثي بمنطقة الرياض",
  ]) assert.equal(assessStory(story(title, "", { outlets: 2 }), now).tier, "lead", title);
});

test("a stated size orders safety stories, and only a stated one demotes", () => {
  const assess = (title, summary = "") => assessStory(story(title, summary, { latest_source_id: "spa" }), now);
  const weak = assess("زلزال بقوة 5.3 درجات يضرب قبالة سواحل ولاية كوينزلاند الأسترالية");
  assert.equal(weak.tier, "brief");
  assert.match(weak.reason, /دون 6 درجات/);
  // No figure, casualties, or a Saudi location: the quake stays.
  assert.equal(assess("زلزال يضرب تركيا").tier, "lead");
  assert.equal(assess("زلزال بقوة 5.2 يضرب إيران ويخلف 3 قتلى").tier, "lead");
  assert.equal(assess("زلزال بقوة 4.1 درجات يضرب تبوك").tier, "lead");

  const two = assess("وفاة جنديين أمريكيين في الأردن");
  const dozens = assess("62 قتيلا في أعمال شغب بمنطقة بابوا الإندونيسية");
  const hundreds = assess("مقتل المئات في انهيار سد بالسودان");
  const thousands = assess("نيبال تعلن وفاة نحو 4 آلاف شخص جراء الفيضانات");
  const rising = assess("ارتفاع حصيلة قتلى الزلزال في تركيا إلى 1,250");
  assert.ok(two.score < dozens.score && dozens.score < hundreds.score && hundreds.score < thousands.score);
  assert.equal(rising.score, thousands.score);
  assert.equal(hundreds.tier, "lead");

  // A cumulative toll in the summary, and figures that are not deaths, add nothing.
  const blast = "انفجار يصيب مبنى سكنيا في كييف";
  assert.equal(assess(blast, "الحرب أودت بحياة 50 ألف شخص منذ اندلاعها.").score, assess(blast, "ارتفع عدد المصابين 5%.").score);
  assert.equal(assess("متحور جديد لكورونا ينتشر في 18 دولة", "إصابات مؤكدة في 18 دولة.").score, two.score + 1);
});

test("named weather over Saudi regions is a brief; the daily bulletin and foreign rain are not", () => {
  const rain = assessStory(story("أمطار رعدية على 3 مناطق.. ورياح مثيرة للأتربة والغبار في الشرقية والرياض ونجران"), now);
  assert.equal(rain.tier, "brief");
  assert.match(rain.reason, /حالة جوية/);
  assert.equal(assessStory(story("حالة الطقس المتوقعة اليوم في المملكة", "", { latest_source_id: "spa" }), now).tier, "omit");
  assert.equal(assessStory(story("الأمطار تطيح بمسؤول مصري من منصبه"), now).tier, "omit");
});

test("verb forms the lists name explicitly, and figures that are not a death toll", () => {
  const assess = (title) => assessStory(story(title, "", { latest_source_id: "spa", outlets: 2 }), now);
  for (const title of [
    "السعودية تتأهل إلى كأس العالم",
    "هيئة الغذاء والدواء تسحب دواء من الأسواق",
    "أسعار الفائدة تنخفض في أوروبا",
    "السعودية وفرنسا توقعان اتفاقا للطاقة",
    "إسرائيل تقصف مبنى في بيروت",
    "الجمارك تصادر شحنة تهريب 2 مليون قرص في ميناء جدة",
  ]) assert.equal(assess(title).tier, "lead", title);
  for (const title of [
    "عدد الوفيات يرتفع إلى 15% في مستشفيات المنطقة",
    "خلال 2025 وفيات المرور تتراجع في أوروبا",
    "وفاة 15% من المصابين بالفيروس الجديد",
  ]) assert.equal(assess(title).tier, "omit", title);
});

test("market liquidity is not a flood", () => {
  // «سيول» in «سيولة»: found when reading a live market feed.
  const out = assessStory(story("شارك برأيك: كيف تتحرك سيولة السوق السعودي حتى نهاية العام؟"), now);
  assert.equal(out.tier, "omit");
  assert.equal(assessStory(story("سيول جارفة تغرق أحياء في جدة وإخلاء السكان", "", { outlets: 2 }), now).tier, "lead");
});

test("a quake headline that reports no harm is still a weak quake", () => {
  const assess = (title) => assessStory(story(title, "", { latest_source_id: "spa" }), now);
  for (const title of [
    "دون تحذير من تسونامي.. زلزال بقوة 5.3 درجة يضرب قبالة سواحل أستراليا",
    "زلزال بقوة 5.1 يضرب جنوب إيران دون تسجيل أضرار",
    "زلزال بقوة 4.8 يهز اليونان ولا ضحايا",
  ]) assert.equal(assess(title).tier, "brief", title);
  assert.equal(assess("زلزال بقوة 5.6 يضرب إندونيسيا وتحذير من تسونامي").tier, "lead");
  assert.equal(assess("زلزال بقوة 5.2 يضرب إيران ويخلف أضرارا في المباني").tier, "lead");
});

test("a Saudi law or regulation that was enacted or amended is a lead", () => {
  const assess = (title, summary = "", extra = {}) => assessStory(story(title, summary, extra), now);
  // Three real headlines from one afternoon; none names a service the older lists know.
  const amended = assess("تعديل نظام المحاماة بتحديد أعمال المكاتب الأجنبية بالمملكة",
    "قرر مجلس الوزراء تعديل نظام المحاماة في المملكة.", { latest_source_id: "akhbaar24" });
  assert.equal(amended.tier, "lead");
  assert.match(amended.reason, /نظام أو لائحة/);
  // Publication in the official gazette places the story in the Kingdom and attributes it.
  const published = assess("اللائحة الجديدة للمشتريات الحكومية: لا ترسية لجهة متأخرة في صرف مستحقات المتعاقدين",
    "نشرت جريدة «أم القرى» اللائحة التنفيذية لنظام المنافسات والمشتريات الحكومية الجديد.");
  assert.equal(published.tier, "lead");
  assert.equal(published.score, amended.score);
  assert.equal(assess("مرجعية موحدة للمناهج.. تنظيم جديد يمنح «المركز الوطني» ترخيص مناهج المدارس الأهلية",
    "نشرت صحيفة «أم القرى» تنظيم المركز الوطني للمناهج.", { latest_source_id: "ajel" }).tier, "lead");
  assert.equal(assess("«البلديات» تعتمد اشتراطات محال بيع التبغ في المملكة",
    "اعتمدت وزارة البلديات والإسكان الاشتراطات.").tier, "lead");
});

test("a system, a draft, an event and a foreign regime are not Saudi regulations", () => {
  const assess = (title, summary = "", extra = {}) => assessStory(story(title, summary, { latest_source_id: "spa", outlets: 2, ...extra }), now);
  for (const title of [
    "السعودية تعتمد نظام ذكاء اصطناعي جديد في مطارات المملكة",
    "إطلاق نظام إلكتروني جديد لحجز المواعيد في المملكة",
    "طرح مشروع نظام الشركات المهنية لاستطلاع آراء العموم في المملكة",
    "الموافقة على تنظيم معرض الكتاب في الرياض",
    "تعديل النظام الانتخابي في العراق",
    "لاجئون سوريون يرفضون العودة رغم مرور عامين على سقوط النظام",
    "طلاب جامعة أم القرى يحصدون جائزة في مسابقة دولية",
  ]) assert.doesNotMatch(assess(title).reason, /نظام أو لائحة/, title);
  // Without a Saudi place or the gazette, an unattributed single report is not enough.
  assert.equal(assess("ضوابط جديدة لتأجير العقارات", "", { latest_source_id: "sabq", outlets: 1 }).tier, "omit");
});

test("major Saudi citizen-impact services and regional weather qualify", () => {
  const assess = (title, summary = "", extra = {}) => assessStory(story(title, summary, extra), now);
  assert.equal(assess("حساب المواطن يودع 3.4 مليارات ريال دعم دفعة ديسمبر للمستفيدين", "", { latest_source_id: "sabq", outlets: 1 }).tier, "lead");
  assert.equal(assess("أرامكو تعلن مراجعة أسعار الديزل في المملكة", "", { latest_source_id: "sabq", outlets: 1 }).tier, "lead");
  assert.equal(assess("أمطار غزيرة على الباحة وعسير حتى مساء الغد", "", { latest_source_id: "sabq", outlets: 1 }).tier, "brief");
});
