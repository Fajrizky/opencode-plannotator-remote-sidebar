# GitHub prerelease draft: 0.3.0-beta.2

For single-owner OpenCode servers only. The sidebar now discovers stock
Plannotator plans without a host-assigned review ID, rechecks the plan and
listener before submitting a decision, and preserves drafts across transient
RPC failures. Use Plannotator directly for non-plan reviews.

An isolated test with OpenCode 2.7.0 and Plannotator 0.29.56 confirmed that
authenticated RPC delivered approval and denial with feedback. Anonymous
requests to `/api/info` and the `listSessions` RPC returned HTTP 401.
The live GUI remains unverified.

---

## Operator checklist (not part of the release notes)

### Manual GUI checks

- [ ] Open two disposable projects with active plans. Each panel must show
  only its own project's plans.
- [ ] Switch between two reviews in one project. Notes must not transfer.
- [ ] Interrupt a refresh briefly, then reselect the same unchanged plan.
  Confirm the draft survives and no decision was submitted.
- [ ] Approve one plan and request changes on another with distinct feedback.
  Verify both decisions and their exact feedback in Plannotator.

### Release stops

- [ ] Hold if any GUI case fails or remains unverified.
- [x] Removed the SDK tooling dependency on `tar` 7. Local audit: no findings
  across 74 development packages. Repeat both audits on the release commit.
- [ ] Remote CI has not run for this candidate. Require a passing run before release.
- [ ] Stop for shared or multi-owner deployments.
- [ ] Do not publish without explicit permission. Mark the GitHub release as
  a prerelease and use the npm `beta` tag, never `latest`.
