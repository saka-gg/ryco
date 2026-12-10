# Import local Codex, Claude Code and Pi conversations

## Import whole projects

Open the command palette and choose **Import from Codex, Claude Code or Pi…**. The same dialog opens
from **Import projects…** on the banner an empty sidebar shows (its **×** hides it for good on that
device), from **Import from Codex, Claude Code or Pi** in the welcome tour's project step, and from
**Import projects…** in Settings above the conversation import described below.

1. The dialog lists each source store on the node, Codex, Claude Code and Pi, including stores that
   provider instances declare, with the instance and model that continue its conversations. Uncheck
   stores to skip, include archived conversations if you want them, and choose **Find projects**.
   Every page of each store is read with the same bounded discovery as below.
2. Conversations are grouped by the folder they ran in as the node resolves it today (its real
   path), never by name or Git remote. A linked spelling and the real folder are one group, and
   Codex, Claude Code and Pi conversations from one folder share it. Each group proposes a destination:
   the Ryco project whose folder holds it (the closest one when projects nest), else a new project
   in that folder. A folder that no longer exists, or a conversation without a recorded folder,
   needs a project picked by hand; Ryco never proposes a new project for a folder that is gone (one inside an existing project still goes to that project). Any
   group's destination can be changed before importing.
3. Select whole groups, or expand one and pick single conversations. Already imported and paused
   (quarantined) conversations cannot be selected. **Import selected** creates each new project with
   the same `project.create` command the project picker sends, right before its first conversation,
   then imports one conversation at a time with the conversation import below. **Stop** ends after
   the conversation in progress, so no empty project is left for groups it did not reach.
   **Retry failed** retries only the failures and reuses the projects created before.

The node checks every new project's folder against its workspace access policy, like any added
folder, and only links folders that exist; it never creates one. Discovery stays owner-only and
unavailable on workspace-restricted nodes. Imports still need canonical target folders: a project
added under a linked path does not match the real folder, so its group proposes a new project at
the real path instead. Nodes older than this dialog do not resolve folders; their conversations
are grouped by the recorded folder. Grouping, destinations and the run live in
`@ryco/client-runtime/state/sessionImport`; the native app has no import screen yet.

## Import single conversations

In **Settings → Data & backup → Import conversations** (for the device chosen in its device bar), choose a source and find
conversations. Select individual conversations,
choose an existing Ryco target project, and select an available provider/model for future turns.
A replacement project can be used when the original folder moved or no longer exists. Add a folder
through the normal project picker first if it is not already a Ryco project. Targets must be existing
canonical directories; linked target paths are refused so native continuation uses the same project
store on later turns.

Discovery runs on the backend machine, including when settings are opened remotely. It is owner-only
and disabled on workspace-restricted servers because global provider archives can contain unrelated
project history.

Choose a **Source store** explicitly. Available stores are the backend's default `CODEX_HOME`
(or `HOME/.codex`), `CLAUDE_CONFIG_DIR` (or `HOME/.claude`) and Pi session directory (see below),
plus Codex/Claude/Pi provider-instance stores declared in node settings. Discovery scans only the chosen store's session directories;
it never searches arbitrary home directories. At most 128 source declarations are resolved.
Canonical path aliases, defaults and disabled declarations are deduplicated. Disabled instances
can declare a discoverable store, but cannot continue an import. Missing or invalid declarations
are omitted. Only enabled, installed, available continuation instances using the selected canonical
store are offered; models remain restricted to that instance's available catalog.

