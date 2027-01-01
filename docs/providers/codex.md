# Codex

This guide is for people who want to use more than one Codex account in Ryco.

For persistent MCP servers and one-click standalone Agent Control setup, see
[Provider MCP management](./mcp.md) and [Agent Control](../agent-control.md). Ryco-managed Codex
sessions receive Agent Control automatically when the feature is enabled; that path does not modify
your persistent Codex MCP configuration.

Common reasons:

- use a work account for work projects
- use a personal account for personal projects
- switch to another account when one account hits limits
- keep one shared Codex history instead of maintaining two separate Codex setups

## Persistent goals

In the web or desktop composer, use `/goal <objective>` to start a durable goal, including
in a new thread. Use `/goal` to inspect it, `/goal pause` to pause pursuit, `/goal resume` to
continue, and `/goal clear` to remove it. These controls also appear above the composer.
Pausing or clearing a goal changes goal pursuit; the normal Stop control interrupts the current turn.

Expand the goal header to set, increase, or remove its token budget. Budgets are optional.
After reaching a budget, increase or remove it and then resume. Usage is reported by Codex;
changing a status or budget preserves its accounting, while replacing the objective starts a new goal.

Ryco enables Codex's goals feature for its managed sessions and uses the native app-server
set/get/clear APIs. Codex owns continuation, completion, blocking, and usage limits. Pending
changes remain marked as updating until confirmed; failures show an error and a Retry control.
Ryco reads native state before subsequent turns and checks structural notifications against
current native state so delayed notifications cannot undo newer changes.

A Codex version supporting the goal APIs is required for native pursuit. Claude pursues goals
with Claude Code's own `/goal` (see the [Claude guide](./claude.md#goals)). Providers without
native goal integration show a **Goal reminder**: the objective accompanies subsequent
messages, with no goal usage tracking.

On those providers Ryco continues the goal itself when Agent Control is on and the provider gets
its tools (Copilot, Grok Build, and Claude Code versions without `/goal`). About five seconds after a turn ends cleanly and the chat is
idle, Ryco starts the next turn toward the goal. A message you queued goes first, and pending
approvals, questions, plans and usage limits hold it, like delegated results. The agent ends the
loop by calling `ryco_update_thread` with `goalStatus` `complete` or `blocked`. A Stop, a failed
turn, or 25 automatic turns in a row pause the goal; resume it from the goal header. After a Ryco
restart, the goal waits for your next message. Delegated tasks, Plan mode and chats on OpenCode never continue on their own.

