// Reader for SAMA's weekly points-of-sale report (PDF).
// Each report covers four weeks, by activity (Table 1) and by city (Tables 2.x).
// Values are in thousands of riyals, counts in thousands of transactions.
// A report is accepted only if it passes its own arithmetic (see validateReport).

export const LIST_URL = "https://www.sama.gov.sa/ar-sa/Statistics/Indices/Pages/POS.aspx";
export const SAMA_ORIGIN = "https://www.sama.gov.sa";

// The PDF's Arabic text loses the lam-alef ligature ("العلا" comes out "العال"),
// so Arabic names are keyed by the English label instead.
export const ACTIVITY_AR = {
  "Transportation": "النقل",
  "Airlines": "الطيران",
  "Auto & Equipment Rentals": "تأجير السيارات والمعدات",
  "Trade of Vehicles & Spare Parts": "تجارة المركبات وقطع الغيار",
  "Maintenance & Repair of Vehicles": "صيانة وإصلاح المركبات",
  "Freight Transport & Postal & Courier Services": "الشحن والتوصيل ونقل الطرود",
  "Health": "الصحة",
  "Medical Services": "الخدمات الطبية",
  "Pharmacies & Medical Supplies": "الصيدليات والمستلزمات الطبية",
  "Personal Care": "العناية الشخصية",
  "Restaurants & Cafés": "المطاعم والمقاهي",
  "Restaurants & Cafes": "المطاعم والمقاهي",
  "Bakeries & Pastries": "المخبوزات والحلويات",
  "Hotels": "الفنادق",
  "Food & Beverages": "الأطعمة والمشروبات",
  "Apparel, Clothing & Accessories": "الملبوسات والإكسسوارات",
  "Recreation & Culture": "الثقافة والترفيه",
  "Books & Stationery": "الكتب والأدوات المكتبية",
  "Recreation": "الترفيه",
  "Professional & Business Services": "الخدمات المهنية والتجارية",
  "Electronic & Electric Devices": "الأجهزة الإلكترونية والكهربائية",
  "Furniture & Home Supplies": "الأثاث والمستلزمات المنزلية",
  "Construction & Building Materials": "مواد البناء والتعمير",
  "Jewelry": "المجوهرات",
  "Telecommunication": "الاتصالات",
  "Education": "التعليم",
  "Public Utilities & Services": "المنافع والخدمات العامة",
  "Gas Stations": "محطات الوقود",
  "Laundry Services": "خدمات غسيل الملابس",
  "Others": "أخرى",
  "Total": "الإجمالي",
};

export const CITY_AR = {
  "Abha": "أبها", "Abu-Areesh": "أبو عريش", "Ahad-Almasarha": "أحد المسارحة", "Ahad-Rufaidah": "أحد رفيدة",
  "Al-Baha": "الباحة", "Al-Badaea": "البدائع", "Al-Bekairiyah": "البكيرية", "Al-Jubail": "الجبيل",
  "Al-Khubar": "الخبر", "Al-Kharj": "الخرج", "Al-Khafji": "الخفجي", "Al-Darb": "الدرب", "Dammam": "الدمام",
  "Al-Dawadmi": "الدوادمي", "Al-Rass": "الرس", "Riyadh": "الرياض", "Al-Zulfi": "الزلفي", "Al-Tayef": "الطائف",
  "Al-Dahran": "الظهران", "Al-Ola": "العلا", "Al-Qurayyat": "القريات", "Al-Qateef": "القطيف",
  "Al-Gunfudah": "القنفذة", "Al-Queyah": "القويعية", "Al-laith": "الليث", "Al-Mubarraz": "المبرز",
  "Al-Majma'a": "المجمعة", "Al-Madinah": "المدينة المنورة", "Al-Muzahmiya": "المزاحمية", "Al-Neairiyah": "النعيرية",
  "Al-Hofuf": "الهفوف", "Amluj": "أملج", "Buraidah": "بريدة", "Baish": "بيش", "Besha": "بيشة", "Tabouk": "تبوك",
  "Jazan": "جازان", "Jeddah": "جدة", "Hayel": "حائل", "Hafrel-Batin": "حفر الباطن", "Khamis-Mushait": "خميس مشيط",
  "Rabehg": "رابغ", "Rafha": "رفحاء", "Sakaka": "سكاكا", "Saihat": "سيهات", "Sharora": "شرورة", "Shagraa": "شقراء",
  "Samta": "صامطة", "Sabya": "صبيا", "Safwa": "صفوى", "Tabarjal": "طبرجل", "Tareef": "طريف", "Ar'ar": "عرعر",
  "Afeef": "عفيف", "Onaizah": "عنيزة", "Mahayel": "محايل", "Makkah": "مكة المكرمة", "Najran": "نجران",
  "Wadil-Dawaser": "وادي الدواسر", "Yanbu": "ينبع", "Others": "مدن أخرى",
};