Codex resolves `homePath` before the instance/process `CODEX_HOME`, then `HOME/.codex`.
Its `shadowHomePath` is an authentication overlay: discovery and continuation matching use the
shared history home, with the same authoritative layout resolver and materialization as the driver.
Claude resolves `CLAUDE_CONFIG_DIR` before `.claude` under its configured `homePath` or effective
`HOME`. Instance environment variables are merged with the backend environment in the same order
as the provider driver. Relative home/store declarations are resolved before the provider enters
the project folder. Linked archive directories and transcript files are not traversed.
Pi resolves its session directory the way Pi 1.9 does: `PI_CODING_AGENT_SESSION_DIR`, else the
`sessionDir` setting in `<agent dir>/settings.json`, else `<agent dir>/sessions`, where the agent
directory is `PI_CODING_AGENT_DIR` or `HOME/.pi/agent` (instance variables merged over the
backend's, as the Pi driver starts `pi`). A leading `~` is the home directory. A relative
`PI_CODING_AGENT_SESSION_DIR` makes the store unavailable and a relative `sessionDir` is ignored
(the default store is used), because Pi resolves both against each project folder; a malformed
`settings.json` makes the store unavailable. A project's own `.pi/settings.json` `sessionDir` is not
read. Discovery accepts Pi's default layout (`<store>/--<encoded folder>--/<time>_<id>.jsonl`) and a
custom store's flat layout (`<store>/<time>_<id>.jsonl`), never deeper or through links.
Runtime, import discovery and storage cleanup share a pure source-path parser. Cleanup protection
additionally retains legacy/default histories, disabled instances, Codex shadow/archive paths,
Claude history layouts, OpenCode database sidecars and configured Cursor exports. Import discovery
can therefore offer a smaller set of continuation-capable stores without narrowing cleanup protection.
The web importer is available on desktop/tablet presentation; there is no native importer screen yet.
The frozen web phone tier is unchanged.

Search covers each bounded page's titles and source folders; **Search next page** continues the scan.
Discovery visits at most 10,000 directory entries and 2,000 transcript files, and reads at most 50
files / 32 MiB per page, checking a three-second budget between reads. Individual files are limited
to 16 MiB, records to 1 MiB, files to 20,000 records, and histories to 2,000 messages. Cached display metadata is invalidated
by file size, modification time and inode. Files exceeding limits, malformed UTF-8/JSON, incomplete
message chains and unfinished final turns are skipped with a visible count. No partial transcript is
silently imported. Source histories are never modified.

Imports show supported user and final assistant text in chronological order. Claude's selected
parent chain is followed through non-display records. Pi sessions (format versions 2 and 3) follow
the branch of the file's last entry, the one Pi resumes, back to its root; each turn shows the user
text and the text of assistant messages that did not end in a tool call (thinking, tool calls, tool
results, system, custom and summary entries, and images are skipped; unknown entry types are
tolerated). The title is the latest `session_info` name on that branch (set with `/name`), else the
first user message. A Pi session that ends at a user message, a tool result or an assistant tool
call is unfinished. Version 1 sessions (no entry tree) and session ids Pi itself would refuse are
skipped as unsupported. Hidden reasoning, analysis/commentary channels,
unknown payloads, tools and attachments are not reconstructed. Recognizable API tokens, bearer tokens
and private keys are redacted from display text. The provider-native copy retains the provider's own
context; it is never sent to the browser as raw data. Archived Codex conversations stay archived.
Historical messages have distinct import IDs and completed legacy turn IDs, and a provenance activity
marks the boundary before new work.

Each conversation is forked before its Ryco thread is published. Codex uses `thread/read` and
`thread/fork` at a completed turn. Claude uses the installed SDK's `forkSession` in an isolated,
time-limited process, relocates only the newly created copy into the target project's native store,
and verifies `getSessionMessages` there. The SDK determines the project-directory key. Pi is forked
without a Pi process by a port of Pi's own `SessionManager.forkFrom`: a new
`<time>_<new UUID v7>.jsonl` in the target folder's session directory (`--<encoded folder>--` in the
default store, the store itself for a custom one), holding a new version 3 header with `cwd` set to
the canonical target folder and `parentSession` naming the source file, followed by every other
source entry as Pi serializes it (ids and parents unchanged; a version 2 `hookMessage` role becomes
`custom`). The copy is written under a temporary name in that directory and hard-linked into place,
so the final name never holds a partial file and nothing is overwritten. Pi continues the session
in the folder its header records. Its resume cursor names the copy's file and id and, per imported
turn, the entry of its user message, so Ryco rollback can fork the copy at an imported turn. No
flow submits a model turn. Future Ryco turns resume the copy, never the original source ID.

The durable import ledger pins the original project, provider configuration and source identity.
Completed retries never create another thread. Failed items show an error and can be retried using
**Import selected / retry failed**; successful items are excluded from the retry. Prepared operations
restart directly from their pinned command and source store, even when a retry omits its store key.
A returned native identity is saved before further verification, so an interrupted operation retries
that exact copy. Every copy, including a normal successful fork, passes the same source, native
provenance/completeness and file-fingerprint checks before publication. Older unpublished ledger
rows lacking copy evidence are verified and upgraded conservatively; they are never automatically
forked again. Changing the pinned source, copy, target, store or provider blocks publication.

