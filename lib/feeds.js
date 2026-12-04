// RSS/Atom parsing. Output is plain text and validated http(s) links only;
// feed content is treated as untrusted.
import { XMLParser } from "fast-xml-parser";
import { decodeEntities, plainText } from "./text.js";

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@",
  textNodeName: "#text",
  cdataPropName: false,
  processEntities: false, // decoded by decodeEntities, once
  htmlEntities: false,
  trimValues: true,
  parseTagValue: false,
});

const asArray = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const textOf = (v) => {
  if (v == null) return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return textOf(v[0]);
  return textOf(v["#text"] ?? "");
};

export function safeUrl(value) {
  try {
    const url = new URL(decodeEntities(String(value ?? "").trim()));
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
}

function atomLink(links) {
  const list = asArray(links);
  const alt = list.find((l) => !l?.["@rel"] || l["@rel"] === "alternate") ?? list[0];
  return typeof alt === "string" ? alt : alt?.["@href"];
}

function parseDate(value) {
  const t = Date.parse(textOf(value));
  return Number.isNaN(t) ? null : new Date(t);
}

// Keep only items that can be proven to have been published at or after a
// configured collection epoch. An undated item cannot be proven new and is
// therefore excluded when an epoch is active.
export function filterItemsSince(items, startAt) {
  if (startAt == null) return items;
  const cutoff = startAt instanceof Date ? startAt.getTime() : Date.parse(String(startAt));
  if (!Number.isFinite(cutoff)) throw new Error("NEWS_START_AT must be a valid date");
  return items.filter((item) => item.publishedAt instanceof Date && item.publishedAt.getTime() >= cutoff);
}

// Returns [{ guid, url, title, summary, publishedAt }]
export function parseFeed(xml, { maxItems = 200 } = {}) {
  const doc = parser.parse(String(xml));
  const rssItems = asArray(doc?.rss?.channel?.item ?? doc?.["rdf:RDF"]?.item);
  const atomEntries = asArray(doc?.feed?.entry);
  const raw = rssItems.length
    ? rssItems.map((it) => ({
        title: textOf(it.title),
        link: textOf(it.link) || textOf(it.guid),
        guid: textOf(it.guid),
        byline: textOf(it["dc:creator"]) || textOf(it.author),
        body: textOf(it.description) || textOf(it["content:encoded"]),
        date: it.pubDate ?? it["dc:date"],
      }))
    : atomEntries.map((e) => ({
        title: textOf(e.title),
        link: atomLink(e.link),
        guid: textOf(e.id),
        byline: textOf(asArray(e.author)[0]?.name) || textOf(e.author),
        body: textOf(e.summary) || textOf(e.content),
        date: e.published ?? e.updated,
      }));

  const out = [];
  for (const r of raw.slice(0, maxItems)) {
    const url = safeUrl(r.link);
    const title = plainText(r.title, 300);
    if (!url || !title) continue;
    out.push({
      guid: (r.guid || url).slice(0, 500),
      url,
      title,
      summary: plainText(r.body, 400),
      ...(r.byline ? { byline: plainText(r.byline, 180) } : {}),
      publishedAt: parseDate(r.date),
    });
  }
  return out;
}

// Saudi Press Agency (واس) publishes no RSS. Its site reads a JSON list instead:
// portalapi.spa.gov.sa/api/v1/news?by_latest=1. The language comes from the
// Accept-Language header (the `l` query parameter is ignored).
export const isSpaFeed = (feedUrl) => {
  try {
    return new URL(feedUrl).hostname === "portalapi.spa.gov.sa";
  } catch {
    return false;
  }
};

// Titles arrive as "اقتصادي / استقرار أسعار الذهب": drop the section label.
const SPA_SECTION = /^[؀-ۿ ]{2,25} \/ /;
// Bodies open with a dateline such as "الرياض 24 جمادى الآخرة 1448 هـ الموافق 04 ديسمبر 2026 م واس".
const SPA_DATELINE = /^[^\n]{0,160}?\sواس(?=[\s​]|$)[\s​]*/;

// Returns [{ guid, url, title, summary, publishedAt }], Arabic items only.
export function parseSpaNews(json, { maxItems = 200 } = {}) {
  const doc = typeof json === "string" ? JSON.parse(json) : json;
  const out = [];
  for (const it of asArray(doc?.data).slice(0, maxItems)) {
    if (it?.locale !== "ar") continue;
    const uuid = String(it.uuid ?? "");
    if (!/^[A-Za-z0-9]{1,40}$/.test(uuid)) continue;
    const title = plainText(String(it.title ?? "").replace(SPA_SECTION, ""), 300);
    if (!title) continue;
    const seconds = Number(it.published_at);
    out.push({
      guid: uuid,
      url: `https://www.spa.gov.sa/${uuid}`,
      title,
      summary: plainText(String(it.content ?? "").replace(SPA_DATELINE, ""), 400),
      publishedAt: Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : null,
    });
  }
  return out;
}

// Al-Mowaten's feed can omit the credit printed in its article metadata.
// Consult it only for a suspected copy when the collector needs to resolve authorship.
export async function readPublisherByline(article, fetchImpl) {
  if (article.sourceId !== "almowaten" || !fetchImpl) return null;
  let response;
  try {
    const url = new URL(article.url);
    if (url.origin !== "https://www.almowaten.net" || url.username || url.password) return null;
    response = await fetchImpl(url.href, {
      redirect: "error", headers: { accept: "text/html" }, signal: AbortSignal.timeout(3000),
    });
    if (!response.ok || !response.body) return null;
    const chunks = [];
    let length = 0;
    for await (const chunk of response.body) {
      const part = chunk.subarray(0, 128 * 1024 - length);
      chunks.push(part);
      length += part.length;
      if (length >= 128 * 1024 || Buffer.from(part).includes("</head>")) break;
    }
    const html = Buffer.concat(chunks).toString("utf8");
    for (const script of html.matchAll(/<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
      let json;
      try { json = JSON.parse(script[1]); } catch { continue; }
      const nodes = asArray(json).flatMap((item) => asArray(item?.["@graph"] ?? item));
      for (const node of nodes) {
        if (!asArray(node?.["@type"]).includes("NewsArticle")) continue;
        const credit = asArray(node.author).map((author) => typeof author === "string" ? author : author?.name)
          .filter((name) => typeof name === "string").join("، ");
        if (credit) return plainText(credit, 180);
      }
    }
  } catch {
    // An unavailable credit is not evidence of authorship.
  }
  return null;
}
