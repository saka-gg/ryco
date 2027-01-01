<div align="center">

<img src="./assets/ryco-logo.png" width="128" alt="Ryco" />

# Ryco

**A fast local workspace for coding agents.**

Codex · Claude · GitHub Copilot · OpenCode · Grok Build (Early Access) · Antigravity (Early Access) · Devin (Early Access) · Pi (Early Access)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=flat-square)](LICENSE)
[![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Linux%20%7C%20Windows-blue.svg?style=flat-square)](https://github.com/saka-gg/ryco/releases)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0-3178c6.svg?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-1.3-fbf0df.svg?style=flat-square&logo=bun&logoColor=black)](https://bun.sh)
[![Electron](https://img.shields.io/badge/Electron-40.9-47848f.svg?style=flat-square&logo=electron&logoColor=white)](https://www.electronjs.org/)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2.svg?style=flat-square&logo=discord&logoColor=white)](https://discord.gg/)

</div>

---

## What is Ryco?

Ryco is a small, practical workspace for AI coding agents. It runs Codex, Claude, GitHub Copilot, OpenCode, Grok Build, Antigravity, Devin, and Pi side by side, with fast local workflows, clear per-provider customization, and visibility into provider behavior.

It ships as a cross-platform desktop app (macOS, Linux, Windows) and as a local web CLI backed by an Effect/TypeScript server and a React/TanStack UI.

## Features

### Coding agents

- **Codex** — via Codex app-server, with usage windows surfaced in the UI
- **Claude** — via the Claude Agent SDK, including usage windows when available
- **GitHub Copilot** — via `@github/copilot-sdk`
- **OpenCode** — via `@opencode-ai/sdk` or a configured OpenCode server URL
- **[Grok Build](./docs/providers/grok.md)** _(Early Access)_ — local agents through the bundled `@cursor/sdk`
- **Antigravity** _(Early Access)_ — Google's Gemini agent via the Antigravity CLI's official ACP server (`agy acp`)
- **Devin** _(Early Access)_ — Cognition's Devin CLI via its ACP server (`devin acp`)
- **Pi** _(Early Access)_ — the Pi coding agent via its RPC mode (`pi --mode rpc`), with its own skills, extensions and model providers
- Multiple **named provider instances** per driver (e.g. `codex_personal`, `claude_openrouter`) with independent config, environment variables, auth identity, model preferences, and accent colors

### Workflow

- **Git worktree management** — create and track worktrees per branch, PR, issue, or Jira work item, with status buckets (idle, in_progress, review, done)
- **Multi-terminal drawer** — split terminals, custom tabs, clickable file & path links; the chat-bar toggle button reflects open/closed state
- **Composer attachments** — attach GitHub, GitLab, Forgejo, Bitbucket, or Azure DevOps issues and pull/merge requests as structured turn context (`#` keyboard trigger). Title, body, metadata, and recent comments are forwarded to the agent
- **Diff panel with occurrence search** — fast navigation inside large changes
- **Diff line click → editor** — opens your configured editor at the exact file and line
- **Default editor memory** — remembers your preferred editor for opening workflows
- **Symlink-aware project paths** — Dropbox-on-macOS and other symlinked roots are recognized as the same workspace whether opened from `/Users/you/Dropbox/...` or `/Users/you/Library/CloudStorage/Dropbox/...`
- **Thread workspace panel** — browse files, review diffs, and jump between workspace/review/terminal views without leaving the thread

### UI & customization

- **Custom themes** — full theme editor with live preview, import/export, and a reusable color picker component
- **Keybindings** — customizable shortcuts for terminal toggle, diff toggle, new chat, script execution, and more (see [KEYBINDINGS.md](./KEYBINDINGS.md))
- **Command palette** — searchable commands with thread and model jump bindings (`Cmd+K`)
- **Lexical-based prompt composer** — rich editing with formatting
- **Preview panel** — syntax-highlighted diffs with file-tree navigation
- **Project favicon resolver** — auto-detected per-project icons in the sidebar
- **Branch toolbar** — branch selector plus local/worktree environment selector integration
- **Project folders and grouped repositories** — organize local and remote projects in the sidebar
- **Unified cross-node workspace** — see eligible projects and threads from every machine in one
  Inbox or Projects view, with exact machine provenance and demand-driven connections
- **Projects across nodes** — copy a project to another machine (clone or send the files, with
  unpushed commits, uncommitted changes, settings and a setup step), add projects on any node with
  folder search, and see every node a project is on in the project selector. See
  [docs/features/cross-node-projects.md](./docs/features/cross-node-projects.md)

### Integrations & infrastructure

- **Provider-native MCP management** — manage Codex, Claude, Copilot, Grok Build, and recognized
  OpenCode MCP profiles from one capability-aware settings surface. See
  [docs/providers/mcp.md](./docs/providers/mcp.md)
- **Agent Control** — automatic, ephemeral access for supported Ryco sessions plus verified one-click
  installation for standalone provider clients. [Connect Codex or Claude Desktop over MCP](./docs/user/outside-agents.md)
  to read threads and request worktrees locally or over SSH. See [docs/agent-control.md](./docs/agent-control.md)
- **Source-control and work-item providers** — GitHub, GitLab, Forgejo/Codeberg, Azure DevOps, Bitbucket, plus Jira project/work-item workflows. See [docs/source-control-providers.md](./docs/source-control-providers.md)
- **Remote environments** — saved HTTP/WebSocket environments, pairing links/sessions, SSH utilities, and Tailscale endpoint/Serve helpers
- **Outbound Hub connector** — optional device-enrolled relay access for nodes behind NAT/CGNAT, with one bounded outbound WebSocket and no additional listener. See [docs/hub-connector.md](./docs/hub-connector.md)
- **Hosted Hub client** — explicit same-origin passkey sign-in, authorized node selection, and ticket-authenticated relay transport reusing the standard Ryco session UI. See [docs/hosted-hub-client.md](./docs/hosted-hub-client.md)
- **Auto-updates** — `electron-updater` with in-app update notifications in the sidebar
- **Observability** — local trace files, provider event logs, and optional OTLP trace/metric export. See [docs/observability.md](./docs/observability.md)

## Install

> [!WARNING]
> Install and authenticate at least one provider before use:
>
> - **Codex** — install [Codex CLI](https://developers.openai.com/codex/cli) and run `codex login`
> - **Claude** — install [Claude Code](https://claude.com/product/claude-code) and run `claude auth login`
> - **OpenCode** — install [OpenCode](https://opencode.ai) and run `opencode auth login`
> - **Grok Build** — enable it in **Settings → Providers & models** and sign in, or configure `CURSOR_API_KEY` on the provider instance
> - **Antigravity** — install the [Antigravity CLI](https://antigravity.google/docs/getting-started), run `agy acp --login`, then enable it in Settings → Providers
> - **Devin** — install the [Devin CLI](https://docs.devin.ai/cli), run `devin auth login`, then enable it in Settings → Providers
> - **Pi** — install [Pi](https://pi.dev) with `npm install -g @earendil-works/pi-coding-agent`, sign in to a model provider with `pi` then `/login` (or set the provider's API key), then add a Pi provider in Settings → Providers
>
> GitHub Copilot is also supported when its CLI and account are available on the machine running Ryco. Check **Settings → Providers & models** for live auth and version status.

### Run without installing

```bash
npx ryco-cli
```

### Desktop app

Get the latest installer from [GitHub Releases](https://github.com/saka-gg/ryco/releases) or use a package manager:

| Platform | Format                      | Install                                     |
| -------- | --------------------------- | ------------------------------------------- |
| macOS    | `.dmg` (Apple Silicon only) | Open the DMG and drag Ryco to Applications. |
| Linux    | `.AppImage` (x64 and ARM64) | `yay -S ryco-bin` (AUR)                     |
| Windows  | NSIS `.exe` (x64 and ARM64) | Run the installer that matches your PC.     |

There is no desktop build for Intel Macs; run `npx ryco-cli` there instead.

Official macOS builds are signed with Developer ID and notarized by Apple.

## Project status

Ryco is **very early**. Expect bugs and breaking changes. We aren't accepting contributions yet.

If you want to follow along, join the [Discord](https://discord.gg/) or watch the repo.

## Development

If you really want to dive into the code:

```bash
# Optional: only needed if you use mise for dev tool management
mise install

# Needs the Bun version pinned in package.json, Node.js 24, rustup (the pinned Rust toolchain
# installs itself) and, on Linux, a C/C++ toolchain and Python for node-pty
# (Debian/Ubuntu: sudo apt install build-essential python3)

bun install

# Run the desktop app in dev mode. Builds the server once at start; after later server changes run
# `bun run --cwd apps/server build:dev`, which restarts the app with them
bun run dev:desktop

# Run just the web app
bun run dev:web

# Build this checkout's CLI and restart this machine's node service with it
bun run node:update

# Required checks before finishing changes
bun fmt
bun lint
bun typecheck

# Vitest suite
bun run test
```

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening an issue or PR.

## Documentation

- [Architecture overview](./.docs/architecture.md)
- [Workspace layout](./.docs/workspace-layout.md)
- [Provider architecture](./.docs/provider-architecture.md)
- [Remote architecture](./.docs/remote-architecture.md)
- [Node identity primitives](./docs/node-identity.md)
- [Outbound Hub connector](./docs/hub-connector.md)
- [Hosted Hub client](./docs/hosted-hub-client.md)
- [Codex provider guide](./docs/providers/codex.md)
- [Claude provider guide](./docs/providers/claude.md)
- [Grok Build provider guide](./docs/providers/grok.md)
- [Antigravity provider guide](./docs/providers/antigravity.md)
- [Devin provider guide](./docs/providers/devin.md)
- [Pi provider guide](./docs/providers/pi.md)
- [Observability guide](./docs/observability.md)
- [Source-control providers](./docs/source-control-providers.md)
- [Projects across nodes](./docs/features/cross-node-projects.md)
- [Release process](./docs/release.md)
- [Keybindings](./KEYBINDINGS.md)

## License

Ryco's original code and modifications are licensed under the [MIT License](./LICENSE)
© Ryco Inc. Portions derived from third-party projects remain covered by their
respective notices, including [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)
and package-level license files.
