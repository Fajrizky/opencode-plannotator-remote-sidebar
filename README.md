# Plannotator Remote Sidebar

Read a Plannotator plan or diff in an OpenCode session panel and send a
decision back to the review running on the server. The panel uses Server RPC.
It does not need a public Plannotator URL or an iframe.

**Beta for single-owner servers.** Anyone who can operate the panel may be
able to make review decisions. Read [Security](SECURITY.md) before installing.

## Install from source

Use Bun 1.4.4 and Node.js 24 with npm. The TypeScript entry points target
`@opencode/plugin` 2.6.7 and experimental GUI contract 1.23. Your OpenCode
build must support both server plugins and experimental GUI plugins.

```sh
bun install --frozen-lockfile
bun run build
npm pack --ignore-scripts
```

1. Unpack the tarball into a dedicated plugin directory. Register the
   package root (`server/index.ts`) with the OpenCode server plugin loader.
   The host must support TypeScript entries. Do not run the entry as a CLI.
2. Register `./gui-experimental` (`gui/plugin.toml`) with the GUI plugin
   loader. Keep the adjacent TypeScript files in place. Reload both hosts.
   The exact registration steps depend on your OpenCode build.
3. Grant `server-rpc` to **Plannotator Remote Sidebar** in the GUI settings.
   Start Plannotator on the same machine and account as the OpenCode server.
   Both processes must see the same `~/.plannotator/sessions` directory or
   use the same `PLANNOTATOR_DATA_DIR` containing `sessions/`.
4. Open **Plannotator** in the session panel and select **Refresh**. Check
   the project, review ID, and content before submitting. Add feedback to
   request changes. **Done** closes a review without sending draft notes.

## Bridge compatibility

The registry must contain a unique port and stable `reviewId`, plus an
absolute `cwd` or `project` matching the active OpenCode directory. A project
name alone is insufficient. The local `/api/plan` or `/api/diff` response
must include the same `reviewId` and nonempty `plan`, `rawPatch`, or `diff`
content. Decisions require HTTP 200 and `ok: true` or `success: true`.
If your Plannotator build omits these fields, use the original review.
Check its status before retrying any unconfirmed submission.

## Optional browser fallback

Choose **External HTTPS URL (optional)**, enter an authenticated proxy route
such as `https://review.example.org/`, and select **Open in browser**.
The URL is saved globally. Credentials, query strings, and fragments are
rejected. Never put secrets in the path. This opens the configured URL,
not necessarily the selected review.

## Verify before deployment

`bun run build` checks types, runs tests, and validates the package metadata.
Run `node scripts/verify-package.mjs --pack` to inspect the distribution.
Automated tests do not establish compatibility with a live host.

In a disposable workspace, open two test reviews and confirm that switching
reviews never transfers notes. Check that another project's reviews stay
hidden. Exercise approval, change requests, feedback, and completion on
separate disposable reviews. Verify each result in Plannotator. Disconnect
the server and revoke RPC permission to check that stale actions cannot be
submitted. Test the browser fallback separately if you use it.

[Changelog](CHANGELOG.md) · [MIT license](LICENSE)
