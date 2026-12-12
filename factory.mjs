#!/usr/bin/env node
// Software factory launcher.
//   node factory.mjs doctor
//   node factory.mjs validate --repo <path>
//   node factory.mjs run      --repo <path> (--task "..." | --task-file req.md)
//   node factory.mjs change   --repo <path> (--task "..." | --task-file cr.md)   # stops the current run, restarts with the CR
//   node factory.mjs status   --repo <path>
//   node factory.mjs clone    <git-url> <dir>                                    # clone the (private) repo with gh/git credentials
//   node factory.mjs done     --repo <path> [--message "..."]                     # send done to Factory Floor by hand
//   node factory.mjs intervene --repo <path> --note "what you did"                # record a human intervention (be honest)
// run/change keep watching GitHub for new issues afterwards; add --no-watch to exit after one run.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, cpSync, readdirSync, createWriteStream, rmSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const OUT = join(ROOT, "out");
const isWin = process.platform === "win32";
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf(k); return i >= 0 ? rest[i + 1] : undefined; };

// Load factory/.env (GATEWAY_BASE_URL, GATEWAY_API_KEY, GATEWAY_API, FACTORY_STATUS_URL, ...)
const envFile = join(ROOT, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

// GITHUB_TOKEN (from .env or the shell) authenticates every git and gh call of this process and its
// children (zeroshot agents included) for private repos. It goes through environment-only git config,
// so it is never written into the target repo's .git/config or a remote URL.
if (process.env.GITHUB_TOKEN) {
  const tok = process.env.GITHUB_TOKEN.trim();
  process.env.GH_TOKEN ||= tok;
  const n = Number(process.env.GIT_CONFIG_COUNT || 0);
  process.env.GIT_CONFIG_COUNT = String(n + 1);
  process.env[`GIT_CONFIG_KEY_${n}`] = "http.https://github.com/.extraheader";
  process.env[`GIT_CONFIG_VALUE_${n}`] = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${tok}`).toString("base64")}`;
}

const die = (msg) => { console.error(`factory: ${msg}`); process.exit(1); };
const run = (bin, args, o = {}) => spawnSync(bin, args, { encoding: "utf8", shell: isWin, ...o });
const git = (repo, args) => run("git", ["-C", repo, ...args], { shell: false });

function build() {
  const r = run("node", [join(ROOT, "build.mjs")], { shell: false, stdio: "inherit" });
  if (r.status !== 0) die("graph build failed");
}

function zeroshotArgs(repo, title, extra = []) {
  return [
    "run", "--title", isWin ? `"${title}"` : title,
    ...(isWin ? ["--controller", "contained"] : []),
    "--graph", join(OUT, "factory.graph.json"),
    "--runtime-config", join(OUT, "factory.runtime.json"),
    "--input", join(OUT, "input.json"),
    "--cwd", repo,
    ...extra,
  ];
}

function readTask() {
  const t = opt("--task") ?? (opt("--task-file") ? readFileSync(opt("--task-file"), "utf8") : undefined);
  if (!t || !t.trim()) die("give --task \"...\" or --task-file <file>");
  return t.trim();
}

const CFG = () => JSON.parse(readFileSync(join(ROOT, "factory.config.json"), "utf8"));
const report = (repo, ...a) => spawnSync(process.execPath, [join(ROOT, "scripts", "status.mjs"), "--repo", repo, ...a], { stdio: "inherit" });

function prepare(repo, task, { changeRequest = false, source = "" } = {}) {
  if (!existsSync(join(repo, ".git"))) die(`${repo} is not a git checkout (run: node factory.mjs clone <url> <dir>)`);
  const cfg = CFG();
  // Only the factory commits, under its own git name. Set it in the repo so agent commits use it too.
  git(repo, ["config", "user.name", cfg.git?.name || "factory-bot"]);
  git(repo, ["config", "user.email", cfg.git?.email || "factory-bot@users.noreply.github.com"]);
  const fd = join(repo, ".factory");
  mkdirSync(join(fd, "standards"), { recursive: true });
  cpSync(join(ROOT, "standards"), join(fd, "standards"), { recursive: true });
  const runJsonPath = join(fd, "run.json");
  const prev = existsSync(runJsonPath) ? JSON.parse(readFileSync(runJsonPath, "utf8")) : null;
  const head = git(repo, ["rev-parse", "HEAD"]).stdout.trim();
  let finalTask = task;
  if (changeRequest) {
    mkdirSync(join(fd, "change-requests"), { recursive: true });
    const n = readdirSync(join(fd, "change-requests")).length + 1;
    const file = `CR-${n}.md`;
    writeFileSync(join(fd, "change-requests", file), `# Change request ${n}${source ? ` (${source})` : ""}\n_received ${new Date().toISOString()}_\n\n${task}\n`);
    const original = existsSync(join(fd, "00-requirement.md")) ? readFileSync(join(fd, "00-requirement.md"), "utf8") : "";
    finalTask = `CHANGE REQUEST ${n} (also in .factory/change-requests/${file}). Earlier work exists in this repo and in .factory/ (spec, plan, locked tests); keep it working and extend it.\n\nCHANGE REQUEST:\n${task}\n\nORIGINAL REQUIREMENT (for context):\n${original}`;
  } else {
    writeFileSync(join(fd, "00-requirement.md"), `# Requirement\n_received ${new Date().toISOString()}_\n\n${task}\n`);
  }
  writeFileSync(runJsonPath, JSON.stringify({
    baseSha: prev?.baseSha || head,     // commits are counted from the very first run
    startedAt: prev?.startedAt || new Date().toISOString(),
    lastStartAt: new Date().toISOString(),
    maxBuildRounds: cfg.maxBuildRounds,
  }, null, 2));
  writeFileSync(join(fd, "station.txt"), "starting\n");
  try { rmSync(join(fd, "blocked.txt"), { force: true }); } catch {}
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "input.json"), JSON.stringify({ task: finalTask }, null, 2));
  return finalTask;
}

