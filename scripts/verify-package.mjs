import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8"))
const manifest = readFileSync(resolve("gui/plugin.toml"), "utf8")
const initSrc = readFileSync(resolve("gui/init.ts"), "utf8")
const runtime = ["server/index.ts", "server/plannotator.ts", "gui/plugin.toml", "gui/init.ts", "gui/endpoint.ts", "gui/session-state.ts"]
const files = [...runtime, "README.md", "LICENSE", "SECURITY.md", "CHANGELOG.md"]
const sameFiles = (actual, expected) =>
  Array.isArray(actual) && actual.length === expected.length && expected.every(file => actual.includes(file))
const required = [
  ["package identity", pkg.name === "opencode-plannotator-remote-sidebar" && manifest.includes('id = "plannotator-remote-sidebar"')],
  ["release metadata", pkg.author === "defzky" && pkg.license === "MIT" && Boolean(pkg.description)],
  ["matching version", manifest.match(/^version = "([^"]+)"$/m)?.[1] === pkg.version && Boolean(pkg.version)],
  ["module entry", pkg.type === "module" && pkg.main === "./server/index.ts"],
  ["runtime files", runtime.every(file => existsSync(resolve(file)))],
  ["package allowlist", sameFiles(pkg.files, files)],
  ["server export", pkg.exports?.["."] === "./server/index.ts" && existsSync(resolve("server/index.ts"))],
  ["package export", pkg.exports?.["./gui-experimental"] === "./gui/plugin.toml"],
  ["GUI entry", manifest.includes('entry = "init.ts"')],
  ["GUI self-contained endpoint", !/["']\.\.\//.test(initSrc)],
  ["experimental contract", manifest.includes('contract = "1.23"')],
  ["endpoint storage", manifest.includes('name = "plannotator-https-url"')],
  ["minimal server-rpc capability", manifest.includes('capabilities = ["server-rpc"]')],
]
if (process.argv.includes("--pack")) {
  const [tarball] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--ignore-scripts", "--json"], { encoding: "utf8" }))
  required.push(["npm tarball contents", sameFiles(tarball.files.map(file => file.path), ["package.json", ...files])])
}
const failed = required.filter(([, ok]) => !ok)
for (const [name, ok] of required) console.log(`${ok ? "ok" : "FAIL"} ${name}`)
if (failed.length) process.exitCode = 1
