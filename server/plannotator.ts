import { createHash } from "node:crypto"
import { closeSync, openSync, readdirSync, readSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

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
  approvalNotesSupported: boolean
  origin?: string
}

export type DecisionAction = "approve" | "deny"

export interface DecisionResult {
  ok: boolean
  status: number
  message: string
}

export interface BridgeOptions {
  directory: string
  sessionsDir?: string
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>
  timeoutMs?: number
  signal?: AbortSignal
}

const MAX_PROBES = 6
// Per JSON document, including metadata. Oversized plans are hidden like other
// unverifiable sessions: their project cannot be established before parsing.
const REGISTRY_BYTES = 64 * 1024
const PLAN_BYTES = 4 * 1024 * 1024
const ACK_BYTES = 64 * 1024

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
  return typeof value === "string" && /^pn-[a-f0-9]{64}-[a-f0-9]{64}$/.test(value)
}

function canonicalDirectory(value: unknown): string | null {
  if (typeof value !== "string" || !isAbsolute(value)) return null
  try {
    const path = realpathSync.native(value)
    return statSync(path).isDirectory() ? path : null
  } catch {
    return null
  }
}

function digest(...values: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex")
}

type Metadata = Omit<PlannotatorSessionRecord, "reviewId">
interface Candidate {
  metadata: Metadata
  hostId?: string
  directory: string
  key: string
}

export function parseSessionRecord(rec: unknown): Metadata | null {
  if (!isObject(rec) || !isValidPort(rec.port) || rec.mode !== "plan" ||
      typeof rec.pid !== "number" || !Number.isSafeInteger(rec.pid) || rec.pid <= 0 ||
      typeof rec.project !== "string" || typeof rec.label !== "string" ||
      typeof rec.startedAt !== "string" || !Number.isFinite(Date.parse(rec.startedAt)) ||
      typeof rec.url !== "string" || !rec.url.trim() ||
      (rec.reviewId !== undefined && (typeof rec.reviewId !== "string" || !rec.reviewId.trim()))) return null
  return {
    port: rec.port, mode: rec.mode, pid: rec.pid, project: rec.project,
    startedAt: rec.startedAt, label: rec.label,
    ...(typeof rec.target === "string" ? { target: rec.target } : {}),
  }
}

function readSessionRecords(options: BridgeOptions): Candidate[] {
  if (options.signal?.aborted) return []
  const directory = canonicalDirectory(options.directory)
  if (!directory) return []
  const sessionsDir = options.sessionsDir ?? getSessionsDir()
  const records: Candidate[] = []
  const ids = new Map<string, number>()
  const ports = new Map<number, number>()
  // One extra byte distinguishes exact fits from overflow, even if the file grows.
  const buffer = Buffer.allocUnsafe(REGISTRY_BYTES + 1)
  for (const nested of [false, true]) {
    const path = nested ? join(sessionsDir, "opencode") : sessionsDir
    let entries
    try {
      entries = readdirSync(path, { withFileTypes: true })
    } catch (error) {
      if (nested && isObject(error) && error.code === "ENOENT") continue
      return []
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue
      const file = join(path, entry.name)
      let raw: unknown
      try {
        const fd = openSync(file, "r")
        let size = 0
        try {
          while (size < buffer.length) {
            const count = readSync(fd, buffer, size, buffer.length - size, null)
            if (!count) break
            size += count
          }
        } finally {
          closeSync(fd)
        }
        if (size > REGISTRY_BYTES) continue
        raw = JSON.parse(buffer.toString("utf8", 0, size))
      } catch {
        continue
      }
      if (!isObject(raw)) continue
      const hostId = typeof raw.reviewId === "string" ? raw.reviewId : undefined
      if (hostId) ids.set(hostId, (ids.get(hostId) ?? 0) + 1)
      if (isValidPort(raw.port)) ports.set(raw.port, (ports.get(raw.port) ?? 0) + 1)
      const metadata = parseSessionRecord(raw)
      if (!metadata || entry.name !== (nested ? `${metadata.pid}-${metadata.port}.json` : `${metadata.pid}.json`)) continue
      records.push({ metadata, hostId, directory, key: digest(directory, file, metadata, hostId, raw.url) })
    }
  }

  return records.filter(r => (!r.hostId || ids.get(r.hostId) === 1) && ports.get(r.metadata.port) === 1)
    .sort((a, b) => b.metadata.startedAt.localeCompare(a.metadata.startedAt))
}

async function readJson(res: Response, limit: number, signal: AbortSignal): Promise<unknown> {
  if (!res.body) return null
  const reader = res.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    if (signal.aborted || Number(res.headers.get("content-length")) > limit) {
      cancel()
      return null
    }
    const decoder = new TextDecoder()
    let text = ""
    let bytes = 0
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (signal.aborted) return null
      if (done) return JSON.parse(text + decoder.decode())
      bytes += value.byteLength
      if (bytes > limit) {
        cancel()
        return null
      }
      text += decoder.decode(value, { stream: true })
    }
    return null
  } finally {
    signal.removeEventListener("abort", cancel)
    reader.releaseLock()
  }
}

