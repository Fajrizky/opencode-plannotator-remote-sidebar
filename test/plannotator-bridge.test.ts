import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  getSessionDetail, listLiveSessions, parseSessionRecord, submitSessionDecision,
} from "../server/plannotator"

const directory = "/fixture/app"
const record = { reviewId: "pn-active", port: 53001, project: directory, pid: 10, startedAt: "2026-01-01" }
const query = { reviewId: record.reviewId }
const decision = { ...query, port: record.port, action: "approve" }
const plan = { ...query, plan: "# Test" }
const dirs: string[] = []

function fixture(reply: (url: string, init: RequestInit) => Response | Promise<Response>, records: unknown[] = [record]) {
  const sessionsDir = mkdtempSync(join(tmpdir(), "plannotator-test-"))
  dirs.push(sessionsDir)
  records.forEach((r, i) => writeFileSync(join(sessionsDir, `${i}.json`), JSON.stringify(r)))
  writeFileSync(join(sessionsDir, "broken.json"), "{")
  const calls: { url: string; init: RequestInit }[] = []
  const fetchImpl = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init })
    return reply(String(input), init)
  }) as typeof fetch
  return { directory, sessionsDir, fetchImpl, calls }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

test("requires stable IDs, valid ports and consistent absolute scope", () => {
  for (const port of [0, 65536, 12.5, "1234"]) expect(parseSessionRecord({ ...record, port })).toBeNull()
  for (const reviewId of [undefined, "", " ", "port-53001", "53001"]) {
    expect(parseSessionRecord({ ...record, reviewId })).toBeNull()
  }
  expect(parseSessionRecord({ ...record, project: "app" })).toBeNull()
  expect(parseSessionRecord({ ...record, cwd: "/other/app" })).toBeNull()
  expect(parseSessionRecord({ ...record, cwd: directory, project: "app" })?.project).toBe(directory)
})

test("scope and ambiguous IDs or ports fail closed before probing", async () => {
  for (const records of [
    [{ ...record, project: "/other/app" }], [{ ...record, project: directory + "/nested" }],
    [record, { ...record, port: 53002, project: "/other" }],
    [record, { ...record, reviewId: "pn-other" }],
  ]) {
    const opts = fixture(() => Response.json(plan), records)
    expect(await listLiveSessions(opts)).toEqual([])
    expect(await getSessionDetail(query, opts)).toBeNull()
    expect((await submitSessionDecision(decision, opts)).status).toBe(404)
    expect(opts.calls).toHaveLength(0)
  }
  const opts = fixture(() => Response.json(plan))
  expect(await listLiveSessions({ ...opts, directory: "app" })).toEqual([])
  expect(opts.calls).toHaveLength(0)
})

test("live list sorted newest first; plan and diff detail require matching identities", async () => {
  const diff = { ...record, mode: "review", port: 53002, reviewId: "pn-diff", startedAt: "2026-02-02" }
  const opts = fixture(url => {
    if (url === "http://127.0.0.1:53001/api/plan") return Response.json(plan)
    if (url === "http://127.0.0.1:53002/api/diff") return Response.json({ reviewId: diff.reviewId, rawPatch: "+hello" })
    throw new Error("offline")
  }, [record, diff, { ...record, port: 53003, reviewId: "pn-dead" }])
  expect((await listLiveSessions(opts)).map(s => s.reviewId)).toEqual(["pn-diff", "pn-active"])
  expect((await getSessionDetail(query, opts))?.markdown).toBe(plan.plan)
  expect((await getSessionDetail({ reviewId: diff.reviewId }, opts))?.markdown).toContain("+hello")
})

test("reused port, redirects, missing live identity or unexpected payload never trigger POST", async () => {
  for (const payload of [{ plan: "anonymous" }, { ...plan, reviewId: "pn-other" }, { ...plan, cwd: "/other" },
    { ...plan, ok: false }, query, [], null, { ...query, plan: 42 }, "redirect"]) {
    const opts = fixture(() => payload === "redirect" ? Response.redirect("https://example.invalid") : Response.json(payload))
    expect(await listLiveSessions(opts)).toEqual([])
    expect(await getSessionDetail(query, opts)).toBeNull()
    expect((await submitSessionDecision(decision, opts)).ok).toBe(false)
    expect(opts.calls.every(c => !c.init.method && c.init.redirect === "error")).toBe(true)
  }
})

test("registry replacement during live probe cancels submission", async () => {
  const opts = fixture(() => {
    writeFileSync(join(opts.sessionsDir, "0.json"), JSON.stringify({ ...record, pid: 99 }))
    return Response.json(plan)
  })
  expect((await submitSessionDecision(decision, opts)).ok).toBe(false)
  expect(opts.calls).toHaveLength(1)
})

test("timeout aborts an outstanding request", async () => {
  const opts = fixture((_, init) => new Promise<Response>((_, reject) => {
    init.signal!.addEventListener("abort", () => reject(new Error("aborted")))
  }))
  expect((await submitSessionDecision(decision, { ...opts, timeoutMs: 10 })).ok).toBe(false)
  expect(opts.calls[0].init.signal?.aborted).toBe(true)
  expect(opts.calls).toHaveLength(1)
})

test("HTTP and application failures, redirects and malformed acknowledgments are not success", async () => {
  for (const response of [
    Response.json({ ok: true }, { status: 403 }), Response.redirect("https://example.invalid"),
    new Response("not JSON"), Response.json({}), Response.json({ ok: false }), Response.json({ success: false }),
    Response.json({ ok: true, success: false }), Response.json({ ok: true, reviewId: "pn-other" }),
    Response.json({ ok: true, error: "private error" }), Response.json([]),
  ]) {
    const opts = fixture((_, init) => init.method === "POST" ? response : Response.json(plan))
    const result = await submitSessionDecision(decision, opts)
    expect(result.ok).toBe(false)
    expect(result.message).not.toContain("private error")
    expect(opts.calls).toHaveLength(2)
  }
})

test("valid decisions probe first and send only the expected body to loopback", async () => {
  for (const action of ["approve", "deny", "feedback", "done"]) {
    const opts = fixture((_, init) => Response.json(init.method === "POST" ? { ok: true } : plan))
    const result = await submitSessionDecision({ ...decision, action, feedback: "  note " }, opts)
    expect(result.ok).toBe(true)
    expect(opts.calls.map(c => c.url)).toEqual(["http://127.0.0.1:53001/api/plan", `http://127.0.0.1:53001/api/${action}`])
    expect(opts.calls.every(c => c.init.redirect === "error")).toBe(true)
    expect(JSON.parse(String(opts.calls[1].init.body))).toEqual(action === "done" ? {} : { feedback: "note" })
  }
})
