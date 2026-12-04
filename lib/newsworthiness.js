import { normalize, tokens } from "./text.js";

// Match a change and its object in the latest headline. A number, an outlet,
// or a topic mentioned in background paragraphs cannot establish an event.
//
// A term must begin a word: «مطار» does not read «أمطار», nor «يدين» «للمستفيدين».
// Attached particles (و ف ب ل ك س ال) may precede it and a suffix may follow it,
// so «السعودي» still reads «بالسعودية». A term ending in \b must also end the
// word: «تنفي\b» does not read «التنفيذ». Sources are lower-cased by normalize(),
// so the Unicode classes are added afterwards and \S, \B, \P cannot be used.
const START = "(?<![\\p{L}\\p{N}])(?:[وف]?(?:س|ال|بال|لل|كال|[بلك])?)";
const END = "(?![\\p{L}\\p{N}])";
const source = (value) => normalize(value.source).replaceAll("\\b", END);
const pattern = (value) => new RegExp(START + "(?:" + source(value) + ")", "u");
// For lists that state their own word starts.
const exact = (value) => new RegExp(source(value), "u");
const matches = (text, ...patterns) => patterns.every((p) => p.test(text));
// «المملكة المتحدة» and «القدس الشرقية» are whole words too; they need their context.
const saudi = pattern(/السعودي|المملكة(?! (?:المتحدة|المغربية|الأردنية))|الحرمين|مجلس الوزراء السعودي|الرياض\b|جدة\b|مكة|الدمام|تبوك|القصيم|جازان|نجران|عسير\b|حائل\b|محايل|المدينة المنورة|المنطقة الشرقية|بالشرقية|(?:في|على|أمانة|شرطة|إمارة|تعليم|صحة|أمير|مرور|مدني) الشرقية|الأحساء|السليل|الطائف\b/);
const official = pattern(/الدفاع المدني|وزارة |وزير |الوزير|الهيئة العامة|هيئة |الأرصاد|السلطات|منظمة|الصحة|الأمانة|أمانة |المحكمة|المركزي|مجلس الوزراء|منظمة |المنظمة |الجيش |الرئاسة|الصحة العالمية|الأمم المتحدة|الجمعية الفلكية|الاتحاد السعودي|هيئة السوق/);
const measurement = pattern(/\d+(?:[.,]\d+)?\s*(?:%|بالمئة|في المئة|ريال|دولار|قتيل|قتلى|ألف|مليون|مليار|دولة|بلدا|درجات|إصابة|وظيفة|راكب|طن|قرص|كم\b)|بقوة\s+\d/);
const bulletin = pattern(/اهتمامات الصحف|جولة في الصحافة|أبرز (?:ما جاء في|عناوين الصحف|أخبار اليوم)|قراءة في الصحف|النشرة الإخبارية|موجز الأنباء|أسعار العملات اليوم/);
const training = pattern(/(?:تجربة|تمرين|تدريب|محاكاة|فرضية)\s.{0,32}(?:إخلاء|طوارئ|حريق|انفجار|زلزال|هجوم)|(?:إخلاء|هجوم)\s+(?:تدريبي|افتراضي)/);
const rumor = pattern(/لا صحة|لم (?:يصدر|يحدث|تقرر|تعلق|تغلق)|تنفي\b|ينفي\b|شائعة|مزيف|مفبرك/);
// «فقد» must not read as «قد», so this list allows no attached particle.
const prospect = exact(/(?:^|\s)(?:قد |ربما |تعتزم|يعتزم|يدرس|تدرس|تدرس إمكان|يبحث إمكانية|ترجيحات|يرجح|احتمال|احتمالات|يأمل|يسعى|يطالب|يدعو|يجب\b|مقترح|تلوح|يلوح)|(?:^|\s)يتوقع |تشكيل.{0,15}المتوقع/);
const publicity = pattern(/شهادة بيئة عمل|بيئة عمل متميزة|مذكرة تفاهم|يكرم|تكريم|حفل تكريم|تحتفي|يحتفي|ترعى الحفل|زيارة ودية|أيقونة طبيعية|يستعرض إنجاز|يستعرض جهود|تهنئ|يهنئ|يدين\b|تدين\b|يدينون|استنكر|يستنكر/);
const indirect = pattern(/نقل[ات]?(?: صحيفة|ت صحيفة).{0,22}عن مصدر|عن مصدر مجهول|مصادر غير مسماة|تداول ناشطون|تسريب غير مؤكد|لم يتسن التحقق/);

