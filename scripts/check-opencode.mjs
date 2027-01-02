import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { accessSync, constants } from "node:fs"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import net from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { randomBytes } from "node:crypto"
import { setTimeout as delay } from "node:timers/promises"

const root = await mkdtemp(join(tmpdir(), "plannotator-opencode-"))
const timeoutMs = 30000
const children = new Set()
const fixturePassword = randomBytes(32).toString("hex")
const cleanEnv = {
  PATH: [...new Set([...(process.env.PATH ?? "").split(":"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"])].filter(Boolean).join(":"),
  HOME: root,
  TMPDIR: root,
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_DATA_HOME: join(root, "data"),
  XDG_CACHE_HOME: join(root, "cache"),
  XDG_STATE_HOME: join(root, "state"),
  OPENCODE_SERVER_PASSWORD: fixturePassword,
  OPENCODE_DISABLE_MODELS_FETCH: "1",
  PLANNOTATOR_DATA_DIR: join(root, "registry"),
  PLANNOTATOR_RELAY_URL: "http://127.0.0.1:9",
  PLANNOTATOR_AI: "disabled",
  PLANNOTATOR_SHARE: "disabled",
  PLANNOTATOR_REMOTE: "0",
  PLANNOTATOR_PORT: "0",
  PLANNOTATOR_SKIP_BROWSER_OPEN: "1",
  PLANNOTATOR_BROWSER: "/usr/bin/true",
}

function executable(name) {
  for (const directory of cleanEnv.PATH.split(":")) {
    const candidate = join(directory, name)
    try {
      accessSync(candidate, constants.X_OK)
      return candidate
    } catch { /* try next PATH directory */ }
  }
  throw new Error(`Required executable not found on PATH: ${name}`)
}

function launch(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: options.cwd ?? root,
    env: { ...cleanEnv, ...options.env },
    stdio: ["pipe", "pipe", "pipe"],
  })
  children.add(child)
  return child
}

async function outputUntil(child, predicate, deadline) {
  let output = ""
  child.stdout.on("data", chunk => { output += chunk })
  child.stderr.on("data", chunk => { output += chunk })
  const end = once(child, "close").then(() => true)
  while (Date.now() < deadline) {
    if (predicate(output)) return output
    if (await Promise.race([delay(100).then(() => false), end])) {
      throw new Error(`Child exited before ready: ${output}`)
    }
  }
  throw new Error(`Timed out waiting for child readiness: ${output}`)
}

async function rpc(port, method, input) {
  const response = await fetch(`http://127.0.0.1:${port}/api/rpc/plannotator-remote-sidebar/${method}`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`opencode:${fixturePassword}`).toString("base64")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ input }),
    signal: AbortSignal.timeout(5000),
  })
  assert.equal(response.status, 200, `OpenCode RPC ${method} failed with HTTP ${response.status}`)
  return (await response.json()).output
}

