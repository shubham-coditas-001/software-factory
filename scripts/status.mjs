#!/usr/bin/env node
// Factory Floor reporter (protocol: reporting guide, POST /v1/events).
//   at the start  -> {type:"pipeline", stages:[...]}
//   every 60 s    -> {type:"heartbeat", ...}   (plus an extra stage_change as soon as the station changes)
//   at the end    -> {type:"done"}             (compulsory; sent by the launcher with --done)
// Reporting never crashes or blocks the factory: every call has a 5 s timeout and all errors are swallowed.
//
// Usage:
//   node status.mjs --repo <path>                 run until killed (heartbeats)
//   node status.mjs --repo <path> --once          one heartbeat, print the status block
//   node status.mjs --repo <path> --done [msg]    send done
//   node status.mjs --repo <path> --blocked [msg] send a heartbeat with status blocked
//   node status.mjs --repo <path> --intervention [msg]   count one human intervention and report it
import { readFileSync, writeFileSync, existsSync, appendFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const FACTORY_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const flagMsg = (k) => { const v = opt(k); return v && !v.startsWith("--") ? v : ""; };
const repo = opt("--repo") || process.cwd();

// .env is loaded by factory.mjs; load it here too so the script also works on its own.
const envFile = join(FACTORY_ROOT, ".env");
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const cfg = JSON.parse(readFileSync(join(FACTORY_ROOT, "factory.config.json"), "utf8"));
const INTERVAL = Math.max(15, Number(process.env.FACTORY_STATUS_INTERVAL || cfg.status?.intervalSeconds || 60)) * 1000;

// Endpoint: accept "http://SERVER:8787" or the full ".../v1/events".
let url = (process.env.FACTORY_STATUS_URL || cfg.status?.url || "").trim().replace(/\/+$/, "");
if (url && !/\/v1\/events$/.test(url)) url += "/v1/events";
// Token: FACTORY_TOKEN, or FACTORY_STATUS_AUTH as "ft_..." / "Bearer ft_..." / "Authorization: Bearer ft_...".
const rawAuth = (process.env.FACTORY_TOKEN || process.env.FACTORY_STATUS_AUTH || cfg.status?.authHeader || "").trim();
const token = rawAuth.replace(/^authorization\s*:\s*/i, "").replace(/^bearer\s+/i, "").trim();

// Stage names shown on the big screen, in order. station.txt values map onto them.
export const STAGES = ["scout", "spec", "planner", "tester", "lock_tests", "builder", "checks", "deliver"];
const STATION_TO_STAGE = { starting: "scout", gates: "checks", acceptance: "checks", standards: "checks", delivered: "deliver", done: "deliver", failed: "deliver" };
const AGENTS_AT = { scout: 1, spec: 1, planner: 1, tester: 1, lock_tests: 0, builder: 1, checks: 2, deliver: 0 };
const NOW_AT = {
  scout: "Reading the codebase and trying its commands",
  spec: "Writing acceptance criteria from the problem",
  planner: "Splitting the spec into small tasks",
  tester: "Writing tests from the spec, before any code",
  lock_tests: "Locking the acceptance tests by hash",
  builder: "Building",
  checks: "Gates, acceptance and standards reviewers checking the round",
  deliver: "Writing FACTORY.md, logs and the final commit",
};

const fd = (...x) => join(repo, ".factory", ...x);
const read = (file) => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
const readJson = (file, fb = null) => { try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fb; } };
const git = (a) => (spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" }).stdout || "").trim();
const logLine = (s) => { try { mkdirSync(join(FACTORY_ROOT, "out"), { recursive: true }); appendFileSync(join(FACTORY_ROOT, "out", "status.log"), s + "\n"); } catch {} };

// ---------- usage ----------
// Token usage from zeroshot's status JSON. The format is not fixed, so search it: numbers named like token
// counts are summed per model. A model is taken from the nearest enclosing object with a "model" string,
// or from the node name (scout, builder, ...) mapped through factory.config.json.
function usage(runId) {
  if (!runId) return null;
  const r = spawnSync("zeroshot", ["status", runId, "--json"], { encoding: "utf8", shell: process.platform === "win32", timeout: 20000 });
  let doc;
  try { doc = JSON.parse(r.stdout); } catch { return null; }
  const models = new Map();
  let calls = 0;
  const bucket = (m) => { if (!models.has(m)) models.set(m, { model: m, input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cost_usd: 0 }); return models.get(m); };
  const fallbackModel = cfg.models?.builder || "unknown";
  const walk = (o, model) => {
    if (!o || typeof o !== "object") return;
    if (!Array.isArray(o)) {
      if (typeof o.model === "string") model = o.model;
      else for (const k of ["node", "nodeName", "name", "worker"]) {
        const n = typeof o[k] === "string" ? o[k].replace(/^factory\./, "").replace(/@\d+$/, "") : "";
        if (cfg.models?.[n]) { model = cfg.models[n]; break; }
      }
    }
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === "number") {
        const key = k.toLowerCase();
        const b = () => bucket(model || fallbackModel);
        if (/^(input_?tokens|prompt_?tokens|inputtokens)$/.test(key)) { b().input_tokens += v; }
        else if (/^(output_?tokens|completion_?tokens|outputtokens)$/.test(key)) { b().output_tokens += v; }
        else if (/^(cache_?read_?(input_?)?tokens|cached_?tokens)$/.test(key)) { b().cache_read_tokens += v; }
        else if (/cost.*usd|usd.*cost|^cost$|total_?cost/.test(key)) { b().cost_usd += v; }
        else if (/^(llm_?calls|calls|requests)$/.test(key)) { calls += v; }
      } else walk(v, model);
    }
  };
  walk(doc, null);
  const state = JSON.stringify(doc).match(/"(?:status|state)"\s*:\s*"([a-z_]+)"/i)?.[1];
  const priceIn = cfg.pricing?.inputPerMTok || 0, priceOut = cfg.pricing?.outputPerMTok || 0;
  const by_model = [...models.values()].map((m) => {
    const e = { model: m.model, input_tokens: m.input_tokens, output_tokens: m.output_tokens };
    if (m.cache_read_tokens) e.cache_read_tokens = m.cache_read_tokens;
    const cost = m.cost_usd || (m.input_tokens * priceIn + m.output_tokens * priceOut) / 1e6;
    if (cost > 0) e.cost_usd = Number(cost.toFixed(4)); // free/local models: leave cost out
    return e;
  });
  return { by_model, calls, state };
}