const service = pattern(/الدراسة|المدارس|طريق\b|مطار|مستشفى|الرحلات|الرحلة|التأشير|التأمين|الرواتب|المعاشات|الكهرباء|إمدادات المياه|المترو|قطار|الرسوم|الدوام|الحضور|اللقاح|دواء|التمويل العقاري/);
const change = pattern(/تعليق|تعلق|يعلق|إغلاق|يغلق|تغلق|انقطاع|انقطعت|استئناف|استأنف|استأنفت|تستأنف|إعادة فتح|إعادة تشغيل|إلغاء|يلغي|تلغي|خفض|يخفض|تخفض|انخفض|ينخفض|تنخفض|تعديل|تمديد|تحويل|إيقاف|سحب|يسحب|تسحب|حظر|يحظر|تحظر|أوقف|(?:دخل|يدخل|تدخل|دخول).{0,15}حيز التنفيذ|بدء تطبيق|بدء صرف|افتتاح/);
const market = pattern(/النمو العالمي|الناتج المحلي|التضخم|البطالة|إعانة البطالة|سعر الفائدة|أسعار الفائدة|الفائدة الرئيسية|الاحتياطي النقدي|أسعار الغذاء|أسعار الوقود|إمدادات النفط|إنتاج النفط|ميزانية الدولة|ضريبة القيمة|الحد الأدنى للأجور/);
const move = pattern(/رفع|يرفع|ترفع|خفض|يخفض|تخفض|ارتفع|ارتفاع|ترتفع|يرتفع|تراجع|يتراجع|تتراجع|هبط|يهبط|تهبط|تجاوز|يتجاوز|تتجاوز|انخفض|ينخفض|تنخفض|انكماش|اعتماد|أقر|ثبّت|يثبت|تثبت|تعليق|استئناف|عجز|فائض/);
const attack = pattern(/صاروخ|صواريخ|غارة|غارات|قصف|يقصف|تقصف|هجوم مسلح|طائرة مسيرة|مسيرة مفخخة|انفجار|عبوة ناسفة/);
const effect = pattern(/اعتراض|اعترض|تعترض|يعترض|تدمير|دمر|تدمر|يدمر|استهدف|يستهدف|تستهدف|استهداف|أصاب|يصيب|تصيب|إصابة|قتيل|قتلى|مقتل|سقوط|شظايا|حريق|إجلاء|إخلاء|إغلاق|ناقلة|مضيق|مطار|مبنى|انقطاع/);
const natural = pattern(/زلزال|بركان|هزة أرضية|عاصفة|إعصار|سيول\b|فيضانات|وباء|تفشي|يتفشى|تتفشى|متحور|موجة حر/);
const damage = pattern(/بقوة|يضرب|تضرب|يهز|تهز|ضرب|يهدد السكان|يجتاح|تجتاح|تغرق|يتسبب|تتسبب|تسبب|وفاة|حصيلة|قتلى|إجلاء|إخلاء|انقطاع|مقتل|ضحية|ضحايا|تنتشر|ينتشر|انتشر|حالات مؤكدة/);
const diplomacy = pattern(/اتفاق|معاهدة|قانون|عقوبات|رسوم جمركية|حكومة جديدة|تشكيل الحكومة|وقف إطلاق النار|تبادل الأسرى|تسليم السلطة|قوات|قوة الاستقرار|انسحاب عسكري|انتخابات/);
const decision = pattern(/توقيع|يوقع|يوقعان|توقعان|توقع (?:اتفاق|معاهدة|عقد|قانون)|وقع|يقر|أقر|يعتمد|اعتمد|يدخل|بدأ|تبدأ|يبدأ|تعلن الاتفاق|انطلاق|انسحاب|انسحبت|مغادرة|تشكيل حكومة|استقالة|حل البرلمان|إعلان النتائج|فاز|رفع العقوبات|فرض|يفرض|تفرض/);
const sport = pattern(/مباراة|مواجه[هة]|منتخب|الدوري|كأس|نهائي|نادي|ملعب/);
const sportChange = pattern(/تأجيل|إلغاء|نقل مباراة|نقل مواجهة|تغيير موعد|يتأهل|تتأهل|تأهل|بطل|يتوج|تتوج|حسم اللقب|قرار انضباطي|خصم نقاط|حكم قضائي/);
const research = pattern(/لقاح|علاج|دواء|سريري|عقار\b|انبعاثات|مناخ|مياه الشرب|طاقة نظيفة/);
const milestone = pattern(/ترخيص|اعتماد|موافقة|تثبت|أثبت|نجاح تجربة|نتائج المرحلة الثالثة|انخفاض الوفيات|بدء الإنتاج/);
const practical = pattern(/تسجيل|حجز|يحجز|تحجز|تذاكر|يبدأ استقبال|التقديم|مواعيد|رصد|يرصد|ترصد|الفضاء|شهب|كسوف|خسوف|فعالية|معرض|مهرجان|موسم/);
const timing = pattern(/مساء|صباح|غدا|اليوم|الساعة|يستمر حتى|من يوم|اعتبارا من|بدءا من|انطلاق|يفتح باب|تتاح|تبدأ|ينطلق|تطلق|افتتاح|يفتتح|تفتتح/);
const alertAdvice = pattern(/يحذر|تحذر|إرشادات|الوقاية|تنبيه/);
const hazard = pattern(/الفحم|التسمم|الطقس|الأمطار|الأمواج|الرياح|الغبار|الضباب\b|خطر الحريق|السيول\b|انعدام الرؤية/);