async function fetchLocalJson(
  port: number,
  pathname: string,
  init: RequestInit | undefined,
  options: BridgeOptions,
  timeoutMs: number,
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> | null }> {
  const controller = new AbortController()
  const abort = () => controller.abort()
  options.signal?.addEventListener("abort", abort, { once: true })
  const timer = setTimeout(abort, timeoutMs)
  try {
    if (options.signal?.aborted) return { ok: false, status: 0, data: null }
    const fetchImpl = options.fetchImpl ?? fetch
    const res = await fetchImpl(`http://127.0.0.1:${port}${pathname}`, {
      ...init,
      redirect: "error",
      signal: controller.signal,
    })
    if (res.redirected || !res.ok || res.status !== 200) {
      void res.body?.cancel().catch(() => {})
      return { ok: false, status: res.status, data: null }
    }
    let data: Record<string, unknown> | null = null
    try {
      const json = await readJson(res, init?.method === "POST" ? ACK_BYTES : PLAN_BYTES, controller.signal)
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
    options.signal?.removeEventListener("abort", abort)
  }
}

async function probe(record: Candidate, options: BridgeOptions, timeout: number) {
  const { data } = await fetchLocalJson(record.metadata.port, "/api/plan", undefined,
    options, options.timeoutMs ?? timeout)
  if (!data || canonicalDirectory(data.projectRoot) !== record.directory ||
      (data.mode !== undefined && data.mode !== "plan") ||
      (data.reviewId !== undefined && data.reviewId !== record.hostId) ||
      typeof data.plan !== "string" || !data.plan.trim() ||
      typeof data.approvalNotesSupported !== "boolean" ||
      typeof data.serverSession !== "string" || !/^[a-f0-9]{32}$/.test(data.serverSession) ||
      (data.planRevision !== undefined && (typeof data.planRevision !== "number" ||
        !Number.isSafeInteger(data.planRevision) || data.planRevision < 0))) return null
  const { serverSession, planRevision, approvalNotesSupported } = data
  const snapshot = digest(record.key, serverSession, planRevision, data.plan, approvalNotesSupported,
    data.planPath, data.planFilePath)
  const summary = { ...record.metadata, reviewId: `pn-${record.key}-${snapshot}` }
  const filePath = data.planPath ?? data.planFilePath
  return {
    summary,
    detail: {
      ...summary, markdown: data.plan, gate: true, approvalNotesSupported,
      filePath: typeof filePath === "string" ? filePath : record.metadata.target,
      origin: typeof data.origin === "string" ? data.origin : undefined,
    },
    proof: { serverSession, planRevision },
  }
}

export async function listLiveSessions(options: BridgeOptions): Promise<PlannotatorSessionRecord[]> {
  const candidates = readSessionRecords(options)
  const checks: (PlannotatorSessionRecord | undefined)[] = []
  let next = 0
  async function worker() {
    while (next < candidates.length && !options.signal?.aborted) {
      const i = next++
      checks[i] = (await probe(candidates[i], options, 1500))?.summary
    }
  }
  await Promise.all(Array.from({ length: Math.min(MAX_PROBES, candidates.length) }, worker))
  if (options.signal?.aborted) return []
  const current = new Set(readSessionRecords(options).map(record => record.key))
  return checks.flatMap((item, i) => item && current.has(candidates[i].key) ? [item] : [])
}

// The first digest only selects a candidate. The live snapshot must still match.
function lookup(reviewId: string, options: BridgeOptions) {
  return readSessionRecords(options).find(record => record.key === reviewId.split("-")[1])
}

export async function getSessionDetail(
  query: unknown,
  options: BridgeOptions,
): Promise<PlannotatorSessionDetail | null> {
  if (!isObject(query) || !validId(query.reviewId) || Object.keys(query).length !== 1) return null
  const record = lookup(query.reviewId, options)
  if (!record) return null
  const live = await probe(record, options, 2000)
  return live?.summary.reviewId === query.reviewId && lookup(query.reviewId, options) ? live.detail : null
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

  const timeoutMs = options.timeoutMs ?? 5000

  const feedback = typeof input.feedback === "string" ? input.feedback.trim() : ""
  if (input.action === "deny" && !feedback) {
    return { ok: false, status: 400, message: "Add feedback before requesting changes." }
  }

  if (input.action !== "approve" && input.action !== "deny") {
    return { ok: false, status: 400, message: "Invalid Plannotator action." }
  }

  const registered = lookup(input.reviewId, options)
  if (!registered || registered.metadata.port !== input.port) {
    return { ok: false, status: 404, message: "Plannotator session is no longer active." }
  }
  const live = await probe(registered, options, timeoutMs)
  if (!live || live.summary.reviewId !== input.reviewId || !lookup(input.reviewId, options)) {
    return { ok: false, status: 409, message: "Cannot verify the current plan. Refresh before deciding." }
  }
  if (input.action === "approve" && feedback && !live.detail.approvalNotesSupported) {
    return { ok: false, status: 400, message: "Approval notes are not supported by this plan." }
  }

  const res = await fetchLocalJson(
    registered.metadata.port,
    `/api/${input.action}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...live.proof, feedback: feedback || undefined }),
    },
    options,
    timeoutMs,
  )

  if (res.status === 409 || res.data?.duplicate === true) {
    return { ok: false, status: 409, message: "Plan changed or already decided. Check Plannotator." }
  }
  if (res.status >= 400 && res.status < 500 && res.status !== 408) {
    return { ok: false, status: res.status, message: "Plannotator rejected the request." }
  }
  if (!res.ok || res.data?.ok !== true ||
      (res.data.duplicate !== undefined && res.data.duplicate !== false) ||
      (res.data.reviewId !== undefined && res.data.reviewId !== registered.hostId)) {
    return { ok: false, status: 502, message: "Decision outcome unknown. Check Plannotator before retrying." }
  }

  const label = input.action === "approve" ? "Review approved." : "Changes requested."
  return { ok: true, status: res.status, message: label }
}
