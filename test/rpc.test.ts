import { expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import plugin, { RPC_ID } from "../server"
import { isPlan, verifiedDetail } from "../gui/session-state"

test("registered handlers validate unknown inputs and bind the host directory, not a client path", async () => {
  const root = mkdtempSync(join(tmpdir(), "plannotator-rpc-"))
  const previous = process.env.PLANNOTATOR_DATA_DIR
  const original = globalThis.fetch
  const directory = join(root, "work")
  const other = join(root, "other", "work")
  const port = 51001
  const calls: string[] = []
  type Handlers = Record<string, (input: unknown) => Promise<unknown>>
  let handlers!: Handlers
  try {
    process.env.PLANNOTATOR_DATA_DIR = root
    mkdirSync(join(root, "sessions"))
    mkdirSync(directory)
    mkdirSync(other, { recursive: true })
    writeFileSync(join(root, "sessions", "13.json"), JSON.stringify({
      pid: 13, port, url: `http://localhost:${port}`, mode: "plan", label: "Synthetic",
      startedAt: "2026-01-01T00:00:00.000Z", project: "work",
    }))
    Reflect.set(globalThis, "fetch", async (url: string, init?: RequestInit) => {
      calls.push(String(url))
      return Response.json(init?.method === "POST" ? { ok: true } : {
        plan: "# Synthetic", projectRoot: directory, serverSession: "a".repeat(32), approvalNotesSupported: false,
      })
    })
    async function register(def: { id: string; methods: Record<string, { input: { required?: string[] } }> }, rpc: Handlers) {
      expect(def.id).toBe(RPC_ID)
      expect(Object.keys(def.methods)).toEqual(["listSessions", "getSession", "submitDecision"])
      expect(def.methods.getSession.input.required).toEqual(["reviewId"])
      expect(def.methods.submitDecision.input.required).toContain("reviewId")
      handlers = rpc
    }
    const setup = (directory: string) => plugin.setup({ location: { directory }, rpc: { register } } as unknown as Plugin.Context)
    await setup(directory)
    const listed = await handlers.listSessions({}) as { sessions: { reviewId: string }[] }
    const reviewId = listed.sessions[0].reviewId
    const decision = { port, reviewId, action: "approve" }
    await setup(other)
    expect(await handlers.listSessions({})).toEqual({ sessions: [] })
    expect(await handlers.getSession({ reviewId })).toEqual({ session: null })
    expect(await handlers.submitDecision(decision)).toMatchObject({ ok: false })
    await setup(directory)
    calls.length = 0
    expect(await handlers.listSessions({ directory })).toEqual({ sessions: [] })
    for (const input of [null, {}, [], { port }, { reviewId, port }, { reviewId: 1 }]) {
      expect(await handlers.getSession(input)).toEqual({ session: null })
    }
    for (const input of [null, [], {}, { port, action: "approve" }, { ...decision, directory },
      { ...decision, port: "51001" }, { ...decision, action: "invalid" }, { ...decision, feedback: 3 },
      { ...decision, action: "feedback" }, { ...decision, action: "done" },
      { ...decision, action: "deny", feedback: " " }]) {
      expect(await handlers.submitDecision(input)).toMatchObject({ ok: false, status: 400 })
    }
    expect(calls).toHaveLength(0)
    expect(await handlers.listSessions({})).toMatchObject({ sessions: [{ reviewId }] })
    const detail = await handlers.getSession({ reviewId }) as { session: unknown }
    const summary = listed.sessions[0]
    if (!isPlan(summary)) throw new Error("The GUI rejected the server summary")
    expect(verifiedDetail(summary, detail.session)?.markdown).toBe("# Synthetic")
    expect(await handlers.submitDecision(decision)).toMatchObject({ ok: true, status: 200 })
    expect(calls).toHaveLength(4)
  } finally {
    globalThis.fetch = original
    if (previous === undefined) delete process.env.PLANNOTATOR_DATA_DIR
    else process.env.PLANNOTATOR_DATA_DIR = previous
    rmSync(root, { recursive: true, force: true })
  }
})
