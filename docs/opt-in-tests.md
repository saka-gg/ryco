# Opt-in tests

These test files skip themselves unless an environment variable turns them on. They need
something CI does not have (an installed and signed-in provider CLI) or they report numbers
rather than pass or fail. Run them by hand when you change the code they cover.

Run one file at a time with the package's own Vitest, never `bun test` or the full suite.

| File                                                         | Turn on with                 | Needs                                                          | What it checks                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------ | ---------------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/provider/acp/CursorAcpCliProbe.test.ts`     | `RYCO_CURSOR_ACP_PROBE=1`    | Cursor's `agent` on `PATH`, signed in (`agent login`)          | `agent acp` initializes and authenticates, `session/new` returns a model selector in its config options, and `session/set_config_option` switches the model in-session.                                                                                                                       |
| `apps/server/src/provider/acp/GrokAcpCliProbe.test.ts`       | `RYCO_GROK_ACP_PROBE=1`      | `grok` on `PATH`, with `XAI_API_KEY` set or after `grok login` | `grok agent stdio` initializes and authenticates, `session/new` advertises at least one model, and a no-op `session/set_model` is accepted.                                                                                                                                                   |
| `apps/server/src/agentControl/Mcp/codex.integration.test.ts` | `RYCO_TEST_CODEX_MCP=1`      | `codex` on `PATH`                                              | An installed `codex app-server` discovers Ryco's Agent Control tools before its first turn. It starts no model turn and writes no Codex config.                                                                                                                                               |
| `apps/server/src/provider/claudeCompactionCliProbe.test.ts`  | `RYCO_CLAUDE_NATIVE_PROBE=1` | Nothing beyond `bun install`                                   | How the Claude Code CLI bundled with the pinned Agent SDK compacts, which the compaction policy relies on. No inference: a temporary home and a loopback API endpoint. `RYCO_CLAUDE_PROBE_EXECUTABLE=/abs/path/claude` checks another binary. See [providers/claude.md](providers/claude.md). |
| `apps/mobile/src/persistence/snapshotCache.bench.test.ts`    | `RYCO_SNAPSHOT_BENCH=1`      | Nothing beyond `bun install`                                   | Not pass or fail: prints the snapshot cache numbers (launch read, bytes written while an agent streams) as JSON. `RYCO_SNAPSHOT_BENCH_OUT=/path/out.json` writes them to a file.                                                                                                              |

```sh
RYCO_CURSOR_ACP_PROBE=1 bun run --cwd apps/server test -- src/provider/acp/CursorAcpCliProbe.test.ts
RYCO_GROK_ACP_PROBE=1 bun run --cwd apps/server test -- src/provider/acp/GrokAcpCliProbe.test.ts
RYCO_TEST_CODEX_MCP=1 bun run --cwd apps/server test -- src/agentControl/Mcp/codex.integration.test.ts
RYCO_CLAUDE_NATIVE_PROBE=1 bun run --cwd apps/server test -- src/provider/claudeCompactionCliProbe.test.ts
RYCO_SNAPSHOT_BENCH=1 bun run --cwd apps/mobile test -- src/persistence/snapshotCache.bench.test.ts
```

The provider probes talk to the real CLI the way Ryco's drivers do, so a failure after a CLI
update usually means the driver needs the same change. The Cursor and Grok probes use your
signed-in account; creating a session sends no prompt.
