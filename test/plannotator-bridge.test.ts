import { afterEach, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  getSessionDetail, listLiveSessions, parseSessionRecord, submitSessionDecision,
} from "../server/plannotator"

const record = {
  pid: 10, port: 53001, url: "http://localhost:53001", project: "app",
  startedAt: "2026-01-01T00:00:00.000Z", label: "Synthetic plan", mode: "plan",
}
const second = {
  ...record, pid: 11, port: 53002, url: "http://localhost:53002",
  startedAt: "2026-02-02T00:00:00.000Z", reviewId: "pn-upstream",
}
const dirs: string[] = []

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "plannotator-test-"))
  dirs.push(root)
  const directory = join(root, "app")
  const other = join(root, "other", "app")
  const sessionsDir = join(root, "sessions")
  for (const path of [directory, other, join(sessionsDir, "opencode")]) mkdirSync(path, { recursive: true })
  const register = (value: unknown, name = "10.json") =>
    writeFileSync(join(sessionsDir, name), JSON.stringify(value))
  register(record)
  writeFileSync(join(sessionsDir, "12.json"), "{")
  const plan = {
    plan: "# Synthetic", projectRoot: directory, serverSession: "0123456789abcdef".repeat(2),
    approvalNotesSupported: true, origin: "opencode", planPath: join(directory, "plan.md"),
  }
  const calls: { url: string; init: RequestInit }[] = []
  const mock: { reply: (url: string, init: RequestInit) => Response | Promise<Response> } = {
    reply: (_, init) => Response.json(init.method === "POST" ? { ok: true } : plan),
  }
  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init })
    return mock.reply(url, init)
  }
  const options = { directory, sessionsDir, fetchImpl }
  async function select() {
    const [session] = await listLiveSessions(options)
    calls.length = 0
    return { reviewId: session.reviewId, port: session.port, action: "approve" }
  }
  return { options, other, register, mock, calls, plan, select }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test("stock plan records in both registries; only canonical projectRoot scopes results", async () => {
  const { options, plan, register, mock } = fixture()
  register(second, "opencode/11-53002.json")
  const alias = join(options.directory, "..", "alias")
  symlinkSync(options.directory, alias)
  mock.reply = url => Response.json({ ...plan, projectRoot: alias,
    serverSession: url.includes("53002") ? "b".repeat(32) : plan.serverSession })
  const sessions = await listLiveSessions(options)
  expect(sessions.map(s => s.port)).toEqual([53002, 53001])
  expect(JSON.stringify(sessions)).not.toContain(second.reviewId)
  expect(JSON.stringify(sessions)).not.toContain(plan.serverSession)
  for (const { reviewId } of sessions) {
    const detail = await getSessionDetail({ reviewId }, options)
    expect(detail).toMatchObject({ reviewId, project: "app", markdown: plan.plan,
      gate: true, approvalNotesSupported: true, filePath: plan.planPath })
    expect(JSON.stringify(detail)).not.toContain("serverSession")
  }
})

test("invalid records, unsupported modes, invalid scope and ambiguous ports or IDs fail before probing", async () => {
  for (const port of [0, 65536, 12.5, "1234"]) expect(parseSessionRecord({ ...record, port })).toBeNull()
  const { register, calls, options } = fixture()
  expect(await listLiveSessions({ ...options, directory: "app" })).toEqual([])
  for (const mode of [undefined, "annotate", "review", "archive", "unknown"]) {
    register({ ...record, mode })
    expect(await listLiveSessions(options)).toEqual([])
  }
  register({ ...record, reviewId: second.reviewId })
  register(second, "11.json")
  expect(await listLiveSessions(options)).toEqual([])
  register({ ...record, pid: 11 }, "11.json")
  expect(await listLiveSessions(options)).toEqual([])
  expect(calls).toHaveLength(0)
})

