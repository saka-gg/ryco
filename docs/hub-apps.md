# Connected apps

Connected apps let an assistant outside Ryco work with your devices: ask ChatGPT, Claude or Cursor to
"start a thread for this in the Ryco project on my MacBook, with Fable 5.2 on high, in a new
worktree", then ask it later how that is going. You add one address, your Hub's, to the assistant
once. Every device linked to your Hub account is behind it, and you decide on the Hub what each app
may do and where.

## For the user

1. On the Hub, open **Apps** and copy the address, `https://<hub>/mcp`. The page has an **Add to**
   shortcut or the exact steps for each assistant.
2. Add it to the assistant as a custom MCP server or connector that signs in with OAuth. There is no
   client id or secret to fill in.
3. The assistant opens the Hub. Sign in, choose what it may do and on which devices, and approve.
4. Turn connected apps on for each device that should take part: on the Hub's home page, or in Ryco
   on that device under **Settings → Agent Control → Connected apps**.

An assistant without OAuth uses an **access token** instead: create one on the Apps page and send it
as `Authorization: Bearer <token>` to the same address.

### What you decide

| On the Hub, for each app |                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| Devices                  | Every device, or the ones you pick                                                          |
| Projects                 | Every project on a device, or the ones you pick                                             |
| See projects             | Projects, agents and models (`projects:read`)                                               |
| Read threads             | List, read, search and wait for threads (`threads:read`)                                    |
| Read code changes        | The diff a thread made (`changes:read`)                                                     |
| Run threads              | Start, message, stop, rename and archive (`threads:write`)                                  |
| Manage projects          | Add a project, change its name and default model (`projects:write`)                         |
| Threads run with         | The most a thread may do without asking: Supervised, Auto-accept edits, Auto or Full access |
| Approval                 | Run at once, or ask you in Ryco on the device first                                         |

| On each device   |                                                                   |
| ---------------- | ----------------------------------------------------------------- |
| Connected apps   | Off until you turn it on there                                    |
| Threads run with | A ceiling for every app on this device                            |
| Ask me first     | Every change an app asks for waits for you, whatever the Hub says |

A change on the Hub applies to the app's next request; **Disconnect** ends it at once. A device's own
settings always win. Adding a project always waits for you on the device, since it opens another
folder to agents.

### What the Hub sees

Ryco's own apps reach a device through a channel the Hub cannot read, when both ends support it.
Connected apps cannot: the assistant talks to the Hub, so the Hub reads each request and answer while
it passes them on, and the assistant's provider receives them. The Hub keeps none of it. For each
request it records the tool, the device, the time and whether it worked, for 30 days, shown on the
app's page.

## Tools

One server, `<hub>/mcp`, with the same tools for every device. The Hub names a thread by a handle that
includes its device, so an assistant passes one value around.

| Tool               | Needs            |                                                         |
| ------------------ | ---------------- | ------------------------------------------------------- |
| `list_devices`     | (any)            | Devices this app may use, and whether each is reachable |
| `list_projects`    | `projects:read`  | Projects on one device or all of them                   |
| `list_models`      | `projects:read`  | Agents, models and effort levels on a device            |
| `list_threads`     | `threads:read`   | Threads, newest first                                   |
| `read_thread`      | `threads:read`   | A thread and its messages                               |
| `search_threads`   | `threads:read`   | Search what was said                                    |
| `wait_for_threads` | `threads:read`   | Hold up to 45 seconds until one stops working           |
| `read_changes`     | `changes:read`   | The code a thread changed                               |
| `start_thread`     | `threads:write`  | Start work in a project                                 |
| `send_message`     | `threads:write`  | Follow up, or steer the running turn                    |
| `stop_thread`      | `threads:write`  | Stop the running turn                                   |
| `update_thread`    | `threads:write`  | Rename, archive or restore, change model                |
| `check_request`    | `threads:write`  | How a change that waited for approval went              |
| `add_project`      | `projects:write` | Add a folder on a device as a project                   |
| `update_project`   | `projects:write` | Rename a project, set its default model                 |

Devices, projects and models are matched the way people say them: "macbook m5" finds "Sara's MacBook
Pro M5", "fable 5.2" finds the model whose name that is. A device can be left out when only one fits.
When several fit, the tool answers with the choices and starts nothing.

`tools/list` only shows what the app may use now.

## How it works

The wire contracts are `@ryco/contracts/hub-apps` (access, the Hub's account API) and
`@ryco/contracts/hub-app-calls` (Hub to node).

```text
assistant ──HTTPS, OAuth──▶ Hub /mcp ──node.hub-apps.call (relay socket)──▶ node
                                 ◀──POST /api/node/hub-apps/results───────
```

**Hub.** The MCP server and its OAuth authorization server. It checks the token, the app's access and
the account's current reach to the device on every request, finds the device, sends the request down
that node's relay connection and holds the assistant's request open for the answer. Nothing is queued:
an offline device answers at once that it is offline. Requests and answers live in memory only.

**Node.** Takes a request only while its owner has connected apps on, and works with the lower of the
Hub's access and its own ceilings. Each app is an external integration of Agent Control
([agent-control.md](agent-control.md)), created from its first request and named after it: the same
project scope, rate limit, task limit, audit and validated, idempotent action plans as a standalone
integration, and the owner can block one here whatever the Hub says. Two things differ from a
standalone integration: it has no credential on the node, and with approvals `none` its routine
changes (start, message, stop, rename, archive) run without a proposal waiting. Raising a runtime
mode beyond the ceiling is refused. Adding a project always waits.

**Trust.** The Hub's word alone starts work on a node here, which nothing else on a node allows. That
is why it is off until the owner turns it on from the node itself, or from a signed-in owner session
on it, and why the ceilings are the node's. The setting (`hubApps`) belongs to one device: shared
device settings never carry it to another.

**Compatibility.** The node lists the `hub-apps` relay feature; a Hub that serves apps acknowledges it
in `ready`, and only then does the node send its policy ([relay-protocol.md](relay-protocol.md)). A
node that predates it shows as "update Ryco" on the Hub. A node answers `unsupported` to an operation
it does not know.

**Limits.** 192 KiB per request, 512 KiB per answer, 16 requests at once per device, 55 seconds per
request. A change carries a request id, so a retry after a lost answer never does it twice.
