// Copies the factory's trail into the target repo's factory-logs/ folder (hand-in rule: agent logs and prompts).
// Every copied file is scrubbed of the secret values in the environment.
// Usage: import { publishLogs } from "./publish-logs.mjs"; publishLogs(repoPath)
//        or: node publish-logs.mjs --repo <path>
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const FACTORY_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_BYTES = 20 * 1024 * 1024; // GitHub refuses files over 100 MB; keep logs well under that

function secrets() {
  const keys = ["GATEWAY_API_KEY", "FACTORY_STATUS_AUTH", "FACTORY_TOKEN", "GH_TOKEN", "GITHUB_TOKEN", "OPENAI_API_KEY"];
  const vals = keys.map((k) => process.env[k]).filter((v) => v && v.length >= 6);
  for (const v of [...vals]) { const t = v.replace(/^.*bearer\s+/i, "").trim(); if (t.length >= 6) vals.push(t); }
  return vals;
}

function scrub(text, vals) {
  let t = text;
  for (const v of vals) t = t.split(v).join("[REDACTED]");
  // Generic token shapes, in case a value came from somewhere other than the environment.
  return t
    .replace(/\bgh[pousr]_[A-Za-z0-9]{30,}/g, "[REDACTED]")
    .replace(/\b(sk|rk)-[A-Za-z0-9_-]{20,}/g, "[REDACTED]")
    .replace(/(authorization["']?\s*[:=]\s*["']?bearer\s+)[^\s"']+/gi, "$1[REDACTED]")
    .replace(/(https?:\/\/)[^@\s/]+@/g, "$1");
}

function copy(src, dest, vals) {
  if (!existsSync(src)) return false;
  let text = readFileSync(src, "utf8");
  if (Buffer.byteLength(text) > MAX_BYTES) text = "…(start cut, file too large)\n" + text.slice(-MAX_BYTES);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, scrub(text, vals));
  return true;
}

export function publishLogs(repo) {
  const out = join(repo, "factory-logs");
  const vals = secrets();
  let n = 0;
  // Prompts each agent was given, and the graph they ran in.
  for (const f of readdirSync(join(FACTORY_ROOT, "prompts"))) n += copy(join(FACTORY_ROOT, "prompts", f), join(out, "prompts", f), vals);
  for (const f of readdirSync(join(FACTORY_ROOT, "standards"))) n += copy(join(FACTORY_ROOT, "standards", f), join(out, "standards", f), vals);
  for (const f of ["factory.graph.json", "factory.runtime.json"]) n += copy(join(FACTORY_ROOT, "out", f), join(out, "graph", f), vals);
  // Raw run logs (zeroshot JSONL: every agent message and tool call), status reports.
  const OUT = join(FACTORY_ROOT, "out");
  if (existsSync(OUT)) {
    for (const f of readdirSync(OUT)) {
      if (/^run-.*\.jsonl$/.test(f) || f === "status.log" || f === "reporter.log") n += copy(join(OUT, f), join(out, "runs", f), vals);
    }
  }
  // Handoffs and the station trail from the target repo.
  for (const f of ["handoffs.log", "gate-report.md", "review-acceptance.md", "review-standards.md", "decisions.md", "human.json"]) {
    n += copy(join(repo, ".factory", f), join(out, f), vals);
  }
  writeFileSync(join(out, "README.md"), `# factory-logs

What the factory did, kept for review.

- \`prompts/\`: the instructions each agent was given
- \`standards/\`: the rules the standards reviewer checked against
- \`graph/\`: the agent graph and runtime plan that ran
- \`runs/\`: raw run logs (one JSONL line per agent event), status reports sent to the big screen
- \`handoffs.log\`: one line per handoff between stations
- \`gate-report.md\`, \`review-*.md\`: the last automated gate and the two reviewers' verdicts
- \`decisions.md\`: unclear points in the problem and what the factory decided, with why
- \`screenshots/\`: browser screenshots from the end-to-end tests, if any

Secret values are replaced with [REDACTED].
Updated ${new Date().toISOString()}.
`);
  return n;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf("--repo");
  const repo = i >= 0 ? process.argv[i + 1] : process.cwd();
  console.log(`factory-logs: ${publishLogs(repo)} files copied`);
}
