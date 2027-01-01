# Connected apps: the queue, events and commands

Status: proposed (2026-12-31)

## Goal

An assistant outside Ryco (Claude, ChatGPT, Codex, any app on `<hub>/mcp`, see
[hub-apps.md](../hub-apps.md)) can:

1. **Queue:** see what waits in a thread's follow-up queue before it sends, and take messages out.
2. **Events:** hear from Ryco when a thread finishes or needs its person, without asking again and
   again.
3. **Commands:** run a shell command on a device, `ssh` included.

Agents running inside Ryco have all three already (`ryco_queue_*`, automatic wakes,
`ryco_terminal`). They stay as they are.

The three ship in this order, each on its own. 1 is small and safe. 2 needs most of its work on the
Hub. 3 carries the most risk.

## Decisions to make

| #   | Question                                          | Proposed                                                                                                   |
| --- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1   | May an app remove messages **you** queued?        | Only with a new permission, off by default. Its own messages it may always remove, with `threads:write`.   |
| 2   | What does an event say?                           | Which thread, its title, what happened and when. Never message text; the app reads that with `read_thread` |
| 3   | May an app run commands, and do you approve each? | A new permission and a new switch on each device, both off. The device chooses "ask each time" or "run"    |
| 4   | May command output pass through the Hub?          | Yes, once 3 is on, and the switch says so. Today no terminal output leaves a device this way               |

## Shared groundwork

**Telling the Hub what a node knows.** `HubAppPermission` is a closed list inside every
`HubAppCall`. A Hub that sent a new permission to today's nodes would have _every_ request of that
app refused as unreadable, not only the new ones. So, before any permission is added:

- `node.hub-apps.policy` gains an optional `operations` (the operations this node answers) and
  `permissions` (the permissions it can read). Without them, the Hub assumes exactly today's lists.
- The node adds the new fields only after `ready` acknowledged a new relay feature,
  `hub-apps-operations`; an older Hub gets the frame it knows.
- The Hub leaves out of a call every permission that node did not name, and answers "update Ryco on
  this device" itself for an operation the node did not name.
- Hub account API: the desktop app has its own release and decodes `HubAppsOverview`. Permissions it
  does not know must be shown as "unknown, update Ryco" and sent back unchanged, not fail the page.
  This tolerance ships one release before the first new permission.

**A person's view of it.** Each new permission needs its switch in `HubAppAccessEditor.tsx`, what it
needs in `hubAppAccess.logic.ts` (`NEEDS`), and words in the `en` and `de` catalogs. None joins
`DEFAULT_HUB_APP_ACCESS`; an app connected today gains nothing by itself.

## 1. The queue

### Tools

