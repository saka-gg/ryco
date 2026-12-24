# Selected-thread content pilot (unmounted)

This is separate from the selected-status probe. The node-side adapter takes a current
server-owned, locally approved consent with scope `ryco:thread:read` and purpose
`visible-thread-content`, an immutable enrolled account/node/connector-client/grant identity
and one project/thread binding. Callers supply no target coordinates. No route, node enrollment,
provider credentials, live accounts, E2EE recipient, authentication callback or deployment
is configured by this draft.

- Timeline: uses the existing node projector and stable before-cursor. User/assistant message
  text and timestamps only; no system messages, attachments, queued prompts, diffs, checkpoints,
  summaries or host data. A fresh request can poll the newest row; live push/long-lived stream
  and a gap-free incremental catch-up cursor are not wired. Older rows and message chunks remain
  accessible through opaque, single-use grant-local/collection-local continuations. A replaced
  recent item fails closed and the caller can restart the newest read.
- Tool rows: the first supported case is a Codex completed MCP result with individually
  allowlisted exact `server:tool` identity and text-only display blocks. Raw data,
  tool inputs, linked/underlying resources, command output, structured fields and all other
  providers, activity formats and tools are withheld. The fixture runs the real Codex notification
  mapper and ingestion activity preparation before the node projector. This grants no tool execution.
- Authorization: check exact current consent and visibility before/after projection, and
  immediately before delivery (`confirmDelivery`). Observed revoke/expiry/replacement invalidates
  this reader and clears its cursor handles. At most one read in flight per reader and 32 cursor
  handles; no content is retained by the adapter. Node and eventually Hub egress must bind the
  actual authenticated, consented recipient and must not cache content.
- Limits: serialized responses at most 28 KB; large rendered texts span 4,000 UTF-16-character
  pages without splitting surrogate pairs (above 512,000 source characters, refuse rather than
  partially disclose). Known token/credential forms are redacted; arbitrary sensitive prose cannot
  be proved absent by pattern redaction. Before enabling for real accounts, add an owner preview/
  confirmation for disclosed tool-result scopes, bound the database text read before allocation,
  and qualify the exact hosted OAuth + enrolled node + end recipient flow with two disposable accounts.