Publication admission runs in the orchestration queue. It revalidates the pinned state after queued
project changes and serializes with settings writes/reloads. Binding and history projection share
a SQL transaction; an admission failure rolls both back and leaves the command receipt retryable.
Native verification runs before this short transaction. Completed retries preserve the current
runtime cursor and do not require the original archives to remain available.

## Recovery limits

If a process dies or times out inside a native fork before its new ID is saved, the external side
effect cannot be proven absent. The item is explicitly paused rather than automatically forked again;
only that item is quarantined. Possible orphan copies are excluded using Codex session metadata
`forked_from_id`, Claude SDK message `forkedFrom.sessionId` and Pi header `parentSession` evidence.
A Pi copy's origin is the session id in the file name `parentSession` names (`<time>_<id>.jsonl`,
the name Pi and the import give every session file); the parent file itself is not read. Other source histories
remain discoverable and importable. No provider files are deleted during recovery.
Owners can choose **Inspect existing copies** on a quarantined source. Inspection uses the pinned
canonical store, source fingerprint, provider configuration and target project. **Inspect next page**
continues a bounded scan (50 files / 32 MiB per page, the same file/record/message and three-second
between-read budgets as discovery). The pinned-source read counts toward the page allowance.
Native verification moves to the next page when it would exceed the remaining read/byte budget.
A complete, unchanged, uncapped scan must prove exactly one
candidate. The UI shows at most eight native session IDs and message counts, never raw transcripts,
provider context, credentials, or arbitrary path/ID inputs. Inspection receipts are bounded to 32
process-local scans and expire after ten minutes; restart or expiry requires inspection again.
Expiration never proves that a fork is absent.

**Adopt proven copy** is offered only after the server verifies independent candidate identity,
`forked_from_id` / `forkedFrom.sessionId` provenance, unchanged provider-native message context,
and completeness in the pinned native target store. Codex also verifies its effective app-server
home, thread ID, rollout path, cwd and completed full native turns through `thread/read`.
Claude asks the installed SDK for the target's project key and verifies `getSessionMessages` there.
Pi verifies that every non-header entry of the copy equals the source's (after Pi's version 2
migration), that the ids differ, that the header's `cwd` is the target folder and `parentSession`
the pinned source file, and that the copy lies in the directory Pi would have written it to.
A copy interrupted before Claude relocation remains paused; reconciliation does not relocate it.
No recovery action creates another fork, deletes provider files, or submits a model turn.

Zero, multiple, unreadable, incomplete, capped, linked, changed or mismatched candidates leave the import
paused. Even an unreadable unrelated file prevents a uniqueness proof because it could hide another
fork. Changed source contents, settings, store aliases or target folders require restoring the pinned
state and inspecting again. Compatibility checks are conservative: a fork whose native context no
longer matches the original cannot be adopted. There is no manual override for ambiguous evidence.

Adoption rechecks the evidence, atomically saves the copy's ID, file and fingerprint in the durable
ledger, then uses the existing import publication path. Concurrent owners and repeated adoption reuse
the saved copy and command receipt. After a crash before publication, retry verifies the saved copy
again; after publication it preserves the thread's current runtime cursor. If adoption reports an
interrupted publication, find conversations again and use **Import selected / retry failed** with the
original selection. A copy whose source changed during the initial fork is also retained but not
published as mismatched history. These cases remain paused until the pinned source is restored.
Deleting a completed imported thread does not reset its deduplication identity.

## Implementation references

- [Codex app-server](https://developers.openai.com/codex/app-server/): read, fork and resume APIs.
- [Claude Agent SDK sessions](https://code.claude.com/docs/en/agent-sdk/sessions): independent forks.
- Installed Claude SDK TypeScript declarations: `forkSession`, `getSessionMessages`, `SessionKey`
  and `SessionStore`; synthetic tests exercise the installed SDK without an account or model request.
- Published `@earendil-works/pi-coding-agent` 1.9.0: `docs/session-format.md`, `docs/sessions.md`,
  `docs/settings.md` and `SessionManager.forkFrom` in `dist/core/session-manager.js`.
- [Synara v0.9.0 / v0.9.2](https://github.com/Emanuele-web04/synara) project import implementation and
  [changelog](https://www.trysynara.com/changelog) were reviewed as behavioral references. This
  implementation does not copy Synara code.
