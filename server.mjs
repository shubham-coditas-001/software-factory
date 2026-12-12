#!/usr/bin/env node
// Control screen server for the software factory.
//   node server.mjs            -> http://localhost:4600
// Serves the built UI (ui/dist) and a small JSON API that drives factory.mjs.
// Binds to 127.0.0.1 only: it can read and write your keys and start runs.
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync, createReadStream } from "node:fs";
import { join, dirname, resolve, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));
const OUT = join(ROOT, "out");
const DIST = join(ROOT, "ui", "dist");
const ENV_FILE = join(ROOT, ".env");
const CONFIG_FILE = join(ROOT, "factory.config.json");
const PORT = Number(process.env.FACTORY_UI_PORT || 4600);
const HOST = "127.0.0.1";
const isWin = process.platform === "win32";

const ENV_KEYS = ["GATEWAY_BASE_URL", "GATEWAY_API_KEY", "GATEWAY_API", "FACTORY_STATUS_URL", "FACTORY_STATUS_AUTH", "GITHUB_TOKEN"];
const SECRET_KEYS = new Set(["GATEWAY_API_KEY", "FACTORY_STATUS_AUTH", "GITHUB_TOKEN"]);
const AGENTS = ["scout", "spec", "planner", "tester", "builder", "acceptance", "standards"];
// Buildathon rule: at run time the factory uses free or open models. No Claude, no Opus.
const FORBIDDEN_MODEL = /claude|anthropic|opus|sonnet|haiku/i;
const DOCS = {
  requirement: "00-requirement.md",
  codebase: "01-codebase.md",
  spec: "02-spec.md",
  plan: "03-plan.md",
  tests: "04-tests.md",
  gate: "gate-report.md",
  acceptance: "review-acceptance.md",
  standards: "review-standards.md",
  summary: "SUMMARY.md",
  commands: "commands.json",
  testsLock: "tests-lock.json",
};

// ---------- small helpers ----------
const read = (f) => { try { return readFileSync(f, "utf8"); } catch { return ""; } };
const readJson = (f, fb = null) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return fb; } };
const mask = (v) => (v ? `${"•".repeat(8)}${String(v).slice(-4)}` : "");