export const slug = (label) =>
  String(label).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
// "01 Nov,26" -> "2026-11-01"
export function parseWeekDate(text) {
  const m = String(text).trim().match(/^(\d{1,2})\s*([A-Za-z]{3})[A-Za-z]*\s*,?\s*(\d{2,4})$/);
  if (!m || !(m[2].toLowerCase() in MONTHS)) return null;
  const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const d = new Date(Date.UTC(year, MONTHS[m[2].toLowerCase()], Number(m[1])));
  // Reject dates that roll over, such as 31 Feb.
  if (d.getUTCDate() !== Number(m[1])) return null;
  return d.toISOString().slice(0, 10);
}

const NUM = /^-?[\d,]+(\.\d+)?$/;
const toNumber = (s) => Number(String(s).replace(/,/g, ""));
const hasLatin = (s) => /[A-Za-z]/.test(s);

// Groups pdf.js text items into visual rows (top to bottom), each sorted left to right.
export function rowsFromItems(items) {
  const rows = [];
  for (const it of items) {
    const text = String(it.str ?? "").trim();
    if (!text) continue;
    const x = it.transform[4];
    const y = it.transform[5];
    let row = rows.find((r) => Math.abs(r.y - y) <= 2);
    if (!row) rows.push((row = { y, cells: [] }));
    row.cells.push({ x, text });
  }
  rows.sort((a, b) => b.y - a.y);
  for (const r of rows) r.cells.sort((a, b) => a.x - b.x);
  return rows;
}

export async function pdfRows(buffer) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data: new Uint8Array(buffer),
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
  });
  const pages = [];
  try {
    const doc = await task.promise;
    // "D:20261130164832+03'00'" -> 2026-11-30, the day SAMA produced the file.
    const info = (await doc.getMetadata().catch(() => null))?.info ?? {};
    const m = String(info.CreationDate ?? "").match(/D:(\d{4})(\d{2})(\d{2})/);
    pages.created = m ? `${m[1]}-${m[2]}-${m[3]}` : null;
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      pages.push(rowsFromItems(content.items));
    }
  } finally {
    await task.destroy();
  }
  return pages;
}

// Turns the page rows into { weeks, activities, cities, total }.
export function parseReport(pages) {
  let weeks = null;
  const activities = [];
  const cities = [];
  for (const rows of pages) {
    const heading = rows.map((r) => r.cells.map((c) => c.text).join(" ")).join("\n");
    const isActivities = /Table\s*1\s*:/i.test(heading);
    const isCities = /Table\s*2(\.\d+)?\s*:/i.test(heading);
    for (let i = 0; i < rows.length; i++) {
      const cells = rows[i].cells;
      if (!weeks) {
        const ranges = cells.map((c) => c.text.match(/^(.+?)\s+-\s+(.+)$/)).filter(Boolean);
        if (ranges.length === 4) {
          weeks = ranges.map((m) => ({ start: parseWeekDate(m[1]), end: parseWeekDate(m[2]) }));
          if (weeks.some((w) => !w.start || !w.end)) weeks = null;
        }
      }
      // Only cells inside the ten numeric columns; a page number can share the row.
      // Footnote markers sit a few points after a figure; columns are ~45 points apart.
      const numbers = cells
        .filter((c) => NUM.test(c.text) && c.x >= 180 && c.x <= 720)
        .filter((c, k, all) => k === 0 || c.x - all[k - 1].x > 20);
      if (numbers.length !== 10) continue;
      const values = numbers.map((c) => toNumber(c.text));
      if (isCities) {
        const label = cells.filter((c) => c.x < 180 && !NUM.test(c.text) && hasLatin(c.text)).map((c) => c.text).join(" ").trim();
        if (label) cities.push({ label, values });
      } else if (isActivities) {
        // The English label is the next row down, a few points below the numbers.
        const below = rows[i + 1];
        const label =
          below && rows[i].y - below.y < 12 && below.cells.every((c) => !NUM.test(c.text))
            ? below.cells.map((c) => c.text).join(" ").trim()
            : "";
        if (label && hasLatin(label)) activities.push({ label, values });
      }
    }
  }
  if (!weeks) throw new Error("week ranges not found");
  const totalIndex = activities.findIndex((a) => a.label === "Total");
  if (totalIndex < 0) throw new Error("activity total not found");
  const total = activities.splice(totalIndex, 1)[0];
  return { weeks, activities: nestActivities(activities), cities, total };
}

