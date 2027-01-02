#!/usr/bin/env bash
set -euo pipefail

consumer=$(mktemp -d "${TMPDIR:-/tmp}/sidebar-consumer.XXXXXXXX")
trap 'rm -r -- "$consumer"' EXIT
npm pack --ignore-scripts --pack-destination "$consumer" --silent
cd "$consumer"
printf '{"private":true}\n' > package.json
npm install --offline --ignore-scripts --no-audit --no-fund ./*.tgz
bun --no-install -e '
  import assert from "node:assert/strict"
  import plugin from "opencode-plannotator-remote-sidebar"
  assert.equal(plugin.id, "plannotator-remote-sidebar")
  let registered
  await plugin.setup({
    location: { directory: process.cwd() },
    rpc: { register(definition, handlers) {
      assert.equal(definition.id, plugin.id)
      registered = handlers
    } },
  })
  for (const method of ["listSessions", "getSession", "submitDecision"]) {
    assert.equal(typeof registered[method], "function")
  }
  const manifest = import.meta.resolve("opencode-plannotator-remote-sidebar/gui-experimental")
  assert.match(await Bun.file(new URL(manifest)).text(), /^entry = "init.ts"$/m)
  assert.ok(await Bun.file(new URL("init.ts", manifest)).exists())
'
