# How the factory works, end to end

This page follows one job from start to finish: the parts of the system, what happens at each stage, which files each stage leaves behind, and how the factory handles failures and new work. For setup and commands, see [README.md](README.md) and [INSTRUCTION.md](INSTRUCTION.md).

## The parts

| Part | File(s) | Role |
|---|---|---|
| Launcher | `factory.mjs` | CLI entry point (`doctor`, `validate`, `clone`, `run`, `change`, `status`, `intervene`, `done`). Loads `.env`, prepares the target repo, starts zeroshot, finishes the run, then watches GitHub issues. |
| Graph builder | `build.mjs` | Turns `factory.config.json` and `prompts/*.md` into `out/factory.graph.json` and `out/factory.runtime.json`, which zeroshot runs. |
| Orchestrator | zeroshot (external) | Runs the graph: each agent in order, then the build loop with its checks running in parallel. |
| Agents | `prompts/*.md` | scout, spec, planner, tester, builder, acceptance, standards. Each runs on the Pi harness, using a model from the OpenAI-compatible gateway. |
| Script stations | `scripts/lock-tests.mjs`, `gate.mjs`, `deliver.mjs` | Deterministic steps with no LLM: lock the tests, run the real checks, deliver. |
| Reporter | `scripts/status.mjs` | Sends pipeline, heartbeat, stage-change and done events to the Factory Floor board. |
| Log publisher | `scripts/publish-logs.mjs` | Copies the run logs and prompts into the target repo's `factory-logs/`, with secrets removed. |
| Control screen | `server.mjs` + `ui/` | Local browser UI on 127.0.0.1:4600 for keys, models, health checks, cloning, starting runs and watching them. |
| House rules | `standards/house-style.md` | Copied into each job and enforced by the standards reviewer. |

## 1. Before the run

1. **Configuration.** `.env` holds the gateway URL and key, the status board URL and token, and `GITHUB_TOKEN`. `factory.config.json` holds the team name, a model for each agent, limits (`maxBuildRounds`, timeouts) and the factory's git identity. Claude models are refused at run time.
2. **GitHub authentication.** When `GITHUB_TOKEN` is set, `factory.mjs` puts it into environment-only git config (`GIT_CONFIG_*` → `http.extraheader`) and `GH_TOKEN`. Every `git` and `gh` call made by the factory or its agents is then authenticated, and the token is never written to the target repo. Without the token, the factory falls back to `gh auth login`.
3. **Clone.** `node factory.mjs clone <url> <dir>`, or **Clone repo** on the Run tab, which calls `POST /api/clone`. This clones the repo and sets the factory's git name and email in it.

## 2. Starting a job: `run`

`node factory.mjs run --repo ../app --task-file problem.md`

1. `checkEnv()` checks the gateway settings and models.
2. `build()` regenerates the zeroshot graph from the current config and prompts.
3. `prepare()`:
   - sets the factory's git identity in the repo, so only the factory commits
   - creates `.factory/` and copies the standards into it
   - writes the requirement to `.factory/00-requirement.md`
   - writes `.factory/run.json` (base commit, start time, round limit) and `station.txt`
   - writes `out/input.json`, which zeroshot reads as its task
4. The reporter (`status.mjs`) starts in the background and sends the pipeline to the board.
5. `zeroshot run` executes the graph in the repo. Its output goes to the console and to `out/run-<time>.jsonl`.

## 3. The pipeline (zeroshot graph)

```
requirement
  → scout        read the code; find the install/lint/typecheck/test/build commands
  → spec         acceptance criteria AC-1..n; unclear points decided and recorded
  → planner      small, ordered tasks
  → tester       tests written from the spec, before any code
  → lock_tests   [script] commit the tests and record their hashes
  → build_loop   (up to maxBuildRounds)
       builder   implements the tasks, one commit per task, same session every round
       then, in parallel:
         gates       [script] lint · typecheck · build · full tests · secret scan · test-tamper check
         acceptance  [agent, fresh session] checks every AC against evidence
         standards   [agent, fresh session] checks house style, conventions, safety
       all three pass → leave the loop
       any one fails  → its feedback goes back to the builder for the next round
  → deliver      [script] SUMMARY.md, FACTORY.md, factory-logs/, final commit, push
```

What each stage leaves behind in the target repo:

| Stage | Output |
|---|---|
| scout | `.factory/01-codebase.md`, `.factory/commands.json` |
| spec | `.factory/02-spec.md`, `.factory/decisions.md` |
| planner | `.factory/03-plan.md` (tasks are ticked off as they finish) |
| tester | test files, `.factory/04-tests.md` |
| lock_tests | commit with the tests, `.factory/tests-lock.json` |
| builder | one commit per task |
| gates | `.factory/gate-report.json` / `.md` |
| acceptance / standards | `.factory/review-*.md` |
| deliver | `SUMMARY.md`, `FACTORY.md`, `factory-logs/` |

At every step the stations append to `.factory/handoffs.log` and update `.factory/station.txt`. The reporter and the control screen both read these files.

**Why the tests are locked:** the tester writes the tests before any code exists, and `lock_tests` records their hashes. If the builder changes or deletes a locked test, the gate fails that round. The builder has to make the code pass the tests; it can't change the tests to pass.

## 4. After the run: `finishRun()`

1. `publish-logs.mjs` copies the logs and prompts into `factory-logs/`, with secrets removed.
2. Everything is committed (`chore(factory): run logs`) and pushed to `main`. If the push is rejected, the factory rebases once and tries again. Set `FACTORY_NO_PUSH` to skip the push.
3. If the run succeeded, `station.txt` is set to `done` and the board gets **done**. If not, the factory writes `.factory/blocked.txt` and the board gets **blocked**.

## 5. Watching for new work

After the first run, the launcher checks GitHub every `issuePollSeconds` (default 60) for open issues it hasn't seen yet. It records seen issues in `.factory/issues.json`. Each batch of new issues:

1. is saved as `.factory/change-requests/CR-<n>.md`
2. becomes a change-request task that includes the original requirement and says the existing work must keep working
3. goes through the same graph and `finishRun()`. The commit that finishes an issue says `Closes #<n>`.

`node factory.mjs change --repo ../app --task-file cr.md` starts a change request by hand. Press Ctrl+C to stop watching.

## 6. Restarts and stepping in

- Running the same `run` command again reuses the spec, plan and locked tests already in `.factory/`. `run.json` keeps the original base commit and start time.
- Record any manual action with `node factory.mjs intervene --repo ../app --note "..."`, so the audit trail stays honest.
- `node factory.mjs done --repo ../app` sends the done event by hand.

## Where to look

| Question | Look at |
|---|---|
| What stage is it on? | `node factory.mjs status --repo ../app`, the control screen, `zeroshot ui` |
| Who handed what to whom? | `.factory/handoffs.log` |
| Why did a round fail? | `.factory/gate-report.md`, `.factory/review-*.md` |
| Raw logs | `out/run-*.jsonl`, `out/status.log`, `out/reporter.log` (factory side); `factory-logs/` (target repo) |
| What was built | `git log` in the target repo, `SUMMARY.md`, `FACTORY.md` |