// ---------- links ----------
function links() {
  const l = {};
  let origin = git(["remote", "get-url", "origin"]);
  if (origin) {
    origin = origin.replace(/^git@([^:]+):/, "https://$1/").replace(/\/\/[^@/]+@/, "//").replace(/\.git$/, ""); // never leak a token in a URL
    if (/^https?:\/\//.test(origin)) l.repo = origin;
  }
  for (const [k, v] of Object.entries(cfg.links || {})) if (v && Object.keys(l).length < 5) l[k] = v;
  return Object.keys(l).length ? l : undefined;
}

// ---------- snapshot ----------
function snapshot() {
  const plan = read(fd("03-plan.md"));
  const items = [...plan.matchAll(/^\s*-\s*\[([ xX])\]\s*(?:T\d+:\s*)?([^—\n]*)/gm)];
  const done = items.filter((m) => m[1].toLowerCase() === "x").length;
  const current = items.find((m) => m[1] === " ");
  const gate = readJson(fd("gate-report.json"), {});
  const station = read(fd("station.txt")).trim() || "starting";
  const stage = STATION_TO_STAGE[station] || (STAGES.includes(station) ? station : "scout");
  const human = readJson(fd("human.json"), { count: 0 }).count || 0;

  let status = "working";
  if (station === "done") status = "done";
  else if (station === "failed") status = "blocked";
  else if (station === "waiting") status = "waiting_on_human";

  let now = NOW_AT[stage];
  if (stage === "builder" && items.length) now = `Task ${Math.min(done + 1, items.length)}/${items.length}: ${(current?.[2] || "final checks").trim()}`;
  if (stage === "checks" && gate.round) now = `Checking round ${gate.round}${gate.accepted === false ? " (last round failed, repairing)" : ""}`;
  if (status === "done") now = "Finished. Watching for new GitHub issues";
  if (status === "blocked") now = read(fd("blocked.txt")).trim() || "Run stopped. Checks never all passed";
  const lastHandoff = read(fd("handoffs.log")).trim().split("\n").pop() || "";
  if (/rejected/.test(lastHandoff) && status === "working") now = `Repairing: ${lastHandoff.replace(/^\S+\s/, "")}`;

  const event = {
    stage,
    status,
    now: now.slice(0, 200),
    agents_active: status === "working" ? AGENTS_AT[stage] ?? 1 : 0,
    human_interventions: human,
  };
  if (items.length) event.progress = { done, total: items.length };
  if (gate.tests) event.tests = { passed: gate.tests.passed || 0, failed: gate.tests.failed ?? Math.max(0, (gate.tests.total || 0) - (gate.tests.passed || 0)) };
  const lk = links();
  if (lk) event.links = lk;
  const u = usage(read(fd("run-id.txt")).trim());
  if (u && u.by_model.length) event.usage = { ...(u.calls ? { llm_calls: u.calls } : {}), by_model: u.by_model };
  return { event, station, runState: u?.state, gate };
}

function render(e) {
  const t = new Date().toTimeString().slice(0, 5);
  const tok = e.usage ? e.usage.by_model.reduce((a, m) => [a[0] + m.input_tokens, a[1] + m.output_tokens], [0, 0]) : null;
  const cost = e.usage ? e.usage.by_model.reduce((a, m) => a + (m.cost_usd || 0), 0) : 0;
  return [
    `# status · team ${cfg.team} · ${t}`,
    `stage:     ${e.stage} ${STAGES.indexOf(e.stage) + 1}/${STAGES.length} · ${e.status}`,
    `now:       ${e.now}`,
    `progress:  ${e.progress ? `${e.progress.done}/${e.progress.total} tasks` : "planning"}`,
    `tests:     ${e.tests ? `${e.tests.passed} passed, ${e.tests.failed} failed` : "not run yet"}`,
    `cost:      $${cost.toFixed(2)}${tok ? ` (${tok[0]} in / ${tok[1]} out tokens)` : ""}`,
    `humans:    ${e.human_interventions}`,
  ].join("\n");
}

// ---------- send ----------
async function post(event) {
  const body = JSON.stringify(event);
  logLine(`${new Date().toISOString()} -> ${event.type} ${event.stage || ""} ${event.status || ""}`.trim());
  if (!url) return;
  try {
    const headers = { "content-type": "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(5000) });
    if (res.status === 202) return;
    const text = (await res.text().catch(() => "")).slice(0, 500);
    const why = { 400: "bad message", 401: "token missing or wrong", 429: "rate limited (30/min)" }[res.status] || "unexpected";
    console.error(`Factory Floor ${event.type} -> ${res.status} ${why}: ${text}`);
    logLine(`   ${res.status} ${why}: ${text}`);
  } catch (e) {
    console.error(`Factory Floor ${event.type} failed: ${e.message}`); // never crash the factory over a report
  }
}

async function heartbeat(extra = {}) {
  const s = snapshot();
  const event = { type: "heartbeat", ...s.event, ...extra };
  const text = render(event);
  console.log(text + "\n");
  logLine(text + "\n");
  await post(event);
  return s;
}

async function main() {
  if (args.includes("--done")) {
    const s = snapshot();
    const msg = flagMsg("--done") || [
      s.event.progress ? `${s.event.progress.done}/${s.event.progress.total} tasks` : "",
      s.event.tests ? `${s.event.tests.passed}/${s.event.tests.passed + s.event.tests.failed} tests passing` : "",
    ].filter(Boolean).join(", ") || "Finished";
    await post({ type: "done", ...s.event, status: "done", agents_active: 0, now: "Finished", message: msg.slice(0, 200) });
    return;
  }
  if (args.includes("--blocked")) {
    await heartbeat({ status: "blocked", now: (flagMsg("--blocked") || "Run stopped").slice(0, 200), agents_active: 0 });
    return;
  }
  if (args.includes("--intervention")) {
    const h = readJson(fd("human.json"), { count: 0, log: [] });
    h.count = (h.count || 0) + 1;
    (h.log ||= []).push({ at: new Date().toISOString(), note: flagMsg("--intervention") || "intervention" });
    try { mkdirSync(fd(), { recursive: true }); writeFileSync(fd("human.json"), JSON.stringify(h, null, 2)); } catch {}
    const s = snapshot();
    await post({ type: "human_intervention", ...s.event, message: (flagMsg("--intervention") || "A person stepped in").slice(0, 200) });
    return;
  }
  if (args.includes("--once")) { await heartbeat(); return; }

  // Long-running reporter: pipeline once, heartbeat every INTERVAL, stage_change as soon as the station changes.
  const first = snapshot();
  await post({ type: "pipeline", stages: STAGES, ...first.event });
  let lastKey = `${first.event.stage}|${first.event.status}`;
  let lastBeat = Date.now();
  // Timer outside any agent loop, so it keeps going while an agent is busy.
  setInterval(async () => {
    try {
      const station = read(fd("station.txt")).trim() || "starting";
      const stage = STATION_TO_STAGE[station] || (STAGES.includes(station) ? station : "scout");
      const status = station === "done" ? "done" : station === "failed" ? "blocked" : station === "waiting" ? "waiting_on_human" : "working";
      const key = `${stage}|${status}`;
      if (key !== lastKey && status !== "done") { // "done" itself is sent by the launcher as type done
        lastKey = key; lastBeat = Date.now();
        const s = snapshot();
        await post({ type: "stage_change", ...s.event });
      } else if (Date.now() - lastBeat >= INTERVAL) {
        lastKey = key; lastBeat = Date.now();
        await heartbeat();
      }
    } catch (e) { console.error(`reporter: ${e.message}`); }
  }, 5000);
}

main().catch((e) => console.error(`reporter: ${e.message}`));
