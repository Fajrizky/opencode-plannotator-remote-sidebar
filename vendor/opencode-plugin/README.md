# OpenCode plugin types

These are unmodified type-checking inputs from [`@opencode/plugin@2.7.0`](https://www.npmjs.com/package/@opencode/plugin/v/2.7.0).
The [MIT license](https://github.com/anomalyco/opencode/blob/v2.7.0/LICENSE)
is copied from the upstream release tag. No runtime code is vendored.

The declarations are the plugin files listed by `tsc --listFilesOnly -p server`
and `tsc --listFilesOnly -p gui` with the original npm dependency installed,
plus the GUI base tsconfig. `server-types/` corresponds to upstream `dist/`
(ignored by this repository); all paths below it are unchanged. The GUI
directory keeps its original name and relative paths.

For an SDK update, use a disposable checkout with the new official SDK
installed. Restore the GUI `extends` to `@opencode/plugin/gui-experimental/tsconfig.json`
and remove the server's `@opencode/plugin` path mapping in that checkout.
Collect both file lists again. Replace the two declaration directories with
the files from the new archive, refresh the license, version and integrity
below, and align external type dependencies. Compare both compiler lists
after mapping the vendor paths back to the SDK paths. Run the build, audits
and package tests before accepting the update.

To verify the npm SHA-512 integrity, every copied file and the license from
the repository root, run in Bash:

```bash
set -eu
vendor="$PWD/vendor/opencode-plugin"
tmp=$(mktemp -d)
cd "$tmp"
npm pack --ignore-scripts @opencode/plugin@2.7.0
archive=opencode-plugin-2.7.0.tgz
integrity='sha512-zgE0jCb7Rh9qEGR8qitduji+vBrqSHzhl0JOHwuA0I4gVx2O19eQshxBUuEnVN8fCHvHj4cycDRw6xNWUmFOAg=='
test "sha512-$(openssl dgst -sha512 -binary "$archive" | openssl base64 -A)" = "$integrity"
tar -xzf "$archive"
curl -fsSL https://raw.githubusercontent.com/anomalyco/opencode/v2.7.0/LICENSE -o LICENSE
cmp LICENSE "$vendor/LICENSE"
cd "$vendor"
find server-types gui-experimental -type f > "$tmp/files"
while IFS= read -r file; do
  cmp "$file" "$tmp/package/${file/#server-types\//dist/}"
done < "$tmp/files"
```
