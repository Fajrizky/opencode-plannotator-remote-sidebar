import { readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"

export interface PlannotatorSessionRecord {
  pid: number
  port: number
  mode: string
  project: string
  startedAt: string
  label: string
  target?: string
  reviewId: string
}

export interface PlannotatorSessionDetail extends PlannotatorSessionRecord {
  markdown: string
  filePath?: string
  gate: boolean
  origin?: string
}

export type DecisionAction = "approve" | "deny" | "feedback" | "done"

export interface DecisionResult {
  ok: boolean
  status: number
  message: string
}

export interface BridgeOptions {
  directory: string
  sessionsDir?: string
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

export function getSessionsDir(env: Record<string, string | undefined> = process.env): string {
  const dataDir = env.PLANNOTATOR_DATA_DIR?.trim()
  if (dataDir) return join(dataDir, "sessions")
  return join(homedir(), ".plannotator", "sessions")
}

function isValidPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function validId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value) && !/^(?:port-)?\d+$/i.test(value)
}

function absolute(value: unknown): string | null {
  if (typeof value !== "string" || !isAbsolute(value) || value.includes("\0") || value.split("/").includes("..")) return null
  return resolve(value)
}

// A project display name is not evidence of scope. Absolute claims must agree.
function scope(rec: Record<string, unknown>): string | null {
  const cwd = absolute(rec.cwd)
  const project = absolute(rec.project)
  if (rec.cwd !== undefined && !cwd) return null
  if (rec.project !== undefined && (typeof rec.project !== "string" || (isAbsolute(rec.project) && !project))) return null
  if (cwd && project && cwd !== project) return null
  return cwd ?? project
}

export function parseSessionRecord(rec: unknown): PlannotatorSessionRecord | null {
  if (!isObject(rec) || !isValidPort(rec.port) || !validId(rec.reviewId)) return null
  const project = scope(rec)
  if (!project) return null
  const pid = typeof rec.pid === "number" && Number.isInteger(rec.pid) ? rec.pid : 0
  const mode = typeof rec.mode === "string" && rec.mode.trim() ? rec.mode.trim() : "plan"
  const startedAt = typeof rec.startedAt === "string" ? rec.startedAt.trim() : ""
  const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : `Plannotator :${rec.port}`
  const record: PlannotatorSessionRecord = {
    pid,
    port: rec.port,
    mode,
    project,
    startedAt,
    label,
    reviewId: rec.reviewId,
  }
  if (typeof rec.target === "string" && rec.target.trim()) {
    record.target = rec.target.trim()
  }
  return record
}

function readSessionRecords(options: BridgeOptions): PlannotatorSessionRecord[] {
  const directory = absolute(options.directory)
  if (!directory) return []
  const sessionsDir = options.sessionsDir ?? getSessionsDir()
  let entries: string[]
  try {
    entries = readdirSync(sessionsDir)
  } catch {
    return []
  }

  const records: PlannotatorSessionRecord[] = []
  const ids = new Map<string, number>()
  const ports = new Map<number, number>()
  for (const name of entries) {
    if (!name.endsWith(".json")) continue
    try {
      const text = readFileSync(join(sessionsDir, name), "utf8")
      const raw: unknown = JSON.parse(text)
      if (!isObject(raw)) continue
      if (validId(raw.reviewId)) ids.set(raw.reviewId, (ids.get(raw.reviewId) ?? 0) + 1)
      if (isValidPort(raw.port)) ports.set(raw.port, (ports.get(raw.port) ?? 0) + 1)
      const parsed = parseSessionRecord(raw)
      if (parsed?.project === directory) records.push(parsed)
    } catch {
      // Ignore malformed or concurrently removed session files.
    }
  }

  return records.filter(r => ids.get(r.reviewId) === 1 && ports.get(r.port) === 1)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
}

