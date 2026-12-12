# Software Factory: Buildathon runbook

A team of agents running on zeroshot, using the Pi harness and a free open-model gateway. It takes one requirement through to tested, reviewed and committed code without a person in between.

```
requirement
  → scout       reads the codebase → .factory/01-codebase.md, commands.json
  → spec        acceptance criteria AC-1..n → .factory/02-spec.md
  → planner     small ordered tasks → .factory/03-plan.md
  → tester      tests from the SPEC, before any code → .factory/04-tests.md
  → lock_tests  [script] commits and hashes the tests → .factory/tests-lock.json
  → loop (max 5 rounds):
       builder  (keeps its session between rounds, commits after each task)
       ∥ gates       [script] lint · typecheck · build · full tests · secret scan · test-tamper check
       ∥ acceptance  [agent, fresh session] every AC checked with evidence
       ∥ standards   [agent, fresh session] Sunset UI · conventions · safety
     any rejection → its feedback goes back to the builder
  → deliver     [script] SUMMARY.md and a final commit
status.mjs reports to Factory Floor: pipeline at start, heartbeat every 60 s, stage_change at once, done at the end
new GitHub issues are picked up and run as change requests; every green round is pushed to main
```

For a stage-by-stage walkthrough of a whole job, see [FLOW.md](FLOW.md).

How each judging criterion is covered:

| Criterion | Where |
|---|---|
| Feature works | Tests from the spec, locked, plus a full-suite gate on every round |
| Company standards | `standards/house-style.md` and the standards reviewer |
| Runs without a person | Hands-off zeroshot graph with bounded retry loops |
| Agent team and handoffs | One job per agent; files in `.factory/` plus `handoffs.log` |
| Checks its own work | Script gate, two independent reviewers, tamper lock |
| Knows the code | The scout station runs first |
| Cost and time | Usage from zeroshot status; `maxBuildRounds` caps spend |
| Control screen | Browser control screen (`npm start`, Sunset UI), plus `zeroshot ui` and `node factory.mjs status` |

## Setup (morning)

1. Install the prerequisites: Git for Windows 2.56.1 or newer, then `npm i -g @the-open-engine-company/zeroshot @earendil-works/pi-coding-agent`.
2. Copy `.env.example` to `.env` and fill in the model endpoint and key, the Factory Floor address (`FACTORY_STATUS_URL=http://SERVER:8787`) and your team token (`FACTORY_STATUS_AUTH=ft_...`).
3. In `factory.config.json`, set `team`, the `models` for each agent, `contextWindow`, and the status URL. Use the strongest coder model for `builder` and `tester`.
4. Put your Sunset UI registry token in `~/.npmrc` (`//npm.therixai.com/:_authToken=<token>`, from https://npm.therixai.com; it lasts 30 days). Never put it in the project.
5. Run `node factory.mjs doctor`, then `node factory.mjs validate --repo <any-git-repo>`. It should print `{"valid":true}`.
6. Do a rehearsal on a small sample repo and fix the prompts.

## Control screen (browser)

```bash
npm run setup     # once: installs and builds the UI (needs the Sunset token in ~/.npmrc)
npm start         # then open http://localhost:4600
```

- **Keys & models**: provider, base URL, API key, team, status board URL and a model per agent. Load models lists your provider's models, free ones first, and Test sends each agent's model a one-line prompt. Claude models are refused (buildathon rule). Values go to `.env` (git-ignored) and `factory.config.json`.
- **Health check**: the same checks as `doctor`, with the fix for anything missing.
- **Run**: target repo and requirement; Start run, Send change request, Validate graph, Stop. Live output from zeroshot.
- **Pipeline / Handoffs / Artifacts / Commits**: stations, plan, gate checks, `handoffs.log`, every `.factory/` file and the commits, refreshed every 3 seconds.

The server listens on 127.0.0.1 only. For UI work, run `npm start` and `npm run ui:dev` (http://localhost:5173).

## Run (after the reveal: hands off)

```bash
node factory.mjs clone <private-repo-url> ../app
node factory.mjs run --repo ../app --task-file problem.md
zeroshot ui                     # control screen, in a second terminal
```

The run reports to Factory Floor on its own, pushes to `main` after every green round, sends `done` when it finishes, then keeps watching GitHub issues: each new issue runs as a change request whose commit closes it. Ctrl+C stops watching.

If you have to step in (restart, answer something), record it honestly: `node factory.mjs intervene --repo ../app --note "restarted after gateway outage"`. To send `done` by hand: `node factory.mjs done --repo ../app`.

A change request given as a file still works: `node factory.mjs change --repo ../app --task-file cr.md`.

Logs are in `out/run-*.jsonl`, `out/status.log` and `out/reporter.log`; they are copied (secrets redacted) into the target repo's `factory-logs/` with the prompts. The target repo also gets `FACTORY.md` (how the factory worked, how it tested itself, decisions, where it got stuck). The audit trail is `.factory/`, `factory-logs/` and the git history.
