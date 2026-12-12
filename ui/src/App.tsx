import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  Alert, AlertDescription, AlertTitle, Badge, Button, Card, CardContent, CardDescription, CardFooter, CardHeader,
  CardTitle, CodeBlock, Empty, EmptyDescription, EmptyHeader, EmptyTitle, Field, FieldDescription, FieldGroup, FieldLabel, Grid, GridItem, Input,
  NativeSelect, NativeSelectOption, Page, PageHeader, Section, StatCard, StatCardRow, Step, Stepper,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Tabs, TabsContent, TabsList, TabsTrigger,
  Textarea, Timeline, TimelineItem, toast,
} from "@coditas-ai/sunset-ui"
import {
  CurrencyDollarIcon, GitCommitIcon, ListChecksIcon, RobotIcon, TestTubeIcon, WarningIcon,
} from "@phosphor-icons/react"
import { api, type Doctor, type FactoryConfig, type Model, type RunState, type Settings } from "./api"

const STATIONS = [
  { key: "scout", label: "Scout", caption: "Reads the codebase" },
  { key: "spec", label: "Spec", caption: "Acceptance criteria" },
  { key: "planner", label: "Plan", caption: "Small ordered tasks" },
  { key: "tester", label: "Tests", caption: "From the spec, first" },
  { key: "lock_tests", label: "Lock", caption: "Tests hashed" },
  { key: "builder", label: "Build", caption: "One task at a time" },
  { key: "gates", label: "Gates", caption: "Lint · types · tests · secrets" },
  { key: "acceptance", label: "Acceptance", caption: "Every AC checked" },
  { key: "standards", label: "Standards", caption: "Sunset UI · rules" },
  { key: "deliver", label: "Deliver", caption: "Summary and commit" },
]

const GATEWAYS = [
  { id: "openrouter", label: "OpenRouter (free models)", url: "https://openrouter.ai/api/v1" },
  { id: "groq", label: "Groq", url: "https://api.groq.com/openai/v1" },
  { id: "nvidia", label: "NVIDIA NIM", url: "https://integrate.api.nvidia.com/v1" },
  { id: "ollama", label: "Ollama on this laptop", url: "http://localhost:11434/v1" },
  { id: "custom", label: "Organizer's gateway / other", url: "" },
]

const DOC_LABELS: Record<string, string> = {
  requirement: "Requirement", codebase: "Codebase notes", spec: "Spec", plan: "Plan", tests: "Tests",
  gate: "Gate report", acceptance: "Acceptance review", standards: "Standards review", summary: "Summary",
  commands: "commands.json", testsLock: "tests-lock.json",
}

const REPO_KEY = "factory.repo"
const TASK_KEY = "factory.task"

export function App() {
  const [repo, setRepo] = useState(() => localStorage.getItem(REPO_KEY) || "../sample-app")
  const [state, setState] = useState<RunState | null>(null)
  const [stateError, setStateError] = useState<string | null>(null)
  const [tab, setTab] = useState("run")

  useEffect(() => { localStorage.setItem(REPO_KEY, repo) }, [repo])

  const refresh = useCallback(async () => {
    try { setState(await api.state(repo)); setStateError(null) } catch (e) { setStateError((e as Error).message) }
  }, [repo])

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 3000)
    return () => clearInterval(t)
  }, [refresh])

  const running = Boolean(state?.process.running)
  const f = state?.factory

  const stop = async () => {
    try { await api.stop(); toast("Stopping the factory") } catch (e) { toast.error((e as Error).message) }
  }

  return (
    <div className="shell">
      <Page>
        <PageHeader
          eyebrow={state?.config.team && !state.config.team.startsWith("CHANGE-ME") ? `Team ${state.config.team}` : "Buildathon · 12 December"}
          title="Software Factory"
          badge={
            running
              ? <Badge variant="info" dot>Running · {state?.process.mode}</Badge>
              : f?.station === "done"
                ? <Badge variant="success" dot>Finished</Badge>
                : <Badge variant="secondary">Idle</Badge>
          }
          description="Requirement in, tested and reviewed code out. Scout → spec → plan → tests → build loop with gates and two reviewers → deliver."
          meta={f?.runId ? `zeroshot run ${f.runId}` : undefined}
          actions={running ? <Button variant="destructive" onClick={stop}>Stop factory</Button> : undefined}
        >
          <StatusRow state={state} />
        </PageHeader>

        {stateError && (
          <Section>
            <Alert variant="destructive">
              <WarningIcon weight="duotone" />
              <AlertTitle>The control server isn't answering</AlertTitle>
              <AlertDescription>{stateError}. Start it with: node server.mjs</AlertDescription>
            </Alert>
          </Section>
        )}

        <Section>
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList variant="line">
              <TabsTrigger value="run">Run</TabsTrigger>
              <TabsTrigger value="pipeline">Pipeline</TabsTrigger>
              <TabsTrigger value="handoffs" count={f?.handoffs.length || undefined}>Handoffs</TabsTrigger>
              <TabsTrigger value="docs">Artifacts</TabsTrigger>
              <TabsTrigger value="commits" count={f?.commits.length || undefined}>Commits</TabsTrigger>
              <TabsTrigger value="settings">Keys &amp; models</TabsTrigger>
              <TabsTrigger value="health">Health check</TabsTrigger>
            </TabsList>
            <TabsContent value="run" keepMounted>
              <div className="panel-stack"><RunPanel repo={repo} setRepo={setRepo} state={state} onChange={refresh} goSettings={() => setTab("settings")} /></div>
            </TabsContent>
            <TabsContent value="pipeline"><div className="panel-stack"><PipelinePanel state={state} /></div></TabsContent>
            <TabsContent value="handoffs"><div className="panel-stack"><HandoffsPanel state={state} /></div></TabsContent>
            <TabsContent value="docs"><div className="panel-stack"><DocsPanel repo={repo} state={state} /></div></TabsContent>
            <TabsContent value="commits"><div className="panel-stack"><CommitsPanel state={state} /></div></TabsContent>
            <TabsContent value="settings" keepMounted><div className="panel-stack"><SettingsPanel /></div></TabsContent>
            <TabsContent value="health"><div className="panel-stack"><HealthPanel /></div></TabsContent>
          </Tabs>
        </Section>
      </Page>
    </div>
  )
}