async function fetchLocalJson(
  port: number,
  pathname: string,
  init: RequestInit | undefined,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}${pathname}`, {
      ...init,
      redirect: "error",
      signal: controller.signal,
    })
    if (res.redirected || !res.ok || res.status !== 200) return { ok: false, status: res.status, data: null }
    let data: Record<string, unknown> | null = null
    try {
      const json: unknown = await res.json()
      if (isObject(json) && !("error" in json) &&
          (json.ok === undefined || json.ok === true) &&
          (json.success === undefined || json.success === true)) data = json
    } catch {
      data = null
    }
    return { ok: res.ok, status: res.status, data }
  } catch {
    return { ok: false, status: 0, data: null }
  } finally {
    clearTimeout(timer)
  }
}

async function probeSessionPayload(
  record: PlannotatorSessionRecord,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<{ markdown: string; mode: string; filePath?: string; gate: boolean; origin?: string } | null> {
  const review = record.mode === "review"
  const { data } = await fetchLocalJson(record.port, review ? "/api/diff" : "/api/plan", undefined, fetchImpl, timeoutMs)
  if (!data || data.reviewId !== record.reviewId) return null
  if (data.mode !== undefined && data.mode !== record.mode) return null
  if (data.gate !== undefined && typeof data.gate !== "boolean") return null
  if ((data.cwd !== undefined || absolute(data.project)) && scope(data) !== record.project) return null
  const text = review ? data.rawPatch ?? data.diff : data.plan
  if (typeof text !== "string" || !text.trim()) return null
  return {
    markdown: review ? `\`\`\`diff\n${text}\n\`\`\`` : text,
    mode: record.mode,
    filePath: typeof data.filePath === "string" ? data.filePath : record.target,
    gate: data.gate === true,
    origin: typeof data.origin === "string" ? data.origin : undefined,
  }
}

export async function listLiveSessions(options: BridgeOptions): Promise<PlannotatorSessionRecord[]> {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 1500
  const candidates = readSessionRecords(options)
  const checks = await Promise.all(
    candidates.map(async (record) => {
      const payload = await probeSessionPayload(record, fetchImpl, timeoutMs)
      if (!payload) return null
      return { ...record, mode: payload.mode }
    }),
  )
  return checks.filter((item): item is PlannotatorSessionRecord => item !== null)
}

export async function getSessionDetail(
  query: unknown,
  options: BridgeOptions,
): Promise<PlannotatorSessionDetail | null> {
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 2000
  if (!isObject(query) || !validId(query.reviewId) || Object.keys(query).length !== 1) return null
  const record = readSessionRecords(options).find(r => r.reviewId === query.reviewId)
  if (!record) return null
  const payload = await probeSessionPayload(record, fetchImpl, timeoutMs)
  return payload ? { ...record, ...payload } : null
}

export async function submitSessionDecision(
  input: unknown,
  options: BridgeOptions,
): Promise<DecisionResult> {
  if (!isObject(input) || !isValidPort(input.port) || !validId(input.reviewId) ||
      Object.keys(input).some(k => !["port", "reviewId", "action", "feedback"].includes(k)) ||
      (input.feedback !== undefined && typeof input.feedback !== "string")) {
    return { ok: false, status: 400, message: "Invalid Plannotator decision." }
  }

  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 5000

  const feedback = typeof input.feedback === "string" ? input.feedback.trim() : ""
  if (input.action === "deny" && !feedback) {
    return { ok: false, status: 400, message: "Add feedback before requesting changes." }
  }

  let pathname: string
  let body: Record<string, unknown>

  switch (input.action) {
    case "approve":
      pathname = "/api/approve"
      body = feedback ? { feedback } : {}
      break
    case "deny":
      pathname = "/api/deny"
      body = { feedback }
      break
    case "feedback":
      pathname = "/api/feedback"
      body = feedback ? { feedback } : { feedback: "", nothingToSend: true }
      break
    case "done":
      pathname = "/api/done"
      body = {}
      break
    default:
      return { ok: false, status: 400, message: "Invalid Plannotator action." }
  }

  const lookup = () => readSessionRecords(options).find(
    rec => rec.port === input.port && rec.reviewId === input.reviewId,
  )
  const registered = lookup()
  if (!registered) {
    return { ok: false, status: 404, message: "Plannotator session is no longer active." }
  }
  const live = await probeSessionPayload(registered, fetchImpl, timeoutMs)
  const current = lookup()
  if (!live || !current || current.pid !== registered.pid ||
      current.startedAt !== registered.startedAt || current.mode !== registered.mode) {
    return { ok: false, status: 409, message: "Cannot verify the current review." }
  }

  const res = await fetchLocalJson(
    registered.port,
    pathname,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    fetchImpl,
    timeoutMs,
  )

  if (res.status === 0) {
    return { ok: false, status: 503, message: "Plannotator session could not be reached." }
  }
  if (!res.ok) {
    return { ok: false, status: res.status >= 400 ? res.status : 502, message: "Plannotator rejected the request." }
  }
  if (!res.data || (res.data.ok !== true && res.data.success !== true) ||
      (res.data.reviewId !== undefined && res.data.reviewId !== registered.reviewId)) {
    return { ok: false, status: 502, message: "Unconfirmed Plannotator decision." }
  }

  const label =
    input.action === "approve"
      ? "Review approved."
      : input.action === "deny"
        ? "Changes requested."
        : input.action === "done"
          ? "Review marked done."
          : "Feedback sent."
  return { ok: true, status: res.status, message: label }
}
