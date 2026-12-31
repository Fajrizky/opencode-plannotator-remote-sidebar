# Contributing

Use Bun 1.4.4, Node.js 24 and npm. Start with a clean checkout:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run build
bun test --coverage
node scripts/verify-package.mjs --pack
bun run smoke:package
bun audit --prod
bun audit --audit-level=moderate
```

The GUI has host-specific types. Keep its typecheck separate from the server
and the Bun tests. When adding a runtime module, update the package allowlist
and its verification script. Do not remove a security check to make CI pass.

For bridge changes, compare against [Plannotator v0.29.56](https://github.com/backnotprop/plannotator/tree/v0.29.56/packages/server).
Add a failing regression using synthetic records, including a negative case
from another directory. Run `bun run test:plannotator` on a disposable POSIX
machine with that CLI installed. The check starts its own two listeners and
submits decisions to synthetic plans, not existing reviews.

For panel changes, check keyboard focus, the mobile drawer, long plans,
light and dark themes, disconnection, and stale responses. State which
checks used the real host and which used mocks. Never attach personal review
data or credentials. Follow [SECURITY.md](SECURITY.md) for sensitive reports.