function readEnvFile() {
  const env = {};
  for (const line of read(ENV_FILE).split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return env;
}

function writeEnvFile(updates) {
  const lines = read(ENV_FILE).split(/\r?\n/);
  const seen = new Set();
  const out = lines.map((line) => {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (m && m[1] in updates) { seen.add(m[1]); return `${m[1]}=${updates[m[1]]}`; }
    return line;
  });
  for (const [k, v] of Object.entries(updates)) if (!seen.has(k)) out.push(`${k}=${v}`);
  writeFileSync(ENV_FILE, out.join("\n").replace(/\n+$/, "") + "\n");
}

const git = (repo, args) => (spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" }).stdout || "").trim();

// ---------- the one factory process this server manages ----------
const proc = { child: null, mode: null, repo: null, startedAt: null, endedAt: null, exitCode: null, lines: [] };
const MAX_LINES = 3000;

function pushOutput(buf) {
  const parts = buf.toString().split(/\r?\n/);
  for (const p of parts) if (p.length) proc.lines.push(p.length > 2000 ? p.slice(0, 2000) + " …" : p);
  if (proc.lines.length > MAX_LINES) proc.lines.splice(0, proc.lines.length - MAX_LINES);
}

function startFactory(mode, repo, task) {
  if (proc.child) throw httpError(409, "A factory run is already going. Stop it first.");
  const args = [join(ROOT, "factory.mjs"), mode, "--repo", repo];
  if (task) {
    mkdirSync(OUT, { recursive: true });
    const taskFile = join(OUT, `task-${Date.now()}.md`);
    writeFileSync(taskFile, task);
    args.push(mode === "validate" ? "--task" : "--task-file", mode === "validate" ? "validation dry run" : taskFile);
  }
  // The child reads factory/.env itself, so a key saved a moment ago is used.
  const env = { ...process.env };
  for (const k of ENV_KEYS) delete env[k];
  Object.assign(proc, { mode, repo, startedAt: new Date().toISOString(), endedAt: null, exitCode: null, lines: [] });
  pushOutput(`$ node factory.mjs ${mode} --repo ${repo}`);
  const child = spawn(process.execPath, args, { cwd: ROOT, env, windowsHide: true });
  proc.child = child;
  child.stdout.on("data", pushOutput);
  child.stderr.on("data", pushOutput);
  child.on("close", (code) => {
    proc.exitCode = code;
    proc.endedAt = new Date().toISOString();
    proc.child = null;
    pushOutput(`factory process exited with code ${code}`);
  });
}

function stopFactory() {
  const repo = proc.repo;
  const runId = repo ? read(join(repo, ".factory", "run-id.txt")).trim() : "";
  if (runId) spawnSync("zeroshot", ["force-stop", runId], { shell: isWin, encoding: "utf8", timeout: 30000 });
  if (proc.child) {
    if (isWin) spawnSync("taskkill", ["/PID", String(proc.child.pid), "/T", "/F"]);
    else proc.child.kill("SIGTERM");
  }
  pushOutput(`stop requested${runId ? ` (zeroshot run ${runId})` : ""}`);
}

// ---------- run state, read from the target repo's .factory folder ----------
function lastStatusBlock() {
  const text = read(join(OUT, "status.log")).trim();
  if (!text) return null;
  const blocks = text.split(/\n\s*\n/);
  const last = blocks[blocks.length - 1];
  const field = (k) => last.match(new RegExp(`^${k}:\\s*(.*)$`, "m"))?.[1]?.trim() ?? null;
  return { text: last, cost: field("cost"), tests: field("tests"), commits: field("commits") };
}

function repoState(repo) {
  const fd = join(repo, ".factory");
  const exists = existsSync(fd);
  const plan = read(join(fd, "03-plan.md"));
  const tasks = [...plan.matchAll(/^\s*-\s*\[([ xX])\]\s*(?:(T\d+):\s*)?([^\n]*)/gm)].map((m) => ({
    id: m[2] || null, done: m[1].toLowerCase() === "x", title: m[3].split("—")[0].trim(),
  }));
  const gate = readJson(join(fd, "gate-report.json"), null);
  const run = readJson(join(fd, "run.json"), {});
  const handoffs = read(join(fd, "handoffs.log")).split(/\r?\n/).filter(Boolean).slice(-200).map((l) => {
    const m = l.match(/^(\S+)\s+([^:]+):\s*(.*)$/);
    return m ? { time: m[1], actor: m[2], text: m[3] } : { time: "", actor: "", text: l };
  });
  const crDir = join(fd, "change-requests");
  const changeRequests = existsSync(crDir) ? readdirSync(crDir).filter((f) => f.endsWith(".md")).sort() : [];
  const station = read(join(fd, "station.txt")).trim() || (exists ? "starting" : "idle");
  let commits = [];
  if (existsSync(join(repo, ".git"))) {
    const range = run.baseSha ? [`${run.baseSha}..HEAD`] : ["-n", "20"];
    commits = git(repo, ["log", "--pretty=format:%h%x09%an%x09%ad%x09%s", "--date=iso-strict", ...range])
      .split("\n").filter(Boolean).slice(0, 100)
      .map((l) => { const [sha, author, date, subject] = l.split("\t"); return { sha, author, date, subject }; });
  }
  let stuck = "nothing";
  if (gate && gate.accepted === false && gate.round >= 2) {
    stuck = `gate round ${gate.round} failing: ${(gate.checks || []).filter((c) => !c.ok).map((c) => c.name).join(", ")}`;
  }
  const lastHandoff = handoffs[handoffs.length - 1];
  if (stuck === "nothing" && lastHandoff && /rejected/.test(lastHandoff.text)) stuck = `${lastHandoff.actor}: ${lastHandoff.text}`;
  if (station === "done") stuck = "nothing (run finished)";
  return {
    exists, station, tasks, gate, run, handoffs, changeRequests, commits, stuck,
    runId: read(join(fd, "run-id.txt")).trim() || null,
    docs: Object.fromEntries(Object.entries(DOCS).map(([k, f]) => [k, existsSync(join(fd, f))])),
  };
}

// ---------- gateway checks ----------
async function gatewayFetch(path, init = {}) {
  const env = readEnvFile();
  const base = (env.GATEWAY_BASE_URL || "").replace(/\/+$/, "");
  if (!base) throw httpError(400, "Set the model endpoint (GATEWAY_BASE_URL) first.");
  const headers = { "content-type": "application/json", ...(env.GATEWAY_API_KEY ? { authorization: `Bearer ${env.GATEWAY_API_KEY}` } : {}) };
  const ctrl = AbortSignal.timeout(30000);
  const res = await fetch(base + path, { ...init, headers, signal: ctrl });
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  if (!res.ok) throw httpError(502, `Endpoint answered ${res.status}: ${typeof body === "string" ? body.slice(0, 300) : JSON.stringify(body).slice(0, 300)}`);
  return body;
}

// ---------- HTTP ----------
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let data = "";
  for await (const chunk of req) { data += chunk; if (data.length > 2e6) throw httpError(413, "Body too large"); }
  if (!data) return {};
  try { return JSON.parse(data); } catch { throw httpError(400, "Body must be JSON"); }
}

function resolveRepo(p) {
  if (!p || typeof p !== "string") throw httpError(400, "Give the path of the target repo.");
  const repo = resolve(ROOT, p.trim());
  if (!existsSync(repo) || !statSync(repo).isDirectory()) throw httpError(400, `${repo} does not exist.`);
  return repo;
}

const routes = {
  "GET /api/settings": () => {
    const env = readEnvFile();
    const config = readJson(CONFIG_FILE, {});
    return {
      env: Object.fromEntries(ENV_KEYS.map((k) => [k, SECRET_KEYS.has(k) ? mask(env[k]) : env[k] || ""])),
      secretsSet: Object.fromEntries([...SECRET_KEYS].map((k) => [k, Boolean(env[k])])),
      config,
      agents: AGENTS,
    };
  },

  "PUT /api/settings": async (req) => {
    const body = await readBody(req);
    if (body.env) {
      const updates = {};
      for (const k of ENV_KEYS) {
        if (!(k in body.env)) continue;
        const v = String(body.env[k] ?? "").replace(/[\r\n]/g, "").trim();
        // A secret is only replaced when a new value is typed; the masked value is never written back.
        if (SECRET_KEYS.has(k) && (v === "" || v.startsWith("•"))) continue;
        updates[k] = v;
      }
      if (Object.keys(updates).length) writeEnvFile(updates);
    }
    if (body.config) {
      const current = readJson(CONFIG_FILE, {});
      const next = { ...current, ...body.config, models: { ...current.models, ...(body.config.models || {}) } };
      const bad = Object.entries(next.models || {}).filter(([, m]) => FORBIDDEN_MODEL.test(String(m)));
      if (bad.length) throw httpError(400, `Buildathon rule: no Claude models at run time (${bad.map(([k]) => k).join(", ")}). Pick free or open models.`);
      for (const k of ["contextWindow", "maxTokens", "maxBuildRounds", "agentTimeoutMs", "gateTimeoutMs"]) {
        if (k in next && !(Number.isFinite(Number(next[k])) && Number(next[k]) > 0)) throw httpError(400, `${k} must be a positive number.`);
        if (k in next) next[k] = Number(next[k]);
      }
      writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2) + "\n");
    }
    return routes["GET /api/settings"]();
  },

  "GET /api/doctor": () => {
    const tools = [["node", ["--version"]], ["git", ["--version"]], ["zeroshot", ["--version"]], ["pi", ["--version"]]].map(([bin, a]) => {
      const r = spawnSync(bin, a, { encoding: "utf8", shell: isWin, timeout: 20000 });
      return { name: bin, ok: r.status === 0, version: r.status === 0 ? (r.stdout || r.stderr).trim().split("\n")[0] : null };
    });
    const env = readEnvFile();
    const config = readJson(CONFIG_FILE, {});
    const unsetModels = Object.entries(config.models || {}).filter(([, m]) => !m || String(m).startsWith("CHANGE-ME")).map(([k]) => k);
    const npmrc = read(join(process.env.USERPROFILE || process.env.HOME || "", ".npmrc"));
    return {
      tools,
      env: ENV_KEYS.map((k) => ({ name: k, set: Boolean(env[k]), required: k.startsWith("GATEWAY_") })),
      unsetModels,
      teamSet: Boolean(config.team) && !String(config.team).startsWith("CHANGE-ME"),
      githubToken: Boolean(env.GITHUB_TOKEN),
      sunsetToken: /npm\.therixai\.com\/:_authToken=\S+/.test(npmrc),
    };
  },

  "POST /api/models": async () => {
    const body = await gatewayFetch("/models");
    const list = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : [];
    const models = list.map((m) => {
      const id = typeof m === "string" ? m : m.id;
      const p = m.pricing || {};
      const free = /:free$/.test(id) || (p.prompt !== undefined && Number(p.prompt) === 0 && Number(p.completion) === 0);
      return { id, free, context: m.context_length || m.context_window || null, forbidden: FORBIDDEN_MODEL.test(id) };
    }).filter((m) => m.id).sort((a, b) => Number(b.free) - Number(a.free) || a.id.localeCompare(b.id));
    return { count: models.length, models };
  },

  "POST /api/test-model": async (req) => {
    const { model } = await readBody(req);
    if (!model) throw httpError(400, "Pick a model to test.");
    if (FORBIDDEN_MODEL.test(model)) throw httpError(400, "Buildathon rule: no Claude models at run time.");
    const started = Date.now();
    const body = await gatewayFetch("/chat/completions", {
      method: "POST",
      body: JSON.stringify({ model, max_tokens: 20, messages: [{ role: "user", content: "Reply with the single word: ready" }] }),
    });
    return { ok: true, ms: Date.now() - started, reply: body?.choices?.[0]?.message?.content?.slice(0, 200) ?? "", usage: body?.usage ?? null };
  },

  "POST /api/runs": async (req) => {
    const { mode = "run", repo: repoPath, task } = await readBody(req);
    if (!["run", "change", "validate"].includes(mode)) throw httpError(400, "mode must be run, change or validate");
    const repo = resolveRepo(repoPath);
    if (!existsSync(join(repo, ".git"))) throw httpError(400, `${repo} is not a git repo. Run "git init" there or clone the project first.`);
    if (mode !== "validate" && !String(task || "").trim()) throw httpError(400, "Write the requirement first.");
    if (mode === "change" && proc.child) stopFactory();
    if (mode === "change" && proc.child) await new Promise((r) => setTimeout(r, 1500));
    startFactory(mode, repo, mode === "validate" ? "validation" : String(task).trim());
    return { started: true };
  },

  // Clone a (private) GitHub repo with the factory's GITHUB_TOKEN. The factory process does the clone,
  // so the trail shows the factory fetched the repo, not a person.
  "POST /api/clone": async (req) => {
    const { url: repoUrl, dir } = await readBody(req);
    const u = String(repoUrl || "").trim();
    if (!/^(https:\/\/github\.com\/|git@github\.com:)[\w.-]+\/[\w.-]+?(\.git)?\/?$/.test(u)) throw httpError(400, "Give a GitHub repo URL, like https://github.com/org/repo");
    if (proc.child) throw httpError(409, "A factory run is going. Stop it before cloning.");
    const name = u.replace(/\/$/, "").replace(/\.git$/, "").split(/[/:]/).pop();
    const target = resolve(ROOT, String(dir || "").trim() || join("..", name));
    if (existsSync(target) && readdirSync(target).length) throw httpError(400, `${target} already exists and isn't empty. Pick another folder.`);
    const env = { ...process.env };
    for (const k of ENV_KEYS) delete env[k];
    env.GIT_TERMINAL_PROMPT = "0"; // fail fast instead of waiting for a password
    pushOutput(`$ node factory.mjs clone ${u} ${target}`);
    const r = await new Promise((done) => {
      const c = spawn(process.execPath, [join(ROOT, "factory.mjs"), "clone", u, target], { cwd: ROOT, env, windowsHide: true });
      let out = "";
      const on = (b) => { out += b; pushOutput(b); };
      c.stdout.on("data", on); c.stderr.on("data", on);
      const t = setTimeout(() => c.kill(), 300000);
      c.on("close", (code) => { clearTimeout(t); done({ code, out }); });
    });
    if (r.code !== 0) {
      const hint = /could not read Username|Authentication failed|not found|403|401/i.test(r.out) ? " Check the GitHub token in Keys & models: it needs read and write access to this repo." : "";
      throw httpError(502, `Clone failed.${hint} ${r.out.trim().split("\n").slice(-2).join(" ").slice(0, 300)}`);
    }
    return { repo: target };
  },

  "POST /api/stop": () => { stopFactory(); return { stopping: true }; },

  "GET /api/state": (req, url) => {
    const repoParam = url.searchParams.get("repo");
    let repo = null;
    try { repo = repoParam ? resolveRepo(repoParam) : proc.repo; } catch { repo = null; }
    const since = Number(url.searchParams.get("lines") || 400);
    return {
      process: {
        running: Boolean(proc.child), mode: proc.mode, repo: proc.repo,
        startedAt: proc.startedAt, endedAt: proc.endedAt, exitCode: proc.exitCode,
      },
      console: proc.lines.slice(-Math.min(since, MAX_LINES)),
      repo,
      factory: repo ? repoState(repo) : null,
      status: lastStatusBlock(),
      config: { team: readJson(CONFIG_FILE, {}).team, maxBuildRounds: readJson(CONFIG_FILE, {}).maxBuildRounds },
    };
  },

  "GET /api/doc": (req, url) => {
    const repo = resolveRepo(url.searchParams.get("repo"));
    const name = url.searchParams.get("name") || "";
    let file;
    if (name in DOCS) file = DOCS[name];
    else if (/^CR-\d+\.md$/.test(name)) file = join("change-requests", name);
    else throw httpError(400, "Unknown document");
    return { name, content: read(join(repo, ".factory", file)) };
  },
};

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff", ".json": "application/json", ".ico": "image/x-icon" };

