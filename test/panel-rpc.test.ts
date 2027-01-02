import { afterAll, expect, mock, test } from "bun:test"

interface Button {
  text: string
  disabled?: boolean
  onPress(): void
}
interface Editor {
  Text(): string
  SetText(value: string): void
}
interface Panel {
  render(view: { Memo(key: string, version: string, draw: () => void): void }): void
}
type Input = Record<string, unknown>
type Reply = { ok: boolean; status: number; json?: unknown; error?: string }
const ok = (output: unknown): Reply => ({ ok: true, status: 200, json: { output } })
const error = (status: number): Reply => ({ ok: false, status, error: "private error" })
const plan = {
  label: "First plan", mode: "plan", project: "demo", pid: 42, startedAt: "2026-01-01",
  port: 51111, reviewId: "opaque-a", markdown: "# First", gate: false, approvalNotesSupported: true,
}
const second = { ...plan, label: "Second plan", reviewId: "opaque-b", port: 51112, markdown: "# Second" }

const buttons = new Map<string, Button>()
const visible: string[] = []
mock.module("@opencode/plugin", () => ({ default: { defineWindow: (fn: unknown) => fn } }))
mock.module("@opencode/ui", () => ({
  col() {}, row() {},
  text(value: string) { visible.push(value) },
  markdown({ source }: { source: string }) { visible.push(source) },
  field({ editor }: { editor: Editor }) { visible.push(editor.Text()) },
  button(props: Button) {
    visible.push(props.text)
    buttons.set(props.text.split(" · ")[0], props)
  },
}))
afterAll(() => { mock.restore() })

async function setup(initial = [plan]) {
  const path = "../gui/init"
  const { default: start } = await import(path)
  const editors: Editor[] = []
  const posts: Input[] = []
  const rpc = {
    list: (): Reply => ok({ sessions: initial }),
    detail: (input: Input): Reply | Promise<Reply> =>
      ok({ session: initial.find(item => item.reviewId === input.reviewId) ?? null }),
    decide: (): Reply => ok({ ok: true, status: 200, message: "private acknowledgement" }),
  }
  const context = { server: "local", project: "demo" }
  let panel!: Panel
  let sync!: () => void
  let connected!: (value: boolean) => void
  const event = { Connect(fn: () => void) { sync = fn } }
  const store = (_: string, value: unknown) => ({
    Get: () => value, Set: (next: unknown) => { value = next }, Version: () => 0,
  })
  const services: Record<string, unknown> = {
    Server: {
      Connected: { Connect(fn: typeof connected) { connected = fn } },
      IsLive: () => true,
      async RpcAsync(_: string, method: string, input: Input) {
        if (method === "listSessions") return rpc.list()
        if (method === "getSession") return rpc.detail(input)
        if (method === "submitDecision") {
          posts.push(input)
          return rpc.decide()
        }
        throw new Error("Unexpected method")
      },
    },
    Servers: { Current: () => context.server, List: () => [{ key: context.server, state: "ready" }], Changed: event },
    Sessions: { Routed: () => ({ serverId: context.server, directory: "/demo", projectId: context.project }), RoutedChanged: event },
    Store: { Value: store, Memory: store }, Tabs: { Changed: event },
  }
  start({
    GetService: (name: string) => services[name],
    AddPanel: (p: Panel) => { panel = p },
    CreateEditor(text: string) {
      const editor = { Text: () => text, SetText: (value: string) => { text = value }, Version: () => 0 }
      editors.push(editor)
      return editor
    },
  })
  const render = async () => {
    await new Promise<void>(resolve => setImmediate(() => resolve()))
    buttons.clear()
    visible.length = 0
    panel.render({ Memo: (_, __, draw) => draw() })
    return visible.join("\n")
  }
  const press = (name: string) => {
    buttons.get(name)!.onPress()
    return render()
  }
  await render()
  return { context, sync, connected, render, press, rpc, posts, draft: editors[1] }
}

