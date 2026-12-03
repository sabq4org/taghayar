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
        body: textOf(it.description) || textOf(it["content:encoded"]),
        date: it.pubDate ?? it["dc:date"],
      }))
    : atomEntries.map((e) => ({
        title: textOf(e.title),
        link: atomLink(e.link),
        guid: textOf(e.id),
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
      publishedAt: parseDate(r.date),
    });
  }
  return out;
}
