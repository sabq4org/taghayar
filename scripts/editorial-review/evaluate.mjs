// Compare the deterministic gate with the hand-labelled temporal sample.
// This is read-only and intentionally consumes the checked-in local sample;
// it does not invent held candidates or claim delivery behaviour.
import fs from "node:fs";
import { evaluateEditorialCandidate } from "../../lib/editorial.js";

const samplePath = process.argv[2] || "output/editorial-review/sample-100.json";
const labelsPath = process.argv[3] || "output/editorial-review/editorial-triage.csv";
const sample = JSON.parse(fs.readFileSync(samplePath, "utf8"));
const csv = fs.readFileSync(labelsPath, "utf8").replace(/^\uFEFF/, "");

function csvRows(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === '"' && text[i + 1] === '"') { cell += '"'; i++; continue; }
    if (ch === '"') { quoted = !quoted; continue; }
    if (!quoted && ch === ",") { row.push(cell); cell = ""; continue; }
    if (!quoted && (ch === "\n" || ch === "\r")) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
      continue;
    }
    cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const labels = new Map(csvRows(csv).slice(1).map((r) => [String(r[0]), r[7]]));
const counts = { total: 0, baseline: { approved: 0, falsePositive: 0, unknown: 0 }, gate: { approved: 0, held: 0, rejected: 0 }, byLabel: {} };
for (const record of sample.records ?? []) {
  const label = labels.get(String(record.candidate.articleId)) || "غير معروف";
  const prior = (record.priorContext ?? []).map((p) => ({ title: p.title, summary: p.summary }));
  const gate = evaluateEditorialCandidate(record.candidate, prior, { matchScore: record.candidate.matchScore });
  counts.total++;
  if (!counts.byLabel[label]) counts.byLabel[label] = { total: 0, gateApproved: 0, gateHeld: 0 };
  counts.byLabel[label].total++;
  if (gate.status === "approved") { counts.gate.approved++; counts.byLabel[label].gateApproved++; }
  else { counts.gate[gate.status]++; counts.byLabel[label].gateHeld++; }
  counts.baseline.approved++;
  if (["لا", "مختلط"].includes(label)) counts.baseline.falsePositive++;
  if (label === "غير محسوم") counts.baseline.unknown++;
}
counts.baseline.precisionAgainstYes = counts.total
  ? (counts.total - counts.baseline.falsePositive - counts.baseline.unknown) / counts.total : null;
counts.gate.precisionAgainstYes = counts.gate.approved
  ? (counts.byLabel["نعم"]?.gateApproved ?? 0) / counts.gate.approved : null;
process.stdout.write(JSON.stringify({ samplePath, labelsPath, ...counts }, null, 2) + "\n");