try {
  await mkdir(cleanEnv.XDG_CONFIG_HOME + "/opencode", { recursive: true })
  await mkdir(cleanEnv.PLANNOTATOR_DATA_DIR, { recursive: true })
  const packed = spawnSync("npm", ["pack", "--ignore-scripts", "--silent", "--pack-destination", root], {
    cwd: resolve("."),
    env: cleanEnv,
    encoding: "utf8",
    timeout: 60000,
  })
  assert.equal(packed.status, 0, `npm pack failed: ${packed.stderr}`)
  const archive = packed.stdout.trim().split("\n").at(-1)
  assert.ok(archive?.endsWith(".tgz"), "npm pack did not return a tarball filename")
  const extract = spawnSync("tar", ["-xzf", join(root, archive), "-C", root], { encoding: "utf8" })
  assert.equal(extract.status, 0, `tar extraction failed: ${extract.stderr}`)
  const packageDir = join(root, "package")
  await writeFile(join(cleanEnv.XDG_CONFIG_HOME, "opencode", "opencode.jsonc"), JSON.stringify({ plugins: [packageDir] }))

  for (const action of ["approve", "deny"]) {
    const deadline = Date.now() + timeoutMs
    const workspace = join(root, action)
    await mkdir(workspace)
    const portServer = net.createServer()
    await new Promise((ok, fail) => portServer.once("error", fail).listen(0, "127.0.0.1", ok))
    const port = portServer.address().port
    await new Promise(ok => portServer.close(ok))
    const host = launch(executable("opencode"), ["--log-level", "debug", "serve", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: workspace })
    await outputUntil(host, text => text.includes(String(port)), deadline)
    const ownership = spawnSync("lsof", ["-nP", "-t", "-a", "-p", String(host.pid), `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" })
    assert.equal(ownership.status, 0, "Could not verify isolated OpenCode listener ownership")
    assert.ok(ownership.stdout.split(/\s+/).includes(String(host.pid)), "OpenCode child does not own the selected listener")
    const info = await fetch(`http://127.0.0.1:${port}/api/info`, {
      headers: { authorization: `Basic ${Buffer.from(`opencode:${fixturePassword}`).toString("base64")}` },
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(info.status, 200, "Authenticated OpenCode /api/info failed")
    const unauthenticated = await fetch(`http://127.0.0.1:${port}/api/info`, { signal: AbortSignal.timeout(5000) })
    assert.equal(unauthenticated.status, 401, "OpenCode server authentication was not enforced")
    const anonymousRpc = await fetch(`http://127.0.0.1:${port}/api/rpc/plannotator-remote-sidebar/listSessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: {} }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(anonymousRpc.status, 401, "Anonymous listSessions RPC was not rejected with HTTP 401")

    const initialDeadline = Math.min(deadline, Date.now() + 10000)
    let initial
    while (Date.now() < initialDeadline) {
      try {
        initial = await rpc(port, "listSessions", {})
        if (initial.sessions.length === 0) break
      } catch (error) {
        if (/HTTP 401|authentication/i.test(error.message)) throw new Error("OpenCode plugin RPC authentication failure")
      }
      await delay(150)
    }
    assert.deepEqual(initial?.sessions, [], "Expected an empty isolated session registry")

    const readyFile = join(workspace, "ready")
    const listener = launch(executable("plannotator"), ["opencode-plan"], {
      cwd: workspace,
      env: { PLANNOTATOR_READY_FILE: readyFile, PLANNOTATOR_DATA_DIR: join(root, "registry") },
    })
    let listenerStdout = ""
    let listenerStderr = ""
    listener.stdout.on("data", chunk => { listenerStdout += chunk })
    listener.stderr.on("data", chunk => { listenerStderr += chunk })
    const plan = `# Disposable host test: ${action}`
    listener.stdin.end(JSON.stringify({ plan, timeoutSeconds: 20 }))
    const registry = join(root, "registry", "sessions", `${listener.pid}.json`)
    while (Date.now() < deadline) {
      try {
        const record = JSON.parse(await readFile(registry, "utf8"))
        if (record.pid === listener.pid && record.mode === "plan") break
      } catch { /* wait for the real CLI to publish its registry record */ }
      if (listener.exitCode !== null) throw new Error(`Plannotator exited early: ${listenerStdout}\n${listenerStderr}`)
      await delay(100)
    }
    const sessions = await rpc(port, "listSessions", {})
    assert.equal(sessions.sessions.length, 1, "Expected one plan in the isolated workspace registry")
    const selected = sessions.sessions[0]
    assert.equal(selected.pid, listener.pid)
    assert.equal((await rpc(port, "getSession", { reviewId: selected.reviewId })).session.markdown, plan)
    const feedback = `Synthetic ${action} feedback`
    assert.equal((await rpc(port, "submitDecision", {
      port: selected.port, reviewId: selected.reviewId, action, feedback,
    })).ok, true)
    const [code] = await Promise.race([once(listener, "close"), delay(Math.max(1, deadline - Date.now())).then(() => { throw new Error("Plannotator decision timed out") })])
    assert.equal(code, 0, `Plannotator listener failed: ${listenerStdout}\n${listenerStderr}`)
    const result = listenerStdout.trim().split("\n").reverse().map(line => {
      try { return JSON.parse(line) } catch { return undefined }
    }).find(value => typeof value?.approved === "boolean" && typeof value?.feedback === "string")
    assert.ok(result, `Plannotator result JSON not found in stdout: ${listenerStdout}`)
    assert.equal(result.approved, action === "approve")
    assert.equal(result.feedback, feedback)
    console.log(`ok: packaged OpenCode RPC ${action} and CLI result verified`)
  }
} catch (error) {
  console.error(`OpenCode host integration failed: ${error.message}`)
  process.exitCode = 1
} finally {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM")
      await Promise.race([once(child, "close").catch(() => {}), delay(2000)])
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    }
  }
  await rm(root, { recursive: true, force: true })
}
