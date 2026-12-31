import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { getSessionDetail, listLiveSessions, submitSessionDecision } from "../server/plannotator"

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture(count = 1) {
  const directory = mkdtempSync(join(tmpdir(), "synthetic-discovery-"))
  roots.push(directory)
  const plan = {
    projectRoot: directory, plan: "# Synthetic", serverSession: "a".repeat(32), approvalNotesSupported: false,
  }
  const ports = Array.from({ length: count }, (_, i) => 52000 + i)
  function register(port: number, label = "Synthetic") {
    writeFileSync(join(directory, `${port}.json`), JSON.stringify({
      pid: port, port, mode: "plan", project: "app", label, url: `http://localhost:${port}`,
      startedAt: new Date(port * 1000).toISOString(),
    }))
  }
  for (const port of ports) register(port)
  const options = { directory, sessionsDir: directory, fetchImpl: async () => Response.json(plan) }
  return { options, ports, register, plan }
}

test("100 probes run six at a time and return newest first despite slow and dead listeners", async () => {
  const { options, ports, plan } = fixture(100)
  let active = 0, peak = 0, calls = 0
  const sessions = await listLiveSessions({ ...options, async fetchImpl(url) {
    const port = Number(new URL(url).port)
    calls++
    peak = Math.max(peak, ++active)
    await Bun.sleep(port % 3 + 1)
    active--
    if (port % 10 === 0) throw new Error("offline")
    return Response.json(plan)
  } })
  expect({ calls, peak }).toEqual({ calls: 100, peak: 6 })
  expect(sessions.map(s => s.port)).toEqual(ports.reverse().filter(port => port % 10 !== 0))
})

test("cancellation aborts active probes and skips queued candidates", async () => {
  const { options } = fixture(100)
  const controller = new AbortController()
  const signals: AbortSignal[] = []
  const pending = listLiveSessions({ ...options, signal: controller.signal, async fetchImpl(_, init) {
    signals.push(init.signal!)
    return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject()))
  } })
  controller.abort()
  expect(await pending).toEqual([])
  expect(signals).toHaveLength(6)
  expect(signals.every(signal => signal.aborted)).toBe(true)
})

test("cancellation during revalidation never sends a decision", async () => {
  const { options, plan } = fixture()
  const [session] = await listLiveSessions(options)
  const controller = new AbortController()
  const calls: string[] = []
  const result = await submitSessionDecision({ ...pick(session), action: "approve" }, {
    ...options, signal: controller.signal, async fetchImpl(url) {
      calls.push(url)
      controller.abort()
      return Response.json(plan)
    },
  })
  expect(result.ok).toBe(false)
  expect(calls).toEqual([`http://127.0.0.1:${session.port}/api/plan`])
})

function pick({ port, reviewId }: { port: number; reviewId: string }) {
  return { port, reviewId }
}

test("oversized registry entries are skipped before probing", async () => {
  const { options, ports, register } = fixture()
  register(ports[0], "é".repeat(32768))
  let calls = 0
  expect(await listLiveSessions({ ...options, async fetchImpl() {
    calls++
    return options.fetchImpl()
  } })).toEqual([])
  expect(calls).toBe(0)
})

test("streamed JSON exceeding plan or acknowledgement limits is cancelled without Content-Length", async () => {
  const { options, plan } = fixture()
  const [session] = await listLiveSessions(options)
  let cancellations = 0
  function oversized(json: unknown, limit: number) {
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify(json)))
        controller.enqueue(new Uint8Array(limit).fill(32))
      },
      cancel() { cancellations++ },
    }))
  }
  const large = { ...options, fetchImpl: async () => oversized(plan, 4 * 1024 * 1024) }
  expect(await listLiveSessions(large)).toEqual([])
  expect(await getSessionDetail({ reviewId: session.reviewId }, large)).toBeNull()
  const result = await submitSessionDecision({ ...pick(session), action: "approve" }, {
    ...options, async fetchImpl(_, init) {
      return init.method === "POST" ? oversized({ ok: true }, 65536) : Response.json(plan)
    },
  })
  expect(result.ok).toBe(false)
  expect(result.message).toMatch(/unknown/i)
  expect(cancellations).toBe(3)
})