See the [Codex goal workflow](https://learn.chatgpt.com/use-cases/follow-goals) and
[app-server goal API](https://learn.chatgpt.com/docs/app-server#manage-a-thread-goal).

## Sign In From Settings

A Codex instance that is not signed in shows **Account sign-in** in its provider settings. Click
**Sign in** and Ryco runs Codex's device-code login on the machine the instance runs on, which can
be this computer or a remote node:

1. Ryco shows a short code and the address of the sign-in page.
2. Click **Open sign-in page** (or open the address on any device), sign in to ChatGPT, and enter
   the code. **Copy** puts the code on the clipboard.
3. The node notices the login finished, checks the instance again, and every connected app shows
   it as signed in.

The code is valid for 15 minutes. The sign-in runs on the node, so closing Settings, switching to
the browser on your phone, or losing the connection for a while does not stop it; come back to
Settings to see how it went. **Cancel** stops it. A sign-in that was running when the node
restarted has to be started again.

The mobile app has the same sign-in under **Settings › Provider accounts**, which lists each
connected node's provider instances with their accounts. Tap an instance that is not signed in to
open its sign-in: **Open sign-in page** opens the page in the phone's browser, and the sheet shows
the outcome when you come back. Closing the sheet does not stop the sign-in either.

Things to know:

- Only owners of a node can sign its providers in. Shared and read-only connections show why the
  button is unavailable.
- The sign-in writes the login of the instance's own Codex home: its shadow home when it has one,
  otherwise its `CODEX_HOME path`. Two instances that write the same login cannot sign in at the
  same time.
- A node on an older Ryco shows "Update Ryco on <node> to sign in from here."
- An instance that uses a custom model provider instead of a ChatGPT login works without this
  sign-in, so its settings do not offer it.
- If the node's Codex is too old for device-code login, or device code is turned off for your
  account, run `codex login --device-auth` on the node instead.

## Compacting the conversation

Send `/compact` on its own (no other text, no attachments) in a Codex thread, or use **Compact now**
in the context meter popover, to have Codex summarize older context and free room in its window.
The mobile app offers it as **Compact conversation** in the thread's Task details sheet, and in a
project the composer's `/` menu lists `/compact`. Ryco runs it through Codex's own compaction request
(`thread/compact/start`) instead of sending the text to the model. It runs as a turn: the
transcript shows it with **Context compacted**, and the meter updates from Codex's next usage
report. Codex still compacts on its own when the window fills up.

It needs a ready, idle session. While a turn runs or waits on an approval or answer, or while the
session is stopped, **Compact now** is disabled and says why. The node checks this too: a
compaction that reaches it while a turn runs or is starting fails with "a turn is running", and a
message sent while a compaction is starting waits until the compaction's turn has started. If
Codex refuses the request (an older Codex, for example) or does not start the compaction turn
within 30 seconds, the turn fails with "Codex did not start compaction" and Ryco does not send it
again, since Codex may still have taken it: check the thread before compacting again. The summary
request itself uses tokens.

**Compact now** appears once the thread has reported context usage from a node that runs Codex's
compaction: an older node sends `/compact` to the model as a prompt, so the action stays hidden on
Codex threads it serves.

## Steering a running turn

A message steered into a running Codex turn is sent with `turn/steer` and read at the turn's
next step. Codex steers only a regular turn. While it compacts the conversation or runs a
review, the message is not steered: it stays in the queue and is sent as the next turn, with a
"Not steered" notice when you asked for the steer yourself. The same happens when the turn ends
before the steer arrives.

## I Only Use One Codex Account

Use the default provider.

In Settings, your Codex provider can stay like this:

```text
Display name: Codex
CODEX_HOME path: ~/.codex
Shadow home path: empty
```

Sign in from Settings, or log in with Codex normally:

```bash
codex login
```

## I Want Work And Personal Codex Accounts

Use one real Codex home and one shadow home.

Recommended setup:

```text
~/.codex      shared Codex home
~/.codex_p    second account auth
```

The idea is:

- both accounts can see the same Ryco/Codex sessions
- each account keeps its own login
- existing threads can continue with either account

### Set Up The First Account

Log in normally:

```bash
codex login
```

This is the account used by `~/.codex`.

In Ryco Settings, name it something obvious:

```text
Display name: Codex Work
CODEX_HOME path: ~/.codex
Shadow home path: empty
```

### Set Up The Second Account

Log in with a separate Codex home:

```bash
mkdir -p ~/.codex_p
CODEX_HOME=~/.codex_p codex login
```

In Ryco Settings, add another Codex provider:

```text
Display name: Codex Personal
CODEX_HOME path: ~/.codex
Shadow home path: ~/.codex_p
```

The important part is that both providers use the same `CODEX_HOME path`, but only the second one
has a `Shadow home path`.

## Which Account Am I Using?

Open Settings and look at the provider row.

Ryco shows the authenticated email for providers that report one. Emails are blurred by default;
click the blurred email to reveal it.

Use display names and accent colors to make accounts easy to tell apart in the model picker.

## I Want To Use CLIProxyAPI Or Another API Endpoint

CLIProxyAPI pools several Codex subscriptions behind one address and one key. Fill in two fields
of a Codex provider in Settings:

```text
API base URL   http://127.0.0.1:8317/v1
API key        <a key from the hub's api-keys list>
```

Any endpoint that speaks OpenAI's Responses API works the same way. Nothing has to be added to
`config.toml` or `auth.json`, and Ryco changes neither: it passes the endpoint to every Codex
process it starts for this provider. Codex does not send the ChatGPT login of the same Codex home
to the endpoint.

- An address without a path gets `/v1`. The address cannot hold credentials or a query.
- When Ryco checks the provider it asks the endpoint for its models. A rejected key shows as an
  error on the provider card, an endpoint that does not answer as a warning.
- The models and their speeds, such as Ultrafast, come from the endpoint when it serves a Codex
  model catalog, as CLIProxyAPI does. Codex accepts one over `https://`, or over `http://` from the
  node's own machine. Otherwise it offers its built-in models; add one that is missing as a custom
  model.
- The key is stored in plain text in the node's `settings.json`, which only the node's user can
  read. Clients only see that a key is saved. A saved key never follows the provider to another
  address: press **Clear** under the key before you change or remove the address, then enter the
  key again.
- Codex uses the key for its requests only: the variable is blank in the commands the agent runs.

Existing chats keep working when you set or clear the endpoint of their provider. Codex ties each
thread to the endpoint it was created with, so Ryco continues such a chat in a copy of the Codex
thread; the chat in Ryco stays the same one. A persistent goal does not move to the copy: set it
again. To keep your ChatGPT login next to the hub, add a second Codex provider for the hub instead
and pick it in the composer; switching a chat between providers is a
[context handoff](../context-handoffs.md).

See [CLIProxyAPI hubs](./cliproxyapi.md) to watch the usage of the pooled subscriptions.

## I Need Extra Environment Variables

Use the provider's Environment variables section in Settings. Mark tokens as sensitive: sensitive
values are stored as server secrets and are not sent back to the app after saving. Codex does not
read an endpoint from variables such as `OPENAI_BASE_URL`; use the fields above.

## Can I Switch Accounts In An Existing Thread?

Yes, when both Codex providers share the same `CODEX_HOME path`.

For example:

```text
Codex Work      CODEX_HOME path: ~/.codex
Codex Personal  CODEX_HOME path: ~/.codex, Shadow home path: ~/.codex_p
```

Those two providers are considered compatible for continuation, so the locked model picker can show
both.

If you add a third Codex provider with a completely different `CODEX_HOME path`, Ryco treats it
as a different workspace. It will not be offered for existing threads created under `~/.codex`.

## If Both Accounts Look The Same

If two Codex providers show the same account or the same unexpected model list:

1. Check the email in Settings.
2. Refresh provider status.
3. Confirm the second provider has `Shadow home path` set.
4. Confirm the shadow directory has its own `auth.json`.
5. If you copied `~/.codex` into the shadow directory, remove everything except `auth.json`.

Example cleanup:

```bash
find ~/.codex_p -mindepth 1 ! -name auth.json -exec rm -rf {} +
```

## When To Use A Separate CODEX_HOME

Use a totally separate `CODEX_HOME path` only when you want a separate Codex workspace.

That means separate sessions and less account switching inside old threads. Most dual-account users
should use the shared-home plus shadow-home setup instead.

## Questions from MCP servers (Computer Use and others)

Codex can let an MCP server ask you something in the middle of a turn (`mcpServer/elicitation/request`).
Ryco shows each request as a question in the chat, on every client that can answer questions:

- **Approvals.** A request with nothing to fill in, such as OpenAI's Computer Use asking
  `Allow Computer Use to use "TextEdit"?`, shows the server (**Codex Computer Use** for OpenAI's
  plugin, otherwise the MCP server's name), the message, **Allow for this chat** and **Always
  allow** when the server offers them, and **Deny**. Other servers also get **Allow once**; Computer
  Use does not, because it would ask again on its very next action. A typed answer counts as Deny.
- **Forms.** One question per field: Yes/No, a list of choices, or a typed answer for text and
  numbers. Optional fields can be skipped, and **Decline** on any question declines the request.
  A number or length that does not fit is refused and the question stays open.
- **Links.** The message, the link and **Open link**, which opens it in your default browser (a
  new tab on the web) only when you press it. Then choose **Continue**, or **Deny**. Only http(s)
  links are shown; any other link is answered `cancel`.

A question nobody answers within 15 minutes is answered `cancel`, as is every open one when its turn
ends, the session stops or Codex stops waiting for it; the card then goes away. A request Ryco cannot show is
answered `cancel` at once.

Full access answers MCP tool-call approvals (`codex_approval_kind: mcp_tool_call`) itself, since
Codex skips its own tool approvals in full access and Ryco's own Computer Use skips its app
approval: a Computer Use app approval as **Allow for this chat** (never a lasting Always allow),
other tool calls once. Requests for data, links, plugin installs, sign-ins, Computer Use requests
that are not about an app (such as recording computer audio) and approvals of any other kind
always ask. Design: `docs/superpowers/specs/2026-11-06-codex-mcp-elicitation.md`.

## Optional questions while Codex works

When Codex emits a native asynchronous question, Ryco displays an **Optional question** over
the composer on desktop, web, and the native mobile app. The composer remains available. Open the
question, choose an option or write an answer, then explicitly submit. Suggested options are never
submitted automatically. **Dismiss** closes the question without sending an answer or granting
permission, during the turn or after it, even once its session stopped or was replaced.

On desktop and web, every open question of a thread shares one panel. Closed, it takes one line:
how many wait, and what the one in view asks. Opened, it shows one question at a time, newest
first, and **Dismiss all** clears them together. The native app lists the questions as cards,
with **Dismiss all** above them once more than one waits.

While the question's turn runs, your answer reaches that turn. After the turn ends, the question
stays: your answer is sent as a new message and starts the next turn, resuming the session if
it stopped. Once answered, the card leaves every client, and a second answer (from another
device, or a second press) is refused. While a later turn runs, the card waits: you can answer
once that turn ends, or dismiss it. Open questions stay available after a reconnect or a node
restart, however much the agent did since.

An answer sent after the turn can carry files and images, on web and desktop. They use the same
upload as files attached to a message, and the agent gets them as attached files with their
saved paths. Send stays disabled while a file is uploading or failed to upload. An answer that
reaches a running turn cannot carry files, so the card offers files only once the turn ended.

Drafts belong to the question, not to the card: switching threads, collapsing the card or a
reconnect keeps what you wrote, on web and in the native app. They are kept in memory, so
reloading the page or quitting the app clears them.

Ryco admits one answer per question generation. Validation failures before dispatch permit
correction; an unconfirmed delivery remains claimed and is never automatically retried.
The card explains this state, and such a question can be dismissed, or is cleared once a later
turn starts. An answer that could not reach the turn because it had just ended can be sent
again; it then starts a new turn.

### Protocol and capability boundary

Native `request_user_input_async` emits an `agentMessage` item with `delivery: "async"` and
structured `questions`, then returns immediately. It does not create a pending JSON-RPC
answer request. While the turn runs, Ryco replies as ordinary user input through
`turn/steer`, supplying the original provider thread and `expectedTurnId`; the reply text
identifies the question item. The runtime validates these identities again at dispatch. The
existing durable question ledger owns client claims and settlement; process-local authority
is never restored after restart. Only `turn/completed` settles the provider turn.

After the turn, a client sends the same reply text as the message of an ordinary
`thread.turn.start`, through the shared send engine, with an `optionalAnswer` that names the
question. The node claims the question in that command's transaction and records it answered
in the same commit, so the message and the settlement land together or not at all. Turn ends,
superseding turns, session exits and restarts leave an optional question open unless an answer
to it may already have reached the agent. A dismissal is settled by the node itself and never
reaches the provider. A question can outlive the session that asked it, so the attempt that
claimed it settles it whichever session the thread runs by then. Thread windows and the activity cap keep open optional questions however
much activity follows them.

Support is gated by the explicit native payload, not a model name, version guess, feature
flag, timeout, or question text. Older versions and other providers retain their blocking
question behavior. Malformed native metadata falls back to ordinary assistant text.
Subagent question routing is outside this slice. The generated baseline remains compatible
with older Codex versions; a narrow protocol extension preserves the newer message fields
for validation without changing generated schemas.

`item/tool/requestUserInput`, command/file approvals, and permission requests retain their
existing response semantics. Neither `autoResolutionMs` nor `isBlocking: false` on that
request is treated as evidence of the separate native async message protocol.

References: [OpenAI app-server documentation](https://developers.openai.com/codex/app-server),
[Codex native async handler](https://github.com/openai/codex/blob/814de47b69dd63a2660fd14f9af66690888d183e/codex-rs/core/src/tools/handlers/request_user_input_async.rs),
[Synara v0.9.2 protocol notes](https://github.com/Emanuele-web04/synara/blob/v0.9.2/docs/providers.md#codex-asynchronous-questions).
Synara was inspected as a protocol reference; this implementation does not copy its code.