const broadSafety = pattern(/زوال الخطر|إخلاء السكان|إجلاء السكان|إعلان حالة الطوارئ|كارثة طبيعية|استدعاء واسع.{0,28}بسبب خطر|\d+\s+(?:قتيلا|قتلى|قتيل|ضحايا)|(?:وفاة|مقتل).{0,16}(?:جندي|جنديين|جنود|مدنيين)|(?:عشرات|مئات|آلاف) القتلى|أودى بحياة/);
const independentAttribution = pattern(/رويترز|وكالة (?:فرانس برس|أسوشيتد برس)|أ ف ب|بحسب بيانات|وفقا لبيانات/);
const trafficking = pattern(/تهريب|ضبط شحنة/);
const seizure = pattern(/إحباط|أحبط|يحبط|تحبط|صادر|يصادر|تصادر|ضبط|يضبط|تضبط/);
const industrialScale = pattern(/مليون|ملايين|طن\b|طنا\b|أطنان|آلاف\b|[1-9]\d+[.,]?\d*\s*(?:كيلوغرام|كيلوجرام|كيلو\b|كجم)|\d[\d,،]{4,}\s*(?:قرص|حبة)/);
const infection = pattern(/فيروس|متحور|كوفيد|كورونا|وباء|عدوى/);
const materialOutbreak = pattern(/(?:ينتشر|انتشر|ينتقل|تفشى|يتفشى|تتفشى|انتشار|إصابات مؤكدة|ارتفاع الإصابات)/);
const stockMarket = pattern(/أسهم|بورصة|سوق المال|سوق الأوراق المالية|السوق المالية|السوق السعودية|مؤشر (?:تاسي|ناسداك|داو جونز|ستاندرد آند بورز|نيكي)/);
const closingMove = pattern(/تغلق|يغلق|أغلق|اختتم|إغلاق|أنهى|أنهت|ختام (?:الجلسة|التعاملات|التداولات)/);
const tradingHalt = pattern(/(?:تعليق|إيقاف|وقف|توقف|استئناف|تعلق|تستأنف) (?:عمليات )?(?:التداولات|التداول|التعاملات)(?:\s|$)/);
const limitedHalt = pattern(/(?:التداولات|التعاملات|التداول)\s+(?:(?:على|في)\s+|ب)?(?:أسهم|سهم|شركة)|تداول (?:أسهم|سهم)/);
const historicMarketMove = pattern(/(?:أكبر|أسوأ|أشد|أقوى) (?:هبوط|تراجع|خسارة|خسائر|مكاسب|ارتفاع|انخفاض|جلسة).{0,18}(?:منذ (?:عام|سنة|سنوات|عقد|\d{4})|في تاريخ)/);
const marketPrices = pattern(/النفط|الذهب|الأسهم|الدولار|بورصة|بيتكوين/);
const priceMove = pattern(/يتراجع|تتراجع|تراجع|ارتفع|ارتفاع|يعاود الارتفاع|قفز|يقفز|تقفز|هبط|يهبط|تهبط|تهوي|الانحدار/);
const claimedResponsibility = pattern(/يتبنى|تتبنى|يتبنون|أعلن.{0,16}مسؤوليته عن|تعلن مسؤوليتها عن/);
const planned = pattern(/تخطط|يخطط|تعتزم|تدرس|يبحث عن|تلوح/);