| Tool           | Change                                                                                                                                                                       |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_thread`  | First page also returns `queue`: why it waits, if it does, and its messages in order (id, text, who queued it, whether it is this app's, state, time)                        |
| `list_threads` | `queued`: how many messages wait                                                                                                                                             |
| `send_message` | A queued message's answer says how many messages are ahead of it                                                                                                             |
| `clear_queue`  | New. `messages`: the ids to remove; left out, all of this app's own. `everyone: true`: the person's and other agents' too, needs the new permission. Answers what it removed |

An older node answers `read_thread` without `queue`. The Hub passes that on as "this device cannot
say", never as an empty queue.

### On the node

- **Who queued it.** An app's queued message has `author: "agent"` and no owner today: only an agent
  in a chat is recorded (`queuedBy`). `QueuedFollowUp`, `thread.queue.add`, `.edit` and `.remove` gain
  `queuedByIntegration`, server-only like `queuedBy` (stripped from every client command), set in
  `AgentControlExecution` from the proposal's principal. The queue row stores its entry as JSON, so
  there is no migration.
- An entry a person edits becomes theirs, as it does for agents. An entry queued before the update
  has no owner and counts as someone else's.
- **Removing.** A new plan kind, `removeQueued` (thread, ids, `scope: "own" | "everyone"`), through the
  same validated, idempotent path as `stop_thread`: runs at once with approvals `none`, else waits.
  The decider checks ownership again, so a change between the read and the removal cannot slip
  through. A message already being steered into a turn stays. One that was sent meanwhile is reported
  as gone; the rest are still removed.
- Like stopping, it works on threads that run above the app's ceiling (`reachesAnyRuntimeMode`): it
  gives the agent nothing to do.
- Queue text goes through the same redaction as `ryco_queue_list` (`toMcpFollowUpQueue`), and counts
  toward the answer's text budget.
- The chat gets a note, "ChatGPT removed 2 queued messages" (`integrationRecorder.ts`).
- New permission `queue:write`, "Remove your queued messages", for `everyone`. It needs `threads:write`.

The directly paired MCP server (`ExternalMcp`) shows the queue in `ryco_read_thread` already. It
stays approval-only and gets no clear tool here.

### Tests

Ownership per app, per chat and per link; a person's edit; a steering entry; a retry of the same
request id; an app limited to other projects; an old node behind a new Hub and the reverse.

## 2. Events

### What each client can use today

| Client                    | MCP Events          | What that means                                                                                           |
| ------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------- |
| Claude Code               | Poll, push (beta)   | A local terminal session, signed in on Pro, Max or Ultra, with the Hub added directly, not as a connector |
| ChatGPT                   | Webhook             | Eligible cloud chats; follows an earlier draft of the spec                                                |
| Claude (web, desktop)     | Not listed          | Keeps `wait_for_threads`                                                                                  |
| Codex (CLI, IDE, desktop) | Not for own servers | Keeps `wait_for_threads`, or runs inside Ryco, where wakes work                                           |

Sources: the MCP repository's
[client matrix](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/extensions/client-matrix.mdx),
[Claude Code's MCP page](https://code.claude.com/docs/en/mcp#mcp-events), and Codex's source on
2026-12-28, where `events/stream` is wired to OpenAI's own apps server only.

`wait_for_threads` stays for everyone and is not deprecated.

### The events

The [Events extension](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/3415-events-extension.md)
(`io.modelcontextprotocol/events`, final, the extension in beta), three types, all under `threads:read`:

| Event              | When                                                                   |
| ------------------ | ---------------------------------------------------------------------- |
| `thread.finished`  | A thread stopped working: completed, failed or stopped                 |
| `thread.needs_you` | It waits for an approval, an answer, a plan decision or a held queue   |
| `request.decided`  | A change this app asked for was approved, declined, expired or is done |

- **Arguments:** `thread`, or `project` with `device`, or `startedByMe` with `device`. One
  subscription is about one device, so a position in it is one number.
- **Payload:** the thread's handle, title, project, status, `turnId` and time. The title is a
  person's or an agent's words: the description tells the client to treat it as data.
- **`eventId`:** thread, turn and kind, so a repeated event is recognized.

### Hub and node

```text
app ──events/stream or events/subscribe──▶ Hub ──node.hub-apps.watch──▶ node
app ◀──notification or signed webhook────── Hub ◀──node.hub-apps.event── node
```

- **`node.hub-apps.watch`** (Hub to node): the complete list of what apps watch on this node, each with
  its connection and access. It is sent on connect and on every change and replaces the last one, so a
  reconnect needs no other repair. An empty list costs the node nothing.
- **`node.hub-apps.event`** (node to Hub): one event for one watch. Both frames come with a new relay
  feature, `hub-app-events`, and are never sent to an end that did not name it.
- **The node decides.** A thread event is a change of `threadStatus` (`hubAppViews.ts`), the rule
  `wait_for_threads` answers by, so the two always agree, a held queue included. It is not the push
  alerts' projector: that one keeps quiet about snoozed, hidden and settled threads, and an app that
  watches one must still hear it finished. Threads are read again on domain events, with a short
  debounce as push alerts do; `request.decided` comes from the proposal events. Before each event the
  node checks the app again: connected apps on, app not blocked, project still allowed, thread not
  temporary. Losing access ends the watch.
- **After a gap.** An app that waits for "finished" must not miss it. The cursor is the node's event
  sequence. When a watch starts with an older one, the node compares each watched thread's current
  state with it and tells only the latest change per thread, marked `truncated`. Nothing extra is
  stored.
- **The Hub stores no content.** Events live in memory until delivered or given up. A webhook
  subscription (callback address, secret, end time) must outlive a Hub restart, so that is stored,
  encrypted, and removed with the app.

### On the Hub

The Hub is another repository. Its part:

- Serve protocol revision `2026-07-28` beside the present one: the extension needs it.
- `events/list` with only what the app may use; `events/stream` and `events/poll` for Claude Code;
  `events/subscribe` and `events/unsubscribe` for ChatGPT.
- Webhooks: `https` only, no private or local addresses and no redirects, the challenge before the
  first delivery, Standard Webhooks signatures, bounded retries.
- Limits per app: 20 subscriptions, 60 events an hour, several changes of one thread within a second
  told once. Two agents that answer each other's events would otherwise never stop.
- The app's page lists its subscriptions, each with **Stop**. The activity list records deliveries,
  not contents.

**Check first:** ChatGPT is reported to want `webhook-id` equal to `eventId`, which the final
specification forbids. Read OpenAI's
[MCP Events page](https://developers.openai.com/plugins/build/mcp-events) and test against a real
ChatGPT before building the webhook half. If it still differs, that difference stays in one adapter
for recognized ChatGPT connections.

### Steps

1. Node: the two frames, the watch runtime, its tests with a fake Hub: a snoozed and a hidden thread,
   a reconnect with a gap, access lost while watching.
2. Hub: `events/list`, `stream` and `poll`. Try with Claude Code.
3. Hub: webhooks. Try with ChatGPT.

## 3. Commands

### Tools

| Tool           |                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| `run_command`  | Runs one command in a thread's checkout; waits up to 45 seconds; answers output, exit code or "still running" |
| `read_command` | The rest of the output, or how it goes on                                                                     |
| `stop_command` | Ctrl+C                                                                                                        |

A command belongs to a thread: that gives it a folder, a project the app must be allowed, and a place
where its person sees it. There is no free shell on the device and no "send keys".

**SSH** needs no tool of its own: `ssh build-box 'systemctl status app'` works when that device's own
`ssh` does without asking anything. Ryco never takes, stores or passes on an SSH key or password. A
command that stops at a hidden prompt answers "waiting for a password: enter it in Ryco"; the app
cannot type it.

### On the node

- Reuses the terminal layer behind `ryco_terminal` (`AgentTerminals`, shell marks, the checked
  `agentWrite`). The command runs in a terminal of the app's own in that thread (`app-<n>`), visible in
  the drawer under the app's name, where the person can stop it. An app reaches only terminals it
  opened. The shared parts of `Mcp/terminalTools.ts` move to a module both use.
- A new plan kind, `runCommand` (thread, command). The approval card shows the exact command and
  folder. **A command is never run twice:** a retry finds the first by its request id, and one that a
  restart cut off is reported as unknown, not run again.
- Output is cut and redacted like `ryco_terminal`'s, and never logged or stored in the request. The
  request keeps the command's text, since that is what was approved.

### Who may

All of these, checked again right before it runs:

1. The Hub gives the app the new permission `commands:run` (off by default, needs `threads:write`).
2. The device's **Connected apps → Commands** is not **Off**. **Off** is the default; **Ask me each
   time**; **Run at once**.
3. To run at once, approvals are `none` on both sides **and** the app's and the device's ceilings are
   Full access. Otherwise it asks. An app with Full access can already start a thread that runs any
   command, so running at once gives it nothing it lacked. Below that it would.
4. The account is not a viewer on that device, and the project is allowed.

The switch says in plain words that the command and its output pass through the Hub and go to the
assistant's provider. Redaction catches the secrets Ryco recognizes, not every secret.

At most 2 commands of one app and 4 of all apps run at once on a device. A command stops after 30
minutes, or when its app is disconnected, blocked, or loses the permission.

### Tests

The table of who may, in full; the ceiling lowered between approval and run; a retry and a restart;
a hidden prompt; output over the limit; an app reading another app's or an agent's terminal. Then
`/security-review` of the whole change before it merges.

## Left out

- Editing or reordering queued messages, and sending only when the queue is empty.
- Events for a queue or for each message.
- Commands without a thread, saved SSH hosts, interactive input.
- Claude Code [Channels](https://code.claude.com/docs/en/channels-reference): local only, a custom one
  needs a development flag, and Events cover the same need.

## When done

Each part updates [hub-apps.md](../hub-apps.md) (tools, permissions, limits),
[relay-protocol.md](../relay-protocol.md) for its frames, and removes itself from this plan.
