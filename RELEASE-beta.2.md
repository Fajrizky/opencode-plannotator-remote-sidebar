# Plannotator Remote Sidebar 0.3.0-beta.2 · 2027-01-02

For single-owner OpenCode servers only. The sidebar now discovers stock
Plannotator plans without a host-assigned review ID, rechecks the plan and
listener before submitting a decision, and preserves drafts across transient
RPC failures. Use Plannotator directly for non-plan reviews.

An isolated test with OpenCode 2.7.0 and Plannotator 0.29.56 confirmed that
authenticated RPC delivered approval and denial with feedback. Anonymous
requests to `/api/info` and the `listSessions` RPC returned HTTP 401.

All four panel checks passed on OpenCode Desktop 2.7.0 for macOS arm64
using Drive in headless mode with isolated profiles and Plannotator 0.29.56.
The checks covered two-project isolation, draft separation between reviews,
recovery after temporary registry unavailability interrupted a refresh,
and CLI approval and denial with exact notes. No cross-project leakage was
observed. No interactive window was tested.

**Known limitation:** An extra direct `listSessions` RPC probe with an explicit
`directory` returned a non-success response. The status code was not captured;
the cause is unknown.

---

## Operator checklist (not part of the release notes)

### Desktop Drive evidence (headless)

- [x] Each of two projects showed only its own plans.
- [x] Switching reviews did not transfer the draft.
- [x] After a temporary registry interruption during refresh, reselecting
  the unchanged plan restored the draft.
- [x] Plannotator CLI received both approval and denial with the exact notes.

### Release stops

- [x] CI passed on `eb48349`.
- [ ] Require passing CI on the final release commit before release.
- [x] Removed the SDK tooling dependency on `tar` 7. Local audit: no findings
  across 74 development packages. Repeat both audits on the release commit.
- [ ] Stop for shared or multi-owner deployments.
- [ ] Do not publish without explicit permission. Mark the GitHub release as
  a prerelease and use the npm `beta` tag, never `latest`.
