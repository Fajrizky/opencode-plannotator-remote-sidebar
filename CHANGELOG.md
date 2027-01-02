# Changelog

## 0.3.0-beta.2 (2027-01-02)

- Discover stock Plannotator plans without requiring a host-assigned review ID.
- Recheck the selected plan and listener before approval or rejection.
- Keep drafts through transient RPC failures and distinguish uncertain outcomes.
- Limit discovery to six simultaneous probes per scan and bound response sizes.
- Typecheck tests, exercise the packed plugin and audit development dependencies.
- Use the official OpenCode 2.7.0 declarations without installing the SDK's
  archive tooling. The host still supplies the runtime modules.
- Test the packed plugin against an isolated, authenticated OpenCode host and
  real Plannotator CLI, including approval and denial with feedback.
- Passed four panel checks with OpenCode Desktop 2.7.0 on macOS arm64,
  Drive in headless mode, isolated profiles and Plannotator 0.29.56:
  two-project isolation, no draft transfer between reviews, draft recovery
  after temporary registry unavailability interrupted a refresh, and CLI
  approval and denial with exact notes. No cross-project leakage was observed.
  No interactive window was tested.

**Known limitation:** An extra direct `listSessions` RPC probe with an explicit
`directory` returned a non-success response. The status code was not captured;
the cause is unknown.

**Compatibility change:** the sidebar only submits decisions for verified
plans. Use single-owner servers only. Open diff reviews, annotations and
archives in Plannotator itself.

## 0.3.0-beta.1 (unreleased)

- Check the server entry against the OpenCode SDK and validate RPC inputs.
- Restrict session discovery and decisions to identifiable project reviews.
- Prevent feedback from carrying over to another review.
- Check frozen installs, tests, and package contents in CI.

This beta targets single-owner deployments. Older session records without
enough identity or project information may not be available in the panel.
Use the original Plannotator review if a session is missing.
