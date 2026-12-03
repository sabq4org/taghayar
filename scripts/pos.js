// «نبض الإنفاق» maintenance.
//   node scripts/pos.js backfill [pages]   fetch SAMA's listing (default 3 pages ≈ 30 reports, ~7 months)
//   node scripts/pos.js import <folder>    load PDFs already on disk, oldest week first
// Both need DATABASE_URL and db/schema_pos.sql applied.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { createPool } from "../lib/db.js";
import { collectPos, ingestPdf } from "../lib/pos-collector.js";
import { pdfRows, parseReport } from "../lib/pos.js";

const [mode, arg] = process.argv.slice(2);
const pool = createPool(process.env.DATABASE_URL);
try {
  if (mode === "backfill") {
    const r = await collectPos(pool, { maxPages: Number(arg) || 3 });
    console.log(JSON.stringify({ listed: r.listed, new: r.new, skipped: r.skipped }));
    for (const x of r.results ?? []) console.log(x.status, x.weeks ?? x.problems ?? x.message ?? "", x.url.split("/").pop());
  } else if (mode === "import" && arg) {
    const files = (await readdir(arg)).filter((f) => f.toLowerCase().endsWith(".pdf"));
    const parsed = [];
    for (const f of files) {
      const buf = await readFile(path.join(arg, f));
      const last = parseReport(await pdfRows(buf)).weeks.at(-1).start;
      parsed.push({ f, buf, last });
    }
    parsed.sort((a, b) => a.last.localeCompare(b.last));
    for (const p of parsed) {
      const r = await ingestPdf(pool, `local:${p.f}`, p.buf);
      console.log(r.status, p.last, r.revised ?? r.problems ?? "", p.f);
    }
  } else {
    console.error("usage: node scripts/pos.js backfill [pages] | import <folder>");
    process.exitCode = 2;
  }
} finally {
  await pool.end();
}
