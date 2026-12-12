# INSTRUCTION.md

How to run this factory, start a job, and follow it through each stage. Nothing here needs more than a terminal.

## 1. Install (once)

- Node.js 22+, pnpm 10, Git 2.56.1+, Docker, the GitHub CLI (`gh auth login`), Playwright's Chromium (`npx playwright install chromium`).
- `npm i -g @the-open-engine-company/zeroshot @earendil-works/pi-coding-agent`
- If the target app uses a private npm registry, put its token in your user `~/.npmrc`, never in a project.

## 2. Configure (once)

1. `cp .env.example .env` and fill in:
   - `GATEWAY_BASE_URL`, `GATEWAY_API_KEY`: any OpenAI-compatible endpoint. Changing model provider is this one line.
   - `FACTORY_STATUS_URL`, `FACTORY_STATUS_AUTH`: the status board address and team token (leave empty to only log locally).
   - `GITHUB_TOKEN`: a GitHub token with Contents read/write and Issues read on the target repo. The factory uses it to clone, push and read issues. Without it, it falls back to `gh auth login`. You can also paste it in the control screen under Keys & models, then use **Clone repo** on the Run tab.
2. In `factory.config.json` set `team`, a model per agent under `models`, `contextWindow`, and the factory's git name and email under `git`.
3. Check: `node factory.mjs doctor`, then `node factory.mjs validate --repo <any-git-repo>` should print `{"valid":true}`.

Optional control screen in the browser: `npm run setup` once, then `npm start` and open http://localhost:4600.

## 3. Start a job

```bash
node factory.mjs clone <repo-url> ../app                       # private repos: uses GITHUB_TOKEN, else gh
node factory.mjs run --repo ../app --task-file problem.md      # or --task "..."
```

From here the factory works alone. It commits under its own git name and pushes to `main`.

## 4. Follow the job through each stage

| Stage | What happens | Where to look |
|---|---|---|
| scout | Reads the code, finds and tries the install, db, lint, typecheck, test, build and browser-test commands | `../app/.factory/01-codebase.md`, `commands.json` |
| spec | Acceptance criteria; every unclear point is decided and written down | `02-spec.md`, `decisions.md` |
| planner | Small ordered tasks | `03-plan.md` (checkboxes tick as tasks finish) |
| tester | Tests from the spec, API and browser, before any code | test files, `04-tests.md` |
| lock_tests | Tests committed and locked by hash | `tests-lock.json` |
| builder | Code, one commit per task | `git log` |
| checks | Script gate + acceptance reviewer + standards reviewer; rejections go back to the builder | `gate-report.md`, `review-*.md` |
| deliver | `FACTORY.md`, `factory-logs/`, final commit and push | the repo root |

Live views: `node factory.mjs status --repo ../app` (one status block), `zeroshot ui`, `.factory/handoffs.log`, or the control screen.

After the run the factory keeps watching GitHub issues. Each new issue is run through the same stages as a change request.

## 5. If you have to step in

Record it: `node factory.mjs intervene --repo ../app --note "what you did"`. Restart a stopped run with the same `run` command; the spec, plan and locked tests are reused. `node factory.mjs done --repo ../app` sends the finish message by hand.
