import { expect, mock, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import entry from "../server"

test("panel loads real RPC handlers and submits only the current review", async () => {
  const root = mkdtempSync(join(tmpdir(), "sidebar-panel-"))
  const previous = process.env.PLANNOTATOR_DATA_DIR
  const original = globalThis.fetch
  const posts: string[] = []
  const editors: any[] = []
  const buttons = new Map<string, any>()
  const event = { Connect() {} }
  const store = (_: string, value: unknown) => ({
    Get: () => value, Set: (next: unknown) => { value = next }, Version: () => 0,
  })
  let panel: any, handlers: any
  try {
    process.env.PLANNOTATOR_DATA_DIR = root
    mkdirSync(join(root, "sessions"))
    const reviews = ["plan", "review"].map((mode, i) => ({
      mode, cwd: root, reviewId: `pn-${i}`, label: mode, port: 51001 + i,
      startedAt: `2026-01-0${2 - i}`,
    }))
    for (const item of reviews) writeFileSync(join(root, "sessions", item.mode + ".json"), JSON.stringify(item))
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const target = new URL(url)
      const review = reviews.find(r => r.port === Number(target.port))!
      if (init?.method === "POST") {
        posts.push(target.pathname)
        return Response.json({ ok: true })
      }
      return Response.json({ reviewId: review.reviewId, plan: "# Test", diff: "+line" })
    }) as typeof fetch
    await entry.setup({ location: { directory: root }, rpc: { register(_: unknown, h: unknown) { handlers = h } } } as any)
    mock.module("@opencode/plugin", () => ({ default: { defineWindow: (fn: unknown) => fn } }))
    mock.module("@opencode/ui", () => ({
      col() {}, row() {}, text() {}, field() {}, markdown() {},
      button(props: any) { buttons.set(props.text.split(" · ")[0], props) },
    }))
    const services: any = {
      Server: { Connected: event, IsLive: () => true,
        RpcAsync: async (_: string, name: string, input: unknown) => ({ ok: true, json: await handlers[name](input) }) },
      Servers: { Current: () => "local", List: () => [{ key: "local", state: "ready" }], Changed: event },
      Sessions: { Routed: () => ({ serverId: "local", directory: root }), RoutedChanged: event },
      Store: { Value: store, Memory: store }, Tabs: { Changed: event },
    }
    const { default: start } = await import("../gui/init")
    start({
      GetService: (name: string) => services[name], AddPanel: (p: unknown) => { panel = p },
      CreateEditor(text: string) {
        const editor = { Text: () => text, SetText: (v: string) => { text = v }, Version: () => 0 }
        editors.push(editor)
        return editor
      },
    })
    const render = async () => {
      await new Promise(resolve => setImmediate(resolve))
      buttons.clear()
      panel.render({ Memo: (_: string, __: string, draw: () => void) => draw() })
    }
    await render()
    expect(buttons.has("Approve")).toBe(true)
    const stale = buttons.get("Approve")
    editors[1].SetText("private draft")
    buttons.get("review").onPress()
    await render()
    expect(editors[1].Text()).toBe("")
    stale.onPress()
    buttons.get("Done").onPress()
    await render()
    expect(posts).toEqual(["/api/done"])
  } finally {
    mock.restore()
    globalThis.fetch = original
    if (previous === undefined) delete process.env.PLANNOTATOR_DATA_DIR
    else process.env.PLANNOTATOR_DATA_DIR = previous
    rmSync(root, { recursive: true, force: true })
  }
})
