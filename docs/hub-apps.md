# Connected apps

Connected apps let an assistant outside Ryco work with your devices: ask ChatGPT, Claude or Cursor to
"start a thread for this in the Ryco project on my MacBook, with Fable 5.2 on high, in a new
worktree", then ask it later how that is going. You add one address, your Hub's, to the assistant
once. Every device linked to your Hub account is behind it, and you decide on the Hub what each app
may do and where.

## For the user

1. Open **Apps** on the Hub, or **Settings → Connected apps** in the desktop app
   ([desktop-hub.md](desktop-hub.md)), and copy the address, `https://<hub>/mcp`. The page has an **Add to**
   shortcut or the exact steps for each assistant.
2. Add it to the assistant as a custom MCP server or connector that signs in with OAuth. There is no
   client id or secret to fill in.
3. The assistant opens the Hub. Sign in, choose what it may do and on which devices, and approve.
4. Turn connected apps on for each device that should take part: on the Hub's home page, or in Ryco
   on that device under **Settings → Connected apps**.

![An app asks to connect](images/hub-apps/connect.webp)

An assistant without OAuth uses an **access token** instead: create one on the Apps page and send it
as `Authorization: Bearer <token>` to the same address.

### What you decide

| On the Hub, for each app |                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| Devices                  | Every device, or the ones you pick                                                          |
| Projects                 | Every project on a device, or the ones you pick                                             |
| See projects             | Projects, agents and models (`projects:read`)                                               |
| Read threads             | List, read, search and wait for threads, and hear of them by itself (`threads:read`)        |
| Read code changes        | The diff a thread made (`changes:read`)                                                     |
| Run threads              | Start, message, stop, rename and archive (`threads:write`)                                  |
| Your queued messages     | Remove any message that waits in a thread's queue, yours included (`queue:write`)           |
| Run commands             | Run terminal commands in a thread's folder, where the device allows it (`commands:run`)     |
| Manage projects          | Add a project, change its name and default model (`projects:write`)                         |
| Threads run with         | The most a thread may do without asking: Supervised, Auto-accept edits, Auto or Full access |
| Approval                 | Run at once, or ask you in Ryco on the device first                                         |

| On each device   |                                                                   |
| ---------------- | ----------------------------------------------------------------- |
| Connected apps   | Off until you turn it on there                                    |
| Threads run with | A ceiling for every app on this device                            |
| Ask me first     | Every change an app asks for waits for you, whatever the Hub says |
| Commands         | Not allowed (the default), ask me each time, or run at once       |

![What one app may do, on which devices and projects](images/hub-apps/app-access.webp)

A change on the Hub applies to the app's next request; **Disconnect** ends it at once, and stops a
command it still runs within seconds, or once its device is back online. A device's own settings
always win. Adding a project always waits for you on the device, since it opens another folder to
agents.

**Commands** are off twice over: an app needs **Run commands** on the Hub, and each device has to allow
them itself. A command runs in a terminal of the thread, under the app's name, where you can watch it,
type into it and stop it. Running at once also needs Full access on both sides and no approval on
either; otherwise you are asked each time, and the request shows the exact command and folder. The
command and what it prints pass through the Hub and go to the assistant's provider. Ryco takes out the
secrets it recognizes, which is not every secret.

**The queue.** An app sees what waits in a thread's queue before it sends, yours included, and can take
its own messages out again. Taking out anyone else's needs **Your queued messages**.

In a chat, whatever an app does carries its name and logo: "Started by ChatGPT" over the first
message, "ChatGPT sent a message", "ChatGPT renamed this thread". The name is the one the app had
then, so it stays right after you rename or disconnect it.

An assistant never tells Ryco whose account it is. Give the app an **account** label yourself, when
it connects or later, to tell two of them apart; the Hub shows it blurred until you ask, and passes it
on to nobody. ChatGPT may send an anonymous id with its requests: the Hub keeps a short code of it
(`3F9A-01BC`), the same for the same account.

A request that waits for you shows on the Hub's home page and in Ryco on the web and desktop, for 15
minutes. The phone app shows only requests of its own threads' agents, so it does not show these.

### Hearing by itself that a thread finished

Any app can wait for a thread with `wait_for_threads`. An app that supports MCP Events can do without:
it subscribes once, and is told when a thread finishes, when one needs you, and how a change that waited
for your approval went. It gets the thread's title, project and device, never what was said there.

