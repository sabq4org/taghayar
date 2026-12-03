// Fetches new SAMA weekly POS reports, checks each against its own arithmetic,
// and stores the weeks. Overlapping weeks take the newest report; changes are logged.
import { LIST_URL, parseListing, pdfRows, parseReport, validateReport, reportRecords } from "./pos.js";
import { USER_AGENT } from "./collector.js";

const LOCK_KEY = 7_316_443;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchBuffer(url, fetchImpl, limit) {
  const res = await fetchImpl(url, { headers: { "user-agent": USER_AGENT }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > limit) throw new Error(`file larger than ${limit} bytes`);
  return buf;
}

// A figure is replaced only by a report at least as recent as the one that stored it,
// so loading the archive after the live collector can't roll numbers back.
export async function storeReport(client, url, report, published) {
  const lastWeek = report.weeks.at(-1).start;
  const { rows } = await client.query(
    `INSERT INTO pos_reports (url, published, status, last_week) VALUES ($1, $2, 'ok', $3)
     ON CONFLICT (url) DO UPDATE SET status = 'ok', problems = NULL, published = EXCLUDED.published,
       last_week = EXCLUDED.last_week, fetched_at = now()
     RETURNING id`,
    [url, published, lastWeek],
  );
  const reportId = rows[0].id;
  let revised = 0;
  for (const r of reportRecords(report)) {
    const { rows: old } = await client.query(
      `SELECT v.tx_count, v.tx_value, r.last_week, v.report_id
         FROM pos_values v JOIN pos_reports r ON r.id = v.report_id
        WHERE v.week_start = $1 AND v.dim = $2 AND v.key = $3`,
      [r.weekStart, r.dim, r.key],
    );
    if (old.length && old[0].report_id !== reportId && old[0].last_week && old[0].last_week > lastWeek) continue;
    if (old.length && (Number(old[0].tx_count) !== r.count || Number(old[0].tx_value) !== r.value)) {
      revised++;
      await client.query(
        `INSERT INTO pos_revisions (week_start, dim, key, old_count, new_count, old_value, new_value, report_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [r.weekStart, r.dim, r.key, old[0].tx_count, r.count, old[0].tx_value, r.value, reportId],
      );
    }
    await client.query(
      `INSERT INTO pos_values (week_start, week_end, dim, key, parent, label_en, label_ar, tx_count, tx_value, report_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (week_start, dim, key) DO UPDATE SET week_end = EXCLUDED.week_end, parent = EXCLUDED.parent,
         label_en = EXCLUDED.label_en, label_ar = EXCLUDED.label_ar, tx_count = EXCLUDED.tx_count,
         tx_value = EXCLUDED.tx_value, report_id = EXCLUDED.report_id`,
      [r.weekStart, r.weekEnd, r.dim, r.key, r.parent, r.labelEn, r.labelAr, r.count, r.value, reportId],
    );
  }
  return revised;
}

// Reads one buffer through the whole pipeline. Rejected reports are recorded, never stored.
export async function ingestPdf(pool, url, buffer) {
  const pages = await pdfRows(buffer);
  const report = parseReport(pages);
  const problems = validateReport(report);
  if (problems.length) {
    await pool.query(
      `INSERT INTO pos_reports (url, published, status, problems) VALUES ($1, $2, 'rejected', $3)
       ON CONFLICT (url) DO UPDATE SET status = 'rejected', problems = EXCLUDED.problems, fetched_at = now()`,
      [url, pages.created, problems.slice(0, 20).join("\n")],
    );
    return { url, status: "rejected", problems: problems.length };
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const revised = await storeReport(client, url, report, pages.created);
    await client.query("COMMIT");
    return { url, status: "ok", weeks: report.weeks.length, revised };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

// `maxPages` > 1 backfills older reports; the routine run only needs the first page.
export async function collectPos(pool, { fetchImpl = fetch, maxPages = 1, pauseMs = 1500 } = {}) {
  const lock = await pool.connect();
  try {
    const { rows } = await lock.query(`SELECT pg_try_advisory_lock($1) AS ok`, [LOCK_KEY]);
    if (!rows[0].ok) return { skipped: "another POS collector is running" };
    try {
      const listed = [];
      let url = LIST_URL;
      for (let p = 0; p < maxPages && url; p++) {
        const html = (await fetchBuffer(url, fetchImpl, 5 * 1024 * 1024)).toString("utf8");
        const { reports, nextUrl } = parseListing(html);
        listed.push(...reports);
        url = nextUrl;
        if (url && p + 1 < maxPages) await sleep(pauseMs);
      }
      const { rows: known } = await pool.query(`SELECT url FROM pos_reports WHERE status = 'ok'`);
      const seen = new Set(known.map((r) => r.url));
      // The listing is newest first; store oldest first so newer figures overwrite older ones.
      const fresh = listed.filter((r) => !seen.has(r.url)).reverse();
      const results = [];
      for (const r of fresh) {
        try {
          results.push(await ingestPdf(pool, r.url, await fetchBuffer(r.url, fetchImpl, MAX_PDF_BYTES)));
        } catch (err) {
          results.push({ url: r.url, status: "error", message: err.message });
        }
        await sleep(pauseMs);
      }
      return { listed: listed.length, new: fresh.length, results };
    } finally {
      await lock.query(`SELECT pg_advisory_unlock($1)`, [LOCK_KEY]);
    }
  } finally {
    lock.release();
  }
}