const earthquake = pattern(/زلزال|هزة أرضية/);
const quakeTerms = new RegExp(normalize(/رويترز|زلزال|هزه ارضيه|مقياس|ريختر|عمق|قوته|بقوه|درج(?:ات|ه)|يضرب|ضرب|يهز|هز|منطقه|ولايه|سواحل|قباله|شمالي?|جنوبي?|شرقي?|غربي?/.source), "gu");
const civilianOutcome = pattern(/استدعاء سفير|تستدعي سفير|استدعي.{0,20}سفير|طرد السفير|إعادة العلاقات|قطع العلاقات|إعادة فتح المعبر|فتح معبر|الإفراج عن الأسرى|رفع الحصار|تبادل السجناء|نقل السلطة|إعلان الاستقلال/);
const business = pattern(/استحواذ|تستحوذ|يستحوذ|إفلاس|اندماج|تندمج/);
const largeValue = pattern(/مليار(?!دير)|مليوني\b|ملايين|مليون(?!ير)|بورصة|آلاف الوظائف/);
const flight = pattern(/أول رحلة|استئناف الرحلات|خط ملاحي جديد/);
const route = pattern(/مباشر|دولي|مطار|بين .+ و/);
const openingEvent = pattern(/فعاليات (?:الموسم|معرض|مهرجان)|باب (?:الحجز|التسجيل|التقديم)/);
const healthEffect = pattern(/ارتفاع.{0,15}حالات|ازدياد.{0,15}إصابات|حالات مؤكدة|انتشار واسع/);
const policeCasualty = pattern(/أنقذ|تنقذ|ينقذ/);
const rescue = pattern(/حريق|احتجاز|سيول\b|غرق|يغرق|تغرق/);
// Saudi law is made by «نظام» and «لائحة» and takes effect on publication in the
// official gazette. «نظام» is also any system, so it counts only after a verb of
// enactment; «تنظيم» is also any organizing, so it counts only when called new.
const gazette = pattern(/أم القرى/);
const lawEnacted = pattern(/(?:تعديل|تعديلات على|إقرار|يقر|أقر|تقر|الموافقة على|يوافق على|وافق على|توافق على|صدور|إلغاء|يلغي|تلغي|نفاذ|سريان|بدء (?:تطبيق|العمل ب))\s?(?:[^ ]+ ){0,2}?(?:نظام\b|النظام\b|لائحة|اللائحة|ضوابط|الضوابط|اشتراطات|الاشتراطات)/);
const rulesIssued = pattern(/(?:اعتماد|يعتمد|اعتمد|تعتمد|إصدار|يصدر|أصدر|تصدر) (?:[^ ]+ ){0,2}?(?:لائحة|اللائحة|ضوابط|الضوابط|اشتراطات|الاشتراطات)/);
const newRules = pattern(/(?:لائحة|اللائحة|تنظيم|التنظيم|ضوابط|الضوابط|اشتراطات|الاشتراطات) (?:[^ ]+ ){0,2}?(?:جديد|جديدة|الجديد|الجديدة)\b/);
const draftRules = pattern(/مشروع (?:نظام|لائحة|تعديل|ضوابط)|مسودة|استطلاع/);
// A named phenomenon; the daily «حالة الطقس المتوقعة» bulletin names none.
const weather = pattern(/أمطار|سيول\b|رياح|غبار|أتربة|ضباب\b|عواصف|عاصفة|ثلوج|صقيع|موجة (?:حر|برد|غبار)|زخات البرد|انخفاض درجات الحرارة/);