Whoever runs the Hub has to turn this on. So far it is for Claude Code, whose support is a beta: it needs
a local, interactive session, and the Hub added to Claude Code itself, not as a claude.ai connector.
[Its MCP page](https://code.claude.com/docs/en/mcp#mcp-events) says which version and plan it takes.

```sh
claude mcp add --transport http ryco https://<hub>/mcp
CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1 claude
```

Then ask it to start a thread and to go on by itself when that is done.

### Whose account an app is

An assistant does not tell the Hub which of its accounts signed in: no email and no name arrive with
the connection. Two things tell your connections apart instead:

- **Account** is a label you write yourself, such as the email you use there. Give it while you
  connect the app, or later in the app's details. Only you see it, and it stays blurred until you
  press it.
- **Account ID** is a short code such as `3F9A-01BC`, shown where an assistant sends an anonymous id
  of its user. The same code is always the same account; it never says whose.

### What the Hub sees

Ryco's own apps reach a device through a channel the Hub cannot read, when both ends support it.
Connected apps cannot: the assistant talks to the Hub, so the Hub reads each request and answer while
it passes them on, and the assistant's provider receives them. The Hub keeps none of it. For each
request it records the tool, the device, the time and whether it worked, for 30 days, shown on the
app's page. Of an event it records only that the app was told something.

## Tools

One server, `<hub>/mcp`, with the same tools for every device. The Hub names a thread by a handle that
includes its device, so an assistant passes one value around.

| Tool               | Needs            |                                                         |
| ------------------ | ---------------- | ------------------------------------------------------- |
| `list_devices`     | (any)            | Devices this app may use, and whether each is reachable |
| `list_projects`    | `projects:read`  | Projects on one device or all of them                   |
| `list_models`      | `projects:read`  | Agents, models, effort levels and speeds on a device    |
| `list_threads`     | `threads:read`   | Threads, newest first                                   |
| `read_thread`      | `threads:read`   | A thread, its messages and its queue                    |
| `search_threads`   | `threads:read`   | Search what was said                                    |
| `wait_for_threads` | `threads:read`   | Hold up to 45 seconds until one stops working           |
| `read_changes`     | `changes:read`   | The code a thread changed                               |
| `start_thread`     | `threads:write`  | Start work in a project                                 |
| `send_message`     | `threads:write`  | Follow up, or steer the running turn                    |
| `stop_thread`      | `threads:write`  | Stop the running turn                                   |
| `update_thread`    | `threads:write`  | Rename, archive or restore, change model or speed       |
| `clear_queue`      | `threads:write`  | Take messages out of a thread's queue                   |
| `run_command`      | `commands:run`   | Run one command in a thread's folder                    |
| `read_command`     | `threads:write`  | The rest of its output, or how it goes on               |
| `stop_command`     | `threads:write`  | Stop it, as Ctrl+C does                                 |
| `check_request`    | `threads:write`  | How a change that waited for approval went              |
| `add_project`      | `projects:write` | Add a folder on a device as a project                   |
| `update_project`   | `projects:write` | Rename a project, set its default model                 |

Devices, projects and models are matched the way people say them: "macbook m5" finds "Sara's MacBook
Pro M5", "fable 5.2" finds the model whose name that is. A device can be left out when only one fits.
When several fit, the tool answers with the choices and starts nothing.

`tools/list` only shows what the app may use now. Without `commands:run` that leaves out all three
command tools; `clear_queue` takes out others' messages (`everyone`) only with `queue:write`.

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
Hub's access and its own ceilings, read again for every request and before every change runs. Each
app is an external integration of Agent Control ([agent-control.md](agent-control.md)), created from
its first request and named after it: the same project scope, audit and validated, idempotent action
plans as a standalone integration, 120 requests a minute and 10 threads starting or waiting at once.
The owner can block one here whatever the Hub says; removing it from the list lets it in again. Two
things differ from a standalone integration: it has no credential on the node and never reaches the
loopback listener, and with approvals `none` on both sides its routine changes (start one thread,
message, stop, rename, archive, change model, clear a queue, a project's name and default model) run without a
proposal waiting. Lowering either side stops one that has not run yet. Raising a runtime mode beyond
the ceiling is refused, and so is a message to a thread that runs above it; stopping, renaming,
archiving and clearing the queue work on any thread in the app's projects. Adding a project always waits.

It works with Agent Control off, and turning it on gives agents running in Ryco nothing: the queue of
requests and their approval run while either is on, everything else of Agent Control only with its own
switch. `apps/server/src/hubApps` holds the operations, loaded with the first request;
`apps/server/src/hubConnector/hubAppCalls.ts` takes requests off the connection and sends the answers.

**What is logged.** The node's server log ([observability.md](observability.md)) has one line per
request of a connected app or a paired MCP client, and one per step of each change. Every line names
the app, its ids and the outcome; what was refused or failed is a warning. None holds what was in a
request or its answer: no message, prompt, title, search, path or credential, and a thread or project
only when it exists here.

| Line                                                    | When                                                            |
| ------------------------------------------------------- | --------------------------------------------------------------- |
| `integration.request`                                   | A request was answered: operation, outcome, code, duration      |
| `integration.change`                                    | A change was asked for, approved, done, refused or failed       |
| `integration.added`, `.changed`, `.blocked`, `.removed` | An app's or client's access on this node changed                |
| `integration.sign-in-refused`                           | Something knocked on the loopback listener without a credential |
| `connected-apps.setting`                                | Connected apps were switched on or off, or limited, here        |

`apps/server/src/agentControl/integrationRecorder.ts` writes the changes, and the chat's own note of
what an app did without a message (`integration.action`). A message names its app in its id
(`@ryco/shared/messageIntegration`), which only the node can mint. The Hub logs its side: sign-ins,
tokens, access changes and requests.

**What a name means.** Names match by their words, ignoring case, accents and punctuation. The best
kind of match wins: an id, the whole name, every word said, every word begun. A version is one word,
so "5" is never "5.2". When several fit equally the node answers `ambiguous` with the choices. A model
that several agents offer runs with the project's default agent, then the node's, then the first that
is ready; without a model the thread gets what a new thread in that project gets in Ryco. A chat
without a project shows as "No project", to apps with every project only, and is no place to start a
thread.

**Speed.** A model that offers Fast or Ultrafast lists them in `list_models`, and a thread starts or
goes on at the one named in `speed`: `fast`, `ultrafast` or `standard`. A model that does not offer
the tier refuses it and says which it has. Without `speed`, a thread on the project's default model
runs as that default was saved, Fast included; any other model runs at standard speed, and so does a
thread whose model is changed. A thread that runs faster says so in its answer and wherever it is
listed. A project's default speed (`defaultSpeed`) is standard or fast, as in
Ryco's own settings.

**Asking for less.** `wait_for_threads` takes the `asOf` of an earlier answer as `since` and leaves
out a last reply that has not changed, so waiting again does not repeat it. `read_thread` takes the
most text one message may have, and `read_changes` the files or folders to show, or only the list
of files and their line counts.

**The queue.** What is sent to a thread that works waits in its queue. `threads.read` answers with it
on a first page: each message, who queued it (`this-app`, `person`, `agent`, `app`, `automation`), its
state, and what a held queue waits for. Threads say how many wait (`queued`), and a sent message how
many go first (`ahead`). A node that predates this leaves `queue` out, which does not mean that
nothing waits. `threads.queue.clear` takes out what this app queued: all of it, or the messages named.
With `scope: "everyone"`, which needs `queue:write`, it reaches the person's and others' too. Which
messages go is settled when the app asks, also when none does, so one that waits for approval removes those and none queued
later. A message on its way into a running turn stays, as does one the person edited, which is theirs
from then on; one sent meanwhile is left out of `removedMessageIds`. The chat notes how many were
removed. Messages an app queued before the node had this count as someone else's.

**Commands.** `commands.run` runs one command line in the folder of a thread, in the node's own shell,
and answers what it printed and its exit code, or after up to 45 seconds that it still runs.
`commands.read` reads on by line, and `commands.stop` ends it: Ctrl+C, and after three seconds without
it. Both name the command by the `requestId` it was run with, and reach only this app's own.

- The command is the process of a terminal of its own (`TerminalManager.startCommand`), not text typed
  into a shell. So it ends with the command, has an exact exit code, and opening its tab, also in
  another window, never runs it again. Terminal ids name the app (`@ryco/shared/appTerminal`); a
  thread's own agent needs its person's consent to touch one, as for the person's terminals.
- It may run when the app has `commands:run`, the node's `hubApps.commands` is not `off`, and the
  account is no viewer. It runs without asking when `commands` is `run`, approvals are `none` and the
  ceiling is Full access, each on both sides that have it: an app whose threads have Full access could
  run any command through one. All of it is checked again right before the command starts.
- A person approves what they can see: the request shows the whole command and its folder at once. A
  command with characters that do not show, or that change the order of the others, is refused. It runs
  in the folder that was shown, or not at all.
- **It never runs twice.** A retry finds the first one. One that a restart of Ryco cut off answers
  `failed` and says that it may have run in part.
- When it waits for a password, or seems to wait for an answer, `waitsFor` says so. Only the person can
  type it, in Ryco; what they type at a hidden prompt is not in the output. `ssh` works where the
  device's own does without asking. Ryco never takes, keeps or passes on a key or a password.
- Two of one app and four of all apps run at once. One is stopped after 30 minutes, and within seconds
  once the node knows that its app is blocked, lost the thread's project or may no longer run commands.
  A change made in Ryco on the device counts at once. The node learns of one made on the Hub, a
  **Disconnect** too, with the next request that carries the app's access. So that this does not wait for
  the app, the Hub sends one by itself to each node where something the app asked for may still be under
  way, and to an offline one when it is back. What it does not reach ends after the 30 minutes.
- Reading and stopping need `threads:write`, so that an app always learns how its command went. What it
  printed is only for an app that could run it now.
- What it printed can be read for the last 20 that ended, until Ryco restarts (`lost` after that), also
  when its terminal is closed. It is never logged and never part of the request, which keeps the
  command line, as do the chat's note and the approval. The terminal keeps its history like any other.
  Once its person restarts the terminal it is theirs, and the app reads nothing more from it. Three
  ended terminals of an app stay in a thread; older ones close when it runs another.

**Permissions added later.** `permissions` is a closed list: a value an older node or desktop app does
not know would make it refuse the whole request or answer. Every permission since the first five
travels in `morePermissions` beside it, as open strings. Older ends drop the field, so the app simply
lacks the permission there; newer ones ignore a name they do not know and send it back unchanged. The
Hub reads an update without the field as "leave them as they are", and names the ones it can give in
`laterPermissions`; clients show a switch for those only. An app never asks for one as an OAuth scope.

**Events.** `events.wait` tells an app by itself that a thread finished (`thread.finished`), that it
waits for its person (`thread.needs_you`), or how a change that needed approval went
(`request.decided`). The Hub offers these as
[MCP Events](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/seps/3415-events-extension.md),
over `events/stream` and `events/poll`; no app calls it. Like `threads.wait` it holds a request for up
to 45 seconds, here for up to 10 watches at once, each of up to 8 threads, one project, or up to 8 of
the app's own requests. The Hub gathers what an app follows on a node in at most two such waits, and
sends the next as soon as one is answered.

- The node keeps nothing between two waits. Each answer has a `cursor` that holds where the threads
  stood; the next wait compares. Whatever happened in between, a lost connection or a restart
  included, is told then. Several changes of one thread in between are one: how it stands now.
- A named thread or request without a cursor is told at once when it is already done, so nothing is
  missed between starting a thread and watching it. A project without one tells what comes next.
- An event says what happened to which thread, never what was said, and its titles are cut. `eventId`
  is the same whenever it is told again, and `truncated` says that something may be missing.
- A change is looked at again after a second and told as it stands then, so a turn that ends and at
  once goes on wakes nobody. "Working" and "waiting" mean what they mean in `threads.wait`.
- The app's access is checked at every look. A watch it may not have, or of something that is gone,
  is answered with an `error` and is over; the others go on.

A wait that told nothing leaves no line in the server log and no lasting record here, as an app that
watches asks day and night.

**Reading an exact run.** On the node wire, `threads.read` accepts an optional `turnId`. Pass
`thread.latestTurnId` unchanged with the same thread id. In a start or send receipt this opaque value
selects that exact request, including while queued. A normal thread read supplies the active or most
recent provider turn when available. Run reads require the usual thread read access, return an empty
message page and include a separate `run` with the same selector. An older node can ignore the
selector and return an ordinary page. Discard such an answer if it lacks `run`.

A run can be queued, running, awaiting input, completed, failed, cancelled or unknown. The node records
the first explicit turn release in its SQLite projection. A progress message or idle thread cannot
prove success. Historical turns without release evidence, removed queue entries and missing receipts
can return unknown. A caller may set `includeReply` to receive up to 8,000 redacted characters from the
completed turn's own assistant reply when still available. Run reads never launch or interrupt work.

**A change's answer.** One that runs at once answers when it is done, or after 20 seconds as still in
progress. One that needs a person answers `waiting` at once. A thread that was started without a
title gets its generated one, as in Ryco.

**Trust.** The Hub's word alone starts work on a node here, which nothing else on a node allows. That
is why it is off until the owner turns it on from the node itself, or from a signed-in owner session
on it, and why the ceilings are the node's. The setting (`hubApps`) belongs to one device: shared
device settings never carry it to another.

**Compatibility.** The node lists the `hub-apps` relay feature; a Hub that serves apps acknowledges it
in `ready`, and only then does the node send its policy ([relay-protocol.md](relay-protocol.md)). A
node that predates it shows as "update Ryco" on the Hub. A node answers `unsupported` to an operation
it does not know.

**Limits.** 192 KiB per request, 512 KiB per answer, 16 requests at once per device, 55 seconds per
request. A change carries a request id, so a retry after a lost answer never does it twice: the first
request is found by its id, whatever the names in the retry mean by then. That holds for a change
that found nothing to do, too: a stop of an idle thread never stops a turn that begins later. A page
of messages holds 90,000 characters of text, a diff as many, both without the secrets Ryco recognizes.
