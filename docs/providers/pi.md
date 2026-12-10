# Pi

Ryco supports [Pi](https://pi.dev), the minimal open-source coding agent, through Pi's own RPC
mode. For each active Pi session Ryco starts `pi --mode rpc` in the thread's directory: the Pi
you installed, with your own model providers, settings, skills, prompt templates, extensions,
`AGENTS.md` files and MCP servers. Sessions are saved where Pi saves them, so a thread's session
also opens in Pi in a terminal (`pi --session <file>`).

Pi support is marked Early Access. You add it as a provider instance in
**Settings → Providers → Add provider → Pi**.

Pi speaks its own JSONL RPC, not the Agent Client Protocol. The ACP Registry lists a third-party
`pi-acp` adapter, which Ryco does not install (it is distributed only through `npx`), so Ryco
drives Pi directly.

## Install and sign in

Install Pi on the machine running the Ryco server:

```bash
npm install -g @earendil-works/pi-coding-agent
```

Pi signs in per model provider. Run `pi` in a terminal and use `/login` (subscriptions and OAuth
providers), or set a provider's API key, for example `ANTHROPIC_API_KEY`, in the instance's
**Environment** in Ryco or in your shell. The provider shows "not signed in" until Pi lists at
least one model it can use.

If `pi` is not on the server's `PATH`, set **Binary path**. Use **Environment** for anything else
Pi reads at start-up, such as `PI_CODING_AGENT_DIR` to use a separate Pi configuration.

## Models and thinking

- Models come from Pi's own catalog (`get_available_models`): every model of every provider you
  signed in to, as `provider/model` (for example `anthropic/claude-sonnet-5-0`). **Pi default**
  keeps the model Pi starts with.
- A model that reasons offers Pi's thinking levels (off to high, plus extra high and max where
  the model has them). Changing the model or the level applies to the running session at the next
  turn.
- Custom models take the same `provider/model` form.

## Access modes and approvals

Pi itself runs every tool without asking. Ryco loads a small extension of its own into each
session (written to Ryco's state directory, `pi/ryco-pi-extension-*.mjs`) that asks Ryco before a
tool runs:

- **Full access** asks nothing.
- **Approval required** (and **Auto**, which has no classifier for Pi) asks before `bash`, `edit`,
  `write` and any extension or MCP tool. Pi's own read-only tools (`read`, `grep`, `find`, `ls`)
  run without asking.
- **Auto-accept edits** also lets Pi's own `edit` and `write` change files inside the thread's
  directory (symlinks resolved) without asking.

A declined tool does not run, and the model is told it was declined. **Allow for this session**
covers every later call of that tool in the session; it is not offered for `bash`, where one
command says nothing about the next.

Dialogs your own extensions open (`select`, `confirm`, `input`, `editor`) appear as questions in
the thread. Their notifications appear as notices; status lines and widgets are not shown.

## Sessions

- **Resume**: a thread's session survives a Ryco restart: Ryco reopens the same session file. If
  the file is gone, the thread continues in a new Pi session and says so. Pi reopens a session in
  the directory it was created in, so a thread whose directory moved hands its context over to a
  new session instead.
- **Steering**: a message sent while a turn runs goes to Pi's steering queue and reaches the model
  after its current tool calls, within the same turn.
- **Interrupt** aborts the run (`abort`); open approvals and questions are cancelled.
- **Rollback** (reverting to a checkpoint) forks the session just before the first dropped turn's
  message, so Pi forgets the dropped turns; the thread continues in the forked session file. Ryco
  remembers where each turn began for the newest 200 turns.
- **`/compact [instructions]`** runs Pi's compaction. Pi also compacts on its own near the end of
  the context window. Your extensions' commands, skills (`/skill:name`) and prompt templates are
  offered in the composer's `/` menu once a session has started in that directory.

Titles, branch names, commit messages and side questions run as separate short Pi processes with
no tools, extensions, skills, context files, MCP servers or saved session.

## Plan mode

Pi has no plan mode of its own, so Ryco's extension provides one. Before a turn whose
interaction mode changed, Ryco runs the extension's hidden `/ryco-interaction-mode` command (it
answers without a model request and is not listed in the composer). In plan mode:

- Pi's own read-only tools (`read`, `grep`, `find`, `ls`) run.
- `edit` and `write` are blocked, and the model is told to investigate without changing files.
- Every other tool (`bash`, extension and MCP tools) asks first, even in **Full access**.
- The tool `ryco_propose_plan` is active. Its call is the plan: Ryco shows it as the turn's plan
  card, and the model is told to end the turn there. The call itself is not shown as a tool row.

Plan mode lasts until a turn in default mode switches it off, and Ryco sets it again after a
restart, resume or rollback. A Pi that does not list the command (for example an extension that
failed to load) refuses a plan-mode turn instead of running it unguarded. Pi has no ask mode.

## Pi session import

Pi sessions you started outside Ryco can be imported from **Import from Codex, Claude Code or
Pi…** or from Settings → Data & backup → Import conversations, like Codex and Claude Code history
(see [import](./import.md)). Ryco reads the session folder Pi itself uses:
`PI_CODING_AGENT_SESSION_DIR`, else the `sessionDir` in `~/.pi/agent/settings.json` (or under
`PI_CODING_AGENT_DIR`), else `~/.pi/agent/sessions`, with each instance's environment variables
applied. A relative session folder or `PI_CODING_AGENT_DIR` isn't used as a store, and a project's
own `.pi/settings.json` isn't read.

Each imported conversation is forked first, the way Pi's own `/fork` does it, into a new session
file in the target project's session folder that records the source as its parent. The original
file is never changed, and new turns continue the copy. Ryco keeps each imported turn's position
in the copy, so rolling back to an imported turn works like any other Pi turn. Sessions in Pi's
oldest format (version 1) and sessions whose last turn hasn't finished are skipped.

## MCP servers and Agent Control

A thread's own MCP servers (see [MCP servers and skills](../mcp-servers-and-skills.md)) and
Agent Control's `ryco_*` tools reach that one Pi session through Ryco's extension, which registers
them with Pi's `registerMcpServer` when the session starts. Registrations last for that Pi process
only: nothing is written to your `mcp.json`, and other Pi sessions do not see them.

The server values, including keys and the Agent Control credential, reach the extension only as
the answer to its own dialog over Pi's RPC input. They are never in Pi's environment, its command
line or a file, so the commands Pi runs (`bash`, MCP servers, extensions' child processes) cannot
read them from there. The environment carries only `RYCO_PI_SESSION_TOOLS=1`, which tells the
extension to ask.

- A server of the same name in your own or the project's `mcp.json` (`~/.pi/agent/mcp.json`,
  `.pi/mcp.json`) wins in Pi, so Ryco leaves the thread's server out and says so in the thread.
  When that name is `ryco`, Ryco gives the session no Agent Control at all rather than let the
  file's server stand in for it.
- Pi expands `${NAME}` and runs `!command` in server values, so a value that starts with `!` or
  contains `${` is left out with a notice.
- A Pi too old to register servers from an extension shows a notice and runs without them.
- Agent Control turned on while a session runs takes effect by restarting the session (it resumes
  the same session file).

Other extensions you load run in the same Pi process as Ryco's and are trusted like Pi itself.

## Usage limits

Pi reports no account limits. It records each assistant message's token usage and cost in the
session file, and `get_session_stats` gives a session's totals and context usage; Ryco shows the
context usage. Quotas and reset windows of the model providers you signed in to are not exposed
by Pi, so **Statistics → Limits** has nothing to show for a Pi instance.

## Not supported yet

- Ryco's device tools (simulators and emulators).
- Usage limits (see above).
