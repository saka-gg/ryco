# Opt-in tests

These test files skip themselves unless an environment variable turns them on. They need
something CI does not have (an installed and signed-in provider CLI), need one system, or report
numbers rather than pass or fail. Run them by hand when you change the code they cover.

Run one file at a time with the package's own Vitest, never `bun test` or the full suite.

| File                                                         | Turn on with                 | Needs                                                                                                | What it checks                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------ | ---------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/src/provider/acp/CursorAcpCliProbe.test.ts`     | `RYCO_CURSOR_ACP_PROBE=1`    | Cursor's `agent` on `PATH`, signed in (`agent login`)                                                | `agent acp` initializes and authenticates, `session/new` returns a model selector in its config options, and `session/set_config_option` switches the model in-session.                                                                                                                       |
| `apps/server/src/provider/acp/GrokAcpCliProbe.test.ts`       | `RYCO_GROK_ACP_PROBE=1`      | `grok` on `PATH`, with `XAI_API_KEY` set or after `grok login`                                       | `grok agent stdio` initializes and authenticates, `session/new` advertises at least one model, and a no-op `session/set_model` is accepted.                                                                                                                                                   |
| `apps/server/src/agentControl/Mcp/codex.integration.test.ts` | `RYCO_TEST_CODEX_MCP=1`      | `codex` on `PATH`                                                                                    | An installed `codex app-server` discovers Ryco's Agent Control tools before its first turn. It starts no model turn and writes no Codex config.                                                                                                                                               |
| `apps/server/src/provider/claudeCompactionCliProbe.test.ts`  | `RYCO_CLAUDE_NATIVE_PROBE=1` | Nothing beyond `bun install`                                                                         | How the Claude Code CLI bundled with the pinned Agent SDK compacts, which the compaction policy relies on. No inference: a temporary home and a loopback API endpoint. `RYCO_CLAUDE_PROBE_EXECUTABLE=/abs/path/claude` checks another binary. See [providers/claude.md](providers/claude.md). |
| `apps/mobile/src/persistence/snapshotCache.bench.test.ts`    | `RYCO_SNAPSHOT_BENCH=1`      | Nothing beyond `bun install`                                                                         | Not pass or fail: prints the snapshot cache numbers (launch read, bytes written while an agent streams) as JSON. `RYCO_SNAPSHOT_BENCH_OUT=/path/out.json` writes them to a file.                                                                                                              |
| `apps/desktop/src/desktopAccountKeys.windows.test.ts`        | `RYCO_TEST_WINDOWS_HELPER=1` | Windows, and the helper built with `node scripts/build-native-security-helper.mjs` in `apps/desktop` | The shipped security helper keeps an account's keys in Windows' own key store across launches and deletes them. CI runs it in **Windows helpers**.                                                                                                                                            |

```sh
RYCO_CURSOR_ACP_PROBE=1 bun run --cwd apps/server test -- src/provider/acp/CursorAcpCliProbe.test.ts
RYCO_GROK_ACP_PROBE=1 bun run --cwd apps/server test -- src/provider/acp/GrokAcpCliProbe.test.ts
RYCO_TEST_CODEX_MCP=1 bun run --cwd apps/server test -- src/agentControl/Mcp/codex.integration.test.ts
RYCO_CLAUDE_NATIVE_PROBE=1 bun run --cwd apps/server test -- src/provider/claudeCompactionCliProbe.test.ts
RYCO_SNAPSHOT_BENCH=1 bun run --cwd apps/mobile test -- src/persistence/snapshotCache.bench.test.ts
RYCO_TEST_WINDOWS_HELPER=1 bun run --cwd apps/desktop test -- src/desktopAccountKeys.windows.test.ts
```

The provider probes talk to the real CLI the way Ryco's drivers do, so a failure after a CLI
update usually means the driver needs the same change. The Cursor and Grok probes use your
signed-in account; creating a session sends no prompt.

## Work tracking across clients and machines

Run these tests with Node 24, Git and Bun on a Unix host.

```sh
RYCO_TEST_WORK_TRACKING_E2E=1 bun run --cwd scripts test:e2e:cross-node -- workTracking.e2e.ts
```

The first test starts an isolated local Ryco node and opens independent WebSocket
connections. It exercises issue notifications, concurrent task creation, group
edits, assignees, revision conflicts, reconnect and deletion. It also checks
[review draft handoff](review-draft-handoff.md) across the two connections,
including competing saves and copy removal.

The second runs two Ryco processes with matching project, issue and task IDs.
It uses the board's task writer to save an assignment on the first machine.
A third connection edits the task on the second machine before the board can
save it. The stale edit must report a conflict. Both machines must keep their
own changes.

Each node gets its own temporary home, repository and forge command. These
tests run independently of the Docker project transfer suite.

## Concurrent browser storage

Run with the web package's Playwright Chromium installed. Five independent tabs
race to save review drafts and stash prompts, then compete to restore each prompt.
Each tab must see the same drafts and queue, and each prompt can be taken once.
The test repeats ten rounds each on HTTPS and plain HTTP to exercise Web Locks
and the IndexedDB fallback. Both origins use intercepted requests in a temporary
browser profile. No running server or user account is needed.

```sh
RYCO_TEST_BROWSER_STORAGE=1 bun run --cwd apps/web test -- src/browserStorageConcurrency.test.ts
```