// Buildathon rule: after the reveal only free or open-weight models. No Claude, no Opus.
const FORBIDDEN_MODEL = /claude|anthropic|opus|sonnet|haiku/i;

function checkEnv() {
  const cfg = CFG();
  if (cfg.provider === "gateway") {
    const missing = ["GATEWAY_BASE_URL", "GATEWAY_API_KEY", "GATEWAY_API"].filter((k) => !process.env[k]);
    if (missing.length) die(`set ${missing.join(", ")} in factory/.env (see .env.example)`);
  }
  const unset = Object.entries(cfg.models).filter(([, m]) => String(m).startsWith("CHANGE-ME"));
  if (unset.length) die(`set models in factory.config.json: ${unset.map(([k]) => k).join(", ")}`);
  const banned = Object.entries(cfg.models).filter(([, m]) => FORBIDDEN_MODEL.test(String(m)));
  if (banned.length) die(`Claude models are not allowed at run time: ${banned.map(([k, m]) => `${k}=${m}`).join(", ")}`);
  if (!process.env.FACTORY_STATUS_URL && !CFG().status?.url) console.warn("factory: WARNING no FACTORY_STATUS_URL; the big screen will not see this run");
}

// ---------- GitHub issues: new stories arrive during the run ----------
function issuesSeen(repo) {
  const p = join(repo, ".factory", "issues.json");
  return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : { seen: [] };
}
function newIssues(repo) {
  const r = run("gh", ["issue", "list", "--state", "open", "--limit", "50", "--json", "number,title,body,createdAt"], { cwd: repo, timeout: 30000 });
  if (r.status !== 0) { if (r.stderr) console.error(`factory: gh issue list failed: ${r.stderr.trim().split("\n")[0]}`); return []; }
  let list = [];
  try { list = JSON.parse(r.stdout); } catch { return []; }
  const seen = new Set(issuesSeen(repo).seen);
  return list.filter((i) => !seen.has(i.number)).sort((a, b) => a.number - b.number);
}
function markSeen(repo, numbers) {
  const s = issuesSeen(repo);
  s.seen = [...new Set([...s.seen, ...numbers])];
  mkdirSync(join(repo, ".factory"), { recursive: true });
  writeFileSync(join(repo, ".factory", "issues.json"), JSON.stringify(s, null, 2));
}
function issuesTask(issues) {
  return issues.map((i) =>
    `GitHub issue #${i.number}: ${i.title}\n\n${(i.body || "").trim()}\n\nWhen this issue is done, the commit that finishes it must say "Closes #${i.number}" in its message.`,
  ).join("\n\n---\n\n");
}