function serveStatic(req, res, pathname) {
  if (!existsSync(DIST)) {
    res.writeHead(503, { "content-type": "text/plain" });
    return res.end("The UI isn't built yet. Run: npm --prefix ui install && npm --prefix ui run build");
  }
  let file = normalize(join(DIST, decodeURIComponent(pathname)));
  if (!file.startsWith(DIST)) { res.writeHead(403); return res.end(); }
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(DIST, "index.html");
  res.writeHead(200, { "content-type": MIME[extname(file)] || "application/octet-stream" });
  createReadStream(file).pipe(res);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (!url.pathname.startsWith("/api/")) return serveStatic(req, res, url.pathname);
  // Only this page may call the API: reject requests another site's page sends from your browser.
  const origin = req.headers.origin;
  const allowed = [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`, "http://localhost:5173", "http://127.0.0.1:5173"];
  if (origin && !allowed.includes(origin)) return send(res, 403, { error: "Cross-site request refused" });
  if (req.method !== "GET" && !String(req.headers["content-type"] || "").includes("application/json")) {
    return send(res, 415, { error: "Send JSON" });
  }
  const handler = routes[`${req.method} ${url.pathname}`];
  if (!handler) return send(res, 404, { error: "Not found" });
  try {
    send(res, 200, await handler(req, url));
  } catch (e) {
    send(res, e.status || 500, { error: e.message });
  }
});

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use: the control screen is probably already running at http://localhost:${PORT}.`);
    console.error(`Close that one first, or start on another port: FACTORY_UI_PORT=4601 npm start`);
    process.exit(1);
  }
  throw e;
});

server.listen(PORT, HOST, () => {
  console.log(`Factory control screen: http://localhost:${PORT}`);
});

const shutdown = () => { if (proc.child) stopFactory(); process.exit(0); };
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
