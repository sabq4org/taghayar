import { createHash, timingSafeEqual } from "node:crypto";
import { listPending, resolveEditorial } from "./editorial.js";
import { esc, safeHref } from "./views.js";

const desk = "/internal/editorial";
const reasonLabels = {
  place_conflict: "اختلاف مكان الواقعة",
  location_conflict: "اختلاف موقع الحدث",
  manual_review: "اعتماد المحرر مطلوب قبل النشر",
  different_event: "قد تخص المادة واقعة أخرى",
  ambiguous_event: "صلة المادة بالقصة غير واضحة",
  near_repeat: "تشابه كبير مع تطور سبق نشره",
  novelty_unverified: "لم تتضح الإضافة الجديدة",
};

function page(content) {
  return `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>مراجعة التطورات | وش تغيّر؟</title><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/static/feed.css">
<main class="editorial-desk"><h1>مراجعة التطورات</h1>${content}</main></html>`;
}

function reviewCard(row) {
  const url = safeHref(row.url);
  const reasons = Array.isArray(row.editorialReason) ? row.editorialReason : String(row.editorialReason ?? "").split(",");
  const labels = [...new Set(reasons.map((reason) => reasonLabels[reason.trim()]).filter(Boolean))];
  return `<article class="box"><p class="meta">${esc(row.source)} · ${esc(new Date(row.publishedAt).toLocaleString("ar-SA", { timeZone: "Asia/Riyadh" }))}</p>
<h2>${esc(row.title)}</h2>${row.summary && row.summary !== row.title ? `<p>${esc(row.summary)}</p>` : ""}
<p>القصة المقترحة · <a href="/story/${esc(row.storyId)}" target="_blank" rel="noopener noreferrer">${esc(row.storyTitle)}</a></p>
${labels.length ? `<p class="meta">${esc(labels.join(" · "))}</p>` : ""}
${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">اقرأ المادة لدى المصدر ↗</a>` : ""}
<form action="${desk}" method="post"><input type="hidden" name="articleId" value="${esc(row.articleId)}">
<button class="btn primary" name="decision" value="approve">اعتمد التطور</button>
<button class="btn secondary" name="decision" value="reject">استبعد المادة</button>
</form><details><summary>انقل التطور إلى قصة أخرى</summary><form action="${desk}" method="post">
<input type="hidden" name="articleId" value="${esc(row.articleId)}"><label>رقم القصة الصحيحة <input type="text" dir="ltr" inputmode="numeric" name="target" required pattern="[0-9]{1,15}" maxlength="15"></label>
<button class="btn secondary" name="decision" value="correct">انقل واعتمد</button></form></details></article>`;
}

function hash(text) {
  return createHash("sha256").update(text).digest();
}

export async function editorialDesk(req, res, { db, key, origin, send }) {
  const headers = { "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" };
  const reply = (code, content, extra = {}) => send(res, code, content, "text/html; charset=utf-8", { ...headers, ...extra });
  if (!key) return reply(404, "");
  const expected = "Basic " + Buffer.from("editor:" + key).toString("base64");
  if (!timingSafeEqual(hash(req.headers.authorization ?? ""), hash(expected))) {
    return reply(401, "", { "www-authenticate": 'Basic realm="Taghayar Editorial", charset="UTF-8"' });
  }
  if (!db) return reply(503, page("<p>تعذّر الاتصال بقاعدة البيانات.</p>"));
  if (req.method === "HEAD" || req.method === "GET") {
    const rows = await listPending(db, { limit: 40 });
    return reply(200, page(rows.length ? rows.map(reviewCard).join("") : "<p>لا توجد تطورات تنتظر المراجعة.</p>"));
  }
  if (req.method !== "POST") return reply(405, "", { allow: "GET, HEAD, POST" });
  if (req.headers.origin !== origin) return reply(403, "");
  if (req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded") return reply(415, "");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2048) return reply(413, "");
    chunks.push(chunk);
  }
  const form = new URLSearchParams(Buffer.concat(chunks).toString());
  const id = form.get("articleId") ?? "";
  const action = form.get("decision");
  const target = form.get("target") ?? "";
  if (!/^\d{1,15}$/.test(id) || !["approve", "reject", "correct"].includes(action) ||
      (action === "correct" && !/^\d{1,15}$/.test(target))) return reply(400, "");
  try {
    await resolveEditorial(db, id, action, { storyId: target || null, reviewer: "editorial-desk" });
  } catch (error) {
    if (error.code === "23503" || /not found|not held|already|pending|target story/i.test(error.message)) {
      return reply(409, page(`<p>تعذّر تطبيق القرار. تحقّق من رقم القصة وحالة المادة.</p><a href="${desk}">عودة إلى المراجعة</a>`));
    }
    throw error;
  }
  return reply(303, "", { location: desk });
}
