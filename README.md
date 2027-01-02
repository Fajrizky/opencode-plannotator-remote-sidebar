# Plannotator Remote Sidebar

Read a Plannotator plan, approve it, or request changes from the OpenCode
session panel. The panel uses Server RPC, not a public URL or an iframe.

**0.3.0-beta.2 · 2027-01-02 · Single-owner servers only.** Anyone who can operate the panel may be
able to make review decisions. Read [Security](SECURITY.md) before installing.

| Component | Evidence for 0.3.0-beta.2 |
| --- | --- |
| Plannotator 0.29.56 `opencode-plan` | Packaged server handlers verified with disposable CLI plans, approval, rejection and feedback |
| In-process OpenCode registry | Synthetic tests only |
| OpenCode SDK 2.7.0, GUI contract 1.23 | Type checks and simulated panel interactions |
| OpenCode 2.7.0 host | Authenticated RPC delivered approval and denial with feedback. Anonymous requests to `/api/info` and `listSessions` returned HTTP 401 |
| OpenCode Desktop 2.7.0 on macOS arm64 | All four panel checks passed with Drive in headless mode, isolated profiles and Plannotator 0.29.56. No interactive window was tested |
| Diff, annotation, archive and goal setup | Use the original Plannotator interface |

Each of two projects showed only its own plans. Drafts did not transfer
between reviews, and the original draft survived a refresh interrupted by
temporary registry unavailability. The CLI received approval and denial
with the exact notes entered. No cross-project leakage was observed.

An extra direct `listSessions` RPC probe with an explicit `directory` returned
a non-success response. The status code was not captured; the cause is unknown.

## Install from source

Use Bun 1.4.4 and Node.js 24 with npm. The TypeScript entry points target
`@opencode/plugin` 2.7.0 and experimental GUI contract 1.23. Your OpenCode
build must support both server plugins and experimental GUI plugins.

The source tree includes the SDK declarations needed for type checking.
See `vendor/opencode-plugin/README.md` in the source checkout for verification
and update instructions.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build
bun run smoke:package
plugin_dir="$(mktemp -d)"
archive="$(npm pack --ignore-scripts --silent)"
tar -xzf "$archive" -C "$plugin_dir"
printf 'Plugin directory: %s/package\n' "$plugin_dir"
```

For a disposable workspace, merge the following into its `opencode.jsonc`.
Replace the example with the printed directory. Keep existing plugin entries.
For a persistent installation, first move the unpacked package out of temporary
storage. This example follows the [OpenCode 2.7.0 loader documentation](https://github.com/anomalyco/opencode/blob/v2.7.0/services/site/src/docs/content/plugins.mdx).

```json
{
  "plugins": ["/absolute/path/to/package"]
}
```

1. Point the loader at the directory, not `server/index.ts`. The same package
   exports `./gui-experimental` for compatible GUI hosts. Approve the project
   configuration, reload the host and check Settings > Extensions > Plugins.
2. Grant `server-rpc` to **Plannotator Remote Sidebar** in the GUI settings.
   Start Plannotator on the same machine and account as the OpenCode server.
   Both processes must see the same `~/.plannotator/sessions` directory or
   use the same `PLANNOTATOR_DATA_DIR` containing `sessions/`.
3. Open **Plannotator** in the session panel and select **Refresh**. Check
   the project and plan text. **Request changes** requires feedback. Approval
   notes are available only when the listener supports them.

## Troubleshooting

- **No compatible plans:** Start a plan in the exact directory opened in
  OpenCode. A shared folder name does not establish project identity. The
  plugin reads `sessions/` and `sessions/opencode/` and checks the listener's
  `projectRoot` and `serverSession`. Ambiguous records, registry files over
  64 KiB and plan responses over 4 MiB are skipped. Use Plannotator directly.
- **Permission denied:** Sign in to the intended server and check the plugin
  permission. Do not turn off server authentication.
- **Draft temporarily hidden:** Refresh and reselect the same unchanged plan.
  Switching plans or disconnecting clears the in-memory draft.
- **Decision not confirmed:** Check the original plan before retrying.
  The plugin never retries a decision automatically.

## Optional browser fallback

Choose **External HTTPS URL (optional)**, enter an authenticated proxy route
such as `https://review.example.org/`, and select **Open in browser**.
The URL is saved globally. Credentials, query strings, and fragments are
rejected. Never put secrets in the path. This opens the configured URL,
not necessarily the selected review.

## Verify before deployment

`bun run build` checks types, runs tests, and validates the package metadata.
Run `node scripts/verify-package.mjs --pack` to inspect the distribution.
With Plannotator 0.29.56 on `PATH` on macOS or Linux, run
`bun run test:plannotator` to exercise two temporary listeners without opening
a browser. This checks the handlers, not host authentication or GUI rendering.

On a local POSIX machine with Node.js 24, OpenCode 2.7.0, Plannotator
0.29.56 and `lsof` on `PATH`, optionally run `bun run test:opencode`. This packs and
extracts the current package, launches an authenticated OpenCode server and
real Plannotator CLI against temporary HOME/XDG/registry data, then exercises
empty registry, plan detail, approval and denial with feedback. It uses only
localhost and generated temporary fixtures; it does not open a browser or
depend on CI. The temporary server and CLI are cleaned up on completion.
This verifies host RPC/authentication but does **not** test the OpenCode GUI.

In a disposable workspace, open two test reviews and confirm that switching
reviews never transfers notes. Check that another project's reviews stay
hidden. Exercise approval and change requests with feedback on
separate disposable reviews. Verify each result in Plannotator. Disconnect
the server and revoke RPC permission to check that stale actions cannot be
submitted. Test the browser fallback separately if you use it.

## Uninstall

Remove only this package's entry from `plugins`, revoke its permissions and
reload OpenCode. Check that the panel is gone. Do not delete the Plannotator
registry or any review documents.

[Changelog](CHANGELOG.md) · [MIT license](LICENSE)