test("same basename, stale revision, nonce, content or malformed live proof never trigger POST", async () => {
  const { options, mock, plan, calls, select, other } = fixture()
  const decision = await select()
  for (const payload of [
    { ...plan, projectRoot: other }, { ...plan, projectRoot: "app" }, { ...plan, serverSession: "invalid" },
    { ...plan, mode: "review" }, { ...plan, approvalNotesSupported: undefined }, { ...plan, planRevision: -1 },
    { ...plan, ok: false }, { ...plan, plan: 42 }, { plan: "anonymous" }, [], null, "redirect",
  ]) {
    mock.reply = () => payload === "redirect" ? Response.redirect("https://example.invalid") : Response.json(payload)
    expect(await listLiveSessions(options)).toEqual([])
    expect(await getSessionDetail({ reviewId: decision.reviewId }, options)).toBeNull()
    expect((await submitSessionDecision(decision, options)).ok).toBe(false)
  }
  for (const change of [{ plan: "# Changed" }, { serverSession: "f".repeat(32) }, { planRevision: 0 },
    { approvalNotesSupported: false }]) {
    mock.reply = () => Response.json({ ...plan, ...change })
    expect(await getSessionDetail({ reviewId: decision.reviewId }, options)).toBeNull()
    expect((await submitSessionDecision(decision, options)).status).toBe(409)
  }
  mock.reply = () => Response.json({ ...plan, planRevision: 0 })
  const versioned = await select()
  mock.reply = () => Response.json({ ...plan, planRevision: 1 })
  expect((await submitSessionDecision(versioned, options)).status).toBe(409)
  expect(calls.every(c => !c.init.method && c.init.redirect === "error")).toBe(true)
})

test("registry replacement before or during live probe cancels submission", async () => {
  const { register, mock, options, select, calls, plan } = fixture()
  const decision = await select()
  const replacement = { ...record, startedAt: second.startedAt }
  register(replacement)
  expect((await submitSessionDecision(decision, options)).ok).toBe(false)
  expect(calls).toHaveLength(0)
  register(record)
  mock.reply = () => {
    register(replacement)
    return Response.json(plan)
  }
  expect((await submitSessionDecision(decision, options)).ok).toBe(false)
  expect(calls).toHaveLength(1)
})

test("timeout aborts an outstanding POST without retry", async () => {
  const { mock, options, select, calls, plan } = fixture()
  const decision = await select()
  mock.reply = (_, init) => !init.method ? Response.json(plan) : new Promise<Response>((_, reject) => {
    init.signal!.addEventListener("abort", () => reject(new Error("aborted")))
  })
  const result = await submitSessionDecision(decision, { ...options, timeoutMs: 10 })
  expect(result.message).toMatch(/unknown/i)
  expect(calls[1].init.signal?.aborted).toBe(true)
  expect(calls).toHaveLength(2)
})

test("duplicate, stale, HTTP and application failures and ambiguous acknowledgements are not success", async () => {
  const { mock, options, select, calls, plan } = fixture()
  const decision = await select()
  for (const response of [
    Response.json({ ok: true, duplicate: true }), Response.json({ ok: false }, { status: 409 }),
    Response.json({ ok: true }, { status: 403 }), Response.redirect("https://example.invalid"),
    new Response("not JSON"), Response.json({}), Response.json({ ok: false }), Response.json({ success: true }),
    Response.json({ ok: true, success: false }), Response.json({ ok: true, reviewId: "pn-other" }),
    Response.json({ ok: true, error: "private error" }), Response.json([]),
  ]) {
    calls.length = 0
    mock.reply = (_, init) => init.method === "POST" ? response : Response.json(plan)
    const result = await submitSessionDecision(decision, options)
    expect(result.ok).toBe(false)
    if (response.status === 409) expect(result.status).toBe(409)
    expect(result.message).not.toContain("private error")
    expect(calls).toHaveLength(2)
  }
})

test("valid decisions re-probe and send only the expected body to loopback including revision zero", async () => {
  for (const action of ["approve", "deny"]) {
    const { options, select, mock, calls, plan } = fixture()
    mock.reply = (_, init) => Response.json(init.method ? { ok: true } : { ...plan, planRevision: 0 })
    const result = await submitSessionDecision({ ...await select(), action, feedback: "  note " }, options)
    expect(result.ok).toBe(true)
    expect(calls.map(c => c.url)).toEqual(["http://127.0.0.1:53001/api/plan", `http://127.0.0.1:53001/api/${action}`])
    expect(calls.every(c => c.init.redirect === "error")).toBe(true)
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ feedback: "note", serverSession: plan.serverSession, planRevision: 0 })
  }
})

test("static plan without approval notes can still be approved without feedback", async () => {
  const { options, select, calls, plan } = fixture()
  plan.approvalNotesSupported = false
  const decision = await select()
  expect((await submitSessionDecision({ ...decision, feedback: "note" }, options)).ok).toBe(false)
  expect(calls.every(c => !c.init.method)).toBe(true)
  expect((await submitSessionDecision(decision, options)).ok).toBe(true)
  expect(JSON.parse(String(calls.at(-1)?.init.body))).toEqual({ serverSession: plan.serverSession })
})
