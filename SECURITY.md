# Security policy

## Supported configuration

Use the latest beta with one trusted owner per OpenCode server account.
Do not share the account, the session registry, or write access to the
registry with other users. Project filtering is not tenant isolation.

The server reads local Plannotator session metadata and contacts local
review listeners. The panel receives review text and paths over OpenCode
RPC. Treat access to the panel as permission to read reviews and make
decisions. Protect OpenCode with authentication and encrypted transport.
Keep Plannotator listeners on loopback. Never expose them directly.

The browser fallback stores its URL in global plugin state. Use a trusted
HTTPS route without secrets, including in the path. Enforce authentication
at the proxy. The plugin does not manage the proxy or its credentials.

If a decision times out, check the original review before retrying. A lost
response does not mean the server rejected the decision.

## Reporting

Use the repository's private vulnerability reporting channel if available.
Otherwise ask the maintainer for a private contact route without posting
details publicly. Include the plugin and host versions, expected behavior,
and a reproduction using synthetic data. Omit credentials, review contents,
local paths, registry files, and private URLs.
