# Changelog

## 0.3.0-beta.1 (unreleased)

- Check the server entry against the OpenCode SDK and validate RPC inputs.
- Restrict session discovery and decisions to identifiable project reviews.
- Prevent feedback from carrying over to another review.
- Check frozen installs, tests, and package contents in CI.

This beta targets single-owner deployments. Older session records without
enough identity or project information may not be available in the panel.
Use the original Plannotator review if a session is missing.
