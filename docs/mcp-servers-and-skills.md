# MCP servers and skills per thread

Ryco can add its own MCP servers to every agent session and hide skills from agents. You choose
them in three layers. Each layer overrides the one before it:

1. **This device** (Settings → MCP servers → _Ryco servers_): defines each server and whether
   new threads get it. _Skills_ lists the skills hidden from every agent.
2. **A project** (the project page → _New threads_): turns servers and skills on or off for new
   threads in that project.
3. **A thread** (the composer's _Tools_ menu): turns them on or off for that thread only.

A project or a thread only turns things on or off. It never defines a server. Thread state holds
names alone, never a command, URL or secret, and it survives restarts like the rest of the
thread. A thread created from another one (a fork, a delegated task, a plan's implementation)
keeps that thread's choices.

These servers are separate from the ones each provider loads from its own config files, which
you manage per provider under _Settings → MCP servers_. Ryco never writes a provider's config
files for its own servers.

## Keys and environment variables

A variable or header value can name environment variables instead of holding a key:

| Written            | Filled in with                                 |
| ------------------ | ---------------------------------------------- |
| `${NAME}`          | the variable `NAME`                            |
| `${env:NAME}`      | the same (Cursor's spelling)                   |
| `${NAME:-default}` | `NAME`, or `default` when it is unset or empty |

Ryco fills these in each time a session starts. It reads its own environment first, then your
login shell (macOS and Linux). That way a key exported in your shell profile works even when the
desktop app did not start from a terminal, and a rotated key reaches the next session.

A server that names an unset variable is left out of the session, rather than started without
its key. The node logs which server and variable, and the Tools menu shows _Left out: NAME not
set_.

A value marked **Sensitive** is kept in the node's secret store, not in `settings.json`. Clients
only see that a value is stored. Removing the server deletes it.

## Which providers apply them

| Provider          | Servers                                                  | Skills                         |
| ----------------- | -------------------------------------------------------- | ------------------------------ |
| Claude            | per session                                              | per session (`skillOverrides`) |
| Codex             | per thread (`mcp_servers` thread config)                 | per thread (`skills.config`)   |
| GitHub Copilot    | per session                                              | per session (`disabledSkills`) |
| Cursor, ACP       | per session; URL servers only if the agent supports them | not supported                  |
| OpenCode          | not supported                                            | not supported                  |
| Grok, Antigravity | not supported                                            | not supported                  |
| Devin             | per session; URL servers only if Devin supports them     | not supported                  |
| Pi                | per session; a same-named server in `mcp.json` wins      | not supported                  |

OpenCode reads its MCP servers and skills from a configuration shared by every session in a
directory. Adding one thread's servers there would give them to the other threads too, so Ryco
adds none. Pi gets a thread's servers from Ryco's own extension for that one process; see
[Pi](./providers/pi.md#mcp-servers-and-agent-control). The Tools menu explains this for providers without support, and Settings lists every
provider under _Where they apply_.

The choices apply when a session starts. Changing a thread's tools restarts its idle session,
and a change in Settings or in a project applies from the thread's next message. You cannot
change a thread's tools while a turn is running.

## Agents adding a server

An agent can propose a server with `ryco_propose_settings_change`, using
`change.kind: "mcpServer"`. The proposal always waits for your approval, and the approval card
shows the exact command or URL and every variable.

An agent can never write a key into it. Every environment and header value must only name
environment variables (`${GITHUB_TOKEN}`, or `Bearer ${GITHUB_TOKEN}`). Sensitive values, literal
values, defaults (`${NAME:-…}`), and URLs with a user name or password are refused.

Set the variable yourself, in your shell profile or in the environment of the process that starts
Ryco. `ryco_settings_summary` lists the servers, their variable names, and which variables are not
set. It never shows a value.
