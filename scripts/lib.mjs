// Shared helpers for factory scripts. Scripts run with cwd = the target repo (zeroshot run workspace).
// stdout is reserved for the zeroshot JSON result; all logs go to stderr.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

export const FACTORY_DIR = ".factory";
export const f = (...p) => join(FACTORY_DIR, ...p);

export function log(msg) {
  process.stderr.write(JSON.stringify({ event: "progress", message: msg }) + "\n");
}

export function readStdinJson() {
  try {
    const raw = readFileSync(0, "utf8");
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function readJson(path, fallback = null) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJson(path, value) {
  mkdirSync(FACTORY_DIR, { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
}

export function now() {
  return new Date().toISOString();
}

export function handoff(line) {
  mkdirSync(FACTORY_DIR, { recursive: true });
  appendFileSync(f("handoffs.log"), `${now()} ${line}\n`);
}

export function setStation(name) {
  mkdirSync(FACTORY_DIR, { recursive: true });
  writeFileSync(f("station.txt"), name + "\n");
}

// A POSIX shell, so commands like `CI=true npm test` work on Windows too (Git Bash).
let shellPath;
export function posixShell() {
  if (shellPath !== undefined) return shellPath;
  if (process.platform !== "win32") return (shellPath = "/bin/sh");
  const candidates = [
    process.env.FACTORY_BASH,
    "C:/Program Files/Git/bin/bash.exe",
    "C:/Program Files/Git/usr/bin/bash.exe",
    "C:/Program Files (x86)/Git/bin/bash.exe",
  ].filter(Boolean);
  shellPath = candidates.find((c) => existsSync(c)) || true; // true = cmd.exe fallback
  return shellPath;
}

export function sh(command, { timeoutMs = 600000 } = {}) {
  const started = Date.now();
  const shell = posixShell();
  const res =
    shell === true
      ? spawnSync(command, { shell: true, encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 << 20 })
      : spawnSync(shell, ["-lc", command], { encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 << 20 });
  const output = `${res.stdout || ""}${res.stderr || ""}`;
  return {
    code: res.status ?? (res.error ? 127 : 1),
    timedOut: res.error?.code === "ETIMEDOUT",
    output,
    seconds: Math.round((Date.now() - started) / 1000),
  };
}

export function git(args) {
  const res = spawnSync("git", args, { encoding: "utf8", maxBuffer: 64 << 20 });
  return { code: res.status ?? 1, out: (res.stdout || "").trim(), err: (res.stderr || "").trim() };
}

export function commitAll(message) {
  git(["add", "-A"]);
  const staged = git(["diff", "--cached", "--quiet"]);
  if (staged.code === 0) return false; // nothing to commit
  // The git name and email are set in the repo's own config by factory.mjs, so agent commits use them too.
  const res = git(["commit", "-m", message, "--no-verify"]);
  if (res.code !== 0) log(`commit failed: ${res.err}`);
  return res.code === 0;
}

// Push the current HEAD to main on origin. If main moved (e.g. a merge on GitHub), rebase onto it and retry.
export function pushMain() {
  if (process.env.FACTORY_NO_PUSH) return false;
  if (!git(["remote", "get-url", "origin"]).out) return false;
  const branch = process.env.FACTORY_BRANCH || "main";
  let res = git(["push", "origin", `HEAD:${branch}`]);
  if (res.code !== 0) {
    git(["pull", "--rebase", "origin", branch]);
    res = git(["push", "origin", `HEAD:${branch}`]);
  }
  if (res.code !== 0) log(`push failed: ${res.err}`);
  else handoff(`pushed to ${branch} (${git(["rev-parse", "--short", "HEAD"]).out})`);
  return res.code === 0;
}

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function tail(text, maxChars = 2500) {
  const t = (text || "").trim();
  return t.length > maxChars ? "…" + t.slice(-maxChars) : t;
}

// Best-effort test-count parsing across common frameworks.
export function parseTestCounts(out) {
  const num = (re) => {
    let m, last = null;
    const g = new RegExp(re, "gi");
    while ((m = g.exec(out))) last = m;
    return last ? parseInt(last[1], 10) : null;
  };
  let passed = null, failed = null;
  // jest:   Tests:       2 failed, 14 passed, 16 total
  const jest = out.match(/Tests:\s+(.*?)(\d+) total/i);
  if (jest) {
    passed = num("Tests:[^\\n]*?(\\d+) passed");
    failed = num("Tests:[^\\n]*?(\\d+) failed");
  }
  // vitest: Tests  2 failed | 14 passed (16)
  if (passed === null && /Tests\s+.*\(\d+\)/.test(out)) {
    passed = num("Tests\\s+[^\\n]*?(\\d+) passed");
    failed = num("Tests\\s+[^\\n]*?(\\d+) failed");
  }
  // node:test / TAP:  "ℹ pass 3" / "# pass 3"
  if (passed === null && /^[#ℹ]\s*pass \d+/m.test(out)) {
    passed = num("^[#ℹ]\\s*pass (\\d+)".replace("^", "(?:^|\\n)"));
    failed = num("(?:^|\\n)[#ℹ]\\s*fail (\\d+)");
  }
  // pytest / mocha / generic
  if (passed === null) passed = num("(\\d+) (?:passed|passing)");
  if (failed === null) failed = num("(\\d+) (?:failed|failing)");
  // go test
  if (passed === null) {
    const p = (out.match(/--- PASS/g) || []).length;
    const fl = (out.match(/--- FAIL/g) || []).length;
    if (p + fl > 0) { passed = p; failed = fl; }
  }
  if (passed === null && failed === null) return null;
  passed = passed || 0;
  failed = failed || 0;
  return { passed, failed, total: passed + failed };
}

export function emitVerdict(accepted, message) {
  process.stdout.write(
    JSON.stringify({
      output: null,
      signals: { verdict: accepted ? "accepted" : "rejected" },
      diagnostic: { message: message || (accepted ? "all checks passed" : "rejected") },
    }),
  );
}