// ---------------- status tiles (same fields as the judges' status report) ----------------
function StatusRow({ state }: { state: RunState | null }) {
  const f = state?.factory
  const done = f?.tasks.filter((t) => t.done).length ?? 0
  const total = f?.tasks.length ?? 0
  const current = f?.tasks.find((t) => !t.done)
  const tests = f?.gate?.tests
  const stuck = f?.stuck ?? "nothing"
  return (
    <StatCardRow wrap>
      <StatCard
        icon={<ListChecksIcon weight="duotone" />}
        value={total ? `${Math.min(done + 1, total)} of ${total}` : "—"}
        label="Task"
        description={total ? (current?.title || "all tasks done") : "planning"}
        progress={total ? Math.round((done / total) * 100) : undefined}
      />
      <StatCard icon={<RobotIcon weight="duotone" />} value={f?.station ?? "idle"} label="Station" description={f?.gate ? `gate round ${f.gate.round} of ${state?.config.maxBuildRounds ?? 5}` : "no gate round yet"} />
      <StatCard
        icon={<TestTubeIcon weight="duotone" />}
        value={tests ? `${tests.passed} / ${tests.total}` : "—"}
        label="Tests passing"
        description={f?.gate ? (f.gate.accepted ? "gates green" : "gates failing") : "not run yet"}
        tone={tests ? (tests.passed === tests.total ? "success" : "warning") : undefined}
      />
      <StatCard icon={<GitCommitIcon weight="duotone" />} value={String(f?.commits.length ?? 0)} label="Commits" description="since the first run" />
      <StatCard icon={<CurrencyDollarIcon weight="duotone" />} value={state?.status?.cost?.split(" ")[0] ?? "$0.00"} label="Cost so far" description={state?.status?.cost?.includes("(") ? state.status.cost.slice(state.status.cost.indexOf("(")) : "from the run's token usage"} />
      <StatCard
        icon={<WarningIcon weight="duotone" />}
        value={stuck.startsWith("nothing") ? "Nothing" : "Stuck"}
        label="Stuck on"
        description={stuck}
        tone={stuck.startsWith("nothing") ? undefined : "destructive"}
      />
    </StatCardRow>
  )
}

