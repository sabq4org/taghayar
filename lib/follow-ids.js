// A device keeps the ids of the stories it follows, and its sync treats them as the truth
// (ios AppModel.runAlertSyncLoop, public/app.js): an id the server reports that the device
// does not hold is unfollowed, and a held id the server does not report is followed again.
// When the linker merges a split story into the older one, its followers move to the older
// story while their devices still hold the newer id. So each follow row keeps the ids its
// device knows it by in known_ids (NULL means just story_id), status answers with those
// ids, and follow/unfollow on any of them reaches the same row.

export async function knownIdsColumn(db, table) {
  const { rows } = await db.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'known_ids') AS ok`,
    [table],
  );
  return rows[0].ok === true;
}

// The ids a device knows one follow row by.
export function idsOf(row) {
  return row.known_ids?.length ? row.known_ids.map(String) : [String(row.story_id)];
}

// known_ids for a new row followed as `asked` ($k) on story `target`.
export const insertKnown = (k, target) => `CASE WHEN ${k}::bigint = ${target}::bigint THEN NULL ELSE ARRAY[${k}::bigint] END`;

// known_ids after an existing row `t` is followed again as `asked` ($k).
export const addKnown = (t, k) => `CASE
       WHEN ${t}.known_ids IS NULL AND ${k}::bigint = ${t}.story_id THEN NULL
       WHEN ${t}.known_ids IS NULL THEN ARRAY[${t}.story_id, ${k}::bigint]
       WHEN ${k}::bigint = ANY(${t}.known_ids) THEN ${t}.known_ids
       ELSE ${t}.known_ids || ${k}::bigint END`;

// Stops the follow the device knows as `asked` on story `target`. The row goes once no id
// the device knows it by is left.
export async function unfollowKnown(db, { table, who, id, target, asked }) {
  if (!(await knownIdsColumn(db, table))) {
    await db.query(`DELETE FROM ${table} WHERE ${who} = $1 AND story_id = $2`, [id, target]);
    return;
  }
  await db.query(
    `UPDATE ${table} SET known_ids = array_remove(known_ids, $3::bigint)
      WHERE ${who} = $1 AND story_id = $2 AND known_ids IS NOT NULL`,
    [id, target, asked],
  );
  await db.query(
    `DELETE FROM ${table} WHERE ${who} = $1 AND story_id = $2
        AND ((known_ids IS NULL AND story_id = $3::bigint) OR cardinality(known_ids) = 0)`,
    [id, target, asked],
  );
}
