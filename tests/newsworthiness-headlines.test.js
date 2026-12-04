// A record of what the rules decide for 100 real headlines from one morning's
// archive. It is not a judgment that each verdict is right: it shows which
// headlines a change to the word lists moves. After reviewing the moved ones,
// accept them with: UPDATE_HEADLINES=1 node --test tests/newsworthiness-headlines.test.js
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { assessStory } from "../lib/newsworthiness.js";

const file = new URL("./fixtures/headlines-100.json", import.meta.url);
const { now, rows } = JSON.parse(fs.readFileSync(file, "utf8"));
const verdict = ({ expect, ...row }) => {
  const { tier, reason } = assessStory(row, now);
  return { tier, reason };
};

test("the verdict on each recorded headline is unchanged", () => {
  if (process.env.UPDATE_HEADLINES) {
    const lines = rows.map((row) => JSON.stringify({ ...row, expect: verdict(row) }));
    fs.writeFileSync(file, `{\n"now": ${JSON.stringify(now)},\n"rows": [\n${lines.join(",\n")}\n]\n}\n`);
    return;
  }
  const moved = rows.filter((row) => JSON.stringify(verdict(row)) !== JSON.stringify(row.expect))
    .map((row) => ({ headline: row.latest_title, was: row.expect, now: verdict(row) }));
  assert.deepEqual(moved, []);
});
