// Converts the read-only JSON sample into a reviewer-friendly Arabic CSV.
import fs from "node:fs";
const input = process.argv[2] || "output/editorial-review/sample-100.json";
const output = process.argv[3] || "output/editorial-review/sample-100.csv";
const data = JSON.parse(fs.readFileSync(input, "utf8"));
const headers = [
  "رقم المقال", "رقم القصة", "المصدر", "عنوان التطور", "المقتطف الحالي", "رابط الدليل",
  "وقت الجلب", "عدد المصادر", "السياق السابق المختصر", "حكم أولي: الانتماء للواقعة",
  "حكم أولي: ما الإضافة", "أدلة الانتماء", "ألفاظ/أرقام جديدة", "حالة المرشح", "حكم البوابة", "أسباب الحجز",
  "قرار المحرر: الانتماء", "قرار المحرر: الإضافة", "ملاحظات المحرر",
];
const cell = (value) => {
  const s = String(value ?? "").replace(/\r?\n/g, " ");
  // Prevent spreadsheet formula execution when a publisher-controlled field
  // begins with =, +, -, or @. This is display protection, not data rewriting
  // in the JSON source.
  const safe = /^\s*[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};
const rows = data.records.map((r) => {
  const c = r.candidate;
  const context = r.priorContext
    .slice(-4)
    .map((p) => `${p.source}: ${p.title}${p.isDevelopment ? " [تطور]" : " [نسخة]"}`)
    .join(" | ");
  return [
    c.articleId, r.story.id, c.source, c.title, c.summary, c.url, c.fetchedAt, r.story.outlets,
    context, "", "", "", "", r.alert.state,
    r.preliminary.gate?.status ?? c.editorialStatus ?? "", (r.preliminary.gate?.reasons ?? []).join("|"),
    "", "", "",
  ].map(cell).join(",");
});
fs.writeFileSync(output, "\uFEFF" + [headers.map(cell).join(","), ...rows].join("\n") + "\n");
console.log(JSON.stringify({ output, rows: rows.length, utf8Bom: true }));
