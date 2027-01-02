# Security policy

## Supported configuration

Use one trusted owner per OpenCode server account.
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
response does not mean the server rejected the decision. The bridge binds a
selection to the directory, registry record, listener, plan text and revision.
It sends the listener identity and any advertised revision on submission.
For static plans without revision support, rechecking content cannot guarantee
atomic protection against a concurrent edit. Use the original interface for
mutable plans when the listener cannot enforce a revision.

Development uses pinned OpenCode declarations instead of installing the full
plugin SDK and its archive tooling. Verify the declarations against the
official npm archive before updating them. They are not in the plugin tarball.
No runtime packages are declared. Audit the OpenCode host and Plannotator
separately.

## Reporting

Private vulnerability reporting is not currently enabled. Open a
[contact request](https://github.com/Fajrizky/opencode-plannotator-remote-sidebar/issues/new)
asking the maintainer for a private channel. Do not post details publicly.
In private, include the plugin and host versions, expected behavior,
and a reproduction using synthetic data. Omit credentials, review contents,
local paths, registry files, and private URLs.
