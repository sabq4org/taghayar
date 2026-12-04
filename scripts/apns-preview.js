// Builds the exact follow alert the server would send for a story, for trying the iOS app
// on a simulator without Apple keys. Reads the database, never writes to it.
//
//   DATABASE_URL=postgres://... node scripts/apns-preview.js <storyId> <readUpTo ISO> > alert.apns
//   xcrun simctl push booted com.taghayar.app alert.apns
//
// <readUpTo> plays the reader's read line: developments fetched after it are the new ones.
import { createPool, storyWithArticles } from "../lib/db.js";
import { developmentsOf } from "../lib/views.js";
import { composeAlert } from "../lib/push.js";
import { buildPayload } from "../lib/apns.js";

const [storyId, since] = process.argv.slice(2);
if (!/^\d{1,15}$/.test(storyId ?? "") || Number.isNaN(Date.parse(since ?? ""))) {
  console.error("usage: node scripts/apns-preview.js <storyId> <readUpTo ISO>");
  process.exit(2);
}
const pool = createPool(process.env.DATABASE_URL);
try {
  const found = await storyWithArticles(pool, storyId, new Date());
  if (!found?.articles.length) throw new Error(`story ${storyId} not found`);
  const devs = developmentsOf(found.articles);
  const fresh = devs.filter((d) => new Date(d.fetched_at) > new Date(since));
  if (!fresh.length) throw new Error("nothing was fetched after that time");
  const story = {
    id: storyId,
    title: found.story.title,
    outlets: new Set(found.articles.map((a) => a.source_id)).size,
    developmentCount: devs.length,
    createdAt: found.story.created_at,
  };
  const alert = composeAlert({ id: storyId, title: story.title }, fresh);
  // Same choice as lib/apns.js: the six most recently fetched, oldest fetch first.
  const byFetch = [...devs].sort((a, b) => new Date(a.fetched_at) - new Date(b.fetched_at) || new Date(a.published_at) - new Date(b.published_at));
  process.stdout.write(buildPayload({ story, devs: byFetch.slice(-6), alert }) + "\n");
} finally {
  await pool.end();
}
