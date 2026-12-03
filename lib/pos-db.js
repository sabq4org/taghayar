// Loads the stored SAMA POS weeks. The whole set is small (≈100 rows a week),
// so it is read in one query and cached until a new report lands.
import { buildDataset } from "./pos-analytics.js";

let cache = null;

export async function posTablesReady(pool) {
  const { rows } = await pool.query(
    `SELECT to_regclass('public.pos_reports') IS NOT NULL AND to_regclass('public.pos_values') IS NOT NULL
        AND to_regclass('public.pos_revisions') IS NOT NULL AS ok`,
  );
  return rows[0].ok === true;
}

export async function loadSpending(db) {
  const { rows: stamp } = await db.query(
    `SELECT count(*) || ':' || coalesce(extract(epoch FROM max(fetched_at))::text, '0') AS v FROM pos_reports WHERE status = 'ok'`,
  );
  if (cache && cache.version === stamp[0].v) return cache.data;
  const { rows } = await db.query(
    `SELECT week_start, week_end, dim, key, parent, label_ar, tx_count, tx_value FROM pos_values`,
  );
  if (!rows.length) return null;
  const { rows: latest } = await db.query(
    `SELECT r.url FROM pos_values v JOIN pos_reports r ON r.id = v.report_id
      WHERE v.dim = 'total' ORDER BY v.week_start DESC LIMIT 1`,
  );
  const { rows: counts } = await db.query(
    `SELECT (SELECT count(*) FROM pos_reports WHERE status = 'ok')::int AS reports,
            (SELECT count(*) FROM pos_revisions)::int AS revisions`,
  );
  const data = {
    ds: buildDataset(rows),
    meta: { latestReport: latest[0] ?? null, reportsCount: counts[0].reports, revisions: counts[0].revisions },
  };
  cache = { version: stamp[0].v, data };
  return data;
}