// The size of an event, read from the headline only: summaries carry cumulative
// tolls and background figures. A figure counts only when bound to a casualty word,
// so «بقوة 5.3», «332 مسيّرة» and «18 دولة» are not deaths.
const tollFigures = [
  pattern(/(\d[\d.,،]*)(?!\d|\s*(?:%|بالمئة|في المئة))\s*(ألف|آلاف)?\s*(?:قتيل|قتلى|ضحية|ضحايا|شهيد|شهداء|وفاة|وفيات|حالة وفاة)/),
  pattern(/(?:مقتل|وفاة|مصرع|استشهاد|أودى بحياة|يودي بحياة|تودي بحياة)\s+(?:(?:نحو|حوالي|قرابة|أكثر من|ما لا يقل عن)\s+)?(\d[\d.,،]*)(?!\d|\s*(?:%|بالمئة|في المئة))\s*(ألف|آلاف)?/),
  pattern(/(?:حصيلة|عدد) (?:ال)?(?:قتلى|ضحايا|وفيات|شهداء)(?: [^ ]+){0,3}? (?:إلى|بلغ|بلغت|يبلغ|تبلغ|يتجاوز|تتجاوز)\s+(?:(?:نحو|حوالي|أكثر من)\s+)?(\d[\d.,،]*)(?!\d|\s*(?:%|بالمئة|في المئة))\s*(ألف|آلاف)?/),
];
const tollCrowd = pattern(/(عشرات|مئات|آلاف) (?:ال)?(?:قتلى|ضحايا|وفيات|شهداء)|(?:مقتل|وفاة|مصرع|استشهاد) (?:ال)?(عشرات|مئات|آلاف)/);
const crowdSize = new Map([["عشرات", 10], ["مئات", 100], ["آلاف", 1000]].map(([word, n]) => [normalize(word), n]));
const quakeForce = pattern(/(?:بقوة|قوته|قوتها)\s+(\d+(?:[.,]\d+)?)/);
const quakeHarm = pattern(/قتيل|قتلى|مقتل|وفاة|وفيات|ضحية|ضحايا|مصرع|إصابة|إصابات|مصاب|جرحى|جريح|أضرار|انهيار|تسونامي|إجلاء|إخلاء|دمار|تشريد/);
// «دون تحذير من تسونامي» and «لا أضرار» report the absence of harm.
const quakeAllClear = new RegExp(pattern(/(?:دون|بدون|بلا|لا|عدم|لم (?:يسفر|تسفر|يخلف|تخلف|يسجل|تسجل))(?: [^ ]+){0,3}? (?:أضرار|ضحايا|إصابات|خسائر|وفيات|تسونامي)/).source, "gu");

function figure(digits, scale) {
  let text = digits.replace(/[,،]/g, "").replace(/\.+$/, "");
  if (/^\d{1,3}(?:\.\d{3})+$/.test(text)) text = text.replaceAll(".", "");
  if (!scale && /^(?:19|20)\d\d$/.test(text)) return NaN; // «2025 وفيات المرور» is a year
  return parseFloat(text) * (scale ? 1000 : 1);
}

// Deaths stated in the headline, or null when it gives no figure.
function deathToll(headline) {
  const found = [];
  for (const p of tollFigures) {
    const m = p.exec(headline);
    if (m) found.push(figure(m[1], m[2]));
  }
  const crowd = tollCrowd.exec(headline);
  if (crowd) found.push(crowdSize.get(crowd[1] || crowd[2]));
  const toll = Math.max(...found.filter(Number.isFinite));
  return Number.isFinite(toll) ? toll : null;
}

