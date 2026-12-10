# Devin

Ryco supports Cognition's Devin CLI through the CLI's Agent Client Protocol (ACP) server. For each
active Devin session, Ryco starts `devin acp` the way an ACP editor such as Zed or JetBrains does. It
uses the CLI you installed, with your own configuration and Devin login. Ryco adds no flags and no
separate profile, and it never reads Devin's stored credentials.

Devin support is currently marked Early Access and is off until you enable it.

## Install and sign in

Install the [Devin CLI](https://docs.devin.ai/cli) on the machine running the Ryco server:

```bash
curl -fsSL https://cli.devin.ai/install.sh | bash   # macOS, Linux, WSL
brew install --cask devin-cli                       # macOS alternative
```

Then sign in once with the CLI's own login:

```bash
devin auth login
devin auth status
```

**Sign in** on the Devin instance in **Settings → Providers** runs `devin auth login` in a terminal
on the node, where you finish the login. On a headless or remote node, run
`devin auth login --force-manual-token-flow` in a terminal instead: it prints a link and asks for the
token that page shows. Ryco never starts a sign-in on its own and never calls ACP `authenticate`.
Devin's ACP server advertises only a browser login, so a signed-out CLI makes the provider show
"not signed in" instead of opening a browser.

To use an API key instead of a login, set `WINDSURF_API_KEY` in the instance's **Environment
variables** and mark it Sensitive. The CLI reads it directly, so no sign-in is needed, and **Sign in**
explains that the key is used instead.

Then enable **Devin** in **Settings → Providers**. If `devin` is not on the server's `PATH`, set
**Binary path**.

## Models and modes

- Models come from your account through the session's model option. **Devin default** keeps the
  model your account or organization sets. Thinking effort and speed keep Devin's own defaults.
- The access mode picks Devin's mode before every turn:
  - **Approval required** runs in `normal`.
  - **Auto-accept edits** runs in `accept-edits`.
  - **Auto** runs in `smart`.
  - **Full access** runs in `bypass`.
  - Plan turns run in `plan`.

  If your organization removes a mode (Smart can be disabled by policy), Ryco uses the next more
  restrictive one, never a looser one. When no mode is restrictive enough, the turn fails with the
  modes Devin offered.

- Devin's permission prompts appear as Ryco approvals. **Allow for this chat** picks Devin's session
  grant. When Devin offers only project-wide or lasting grants, Ryco allows that one action once, so
  nothing is written to Devin's permission rules.
- Devin's questions (`ask_user_question`) appear as Ryco questions and the answer goes back to Devin.
- Devin's slash commands, `/compact` among them, appear in the composer's `/` menu. `/login` and
  `/logout` are hidden; use the terminal for those.
- Titles, branch names and commit messages run as short Devin sessions of their own.

## Agent Control

Devin sessions get Ryco's Agent Control tools (`ryco_*`) through an MCP server that Ryco passes in
that session's own `session/new` / `session/load` request. The server goes to that one session, not
to Devin's configuration, and Ryco revokes its credential when the session ends.

## MCP servers

A thread's own MCP servers (see [MCP servers and skills](../mcp-servers-and-skills.md)) go in the
same `session/new` / `session/load` request, so only that session gets them. Command (stdio)
servers are always passed. URL servers are passed only when Devin's `initialize` answer advertises
HTTP or SSE MCP support; otherwise Ryco leaves them out of that session. Devin has no way to hide
one skill, so a thread's skill choices do not apply.

## Updating

```bash
devin update
```

or `brew upgrade --cask devin-cli`. Refresh the provider in **Settings → Providers** afterwards.

## ACP Registry

The [ACP Registry](./acp-registry.md) lists Devin too, but Ryco cannot install that entry. It
publishes no SHA-256 checksum, and Ryco installs only checksummed registry binaries. A registry
**Local command** instance running `devin acp` works, but without the sign-in, modes, questions and
Agent Control described here, so use the Devin provider instead.

## Not supported yet

- Usage and credit limits under **Usage → Limits**.
- Choosing thinking effort or speed per thread.
- Side questions (Devin has no tool-free mode).
- Rollback and steering of a running turn: queue a follow-up, or interrupt first.