function startReporter(repo) {
  const log = createWriteStream(join(OUT, "reporter.log"), { flags: "a" });
  const child = spawn(process.execPath, [join(ROOT, "scripts", "status.mjs"), "--repo", repo], { stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pipe(log); child.stderr.pipe(log);
  return child;
}

function runOnce(repo, title) {
  return new Promise((resolveRun) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const logPath = join(OUT, `run-${stamp}.jsonl`);
    const logStream = createWriteStream(logPath);
    console.log(`factory: starting zeroshot run, log -> ${logPath}`);
    const child = spawn("zeroshot", zeroshotArgs(repo, title), { shell: isWin, env: process.env });
    let idWritten = false;
    const onData = (buf) => {
      const s = buf.toString();
      logStream.write(s);
      process.stdout.write(s);
      if (!idWritten) {
        const m = s.match(/"(?:runId|run_id|executionId|execution_id|clusterId|cluster_id|id)"\s*:\s*"([A-Za-z0-9_.:-]{6,})"/);
        if (m) { writeFileSync(join(repo, ".factory", "run-id.txt"), m[1]); idWritten = true; }
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("close", (code) => { logStream.end(); resolveRun(code ?? 1); });
  });
}

// After a run: publish logs, commit and push them, then tell the big screen (done, or blocked).
function finishRun(repo, code) {
  const station = join(repo, ".factory", "station.txt");
  spawnSync(process.execPath, [join(ROOT, "scripts", "publish-logs.mjs"), "--repo", repo], { stdio: "inherit", env: process.env });
  git(repo, ["add", "-A"]);
  if (git(repo, ["diff", "--cached", "--quiet"]).status !== 0) git(repo, ["commit", "-m", "chore(factory): run logs", "--no-verify"]);
  if (git(repo, ["remote", "get-url", "origin"]).status === 0 && !process.env.FACTORY_NO_PUSH) {
    let p = git(repo, ["push", "origin", "HEAD:main"]);
    if (p.status !== 0) { git(repo, ["pull", "--rebase", "origin", "main"]); p = git(repo, ["push", "origin", "HEAD:main"]); }
    console.log(`factory: push to main ${p.status === 0 ? "ok" : `FAILED: ${p.stderr.trim()}`}`);
  }
  if (code === 0) {
    writeFileSync(station, "done\n");
    report(repo, "--done");
  } else {
    writeFileSync(station, "failed\n");
    writeFileSync(join(repo, ".factory", "blocked.txt"), `Run ended with exit ${code}; checks did not all pass`);
    report(repo, "--blocked", `Run ended with exit ${code}; checks did not all pass`);
  }
  console.log(`factory: zeroshot exited with ${code}. Summary: ${join(repo, ".factory", "SUMMARY.md")}`);
}

// A session: run, then keep watching GitHub for new issues and run each batch as a change request.
async function session(repo, title, { watch = true } = {}) {
  const reporter = startReporter(repo);
  const stop = () => { reporter.kill(); process.exit(0); };
  process.on("SIGINT", stop);
  // Issues that exist before the first run are part of the starting work.
  let code = await runOnce(repo, title);
  finishRun(repo, code);
  if (!watch) return stop();
  const every = Number(CFG().issuePollSeconds || 60) * 1000;
  console.log(`factory: watching GitHub issues every ${every / 1000}s (Ctrl+C to stop)`);
  for (;;) {
    await new Promise((r) => setTimeout(r, every));
    const fresh = newIssues(repo);
    if (!fresh.length) continue;
    console.log(`factory: new issue(s) ${fresh.map((i) => `#${i.number}`).join(", ")}`);
    markSeen(repo, fresh.map((i) => i.number));
    build();
    prepare(repo, issuesTask(fresh), { changeRequest: true, source: fresh.map((i) => `issue #${i.number}`).join(", ") });
    code = await runOnce(repo, `factory issues ${fresh.map((i) => `#${i.number}`).join(" ")}`);
    finishRun(repo, code);
  }
}

const repo = opt("--repo") ? resolve(opt("--repo")) : undefined;

switch (cmd) {
  case "doctor": {
    for (const [bin, a] of [["node", ["--version"]], ["pnpm", ["--version"]], ["git", ["--version"]], ["gh", ["auth", "status"]], ["docker", ["--version"]], ["zeroshot", ["--version"]], ["pi", ["--version"]], ["npx", ["playwright", "--version"]]]) {
      const r = run(bin, a);
      console.log(`${bin.padEnd(9)} ${r.status === 0 ? (r.stdout || r.stderr).trim().split("\n")[0] : "MISSING"}`);
    }
    for (const k of ["GATEWAY_BASE_URL", "GATEWAY_API_KEY", "GATEWAY_API", "FACTORY_STATUS_URL", "FACTORY_STATUS_AUTH", "GITHUB_TOKEN"]) {
      console.log(`${k.padEnd(20)} ${process.env[k] ? "set" : "not set"}`);
    }
    break;
  }
  case "validate": {
    if (!repo) die("--repo required");
    build();
    prepare(repo, opt("--task") || "validation dry run");
    const r = run("zeroshot", zeroshotArgs(repo, "factory validation", ["--validate-only"]), { stdio: "inherit" });
    process.exit(r.status ?? 1);
  }
  case "run": {
    if (!repo) die("--repo required");
    checkEnv();
    build();
    prepare(repo, readTask());
    markSeen(repo, newIssues(repo).map((i) => i.number)); // issues open at the start belong to the problem statement
    await session(repo, opt("--title") || "factory run", { watch: !rest.includes("--no-watch") });
    break;
  }
  case "change": {
    if (!repo) die("--repo required");
    checkEnv();
    const idFile = join(repo, ".factory", "run-id.txt");
    if (existsSync(idFile)) {
      const id = readFileSync(idFile, "utf8").trim();
      console.log(`factory: stopping run ${id} to absorb the change request`);
      run("zeroshot", ["force-stop", id], { stdio: "inherit" });
    }
    build();
    prepare(repo, readTask(), { changeRequest: true });
    await session(repo, opt("--title") || "factory change request", { watch: !rest.includes("--no-watch") });
    break;
  }
  case "clone": {
    const [url, dir] = rest;
    if (!url || !dir) die("usage: node factory.mjs clone <git-url> <dir>");
    if (!process.env.GITHUB_TOKEN) run("gh", ["auth", "setup-git"]); // fall back to the gh login for private https repos
    const r = run("git", ["clone", url, dir], { shell: false, stdio: "inherit" });
    if (r.status === 0) {
      const cfg = CFG();
      git(dir, ["config", "user.name", cfg.git?.name || "factory-bot"]);
      git(dir, ["config", "user.email", cfg.git?.email || "factory-bot@users.noreply.github.com"]);
    }
    process.exit(r.status ?? 1);
  }
  case "done": {
    if (!repo) die("--repo required");
    writeFileSync(join(repo, ".factory", "station.txt"), "done\n");
    report(repo, "--done", ...(opt("--message") ? [opt("--message")] : []));
    break;
  }
  case "intervene": {
    if (!repo) die("--repo required");
    report(repo, "--intervention", opt("--note") || "intervention");
    break;
  }
  case "status": {
    if (!repo) die("--repo required");
    spawnSync(process.execPath, [join(ROOT, "scripts", "status.mjs"), "--repo", repo, "--once"], { stdio: "inherit" });
    break;
  }
  default:
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 13).join("\n"));
}