test("Refresh failures hide stale content and restore the draft only after verification", async () => {
  const { draft, rpc, posts, press, render } = await setup()
  const stale = buttons.get("Approve")!
  draft.SetText("my draft")
  const { list, detail } = rpc
  rpc.list = () => error(503)
  expect(await press("Refresh")).not.toMatch(/private error|my draft|# First|opaque-a/)
  expect(buttons.has("Approve")).toBe(false)
  expect(draft.Text()).toBe("my draft")
  rpc.list = () => ok({ sessions: [] })
  expect(await press("Refresh")).toContain("No compatible plans")
  rpc.list = list
  rpc.detail = () => { throw new Error("timeout: private error") }
  expect(await press("Refresh")).toContain("timed out")
  rpc.detail = detail
  expect(await press("Refresh")).toContain("my draft")
  stale.onPress()
  await render()
  expect(posts).toEqual([])
  rpc.detail = () => ok({ session: { ...plan, markdown: "# Revised" } })
  expect(await press("Refresh")).toContain("# Revised")
  expect(draft.Text()).toBe("")
})

test("a missing selection cannot transfer a draft to the remaining plan", async () => {
  const { press, draft, rpc, posts, render } = await setup([plan, second])
  const stale = buttons.get("Approve")!
  draft.SetText("my draft")
  const { list } = rpc
  rpc.list = () => ok({ sessions: [second] })
  expect(await press("Refresh")).not.toContain("my draft")
  expect(await press("Second plan")).toContain("# Second")
  expect(draft.Text()).toBe("")
  rpc.list = list
  await press("Refresh")
  await press("First plan")
  stale.onPress()
  await render()
  expect(posts).toEqual([])
  expect(draft.Text()).toBe("")
})

test("project/server A-B-A and disconnect clear suspended drafts and ignore late detail", async () => {
  for (const kind of ["project", "server", "disconnect"] as const) {
    const { draft, rpc, press, sync, context, connected, render } = await setup()
    draft.SetText("my draft")
    const { detail } = rpc
    let finish!: (value: Reply) => void
    rpc.detail = () => new Promise(resolve => { finish = resolve })
    await press("Refresh")
    rpc.detail = detail
    if (kind === "disconnect") {
      connected(false)
      expect(await render()).toContain("Connect to")
      connected(true)
    } else {
      const original = context[kind]
      context[kind] = "other"
      sync()
      context[kind] = original
      sync()
    }
    await render()
    finish(ok({ session: { ...plan, markdown: "stale" } }))
    expect(await render()).not.toMatch(/my draft|stale/)
    expect(draft.Text()).toBe("")
  }
})

test("denied permission and inactive bridge show safe recovery guidance", async () => {
  const { rpc, press } = await setup()
  rpc.list = () => error(403)
  const denied = await press("Refresh")
  expect(denied).toContain("server-rpc")
  expect(denied).not.toContain("private error")
  rpc.list = () => error(404)
  expect(await press("Refresh")).toContain("Restart OpenCode")
})

test("unsupported modes and incompatible details offer the original Plannotator only", async () => {
  const { rpc, render, press } = await setup(["review", "annotate", "archive"].map(mode => ({ ...plan, mode })))
  expect(await render()).toContain("original Plannotator")
  rpc.list = () => ok({ sessions: [plan] })
  rpc.detail = () => ok({ session: { ...plan, approvalNotesSupported: undefined } })
  expect(await press("Refresh")).not.toMatch(/opaque-a|# First|Done|Send feedback|Approve|Request changes/)
})

test("unsupported approval notes block approval but not changes; success survives refresh", async () => {
  const { draft, posts, press, rpc, render } = await setup([{ ...plan, approvalNotesSupported: false }])
  expect(buttons.get("Request changes")?.disabled).toBe(true)
  await press("Request changes")
  draft.SetText("my draft")
  await render()
  expect(buttons.get("Approve")?.disabled).toBe(true)
  await press("Approve")
  expect(posts).toEqual([])
  rpc.list = () => ok({ sessions: [] })
  const send = buttons.get("Request changes")!
  send.onPress()
  send.onPress()
  const result = await render()
  expect(result).toContain("Changes requested.")
  expect(result).not.toMatch(/opaque-a|private acknowledgement/)
  expect(draft.Text()).toBe("")
  expect(posts).toEqual([{ reviewId: plan.reviewId, port: plan.port, action: "deny", feedback: "my draft" }])
})

test("a decision on the first plan never appears above a different plan, even without a draft", async () => {
  for (const unknown of [false, true]) {
    const { rpc, press } = await setup([plan, second])
    if (unknown) rpc.decide = () => error(503)
    rpc.list = () => ok({ sessions: [second] })
    const notice = unknown ? "outcome unknown" : "Plan approved."
    expect(await press("Approve")).toContain(notice)
    const refreshed = await press("Refresh")
    expect(refreshed).toContain(notice)
    expect(refreshed).not.toContain("# Second")
    expect(buttons.has("Approve")).toBe(false)
    const selected = await press("Second plan")
    expect(selected).toContain("# Second")
    expect(selected).not.toContain(notice)
  }
})

test("submit preflight blocks a revised plan, failed checks and changed approval capabilities", async () => {
  const { draft, rpc, posts, press } = await setup()
  draft.SetText("my draft")
  const { detail } = rpc
  for (const reply of [error(503), ok({ session: null }), ok({ session: second }),
    ok({ session: { ...plan, markdown: "Revised" } }), ok({ session: { ...plan, approvalNotesSupported: false } })]) {
    rpc.detail = () => reply
    await press("Approve")
    expect(posts).toEqual([])
    expect(buttons.has("Approve")).toBe(false)
    rpc.detail = detail
    expect(await press("Refresh")).toContain("my draft")
  }
})

test("unknown decision outcomes never retry automatically; manual retry requires revalidation", async () => {
  for (const fail of [() => error(503), () => ok({ ok: false, status: 502 }), () => ok({}),
    () => { throw new Error("timeout") }]) {
    const { rpc, draft, posts, press } = await setup()
    draft.SetText("my draft")
    const { decide } = rpc
    rpc.decide = fail
    expect(await press("Approve")).toContain("outcome unknown")
    expect(buttons.has("Approve")).toBe(false)
    expect(await press("Refresh")).toContain("my draft")
    expect(posts).toHaveLength(1)
    rpc.decide = decide
    expect(await press("Approve")).toContain("Plan approved.")
    expect(buttons.has("Approve")).toBe(false)
    expect(posts).toHaveLength(2)
    expect(draft.Text()).toBe("")
  }
})

test("confirmed rejection, stale decision and ended session are not presented as success", async () => {
  for (const [status, message] of [[400, "rejected"], [409, "already sent"], [404, "ended"], [401, "server-rpc"]] as const) {
    const { rpc, press, draft } = await setup()
    draft.SetText("my draft")
    rpc.decide = () => ok({ ok: false, status, message: "private error" })
    const result = await press("Approve")
    expect(result).toContain(message)
    expect(result).not.toMatch(/private error|Plan approved|outcome unknown/)
    expect(draft.Text()).toBe("my draft")
  }
})
