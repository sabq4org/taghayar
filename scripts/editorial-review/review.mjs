#!/usr/bin/env node
// Authenticated editorial queue. DATABASE_URL is the only credential accepted;
// it must be supplied by the operator and is never printed.
import pg from "pg";
import { listPending, resolveEditorial } from "../../lib/editorial.js";

const [command = "queue", ...args] = process.argv.slice(2);
const usage = `
Usage:
  DATABASE_URL=... node scripts/editorial-review/review.mjs queue [limit]
  DATABASE_URL=... node scripts/editorial-review/review.mjs approve ARTICLE [--by NAME] [--note TEXT]
  DATABASE_URL=... node scripts/editorial-review/review.mjs reject ARTICLE [--by NAME] [--note TEXT]
  DATABASE_URL=... node scripts/editorial-review/review.mjs correct ARTICLE STORY [--by NAME] [--note TEXT]
`;

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required (the CLI does not accept credentials as arguments)." + usage);
  process.exit(2);
}

function option(name, fallback = null) {
  const i = args.indexOf(name);
  return i < 0 ? fallback : args[i + 1] ?? fallback;
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2, connectionTimeoutMillis: 5000 });
try {
  if (command === "queue") {
    const limit = args[0] == null ? 100 : Number(args[0]);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("limit must be an integer from 1 to 500");
    process.stdout.write(JSON.stringify(await listPending(pool, { limit }), null, 2) + "\n");
  } else if (["approve", "reject", "correct"].includes(command)) {
    const articleId = args[0];
    const storyId = command === "correct" ? args[1] : null;
    const result = await resolveEditorial(pool, articleId, command, {
      storyId,
      reviewer: option("--by", process.env.EDITORIAL_REVIEWER || "cli"),
      note: option("--note"),
    });
    process.stdout.write(JSON.stringify(result) + "\n");
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
} catch (err) {
  console.error(`editorial review failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