function quakeMagnitude(headline) {
  const m = earthquake.test(headline) && quakeForce.exec(headline);
  const force = m ? parseFloat(m[1].replace(",", ".")) : NaN;
  return force > 0 && force < 10 ? force : null;
}

// The latest article belongs to another event than the story's opening: a clustering
// error, not a development. The story stays out until its next real development.
export const MISATTACHED = {
  quake: "تعذر ربط الهزة الأخيرة بموقع القصة",
  market: "آخر مادة مالية لا تثبت تطور الحدث الأمني الوارد في عنوان القصة",
};
const misattached = new Set(Object.values(MISATTACHED));

// A story merits a place by its best development of the day, not by its latest
// headline alone: a follow-up worded as a denial, a forecast or a plain update must
// not drop a story the reader was just following. The latest article still decides
// when it belongs to another event (MISATTACHED).
// row.recent_developments: the story's developments of the last 24 hours, newest first,
// as { title, summary, source_id }; without it only the latest headline is assessed.
export function assessWholeStory(row, now = new Date()) {
  const latest = assessStory(row, now);
  if (misattached.has(latest.reason)) return latest;
  let best = latest;
  for (const d of row.recent_developments ?? []) {
    const s = assessStory({ ...row, latest_title: d.title, latest_summary: d.summary, latest_source_id: d.source_id }, now);
    if (s.tier === "omit" || misattached.has(s.reason)) continue;
    if (best.tier === "omit" || s.score > best.score) best = s;
  }
  return best;
}

