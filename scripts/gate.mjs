// Deterministic quality gate (verifier). Runs real lint / typecheck / tests / build,
// a secret scan, and a locked-test tamper check. Writes .factory/gate-report.{json,md}.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  readStdinJson, readJson, writeJson, f, sh, git, sha256File, tail, parseTestCounts,
  emitVerdict, handoff, setStation, commitAll, pushMain, log, now,
} from "./lib.mjs";

readStdinJson();
setStation("gates");

const cmds = readJson(f("commands.json"), {});
const run = readJson(f("run.json"), {});
const prev = readJson(f("gate-report.json"), { round: 0 });
const round = (prev.round || 0) + 1;
const STEP_TIMEOUT = Number(process.env.FACTORY_GATE_STEP_TIMEOUT_MS || 600000);

const checks = [];
const failures = [];

// 1. Tamper check — nobody marks their own homework.
const lock = readJson(f("tests-lock.json"), { files: {} });
const tampered = [];
for (const [p, hash] of Object.entries(lock.files || {})) {
  if (!existsSync(p)) tampered.push(`${p} (deleted)`);
  else if (sha256File(p) !== hash) tampered.push(`${p} (modified)`);
}
checks.push({ name: "locked-tests", ok: tampered.length === 0, detail: tampered.join(", ") || `${Object.keys(lock.files || {}).length} files intact` });
if (tampered.length) failures.push(`LOCKED ACCEPTANCE TESTS WERE CHANGED: ${tampered.join(", ")}. Restore them exactly (git checkout <lock commit> -- <file>) and fix the code instead.`);

// 2. Real commands from the scout's commands.json
let tests = null;
for (const name of ["install", "db", "lint", "typecheck", "build", "test", "e2e"]) {
  const command = (cmds[name] || "").trim();
  if (!command) continue;
  if (name === "install" && round > 1 && !process.env.FACTORY_ALWAYS_INSTALL) continue;
  log(`gate round ${round}: ${name}: ${command}`);
  const r = sh(command, { timeoutMs: STEP_TIMEOUT });
  const ok = r.code === 0 && !r.timedOut;
  const entry = { name, command, ok, seconds: r.seconds, exit: r.code, output: tail(r.output, ok ? 400 : 3000) };
  if (name === "test" || name === "e2e") {
    const t = parseTestCounts(r.output);
    entry.tests = t;
    if (t) tests = tests ? { passed: tests.passed + t.passed, failed: tests.failed + t.failed, total: tests.total + t.total } : t;
  }
  checks.push(entry);
  if (!ok) failures.push(`${name} failed (\`${command}\`, exit ${r.timedOut ? "timeout" : r.code}):\n${tail(r.output, 1500)}`);
}
if (!cmds.test) failures.push("No test command in .factory/commands.json — every change must have tests that run.");

// 3. Secret scan over files changed since the run started.
const base = run.baseSha || "";
const changedFiles = (base ? git(["diff", "--name-only", base, "--"]).out : git(["ls-files"]).out)
  .split("\n").filter(Boolean);
const untracked = git(["ls-files", "--others", "--exclude-standard"]).out.split("\n").filter(Boolean);
const SECRET_PATTERNS = [
  [/AKIA[0-9A-Z]{16}/, "AWS access key"],
  [/-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, "private key"],
  [/\b(sk|rk)-[A-Za-z0-9_-]{20,}/, "API secret key"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, "GitHub token"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/, "Slack token"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, "Google API key"],
  [/(api[_-]?key|secret|passw(or)?d|client[_-]?secret|access[_-]?token)["']?\s*[:=]\s*["'][^"'\s$<{]{8,}["']/i, "hard-coded credential"],
];
const secretHits = [];
for (const p of [...new Set([...changedFiles, ...untracked])]) {
  if (p.startsWith(".factory/") || p.startsWith("factory-logs/") || /\.(lock|png|jpe?g|gif|ico|svg|woff2?|pdf)$|package-lock\.json$|\.env\.example$/i.test(p)) continue;
  if (/(^|\/)\.env(\.|$)/.test(p) && !p.endsWith(".example")) { secretHits.push(`${p}: .env file must not be committed`); continue; }
  if (!existsSync(p)) continue;
  let text;
  try { text = readFileSync(p, "utf8"); } catch { continue; }
  if (text.length > 2_000_000) continue;
  const isTestFile = /test|spec|fixture|mock/i.test(p);
  text.split("\n").forEach((line, i) => {
    for (const [re, label] of SECRET_PATTERNS) {
      if (label === "hard-coded credential" && isTestFile) continue;
      if (re.test(line)) secretHits.push(`${p}:${i + 1}: ${label}`);
    }
  });
}
checks.push({ name: "secret-scan", ok: secretHits.length === 0, detail: secretHits.slice(0, 20).join("; ") || `${changedFiles.length} changed files clean` });
if (secretHits.length) failures.push(`Secrets found in code (move to environment variables):\n${secretHits.slice(0, 20).join("\n")}`);

// 4. Every change has tests: something test-like must exist in the change set.
const testLike = /(^|\/)(tests?|__tests__|spec|e2e)(\/|$)|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.(py|go)$|Test\.java$/i;
const hasTests = Object.keys(lock.files || {}).length > 0 || changedFiles.some((p) => testLike.test(p));
checks.push({ name: "change-has-tests", ok: hasTests });
if (!hasTests) failures.push("The change contains no tests.");

const accepted = failures.length === 0;
const report = {
  round,
  at: now(),
  accepted,
  tests: tests || prev.tests || null,
  checks,
};
writeJson(f("gate-report.json"), report);

const md = [
  `# Gate report — round ${round} — ${accepted ? "PASS" : "FAIL"}`,
  `_${report.at}_`,
  "",
  tests ? `**Tests:** ${tests.passed} of ${tests.total} passing` : "**Tests:** count unknown",
  "",
  "| check | result | detail |",
  "|---|---|---|",
  ...checks.map((c) => `| ${c.name} | ${c.ok ? "✅" : "❌"} | ${(c.detail || c.command || "").toString().replace(/\|/g, "\\|").slice(0, 200)} |`),
  "",
  ...(failures.length ? ["## Failures", "", ...failures.map((x) => "```\n" + x + "\n```")] : []),
].join("\n");
writeFileSync(f("gate-report.md"), md);

handoff(`gates round ${round}: ${accepted ? "PASS" : "FAIL"}${tests ? ` (${tests.passed}/${tests.total} tests)` : ""}`);
if (accepted) { commitAll(`chore(factory): gates green, round ${round}`); pushMain(); }

const message = accepted
  ? `All gates passed in round ${round}${tests ? `: ${tests.passed}/${tests.total} tests` : ""}.`
  : `Gate round ${round} FAILED. Fix these, in order:\n\n${failures.join("\n\n")}`.slice(0, 12000);
emitVerdict(accepted, message);