// ---------------- Run ----------------
function RunPanel({ repo, setRepo, state, onChange, goSettings }: {
  repo: string; setRepo: (v: string) => void; state: RunState | null; onChange: () => void; goSettings: () => void
}) {
  const [task, setTask] = useState(() => localStorage.getItem(TASK_KEY) || "")
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const running = Boolean(state?.process.running)
  const hasEarlierRun = Boolean(state?.factory?.exists && state.factory.run.baseSha)

  useEffect(() => { localStorage.setItem(TASK_KEY, task) }, [task])

  const [cloneUrl, setCloneUrl] = useState("")
  const [cloneDir, setCloneDir] = useState("")
  const clone = async () => {
    setBusy("clone"); setError(null)
    try {
      const r = await api.clone(cloneUrl.trim(), cloneDir.trim())
      setRepo(r.repo)
      toast.success(`Cloned into ${r.repo}`)
      onChange()
    } catch (e) {
      setError((e as Error).message)
    } finally { setBusy(null) }
  }

  const start = async (mode: "run" | "change" | "validate") => {
    setBusy(mode); setError(null)
    try {
      await api.start(mode, repo, task)
      toast.success(mode === "validate" ? "Validating the graph" : mode === "change" ? "Change request sent to the factory" : "Factory started")
      onChange()
    } catch (e) {
      setError((e as Error).message)
    } finally { setBusy(null) }
  }

  const consoleText = (state?.console ?? []).join("\n")

  return (
    <Grid>
      <GridItem span={12} spanLg={5}>
        <Card as="section">
          <CardHeader>
            <CardTitle>Give the factory a job</CardTitle>
            <CardDescription>Once it starts, nobody touches the code. You can watch, stop, restart or send a change request.</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="cloneUrl">Clone from GitHub</FieldLabel>
                <Input id="cloneUrl" mono value={cloneUrl} onChange={(e) => setCloneUrl(e.target.value)} placeholder="https://github.com/org/private-repo" />
                <Input id="cloneDir" mono value={cloneDir} onChange={(e) => setCloneDir(e.target.value)} placeholder="folder (default ../<repo name>)" />
                <FieldDescription>The factory clones it with the GitHub token from Keys &amp; models, then fills in Target repo below.</FieldDescription>
                <div className="row">
                  <Button variant="secondary" onClick={clone} loading={busy === "clone"} disabled={running || !cloneUrl.trim()}>Clone repo</Button>
                </div>
              </Field>
              <Field>
                <FieldLabel htmlFor="repo" required>Target repo</FieldLabel>
                <Input id="repo" mono value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="../app" required />
                <FieldDescription>A git checkout. Relative paths start from the factory folder.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="task" required>{hasEarlierRun ? "Requirement or change request" : "Requirement"}</FieldLabel>
                <Textarea id="task" value={task} onChange={(e) => setTask(e.target.value)} maxHeight={360} counter
                  placeholder="Add a pricing page. It must look good on a phone." />
              </Field>
              {error && (
                <Alert variant="destructive">
                  <WarningIcon weight="duotone" />
                  <AlertTitle>Couldn't start</AlertTitle>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
            </FieldGroup>
          </CardContent>
          <CardFooter justify="between">
            <div className="row">
              <Button onClick={() => start("run")} loading={busy === "run"} disabled={running || !task.trim()}>Start run</Button>
              <Button variant="secondary" onClick={() => start("change")} loading={busy === "change"} disabled={!task.trim() || !hasEarlierRun}>Send change request</Button>
            </div>
            <div className="row">
              <Button variant="ghost" onClick={() => start("validate")} loading={busy === "validate"} disabled={running}>Validate graph</Button>
              <Button variant="link" onClick={goSettings}>Keys</Button>
            </div>
          </CardFooter>
        </Card>
      </GridItem>
      <GridItem span={12} spanLg={7}>
        <Card as="section">
          <CardHeader>
            <CardTitle>Live output</CardTitle>
            <CardDescription>
              {state?.process.running
                ? `Running since ${new Date(state.process.startedAt!).toLocaleTimeString()}`
                : state?.process.endedAt
                  ? `Last run ended ${new Date(state.process.endedAt).toLocaleTimeString()} with exit code ${state.process.exitCode}`
                  : "Nothing has run from this screen yet."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {consoleText ? <AutoScrollCode text={consoleText} /> : <Nothing title="No output yet" description="Start a run to see zeroshot's output here." />}
          </CardContent>
        </Card>
      </GridItem>
      {state?.status?.text && (
        <GridItem span={12}>
          <Card>
            <CardHeader>
              <CardTitle>Last status report</CardTitle>
              <CardDescription>What the factory posts to the status board every few minutes (out/status.log).</CardDescription>
            </CardHeader>
            <CardContent><CodeBlock>{state.status.text}</CodeBlock></CardContent>
          </Card>
        </GridItem>
      )}
    </Grid>
  )
}

function AutoScrollCode({ text }: { text: string }) {
  const lines = useMemo(() => text.split("\n").length, [text])
  // highlight the newest line: CodeBlock scrolls to a highlighted range when it changes
  return <CodeBlock lineNumbers maxHeight={480} highlight={{ from: lines }}>{text}</CodeBlock>
}

// ---------------- Pipeline ----------------
function PipelinePanel({ state }: { state: RunState | null }) {
  const f = state?.factory
  if (!f?.exists) return <Nothing title="No run in this repo yet" description="Start a run and the stations light up here." />
  const idx = STATIONS.findIndex((s) => s.key === f.station)
  const finished = f.station === "done"
  return (
    <Grid>
      <GridItem span={12}>
        <Card>
          <CardHeader><CardTitle>Stations</CardTitle><CardDescription>Builder, gates and both reviewers loop until everything passes, at most {state?.config.maxBuildRounds ?? 5} rounds.</CardDescription></CardHeader>
          <CardContent>
            <Stepper compact>
              {STATIONS.map((s, i) => (
                <Step key={s.key} label={s.label} caption={s.caption}
                  status={finished || (idx >= 0 && i < idx) ? "complete" : i === idx ? "current" : "upcoming"}
                  tone={i === idx && f.stuck && !f.stuck.startsWith("nothing") ? "destructive" : undefined} />
              ))}
            </Stepper>
          </CardContent>
        </Card>
      </GridItem>
      <GridItem span={12} spanLg={6}>
        <Card>
          <CardHeader><CardTitle>Plan</CardTitle><CardDescription>{f.tasks.filter((t) => t.done).length} of {f.tasks.length} tasks done</CardDescription></CardHeader>
          <CardContent>
            {f.tasks.length ? (
              <Table>
                <TableHeader><TableRow><TableHead>Task</TableHead><TableHead>Title</TableHead><TableHead>State</TableHead></TableRow></TableHeader>
                <TableBody>
                  {f.tasks.map((t, i) => (
                    <TableRow key={i}>
                      <TableCell>{t.id ?? i + 1}</TableCell>
                      <TableCell>{t.title}</TableCell>
                      <TableCell>{t.done ? <Badge variant="success">done</Badge> : <Badge variant="secondary">to do</Badge>}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : <Nothing title="No plan yet" description="The planner writes .factory/03-plan.md." />}
          </CardContent>
        </Card>
      </GridItem>
      <GridItem span={12} spanLg={6}>
        <Card>
          <CardHeader>
            <CardTitle>Gates</CardTitle>
            <CardDescription>{f.gate ? `Round ${f.gate.round} · ${f.gate.accepted ? "PASS" : "FAIL"} · ${new Date(f.gate.at).toLocaleTimeString()}` : "Not run yet"}</CardDescription>
          </CardHeader>
          <CardContent>
            {f.gate ? (
              <Table>
                <TableHeader><TableRow><TableHead>Check</TableHead><TableHead>Result</TableHead><TableHead>Detail</TableHead></TableRow></TableHeader>
                <TableBody>
                  {f.gate.checks.map((c) => (
                    <TableRow key={c.name}>
                      <TableCell>{c.name}</TableCell>
                      <TableCell>{c.ok ? <Badge variant="success">pass</Badge> : <Badge variant="destructive">fail</Badge>}</TableCell>
                      <TableCell>{String(c.detail || c.command || "").slice(0, 120)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : <Nothing title="No gate round yet" description="Gates run after the builder's first round." />}
          </CardContent>
        </Card>
      </GridItem>
    </Grid>
  )
}

// ---------------- Handoffs ----------------
function HandoffsPanel({ state }: { state: RunState | null }) {
  const h = state?.factory?.handoffs ?? []
  if (!h.length) return <Nothing title="No handoffs yet" description="Every agent writes a line to .factory/handoffs.log when it hands work on." />
  return (
    <Card>
      <CardHeader><CardTitle>Who did what, and why</CardTitle><CardDescription>.factory/handoffs.log, newest first</CardDescription></CardHeader>
      <CardContent collapse={false}>
        <Timeline variant="log">
          {[...h].reverse().map((x, i) => (
            <TimelineItem key={i} actor={x.actor} title={x.text} current={i === 0}
              time={x.time ? new Date(x.time).toLocaleTimeString() : ""}
              tone={/reject|FAIL/i.test(x.text) ? "destructive" : /accept|PASS|green/i.test(x.text) ? "success" : undefined} />
          ))}
        </Timeline>
      </CardContent>
    </Card>
  )
}

// ---------------- Artifacts ----------------
function DocsPanel({ repo, state }: { repo: string; state: RunState | null }) {
  const f = state?.factory
  const names = [...Object.keys(DOC_LABELS).filter((k) => f?.docs[k]), ...(f?.changeRequests ?? [])]
  const [name, setName] = useState<string>("")
  const [content, setContent] = useState("")
  const selected = name && names.includes(name) ? name : names[0] || ""

  useEffect(() => {
    if (!selected) { setContent(""); return }
    let alive = true
    api.doc(repo, selected).then((d) => alive && setContent(d.content)).catch((e) => alive && setContent(String(e.message)))
    return () => { alive = false }
  }, [repo, selected, f?.station, f?.handoffs.length])

  if (!names.length) return <Nothing title="Nothing written yet" description="Each station leaves its work in the repo's .factory folder." />
  return (
    <Card>
      <CardHeader>
        <CardTitle>Artifacts</CardTitle>
        <CardDescription>The files each station hands to the next, in .factory/</CardDescription>
      </CardHeader>
      <CardContent collapse={false}>
        <div className="panel-stack">
          <NativeSelect aria-label="Document" value={selected} onChange={(e) => setName(e.target.value)}>
            {names.map((n) => <NativeSelectOption key={n} value={n}>{DOC_LABELS[n] ?? n}</NativeSelectOption>)}
          </NativeSelect>
          <CodeBlock lineNumbers maxHeight={640}>{content || " "}</CodeBlock>
        </div>
      </CardContent>
    </Card>
  )
}

// ---------------- Commits ----------------
function CommitsPanel({ state }: { state: RunState | null }) {
  const c = state?.factory?.commits ?? []
  if (!c.length) return <Nothing title="No commits yet" description="The builder commits after every task." />
  return (
    <Card>
      <CardHeader><CardTitle>Commits</CardTitle><CardDescription>Since the factory's first run in this repo</CardDescription></CardHeader>
      <CardContent>
        <Table>
          <TableHeader><TableRow><TableHead>SHA</TableHead><TableHead>Message</TableHead><TableHead>Author</TableHead><TableHead>Time</TableHead></TableRow></TableHeader>
          <TableBody>
            {c.map((x) => (
              <TableRow key={x.sha}>
                <TableCell>{x.sha}</TableCell>
                <TableCell>{x.subject}</TableCell>
                <TableCell>{x.author}</TableCell>
                <TableCell>{new Date(x.date).toLocaleString()}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  )
}

// ---------------- Keys & models ----------------
function SettingsPanel() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [env, setEnv] = useState<Record<string, string>>({})
  const [cfg, setCfg] = useState<FactoryConfig | null>(null)
  const [models, setModels] = useState<Model[]>([])
  const [freeOnly, setFreeOnly] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<Record<string, string>>({})
  const loaded = useRef(false)

  const load = useCallback(async () => {
    try {
      const s = await api.settings()
      setSettings(s)
      setEnv({ ...s.env, GATEWAY_API_KEY: "", FACTORY_STATUS_AUTH: "", GITHUB_TOKEN: "" })
      setCfg(s.config)
    } catch (e) { setError((e as Error).message) }
  }, [])
  useEffect(() => { if (!loaded.current) { loaded.current = true; load() } }, [load])

  if (!cfg || !settings) return error ? <Alert variant="destructive"><AlertTitle>Couldn't load settings</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null

  const gatewayPreset = GATEWAYS.find((g) => g.url && g.url === env.GATEWAY_BASE_URL)?.id ?? "custom"
  const setModel = (agent: string, id: string) => setCfg({ ...cfg, models: { ...cfg.models, [agent]: id } })
  const shown = models.filter((m) => !m.forbidden && (!freeOnly || m.free))

  const save = async () => {
    setBusy("save"); setError(null)
    try {
      const s = await api.saveSettings({ env, config: cfg })
      setSettings(s); setEnv({ ...s.env, GATEWAY_API_KEY: "", FACTORY_STATUS_AUTH: "", GITHUB_TOKEN: "" }); setCfg(s.config)
      toast.success("Saved to factory/.env and factory.config.json")
    } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }

  const loadModels = async () => {
    setBusy("models"); setError(null)
    try {
      await api.saveSettings({ env })
      const r = await api.models()
      setModels(r.models)
      if (!r.models.some((m) => m.free)) setFreeOnly(false)
      toast.success(`${r.count} models found, ${r.models.filter((m) => m.free).length} free`)
    } catch (e) { setError((e as Error).message) } finally { setBusy(null) }
  }

  const test = async (agent: string) => {
    const model = cfg.models[agent]
    setTestResult((t) => ({ ...t, [agent]: "testing…" }))
    try {
      await api.saveSettings({ env })
      const r = await api.testModel(model)
      setTestResult((t) => ({ ...t, [agent]: `ok · ${r.ms} ms · "${r.reply.trim().slice(0, 30)}"` }))
    } catch (e) { setTestResult((t) => ({ ...t, [agent]: (e as Error).message })) }
  }

  const applyToAll = (id: string) => setCfg({ ...cfg, models: Object.fromEntries(settings.agents.map((a) => [a, id])) })

  return (
    <Grid>
      <GridItem span={12} spanLg={6}>
        <Card as="section">
          <CardHeader>
            <CardTitle>Model endpoint</CardTitle>
            <CardDescription>Free or open models only at run time: no Claude, no Opus. Saved to factory/.env, which git ignores.</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="preset">Provider</FieldLabel>
                <NativeSelect id="preset" fullWidth value={gatewayPreset}
                  onChange={(e) => { const g = GATEWAYS.find((x) => x.id === e.target.value); if (g?.url) setEnv({ ...env, GATEWAY_BASE_URL: g.url }) }}>
                  {GATEWAYS.map((g) => <NativeSelectOption key={g.id} value={g.id}>{g.label}</NativeSelectOption>)}
                </NativeSelect>
              </Field>
              <Field>
                <FieldLabel htmlFor="base" required>Base URL (GATEWAY_BASE_URL)</FieldLabel>
                <Input id="base" mono value={env.GATEWAY_BASE_URL ?? ""} onChange={(e) => setEnv({ ...env, GATEWAY_BASE_URL: e.target.value })} placeholder="https://…/v1" />
              </Field>
              <Field>
                <FieldLabel htmlFor="key" required>API key (GATEWAY_API_KEY)</FieldLabel>
                <Input id="key" mono type="password" autoComplete="off" value={env.GATEWAY_API_KEY ?? ""}
                  onChange={(e) => setEnv({ ...env, GATEWAY_API_KEY: e.target.value })}
                  placeholder={settings.secretsSet.GATEWAY_API_KEY ? `saved ${settings.env.GATEWAY_API_KEY}: type to replace` : "paste your key"} />
                <FieldDescription>Never shown again after saving. Ollama needs no key: type any word.</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="apitype">API type (GATEWAY_API)</FieldLabel>
                <NativeSelect id="apitype" fullWidth value={env.GATEWAY_API || "openai-completions"} onChange={(e) => setEnv({ ...env, GATEWAY_API: e.target.value })}>
                  <NativeSelectOption value="openai-completions">openai-completions (most servers)</NativeSelectOption>
                  <NativeSelectOption value="openai-responses">openai-responses</NativeSelectOption>
                </NativeSelect>
              </Field>
            </FieldGroup>
          </CardContent>
          <CardFooter justify="between">
            <Button variant="secondary" onClick={loadModels} loading={busy === "models"}>Load models</Button>
            <Button onClick={save} loading={busy === "save"}>Save</Button>
          </CardFooter>
        </Card>
      </GridItem>

      <GridItem span={12} spanLg={6}>
        <Card as="section">
          <CardHeader>
            <CardTitle>Team and status board</CardTitle>
            <CardDescription>The factory reports its status here every few minutes, on its own.</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="team" required>Team name</FieldLabel>
                <Input id="team" value={cfg.team} onChange={(e) => setCfg({ ...cfg, team: e.target.value })} />
              </Field>
              <Field>
                <FieldLabel htmlFor="surl">Status URL (FACTORY_STATUS_URL)</FieldLabel>
                <Input id="surl" mono value={env.FACTORY_STATUS_URL ?? ""} onChange={(e) => setEnv({ ...env, FACTORY_STATUS_URL: e.target.value })} placeholder="given on the day; empty = log only" />
              </Field>
              <Field>
                <FieldLabel htmlFor="sauth">Status auth header (FACTORY_STATUS_AUTH)</FieldLabel>
                <Input id="sauth" mono type="password" autoComplete="off" value={env.FACTORY_STATUS_AUTH ?? ""}
                  onChange={(e) => setEnv({ ...env, FACTORY_STATUS_AUTH: e.target.value })}
                  placeholder={settings.secretsSet.FACTORY_STATUS_AUTH ? `saved ${settings.env.FACTORY_STATUS_AUTH}` : "Authorization: Bearer …"} />
              </Field>
              <Field>
                <FieldLabel htmlFor="ghtok">GitHub token (GITHUB_TOKEN)</FieldLabel>
                <Input id="ghtok" mono type="password" autoComplete="off" value={env.GITHUB_TOKEN ?? ""}
                  onChange={(e) => setEnv({ ...env, GITHUB_TOKEN: e.target.value })}
                  placeholder={settings.secretsSet.GITHUB_TOKEN ? `saved ${settings.env.GITHUB_TOKEN}: type to replace` : "ghp_… or github_pat_…"} />
                <FieldDescription>Clones the private repo, pushes to main and reads new issues. Needs Contents (read and write) and Issues (read) access. Kept in factory/.env only, never in the target repo.</FieldDescription>
              </Field>
              <Grid>
                <GridItem span={6}>
                  <Field>
                    <FieldLabel htmlFor="interval">Report every (seconds)</FieldLabel>
                    <Input id="interval" type="number" value={String(cfg.status.intervalSeconds)} onChange={(e) => setCfg({ ...cfg, status: { ...cfg.status, intervalSeconds: Number(e.target.value) } })} />
                  </Field>
                </GridItem>
                <GridItem span={6}>
                  <Field>
                    <FieldLabel htmlFor="rounds">Max build rounds</FieldLabel>
                    <Input id="rounds" type="number" value={String(cfg.maxBuildRounds)} onChange={(e) => setCfg({ ...cfg, maxBuildRounds: Number(e.target.value) })} />
                  </Field>
                </GridItem>
                <GridItem span={6}>
                  <Field>
                    <FieldLabel htmlFor="ctx">Context window (tokens)</FieldLabel>
                    <Input id="ctx" type="number" value={String(cfg.contextWindow)} onChange={(e) => setCfg({ ...cfg, contextWindow: Number(e.target.value) })} />
                  </Field>
                </GridItem>
                <GridItem span={6}>
                  <Field>
                    <FieldLabel htmlFor="maxtok">Max output tokens</FieldLabel>
                    <Input id="maxtok" type="number" value={String(cfg.maxTokens)} onChange={(e) => setCfg({ ...cfg, maxTokens: Number(e.target.value) })} />
                  </Field>
                </GridItem>
                <GridItem span={6}>
                  <Field>
                    <FieldLabel htmlFor="pin">Price per 1M input tokens ($)</FieldLabel>
                    <Input id="pin" type="number" value={String(cfg.pricing.inputPerMTok)} onChange={(e) => setCfg({ ...cfg, pricing: { ...cfg.pricing, inputPerMTok: Number(e.target.value) } })} />
                  </Field>
                </GridItem>
                <GridItem span={6}>
                  <Field>
                    <FieldLabel htmlFor="pout">Price per 1M output tokens ($)</FieldLabel>
                    <Input id="pout" type="number" value={String(cfg.pricing.outputPerMTok)} onChange={(e) => setCfg({ ...cfg, pricing: { ...cfg.pricing, outputPerMTok: Number(e.target.value) } })} />
                  </Field>
                </GridItem>
              </Grid>
            </FieldGroup>
          </CardContent>
          <CardFooter justify="end"><Button onClick={save} loading={busy === "save"}>Save</Button></CardFooter>
        </Card>
      </GridItem>

      <GridItem span={12}>
        <Card as="section">
          <CardHeader>
            <CardTitle>Model for each agent</CardTitle>
            <CardDescription>Use the strongest coder model for the builder and the tester. Press Load models to pick from your provider's list.</CardDescription>
          </CardHeader>
          <CardContent collapse={false}>
            {error && (
              <div className="panel-stack">
                <Alert variant="destructive"><WarningIcon weight="duotone" /><AlertTitle>Something went wrong</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>
              </div>
            )}
            {models.length > 0 && (
              <div className="row">
                <Button variant={freeOnly ? "default" : "secondary"} size="small" pressed={freeOnly} onClick={() => setFreeOnly(!freeOnly)}>Free models only</Button>
                <div className="grow">
                  <NativeSelect aria-label="Use one model for every agent" fullWidth value="" onChange={(e) => e.target.value && applyToAll(e.target.value)}>
                    <NativeSelectOption value="">Use one model for every agent…</NativeSelectOption>
                    {shown.map((m) => <NativeSelectOption key={m.id} value={m.id}>{m.id}{m.free ? " · free" : ""}</NativeSelectOption>)}
                  </NativeSelect>
                </div>
              </div>
            )}
            <Table>
              <TableHeader><TableRow><TableHead>Agent</TableHead><TableHead>Model</TableHead><TableHead>Check</TableHead></TableRow></TableHeader>
              <TableBody>
                {settings.agents.map((a) => (
                  <TableRow key={a}>
                    <TableCell>{a}</TableCell>
                    <TableCell>
                      <div style={{ minWidth: 340 }}>
                      {models.length ? (
                        <NativeSelect aria-label={`Model for ${a}`} fullWidth value={cfg.models[a] ?? ""} onChange={(e) => setModel(a, e.target.value)}>
                          {!shown.some((m) => m.id === cfg.models[a]) && <NativeSelectOption value={cfg.models[a] ?? ""}>{cfg.models[a] || "choose…"}</NativeSelectOption>}
                          {shown.map((m) => <NativeSelectOption key={m.id} value={m.id}>{m.id}{m.free ? " · free" : ""}{m.context ? ` · ${Math.round(m.context / 1000)}k` : ""}</NativeSelectOption>)}
                        </NativeSelect>
                      ) : (
                        <Input aria-label={`Model for ${a}`} mono value={cfg.models[a] ?? ""} onChange={(e) => setModel(a, e.target.value)} placeholder="model id" />
                      )}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="row">
                        <Button variant="ghost" size="small" onClick={() => test(a)} disabled={!cfg.models[a] || cfg.models[a].startsWith("CHANGE-ME")}>Test</Button>
                        <span style={{ whiteSpace: "normal", wordBreak: "break-word", maxWidth: 420 }}>{testResult[a] ?? ""}</span>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
          <CardFooter justify="end"><Button onClick={save} loading={busy === "save"}>Save models</Button></CardFooter>
        </Card>
      </GridItem>
    </Grid>
  )
}

// ---------------- Health ----------------
function HealthPanel() {
  const [d, setD] = useState<Doctor | null>(null)
  const [busy, setBusy] = useState(false)
  const run = useCallback(async () => {
    setBusy(true)
    try { setD(await api.doctor()) } catch (e) { toast.error((e as Error).message) } finally { setBusy(false) }
  }, [])
  useEffect(() => { run() }, [run])

  const rows: { name: string; ok: boolean; detail: string; fix: string }[] = d ? [
    ...d.tools.map((t) => ({ name: t.name, ok: t.ok, detail: t.version ?? "missing", fix: t.name === "zeroshot" ? "npm i -g @the-open-engine-company/zeroshot" : t.name === "pi" ? "npm i -g @earendil-works/pi-coding-agent" : t.name === "git" ? "Install Git for Windows and add Git\\cmd to PATH" : "" })),
    ...d.env.map((e) => ({ name: e.name, ok: e.set || !e.required, detail: e.set ? "set" : e.required ? "not set" : "not set (optional)", fix: e.set ? "" : "Keys & models tab" })),
    { name: "team", ok: d.teamSet, detail: d.teamSet ? "set" : "not set", fix: d.teamSet ? "" : "Keys & models tab" },
    { name: "models", ok: d.unsetModels.length === 0, detail: d.unsetModels.length ? `not set: ${d.unsetModels.join(", ")}` : "all agents have a model", fix: d.unsetModels.length ? "Keys & models tab" : "" },
    { name: "GitHub token", ok: d.githubToken, detail: d.githubToken ? "set in factory/.env" : "missing (falls back to gh auth login)", fix: d.githubToken ? "" : "Add it under Keys & models so the factory can clone, push and read issues on its own" },
    { name: "Sunset UI registry token", ok: d.sunsetToken, detail: d.sunsetToken ? "found in ~/.npmrc" : "missing", fix: d.sunsetToken ? "" : "Sign in at npm.therixai.com and add the token to ~/.npmrc" },
  ] : []
  const allOk = rows.length > 0 && rows.every((r) => r.ok)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Health check</CardTitle>
        <CardDescription>{d ? (allOk ? "Everything the factory needs is in place." : `${rows.filter((r) => !r.ok).length} things to fix before a run.`) : "Checking…"}</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader><TableRow><TableHead>Item</TableHead><TableHead>State</TableHead><TableHead>Detail</TableHead><TableHead>How to fix</TableHead></TableRow></TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.name}>
                <TableCell>{r.name}</TableCell>
                <TableCell>{r.ok ? <Badge variant="success">ok</Badge> : <Badge variant="destructive">fix</Badge>}</TableCell>
                <TableCell>{r.detail}</TableCell>
                <TableCell>{r.fix}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      <CardFooter justify="end"><Button variant="secondary" onClick={run} loading={busy}>Check again</Button></CardFooter>
    </Card>
  )
}

function Nothing({ title, description }: { title: string; description: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  )
}