export function assessStory(row, now = new Date()) {
  const headline = normalize(row.latest_title || row.title).replace(/["«»]/g, " ");
  const summary = normalize(row.latest_summary);
  const context = headline + " " + summary;
  const has = (p) => p.test(headline);
  const omit = (reason) => ({ tier: "omit", score: 0, reason });
  if (!headline.trim()) return omit("عنوان غير متاح");
  if (has(bulletin)) return omit("جولة تجمع عناوين مختلفة");
  if (has(training)) return omit("تجربة أو تدريب");
  if (has(rumor)) return omit("ادعاء منفي يحتاج إلى سياق");
  if (has(publicity)) return omit("مراسم أو رد فعل");
  if (has(prospect)) return omit("توقع أو مقترح دون قرار نافذ");

  if (has(claimedResponsibility) && row.outlets < 2) return omit("تبنٍّ من طرف الحدث دون تغطية مستقلة إضافية");

  const anchor = normalize(row.title);
  // Recurring earthquakes are often given nearly identical headlines. Require an
  // identifying name from the opening when both reports describe a quake.
  const quakeNames = (value) => tokens(value.replace(quakeTerms, " ")).filter((word) => word.length > 2);
  if (earthquake.test(anchor) && earthquake.test(headline) && anchor !== headline) {
    const names = quakeNames(anchor);
    const inReport = new Set(quakeNames(context));
    if (names.length && !names.some((name) => inReport.has(name))) return omit(MISATTACHED.quake);
  }
  if (attack.test(anchor) && matches(headline, marketPrices, priceMove) && !attack.test(headline)) {
    return omit(MISATTACHED.market);
  }
  const local = saudi.test(headline) || (saudi.test(summary) && (official.test(headline) || row.latest_source_id === "spa"))
    || gazette.test(context);
  const reliable = row.latest_source_id === "spa" || row.outlets >= 2 || official.test(context)
    || independentAttribution.test(context) || gazette.test(context);
  if (indirect.test(context) && row.outlets < 2) return omit("نقل ثانوي غير مؤكد");
  const toll = deathToll(headline);
  const magnitude = quakeMagnitude(headline);

  // The winning event sets the base score. Mentioning unrelated topics, numbers
  // and places in a long article cannot accumulate points across categories.
  let base, reason, topic;
  if (has(stockMarket) && has(tradingHalt) && !has(limitedHalt)) {
    [base, reason, topic] = [79, "تعليق التداول في السوق أو استئنافه", "economy"];
  } else if (matches(headline, stockMarket, historicMarketMove)) {
    [base, reason, topic] = [79, "حركة استثنائية في السوق مقارنة بفترة تاريخية محددة", "economy"];
  } else if (matches(headline, stockMarket, closingMove)) {
    return omit("إغلاق دوري للسوق دون واقعة استثنائية في العنوان");
  } else if (matches(headline, service, change)) {
    [base, reason, topic] = [86, "تغيير يؤثر في خدمة أو موعد أو كلفة", "services"];
  } else if (!local && magnitude !== null && magnitude < 6 && toll === null && !quakeHarm.test(headline.replace(quakeAllClear, " "))) {
    // Only a stated force demotes; a headline without one is not assumed to be small.
    [base, reason, topic] = [50, "هزة دون 6 درجات خارج المملكة بلا ضحايا أو أضرار معلنة", "safety"];
  } else if (has(broadSafety) || toll >= 10 || matches(headline, attack, effect) || matches(headline, natural, damage)
      || (has(infection) && materialOutbreak.test(context) && (measurement.test(context) || healthEffect.test(context)))) {
    [base, reason, topic] = [83, "أثر عام على السلامة أو السكان", "safety"];
  } else if (matches(headline, flight, route)) {
    [base, reason, topic] = [75, "تغير فعلي في الربط بين وجهتين", "services"];
  } else if (matches(headline, market, move) || (has(business) && largeValue.test(context))) {
    [base, reason, topic] = [79, "تغير اقتصادي يمس الأسعار أو الدخل أو النشاط", "economy"];
  } else if (local && matches(headline, trafficking, seizure) && industrialScale.test(context)) {
    [base, reason, topic] = [75, "ضبط شحنة كبيرة في منفذ محلي", "safety"];
  } else if (local && (has(lawEnacted) || has(rulesIssued) || has(newRules)) && !has(draftRules)) {
    [base, reason, topic] = [77, "نظام أو لائحة محلية أُقرّت أو عُدّلت", "public-affairs"];
  } else if ((matches(headline, diplomacy, decision) || has(civilianOutcome)) && !planned.test(headline)) {
    [base, reason, topic] = [77, "قرار أو انتقال فعلي في مسار سياسي", "public-affairs"];
  } else if (matches(headline, research, milestone)) {
    [base, reason, topic] = [77, "نتيجة علمية دخلت مرحلة قابلة للتطبيق", "science"];
  } else if (matches(headline, sport, sportChange)) {
    [base, reason, topic] = [local ? 76 : 55, "تغير موعد المنافسة أو نتيجتها الحاسمة", "sport"];
  } else if (local && (has(practical) || openingEvent.test(summary)) && timing.test(context)) {
    [base, reason, topic] = [56, "موعد أو فرصة محلية متاحة للقارئ", "local"];
  } else if (local && matches(headline, policeCasualty, rescue)) {
    [base, reason, topic] = [48, "نتيجة عملية إنقاذ محلية", "safety"];
  } else if (matches(headline, alertAdvice, hazard) && official.test(context)) {
    [base, reason, topic] = [55, "إرشاد وقائي من مصدر مؤسسي مسمى", "services"];
  } else if (local && has(weather)) {
    [base, reason, topic] = [54, "حالة جوية تمس مناطق في المملكة", "local"];
  } else {
    return omit("لم تُرصد واقعة ذات أثر محدد أو فائدة عملية");
  }
  if (base >= 70 && !reliable) return omit("الأثر المحتمل يحتاج إلى إسناد أو تغطية مستقلة");
  const age = (new Date(now) - new Date(row.latest_at)) / 3_600_000;
  const freshness = age >= 0 && age < 24 ? 4 * (1 - age / 24) : 0;
  const corroboration = Math.min(3, Math.max(0, (Number(row.outlets) || 1) - 1));
  // Size orders stories within a tier; it never moves one across the tier line.
  const size = Math.max(toll >= 1000 ? 6 : toll >= 100 ? 4 : toll >= 10 ? 2 : 0, magnitude >= 7 ? 4 : magnitude >= 6 ? 2 : 0);
  const score = base + (local ? 8 : 0) + corroboration + freshness + (measurement.test(context) ? 1 : 0) + size;
  return { tier: base >= 70 ? "lead" : "brief", score: Math.round(score * 10) / 10, reason, topic };
}
