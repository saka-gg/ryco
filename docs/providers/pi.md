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

## Not supported yet

- Agent Control injection. Pi can add an MCP server from an extension, but a server of the same
  name in your `mcp.json` takes precedence and a credential given to the extension reaches every
  command Pi runs, so there is no audited per-session boundary yet.
- Importing sessions started in Pi in a terminal.
- Ryco's device tools (simulators and emulators) and plan mode.
- Usage limits: Pi reports token usage per message, which Ryco shows as context usage, but no
  account quotas.
