// Final station (deterministic): write SUMMARY.md and FACTORY.md, copy the trail into factory-logs/,
// commit everything and push to main. There is always a trail, even when the checks never passed.
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { readStdinJson, readJson, f, git, commitAll, pushMain, handoff, setStation, now } from "./lib.mjs";
import { publishLogs } from "./publish-logs.mjs";

readStdinJson();
setStation("deliver");

const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const gate = readJson(f("gate-report.json"), {});
const plan = read(f("03-plan.md"));
const done = (plan.match(/^\s*-\s*\[x\]/gim) || []).length;
const total = (plan.match(/^\s*-\s*\[[ x]\]/gim) || []).length;
const run = readJson(f("run.json"), {});
const lock = readJson(f("tests-lock.json"), { files: {} });
const human = readJson(f("human.json"), { count: 0, log: [] });
const commits = run.baseSha ? git(["rev-list", "--count", `${run.baseSha}..HEAD`]).out : "?";
const handoffs = read(f("handoffs.log")).trim().split("\n").filter(Boolean);
const crs = existsSync(f("change-requests")) ? git(["ls-files", "--others", "--cached", f("change-requests")]).out.split("\n").filter(Boolean) : [];

const summary = `# Factory run summary

- Finished: ${now()}
- Requirement: see 00-requirement.md${crs.length ? ` (+ ${crs.length} change request(s) in change-requests/)` : ""}
- Tasks: ${done} of ${total} done
- Gate: round ${gate.round ?? "?"}, ${gate.accepted ? "PASS" : "FAIL"}${gate.tests ? `, tests ${gate.tests.passed}/${gate.tests.total}` : ""}
- Commits this run: ${commits}

## Acceptance review
${read(f("review-acceptance.md")) || "_none_"}

## Standards review
${read(f("review-standards.md")) || "_none_"}

## Handoffs
\`\`\`
${handoffs.join("\n")}
\`\`\`
`;
writeFileSync(f("SUMMARY.md"), summary);

// ---------- FACTORY.md (hand-in: how it works, how it tested itself, decisions, where it got stuck) ----------
const rejections = handoffs.filter((l) => /rejected|FAIL/.test(l)).map((l) => `- ${l}`);
const checks = (gate.checks || []).map((c) => `| ${c.name} | ${c.ok ? "pass" : "fail"} | ${(c.command || c.detail || "").toString().replace(/\|/g, "\\|").slice(0, 120)} |`);
const decisions = read(f("decisions.md")).replace(/^#.*\n/, "").trim();
const factoryMd = `# FACTORY.md

How this change was built. Everything below was written by the factory; people only started it${human.count ? " and stepped in where listed" : ""}.

## How the factory works

One requirement goes through a fixed line of agents. Each agent has one job and hands its work to the next through files in \`.factory/\`.

| # | Station | Job | Output |
|---|---|---|---|
| 1 | scout | Reads the codebase, finds and tries the install, database, lint, type, test, build and browser-test commands | \`.factory/01-codebase.md\`, \`commands.json\` |
| 2 | spec | Turns the problem into numbered acceptance criteria; writes down every unclear point and what it decided | \`02-spec.md\`, \`decisions.md\` |
| 3 | planner | Splits the spec into small ordered tasks | \`03-plan.md\` |
| 4 | tester | Writes tests from the spec, before any code: API tests and browser tests | test files, \`04-tests.md\` |
| 5 | lock_tests | Script. Commits the tests and records their hashes | \`tests-lock.json\` |
| 6 | builder | Writes the code task by task, commits after each task | commits |
| 7 | checks | In parallel: a script gate, an acceptance reviewer and a standards reviewer. Any rejection goes back to the builder (at most ${readJson(f("run.json"), {}).maxBuildRounds || "5"} rounds) | \`gate-report.md\`, \`review-*.md\` |
| 8 | deliver | Script. Writes this file, copies the logs, commits and pushes to main | \`FACTORY.md\`, \`factory-logs/\` |

New stories that arrive as GitHub issues are picked up automatically and run through the same line as change requests; the commit that finishes one closes the issue.

## How it tested its own work

- Tests come from the spec, not from the code, and are written before the code exists. ${Object.keys(lock.files || {}).length} test file(s) are locked by hash; the gate rejects any round that changes or deletes one.
- The agent that writes the code never checks it. Every round, three checks run in parallel:
  - **Gate (script):** the real commands, every round:

    | check | result | command / detail |
    |---|---|---|
${checks.map((c) => "    " + c).join("\n") || "    | (no gate run) | | |"}
  - **Acceptance reviewer (separate agent, fresh session):** checks every acceptance criterion with evidence, including clicking through the app in a browser.
  - **Standards reviewer (separate agent, fresh session):** UI component library rules, repo conventions, security.
- Every test that was already in the repo must still pass: the gate runs the whole suite, not just the new tests.
- Result of the last round: **${gate.accepted ? "all checks passed" : "checks did not all pass"}**${gate.tests ? `, ${gate.tests.passed} of ${gate.tests.total} tests passing` : ""}, round ${gate.round ?? "?"}.

## Decisions it made, and why

${decisions || "_No unclear points were recorded._"}

## Where it got stuck, and what happened

${rejections.length ? rejections.join("\n") : "- Nothing was rejected: every check passed on the first round."}
${human.count ? `\nPeople stepped in ${human.count} time(s):\n${(human.log || []).map((h) => `- ${h.at}: ${h.note}`).join("\n")}` : "\nNo person stepped in after the start."}

## The numbers

- Tasks: ${done} of ${total}
- Commits by the factory: ${commits}
- Build rounds: ${gate.round ?? "?"}
- Change requests and issues handled: ${crs.length}

Full trail: \`factory-logs/\` (prompts, raw agent logs, handoffs, reviews) and the git history.
`;
writeFileSync("FACTORY.md", factoryMd);

const n = publishLogs(process.cwd());
handoff(`deliver: FACTORY.md and ${n} log files written, ${done}/${total} tasks`);
setStation("delivered");
commitAll(`chore(factory): delivery, ${done}/${total} tasks, gate ${gate.accepted ? "green" : "red"}`);
pushMain();
process.stdout.write("null");
