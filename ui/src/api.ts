export type Settings = {
  env: Record<string, string>
  secretsSet: Record<string, boolean>
  config: FactoryConfig
  agents: string[]
}

export type FactoryConfig = {
  team: string
  harness: string
  provider: string
  models: Record<string, string>
  contextWindow: number
  maxTokens: number
  maxBuildRounds: number
  agentTimeoutMs: number
  gateTimeoutMs: number
  status: { url: string; intervalSeconds: number; authHeader: string }
  pricing: { inputPerMTok: number; outputPerMTok: number }
}

export type Doctor = {
  tools: { name: string; ok: boolean; version: string | null }[]
  env: { name: string; set: boolean; required: boolean }[]
  unsetModels: string[]
  teamSet: boolean
  githubToken: boolean
  sunsetToken: boolean
}

export type GateCheck = { name: string; ok: boolean; detail?: string; command?: string }
export type Handoff = { time: string; actor: string; text: string }
export type Commit = { sha: string; author: string; date: string; subject: string }

export type RunState = {
  process: { running: boolean; mode: string | null; repo: string | null; startedAt: string | null; endedAt: string | null; exitCode: number | null }
  console: string[]
  repo: string | null
  factory: null | {
    exists: boolean
    station: string
    tasks: { id: string | null; done: boolean; title: string }[]
    gate: null | { round: number; at: string; accepted: boolean; tests: { passed: number; total: number } | null; checks: GateCheck[] }
    run: { baseSha?: string; startedAt?: string; lastStartAt?: string }
    handoffs: Handoff[]
    changeRequests: string[]
    commits: Commit[]
    stuck: string
    runId: string | null
    docs: Record<string, boolean>
  }
  status: null | { text: string; cost: string | null; tests: string | null; commits: string | null }
  config: { team: string; maxBuildRounds: number }
}

export type Model = { id: string; free: boolean; context: number | null; forbidden: boolean }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error((data as { error?: string }).error || `${res.status} ${res.statusText}`)
  return data as T
}

export const api = {
  settings: () => call<Settings>("GET", "/api/settings"),
  saveSettings: (body: { env?: Record<string, string>; config?: Partial<FactoryConfig> }) => call<Settings>("PUT", "/api/settings", body),
  doctor: () => call<Doctor>("GET", "/api/doctor"),
  models: () => call<{ count: number; models: Model[] }>("POST", "/api/models", {}),
  testModel: (model: string) => call<{ ok: boolean; ms: number; reply: string }>("POST", "/api/test-model", { model }),
  start: (mode: "run" | "change" | "validate", repo: string, task: string) => call<{ started: boolean }>("POST", "/api/runs", { mode, repo, task }),
  clone: (url: string, dir: string) => call<{ repo: string }>("POST", "/api/clone", { url, dir }),
  stop: () => call<{ stopping: boolean }>("POST", "/api/stop", {}),
  state: (repo: string) => call<RunState>("GET", `/api/state?repo=${encodeURIComponent(repo)}`),
  doc: (repo: string, name: string) => call<{ name: string; content: string }>("GET", `/api/doc?repo=${encodeURIComponent(repo)}&name=${encodeURIComponent(name)}`),
}
