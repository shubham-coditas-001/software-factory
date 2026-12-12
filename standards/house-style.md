# House engineering standards (enforced by the factory)

Every rule has: what it is · where it is written (here) · who checks it.

| # | Rule | Checked by |
|---|------|------------|
| S1 | Any UI uses **Sunset UI** components (the Sunset package already in the web app's `package.json`) (buttons, inputs, forms, tables, dialogs, layout). Do not hand-roll these with raw HTML/CSS and do not add another UI library (MUI, Antd, Chakra, Bootstrap, shadcn...). Follow the existing Sunset usage in the repo if present. | standards reviewer |
| S2 | Sunset components are never restyled: no `className`, `style`, `asChild` or `render` props on them, no styling under other names (`wrapperStyle`, `classNames`, toast `className`), and no CSS targeting Sunset internals (internal classes, `data-slot`, DOM structure). Layout goes on your own wrapper element: `<div className="mt-4"><Button>Save</Button></div>`. | standards reviewer |
| S3 | Every change has tests that run with the repo's normal test command. Acceptance tests are written from the spec and are locked. | gate (tamper + change-has-tests) |
| S4 | No passwords, API keys, tokens or private keys in code, committed `.env` files or the project `.npmrc`. Configuration comes from environment variables; document new ones in `.env.example`. | gate (secret scan) + standards reviewer |
| S5 | Lint, typecheck, build and the full test suite pass. Nothing that worked before breaks. | gate |
| S6 | Follow the repo's existing conventions (structure, naming, error handling, formatting, lint config). Read before writing. | standards reviewer |
| S7 | New API routes validate input, return correct HTTP status codes, and are protected by the existing auth middleware when the rest of the app is. | standards reviewer + acceptance reviewer |
| S8 | Small, focused commits with conventional messages (`feat(T3): ...`, `fix: ...`, `test: ...`). | builder |

| S9 | The README is updated for the feature: what it does, how to use it, any new env vars, commands or migrations. | builder + standards reviewer |
| S10 | Browser tests (Playwright, Chromium) cover each user-facing acceptance criterion, clicking through the app like a person. | tester + gate |

## Sunset UI — read its own agent rules first

The app already uses Sunset. Before writing or reviewing any screen:

1. Find the package name: it is the dependency in the web app's `package.json` whose name ends in `/sunset-ui`. Copy that exact name; never guess or invent one.
2. Read the rules for agents shipped inside the package. Find them with:
   `find . -path "*node_modules*" -path "*sunset-ui/agents/llms.txt" -not -path "*/.pnpm/*" | head -1`
   then read `llms.txt` and, for details on a component, `llms-full.txt` in the same folder.
3. Copy the import paths and patterns of an existing screen in the app exactly (provider, CSS imports, per-component entry points).

Facts that always hold:
- Sunset comes from a private registry (`npm.therixai.com`). The project's committed `.npmrc` holds only the scope-to-registry line. The auth token lives in the user's `~/.npmrc` or the CI secret `SUNSET_NPM_TOKEN`, **never** in the project. If an install fails with 401, stop and report it; do not try to fix auth.
- The app is wrapped once in `SunsetProvider`; do not add a second provider or a second TooltipProvider.
- Never import the `lime`, `outfit` or `violet` theme files.
- For your own status markers use Sunset tokens via `var(...)`, never hex values: `--sunset-status-success`, `--sunset-status-warning`, `--sunset-status-info` (each with `-foreground`, `-subtle`, `-subtle-foreground`), and `--sunset-destructive` / `--sunset-destructive-subtle`. Read them; never set them.
