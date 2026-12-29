# Use Ryco from Codex, Claude Desktop or another MCP app

Connect one app to the Ryco machine that owns the project. Give each machine its own server entry
so the app can pick the right one. Keep Ryco running.

If your machines are linked to a Ryco Hub that has **Apps**, one address covers all of them and the
app signs in through the Hub instead: see [Connected apps](../hub-apps.md). The steps below are for
an app that talks to one machine directly.

## Connect an installed Codex profile

For Codex on the same machine, open **Settings → Agent Control**, enable Agent Control and find
**Connect an installed provider**. Next to the Codex profile, choose **Customize**, select
**Read only** or **Read and request work**, select the projects, then choose **Connect with
these permissions**. Ryco installs the entry and checks that the tools respond. Restart Codex.
The plain **Connect** button uses the older task-only permissions, which omit thread reads.

For Claude Desktop, another machine, Ryco Desktop on Windows or a profile Ryco didn't detect,
use the copyable configuration below.

## Connect from Settings

1. On the target machine, open **Settings → Agent Control** and enable Agent Control. In a
   multi-device view, check which device you're editing.
2. Open **Use Ryco in another app (MCP) → Show → New integration**. Choose the app and give
   the connection a recognizable name.
3. Choose **Selected projects** to limit the app to particular checkouts. **All current and
   future projects** includes projects you add later.
4. Choose **Read only** to share conversations, project preferences and scripts, worktree paths,
   Git status and a few machine defaults. **Read and request work** also lets the app ask to
   start tasks and create worktrees. Each change waits for your approval in Ryco. Use
   **Customize permissions** to remove individual grants or grant more access.
5. Choose **Create and pair**. Ryco saves a private credential on the machine. The configuration
   you copy contains only the launch instructions and an integration ID. A paired status means
   the credential is ready. The client still needs its configuration.
6. Choose **Same machine** or **Another machine via SSH**, then copy the configuration.
   - **Codex** — add the generated section to `~/.codex/config.toml` (or the config in
     `CODEX_HOME`). Restart Codex. Check the entry with `codex mcp list`.
   - **Claude Desktop** — open **Settings → Developer → Edit Config**. Merge the generated
     entry into `mcpServers` in `claude_desktop_config.json`. Save, fully quit and reopen Claude.
   - **Other stdio MCP clients** — use the generated command, arguments and environment in the
     client's MCP settings.

Keep other servers in your config. If a name is taken, rename the new server key. Treat
configuration from another machine like a command you are about to run. Review the paths and
only use machines and apps you trust. Thread messages and project scripts can contain private
information. Anyone who can already run programs as the Ryco OS user can read that user's
bridge credentials.

## Use another machine

For example, to run Claude Desktop on your laptop and work on a Mac mini, create the integration
on the mini. Check that `ssh -T -o BatchMode=yes mini true` works from the laptop without a
password prompt. In the SSH variant of the configuration, enter `mini` as the alias and copy
the result to Claude Desktop on the laptop. For a nonstandard port, set it in your SSH config.
Use a Mac or Linux target with a POSIX login shell and the account that runs Ryco.

The app starts the bridge over SSH. The MCP credential stays on the target machine. SSH requires
its own access to the machine. No MCP port needs to be forwarded. A connection is scoped to one
node and cannot follow its links. Add a separate entry for each machine, with its own grants.
An app that only accepts remote HTTP connectors cannot use this stdio setup.

## Set up a headless machine

Enable Agent Control on the running node. In a terminal on that machine, run one setup command
per app. Each call creates a fresh integration and prints the client configuration.

```sh
ryco mcp setup --client codex
ryco mcp setup --client claude-desktop --ssh mini --request-work
ryco mcp list
ryco mcp revoke <integration-id>
```

Setup defaults to read-only access to all current and future projects. Add `--project <project-id>`
to restrict it to one project. Add `--request-work` for approval-based tasks and worktrees.
Use `--base-dir` to select the same home as the running node. Add `--json` for machine-readable
output. Revoke a connection in Settings or with the CLI, then remove its entry from the client.

## Try it

- “Which Ryco machine and projects can you see? Find the thread about checkout timeouts and
  summarize the last three replies.”
- “On mini, inspect the storefront project and list its active worktrees. Ask Ryco to create
  a worktree on branch feature/cart from main. Wait for my approval and report the result.”

The app can verify the machine with `ryco_overview`, page through `ryco_list_allowed_projects`,
search with `ryco_search_threads` and read with `ryco_read_thread`. For a checkout without an
agent, call `ryco_create_worktree` with `requestId`, `projectId`, a new `branch` and optionally
`baseRef` (defaults to `HEAD`). The approval card shows the repository and refs. Ryco uses the
ref at execution time, registers the new checkout and skips the project setup script. Use the
returned proposal ID with `ryco_read_control_request` or `ryco_wait_for_control_request`. Reuse
the same request ID for retries. To start a new agent in a worktree, use `ryco_create_task`
with `environment` set to `worktree`.

## If pairing is unavailable

Use an explicit loopback bind, for example `ryco serve --host 127.0.0.1`, with Tailscale Serve off.
Hub-connected nodes disable external MCP by default. To allow it alongside Hub, the machine
owner can start the node with `RYCO_LOCAL_MCP_WITH_HUB=1` in its process environment. This also
makes existing, unexpired integrations usable and lets authorized owners manage integrations
while connected to Hub. Remove the variable and restart to restore the default. The separate
MCP listener still accepts only loopback requests with a dedicated credential. The Hub URL
does not serve MCP.

Review saved integrations in Settings before changing the machine's policy: an existing
unexpired integration may have a broader project scope than the new connection you intend.
The settings screen keeps revocation available while pairing is unavailable, and does not
turn the host policy on for you.

For a future desktop settings control, prefer a dedicated, local-owner confirmed read-only
connection with explicitly selected projects instead of a global switch that reactivates all
previous permissions. Display the effective policy, any restart requirement, and the exact
access being approved. A remote Hub session must not be able to change the host's policy.
Require fresh consent, keep revocation available, and qualify the opt-in and withdrawal with
synthetic separate-project tests before enabling it. This control is not implemented yet.

If the client loses its connection after Ryco restarts, restart the client's MCP server.
If you chose manual pairing, run the displayed command on the Ryco machine and enter the
one-time code when prompted. Keep codes and credentials out of client configuration.
See [Agent Control](../agent-control.md#standalone-read-grants) for individual grants.
