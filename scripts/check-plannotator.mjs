import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, watch } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const entry = resolve(process.argv[2] ?? "server/index.ts")
const plugin = (await import(pathToFileURL(entry).href)).default
const root = realpathSync(mkdtempSync(join(tmpdir(), "sidebar-integration-")))
const plan = "# Isolated sidebar test"

async function run(action) {
  const directory = join(root, action)
  const registry = join(directory, "sessions")
  mkdirSync(registry, { recursive: true })
  process.env.PLANNOTATOR_DATA_DIR = directory
  const watcher = watch(registry)
  const child = spawn("plannotator", ["opencode-plan"], {
    cwd: directory,
    env: {
      HOME: directory, PATH: process.env.PATH, TMPDIR: directory,
      PLANNOTATOR_DATA_DIR: directory, PLANNOTATOR_PORT: "0", PLANNOTATOR_REMOTE: "0",
      PLANNOTATOR_SKIP_BROWSER_OPEN: "1", PLANNOTATOR_BROWSER: "/usr/bin/true",
      PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9", PLANNOTATOR_AI: "disabled",
      PLANNOTATOR_SHARE: "disabled", PLANNOTATOR_READY_FILE: join(directory, "ready"),
    },
    stdio: ["pipe", "pipe", "ignore"], timeout: 25000,
  })
  const closed = once(child, "close")
  let output = ""
  child.stdout.on("data", chunk => { output += chunk })
  const timeout = AbortSignal.timeout(10000)
  try {
    const ready = new Promise((resolve, reject) => {
      timeout.addEventListener("abort", () => reject(new Error("No isolated registry entry")), { once: true })
      child.once("error", reject)
      child.once("close", () => reject(new Error("Listener exited before registration")))
      watcher.on("change", () => {
        let record
        try {
          record = JSON.parse(readFileSync(join(registry, `${child.pid}.json`), "utf8"))
        } catch { return }
        if (record.pid === child.pid && record.mode === "plan") resolve(record)
      })
    })
    child.stdin.end(JSON.stringify({ plan, timeoutSeconds: 18 }))
    const record = await ready
    const url = new URL(record.url)
    assert(["localhost", "127.0.0.1"].includes(url.hostname))
    assert.equal(Number(url.port), record.port)
    let rpc
    await plugin.setup({ location: { directory }, rpc: {
      async register(def, handlers) {
        assert.equal(def.id, "plannotator-remote-sidebar")
        rpc = handlers
      },
    } })
    const { sessions } = await rpc.listSessions({})
    assert.equal(sessions.length, 1, "Expected one isolated plan")
    const { reviewId, port } = sessions[0]
    assert.equal(port, record.port)
    const { session } = await rpc.getSession({ reviewId })
    assert.equal(session?.markdown, plan)
    const feedback = "Synthetic test feedback"
    const result = await rpc.submitDecision({ port, reviewId, action, feedback })
    assert.equal(result.ok, true, `No receipt: ${result.status}`)
    const [code] = await closed
    assert.equal(code, 0)
    const decision = JSON.parse(output.trim().split("\n").at(-1))
    assert.equal(decision.approved, action === "approve")
    assert.equal(decision.feedback, feedback)
    console.log(`ok: isolated Plannotator ${action}, feedback verified`)
  } finally {
    watcher.close()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed.catch(() => {})
  }
}

try {
  await run("approve")
  await run("deny")
} finally {
  rmSync(root, { recursive: true, force: true })
}
