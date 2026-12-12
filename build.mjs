#!/usr/bin/env node
// Generates out/factory.graph.json and out/factory.runtime.json from factory.config.json
// and the agent prompts in prompts/. Run: node build.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url)).replace(/\\/g, "/");
const cfg = JSON.parse(readFileSync(join(ROOT, "factory.config.json"), "utf8"));
const prompt = (name) => readFileSync(join(ROOT, "prompts", `${name}.md`), "utf8").trim();

// ---------- type helpers ----------
const str = { kind: "string" };
const rec = (names) => ({
  kind: "record",
  fields: Object.fromEntries(names.map((n) => [n, { type: str, required: true }])),
});
const STATE = ["task", "gateFeedback", "acceptanceFeedback", "standardsFeedback"];
const FEEDBACK = ["gateFeedback", "acceptanceFeedback", "standardsFeedback"];
const bind = (names) => names.map((n) => ({ target: [n], value: { source: "state", path: [n] } }));
const diag = rec(["message"]);

const step = (name, fields, { instructions, timeoutMs, attempts = 1 } = {}) => ({
  kind: "step",
  name,
  worker: `factory.${name}@1`,
  ...(instructions ? { instructions } : {}),
  input: rec(fields),
  output: { kind: "null" },
  inputBindings: bind(fields),
  writeBindings: [],
  attempts,
  ...(timeoutMs ? { timeoutMs } : {}),
});

const verifier = (name, fields, feedbackField, { instructions, timeoutMs, attempts = 1 } = {}) => ({
  kind: "verifier",
  name,
  worker: `factory.${name}@1`,
  ...(instructions ? { instructions } : {}),
  input: rec(fields),
  output: { kind: "null" },
  inputBindings: bind(fields),
  writeBindings: [
    { value: { node: name, channel: "diagnostic", path: ["message"] }, target: [feedbackField] },
  ],
  attempts,
  signals: { verdict: ["accepted", "rejected"] },
  diagnostic: diag,
  ...(timeoutMs ? { timeoutMs } : {}),
});

const accepted = (name) => ({
  kind: "in",
  value: { name, source: "signal", field: "verdict" },
  labels: ["accepted"],
});

const A = { timeoutMs: cfg.agentTimeoutMs, attempts: 1 }; // native-v2 policy only allows 1 attempt per executable node

// ---------- graph ----------
const graph = {
  profile: "openengine.graph.full/v1",
  initialInput: rec(["task"]),
  policy: { policy: "policy.native-v2@1", default: "deny" },
  root: {
    kind: "seq",
    name: "factory",
    state: rec(STATE),
    promotedStatePaths: [],
    children: [
      // Station 1: understand the codebase before touching anything
      step("scout", ["task"], { instructions: prompt("scout"), ...A }),
      // Station 2: requirement -> spec with numbered acceptance criteria
      step("spec", ["task"], { instructions: prompt("spec"), ...A }),
      // Station 3: spec -> small ordered tasks
      step("planner", ["task"], { instructions: prompt("planner"), ...A }),
      // Station 4: tests from the ticket, written BEFORE any code (nobody marks their own homework)
      step("tester", ["task"], { instructions: prompt("tester"), ...A }),
      // Station 5: deterministic lock — commit + hash the acceptance tests
      step("lock_tests", ["task"], { timeoutMs: cfg.gateTimeoutMs }),
      // Station 6: build -> (gates || acceptance || standards) -> repair loop
      {
        kind: "loop",
        name: "build_loop",
        state: rec(STATE),
        body: {
          kind: "seq",
          name: "build_round",
          state: rec(STATE),
          children: [
            step("builder", STATE, { instructions: prompt("builder"), ...A }),
            {
              kind: "par",
              name: "checks",
              state: rec(STATE),
              branches: [
                verifier("gates", ["task"], "gateFeedback", { timeoutMs: cfg.gateTimeoutMs }),
                verifier("acceptance", ["task"], "acceptanceFeedback", {
                  instructions: prompt("acceptance"),
                  ...A,
                }),
                verifier("standards", ["task"], "standardsFeedback", {
                  instructions: prompt("standards"),
                  ...A,
                }),
              ],
              promotedStatePaths: FEEDBACK.map((f) => [f]),
              join: { kind: "all" },
            },
          ],
          promotedStatePaths: FEEDBACK.map((f) => [f]),
        },
        until: {
          kind: "all",
          guards: [accepted("gates"), accepted("acceptance"), accepted("standards")],
        },
        maxIterations: cfg.maxBuildRounds,
        promotedStatePaths: [],
      },
      // Station 7: always leave a trail — final commit + summary, then decide the outcome
      step("deliver", ["task"], { timeoutMs: cfg.gateTimeoutMs }),
      {
        kind: "choice",
        name: "outcome",
        state: rec(STATE),
        branches: [
          {
            when: {
              kind: "in",
              value: { name: "build_loop", source: "group", field: "terminated" },
              labels: ["converged"],
            },
            node: { kind: "succeed", name: "shipped", output: { kind: "null" }, bindings: [] },
          },
        ],
        otherwise: { kind: "fail", name: "checks_never_passed", reason: "build_rounds_exhausted" },
        promotedStatePaths: [],
      },
    ],
  },
};

// ---------- runtime plan ----------
const gateway = { gateway: ["GATEWAY_BASE_URL", "GATEWAY_API_KEY", "GATEWAY_API"] };
const agent = (name, scope) => ({
  kind: "agent",
  model: cfg.models[name],
  sessionScope: scope,
  ...(cfg.contextWindow ? { contextWindow: cfg.contextWindow } : {}),
  ...(cfg.maxTokens ? { maxTokens: cfg.maxTokens } : {}),
  ...(cfg.provider === "gateway" ? { connections: gateway } : {}),
});
const script = (file) => ({ kind: "script", command: ["node", `${ROOT}/scripts/${file}`] });

const runtime = {
  harness: cfg.harness,
  provider: cfg.provider,
  size: "host",
  workspaceCheckpoints: false,
  maxConcurrency: 3,
  nodes: {
    scout: agent("scout", "execution"),
    spec: agent("spec", "execution"),
    planner: agent("planner", "execution"),
    tester: agent("tester", "execution"),
    lock_tests: script("lock-tests.mjs"),
    builder: agent("builder", "node_instance"), // keeps context across repair rounds
    gates: script("gate.mjs"),
    acceptance: agent("acceptance", "execution"), // fresh eyes every round
    standards: agent("standards", "execution"),
    deliver: script("deliver.mjs"),
  },
};

mkdirSync(join(ROOT, "out"), { recursive: true });
writeFileSync(join(ROOT, "out", "factory.graph.json"), JSON.stringify(graph, null, 2));
writeFileSync(join(ROOT, "out", "factory.runtime.json"), JSON.stringify(runtime, null, 2));
const unset = Object.entries(cfg.models).filter(([, m]) => m.startsWith("CHANGE-ME"));
console.log("wrote out/factory.graph.json and out/factory.runtime.json");
if (unset.length) console.log(`WARNING: models not set in factory.config.json: ${unset.map(([k]) => k).join(", ")}`);
