# MCP apps calling their own server

An MCP app is the interactive `ui://` page an MCP server ships for one of its tools
([MCP Apps](https://modelcontextprotocol.io/extensions/apps), SEP-1865, stable spec version
`2026-01-26`, checked against `@modelcontextprotocol/ext-apps`' `AppBridge`). Ryco shows it in
the thread (see [the user guide](user/html-renders.md#mcp-apps)). This page covers how an app
reaches back to the server it came from: `tools/call` and `resources/read`.

## What an app may ask

- **Only its own server.** The app is named by its snapshot attachment on an assistant message
  of the thread (server, tool, `ui://` resource). That attachment fixes the one server the app
  may reach. A request does not name a server. Ryco never lets an app pick one.
- **`tools/call`** for a tool of that server whose `_meta.ui.visibility` includes `"app"`. A tool
  without `visibility` counts as `["model", "app"]`, as the spec says. A tool marked
  `["model"]` only, a tool of another server, and Ryco's own servers (Agent Control and other
  host servers) are refused.
- **`resources/read`** for `ui://` resources of that server. Other schemes are refused before
  they reach the node.
- **Not supported:** `resources/list` and `resources/templates/list`. The spec text lists only
  `tools/call` and `resources/read` for apps (the reference `AppBridge` also forwards the lists),
  and Claude Code has no control request that lists one server's resources. Ryco answers them
  with "method not found". It advertises `hostCapabilities.serverTools` and `serverResources`
  without `listChanged`, and only when the frame can reach the node (see below).

## Access mode

Every call is decided as the thread's agent would decide the same call. An app never gets more
than the agent could.

| Thread mode       | `tools/call`                                     | `resources/read` |
| ----------------- | ------------------------------------------------ | ---------------- |
| Full access       | runs                                             | runs             |
| Auto              | Claude's auto mode decides (allow, ask, or deny) | runs             |
| Auto-accept edits | Claude's permission rules: allow, ask, or deny   | asks             |
| Approval required | Claude's permission rules: allow, ask, or deny   | asks             |
| Plan              | refused (Claude refuses tool calls in plan mode) | asks             |

- A tool call is sent to Claude Code as `mcp_call` with `check_permissions: true`. Claude runs
  its own permission check for that tool: allow and deny rules, the permission mode, hooks.
  Where it would ask, it asks Ryco through `canUseTool`, like any agent tool. Where it denies,
  the call fails as refused. Without `check_permissions` support, Ryco does not send the call at
  all (fail closed).
- A resource read uses Ryco's rule for read-only MCP calls. It runs in full-access and auto
  mode and asks in every other mode. Claude Code's `mcp_read_resource` has no permission check
  of its own.
- An approval an app asks for appears in the same approval card as the agent's, with the line
  "Requested by the app _tool_ (_server_)" (web and mobile). It never offers "Always allow this
  session": an app's request should not grant the agent anything. The frame cannot answer it.
  Approval responses go through the normal `respondToRequest` path, which a frame cannot reach.
- Ryco tells an app's approvals apart from the agent's by `toolUseID`. An ask whose id is not
  an in-flight agent tool, for the same fully qualified tool and the same input (canonical JSON)
  as a running app call, belongs to that call.

## The frame

The sandbox is unchanged: the frame is `sandbox="allow-scripts allow-forms"` without
`allow-same-origin`,
and gets an opaque origin, the strict CSP (the hosted CSP applies to the `srcdoc` frame too) and
no credentials. The bridge (`apps/web/src/components/chat/mcpAppBridge.ts`) only accepts
`postMessage` traffic from the frame's own window, validates every request against the spec's
shape, and forwards it to the node with the web client's own connection. A frame never sees a
token or an RPC.

Limits, in `@ryco/shared/mcpAppCalls`:

- At most 4 calls running and 30 started per minute, per app (frame and node each count).
- Arguments at most 256 KiB of JSON. A result over 2 MiB is refused as too large.
- Calls start only after the app sent `ui/notifications/initialized`.
- `notifications/cancelled` from the app, the frame going away (reload, navigation, closing the
  thread, switching threads) or the bridge being torn down aborts the call. The client then
  sends `mcpApp.cancel`, which interrupts the call on the node and withdraws an approval it waits
  for.
- Only apps on an assistant message reach the node. The artifacts panel shows apps without
  server access. Hosted clients need the operator role.

## The node

```
frame ⇄ bridge (web) ─ mcpApp.call ─▶ McpAppCalls (server, loaded on first use)
                                        │  checks the app is on a message of the thread,
                                        │  records the call, bounds rate and size
                                        ▼
                         ProviderService.mcpAppRequest ─▶ the thread's live session
                                        ▼
                         ClaudeAdapter.mcpAppRequest ─▶ Claude Code: mcp_call / mcp_read_resource
```

- **No second connection.** The call goes through the MCP client the thread's Claude Code
  process already holds for that server, over the SDK's control channel (`Query.request`, the
  same path the SDK's own `readMcpResource` uses). Ryco copies no credentials and opens nothing
  new. A thread whose session is not running gets "Send a message to start it".
- **Claude Code capabilities.** Calls need `mcp_call_check_permissions_v1` and
  `mcp_call_result_not_for_model_v1` (so the result does not enter the model's context), along
  with the MCP tool-UI capabilities that apps already need. With `mcp_call_soft_error_result_v1`,
  a tool error comes back as a normal result with `isError`. A call times out after 10 minutes,
  a read after 30 seconds.
- **Other drivers** answer "This thread's provider cannot reach an app's MCP server". A driver
  joins by implementing `ProviderAdapterShape.mcpAppRequest`. It must:
  1. call the tool on its live MCP client for that server, through the same permission check
     and approval path as the agent's own call, setting `origin` on the `request.opened` event;
  2. keep the result out of the model's context;
  3. read only `ui://` resources;
  4. refuse what it cannot check.
     For Codex this needs an app-server request that calls an MCP tool with approval. OpenCode and
     ACP drivers need the same from their servers.

## Transcript and reconnects

- Each call is one `mcp-app.call` activity in the thread (id `mcp-app-call:<thread>:<call>`),
  written when it starts and rewritten when it ends: completed, failed with a reason (refused,
  declined, unavailable, rate limited, too large, interrupted), or completed with a tool error.
  The work log shows "App _tool_ (_server_) called _name_" or "read _uri_", with the arguments
  (cut at 4,000 characters) as detail. Results are not stored.
- `mcpApp.call` is a receipted RPC: a client replays it at most once after a reconnect, with the
  same call id. The started activity's command receipt is the persisted proof that the call ran.
  A replay while the call runs joins it. A replay within 5 minutes of its end gets the same
  outcome. A replay after the node restarted is refused as "interrupted", never run twice.
- A call nobody waits for any more (the client went away) keeps running for 15 seconds so a
  reconnecting frame can join it, then it is cancelled.

## Code

- Contracts: `@ryco/contracts/mcp-app-rpc` (RPCs and inputs) and
  `@ryco/contracts/mcp-app-call-error` (error and activity kind).
- Shared: `@ryco/shared/mcpAppCalls` (visibility, request parsing, limits, limiter).
- Server: `apps/server/src/mcpApps/` (deferred service and call runner),
  `apps/server/src/ws/mcpAppRpc.ts`, `ProviderService.mcpAppRequest`,
  `ClaudeAdapter.mcpApps.ts` (`callClaudeMcpAppTool`, `readClaudeMcpAppResource`).
- Web: `mcpAppBridge.ts`, `McpAppFrame.tsx`.