// A row whose value equals the sum of the rows right after it is their parent.
// Checked on every week, so a coincidence in one week can't nest rows wrongly.
export function nestActivities(rows) {
  const out = [];
  let i = 0;
  while (i < rows.length) {
    const parent = rows[i];
    let children = 0;
    const sums = new Array(8).fill(0);
    for (let j = i + 1; j < rows.length; j++) {
      for (let k = 0; k < 8; k++) sums[k] += rows[j].values[k];
      const done = sums.every((s, k) => Math.abs(s - parent.values[k]) <= 2 + (j - i));
      if (done && j > i + 1) {
        children = j - i;
        break;
      }
      if (sums[1] > parent.values[1] + 5) break;
    }
    const key = slug(parent.label);
    out.push({ ...parent, key, parent: null });
    for (let j = i + 1; j <= i + children; j++) {
      out.push({ ...rows[j], key: `${key}/${slug(rows[j].label)}`, parent: key });
    }
    i += children + 1;
  }
  return out;
}

// The report must agree with itself before we store it.
const DAY = 864e5;
const t = (iso) => Date.parse(`${iso}T00:00:00Z`);

export function validateReport(report) {
  const problems = [];
  // Weeks are the storage key: four consecutive seven-day weeks, or nothing is stored.
  const w = report.weeks ?? [];
  if (w.length !== 4) problems.push(`expected 4 weeks, got ${w.length}`);
  w.forEach((wk, i) => {
    if (t(wk.end) - t(wk.start) !== 6 * DAY) problems.push(`week ${i + 1} is not seven days: ${wk.start}..${wk.end}`);
    if (i && t(wk.start) - t(w[i - 1].start) !== 7 * DAY) problems.push(`week ${i + 1} does not follow week ${i}`);
  });
  const { total, activities, cities } = report;
  for (let k = 0; k < 8; k++) {
    const top = activities.filter((a) => !a.parent).reduce((s, a) => s + a.values[k], 0);
    const city = cities.reduce((s, c) => s + c.values[k], 0);
    const tolerance = 3 + Math.max(activities.length, cities.length);
    if (Math.abs(top - total.values[k]) > tolerance) problems.push(`activities column ${k} sum ${top} != total ${total.values[k]}`);
    if (Math.abs(city - total.values[k]) > tolerance) problems.push(`cities column ${k} sum ${city} != total ${total.values[k]}`);
  }
  for (const row of [total, ...activities, ...cities]) {
    for (const [cur, prev, printed] of [[6, 4, 8], [7, 5, 9]]) {
      if (!row.values[prev]) continue;
      const a = row.values[cur];
      const b = row.values[prev];
      const computed = (a / b - 1) * 100;
      // Figures are rounded to thousands, so small rows carry a larger rounding error.
      const tolerance = 0.15 + 100 * 0.5 * (1 / b + a / (b * b));
      if (Math.abs(computed - row.values[printed]) > tolerance) {
        problems.push(`${row.label}: printed change ${row.values[printed]} vs computed ${computed.toFixed(1)}`);
      }
    }
  }
  if (cities.length < 20) problems.push(`only ${cities.length} city rows`);
  if (activities.length < 10) problems.push(`only ${activities.length} activity rows`);
  return problems;
}

// Flattens a report into one record per week, dimension and key.
export function reportRecords(report) {
  const records = [];
  report.weeks.forEach((w, k) => {
    const push = (dim, key, parent, labelEn, labelAr, values) =>
      records.push({
        weekStart: w.start,
        weekEnd: w.end,
        dim,
        key,
        parent,
        labelEn,
        labelAr,
        count: values[k * 2],
        value: values[k * 2 + 1],
      });
    push("total", "total", null, "Total", "الإجمالي", report.total.values);
    for (const a of report.activities) {
      push("activity", a.key, a.parent, a.label, ACTIVITY_AR[a.label] ?? a.label, a.values);
    }
    for (const c of report.cities) push("city", slug(c.label), null, c.label, CITY_AR[c.label] ?? c.label, c.values);
  });
  return records;
}

// Report links and the next-page link from the SAMA listing page.
export function parseListing(html) {
  const reports = [];
  const seen = new Set();
  const re = /href="([^"]*\/Statistics\/Indices\/POS\/[^"]+\.pdf)"/gi;
  let m;
  while ((m = re.exec(html))) {
    const url = new URL(m[1].replace(/&amp;/g, "&"), SAMA_ORIGIN).href;
    if (seen.has(url)) continue;
    seen.add(url);
    reports.push({ url });
  }
  const next = html.match(/RefreshPageTo\(event,\s*&quot;([^&]*POS\.aspx\?Paged=TRUE[^"]*?)&quot;\)/);
  const nextUrl = next ? new URL(next[1].replace(/&amp;/g, "&"), SAMA_ORIGIN).href : null;
  return { reports, nextUrl };
}
