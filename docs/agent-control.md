# Agent Control

Agent Control lets coding agents inspect Ryco and operate threads. Private Ryco sessions execute
routine actions through the durable operation queue. Archiving, runtime permission changes,
project linking/unlinking or workspace changes, executable project scripts, system prompts, and
device lifecycle changes still require user approval. Routine input on the device attached to a
thread needs one approval per task (see `ryco_device` below). Standalone integrations remain
approval-only; [connected apps](#connected-apps) follow their own approval setting.

Agent Control also gives agents visual replies: with it on, they can answer with inline HTML pages
such as charts, tables, diagrams and mockups, shown in the thread above their written reply (see
[HTML renders](./user/html-renders.md)).

Private tools are advertised when the provider initializes, including before its first turn. Discovery
is scoped to the session's capabilities; mutations still require exact active-turn authority when
called. This matters for clients such as Codex that cache the initial MCP catalog.

## Private-session tools

- `ryco_capabilities`: provider instance IDs, model slugs, grants, and the complete available catalog.
  Each model lists the options a selection may set for it, when it has any: a boolean option by its
  id (`fastMode`, `ultrafastMode`), a select option with its values
  (`reasoningEffort=low|medium*|high`). `*` marks what applies when the option is not sent. See
  [Model options](#model-options).
- `ryco_create_threads`: a bounded batch of local or isolated-worktree threads, with an optional base
  ref. The caller's project, runtime permission and worktree-isolation restrictions still apply.
  An entry's `artifacts` hands over up to 20 of the caller's own artifacts (see
  [Handing over artifacts](#handing-over-artifacts)). An entry can also use a
  [specialist preset](#specialist-presets). By default all entries start at once. The request
  can set `maxConcurrent` (1 to 8) and the machine can limit starts across local requests.
  The first available entries start, and each later one waits, its first
  message held in its own thread's follow-up queue ("Waiting for a free slot"), until an earlier
  task stops working (its turn ended and nothing else runs in it, or it was
  archived, moved to Trash or deleted). Waiting tasks start in entry order, once the request has
  created all its tasks, with the chat's current model and modes (never above the runtime mode the
  task was created with), and the cap holds across a restart. Resuming a waiting task by hand starts it at once;
  it then counts against the cap. A task whose goal will continue its last turn keeps its slot
  through the goal's grace before that turn. A waiting returnToOrigin task never starts on its
  own once the chat no longer waits for it: stopping, archiving or deleting the chat,
  `ryco_task_cancel`, or its time limit. Its queue then waits for you instead of a slot ("Its
  chat stopped waiting for it"), and Resume starts it; `ryco_task_cancel` takes its first message
  out instead.
- `ryco_list_artifacts`: the caller's own thread's artifacts, newest first, with the ids a
  handover takes. Needs the `read` grant.
- `ryco_send_message`, `ryco_interrupt_thread`, `ryco_update_thread`: queue/steer work (a queued
  message joins the thread's follow-up queue as the agent's, visible and editable in the chat, and
  is sent when the thread is idle; the request completes once it is queued), interrupt a
  turn, rename/archive/restore, select models and options (see [Model options](#model-options);
  a `modelSelection` replaces the whole selection, so re-send the options to keep), set
  runtime/interaction/token modes,
  and set or clear a persistent goal. With `goalStatus` (`complete` or `blocked`) an agent reports
  on its own thread's goal, which ends automatic goal turns (see the Codex provider guide).
- `ryco_read_thread`, `ryco_search_threads`, `ryco_wait_threads`: paginated messages (the first
  page also lists the thread's queued follow-ups and why the queue waits), content search,
  and bounded waiting for completion or user attention. Background agents count as active work. A
  wait returns as soon as a waited thread settles or asks for attention: it wakes on the thread's
  session, turn, pending-request and background-work events instead of polling, and re-checks at
  least every 5 seconds. A wait returns each thread's five most recent messages; `messageLimit`
  (0 to 5) asks for fewer, and 0 returns the threads' state only.
- `ryco_inspect_thread`: model/goal/status details, native subagents and their messages, activities,
  plans, review checkpoints, and retained terminal output. History cursors expose older pages;
  partial subagent coverage is reported explicitly.
- `ryco_read_thread_diff`, `ryco_read_thread_file`: checkpoint patches and authorized workspace or
  worktree text files through the same services used by the right panel.
- `ryco_read_project`, `ryco_propose_project_update`: project preferences and revision-checked
  updates, including default model, system prompt, scripts, and preferred remote.
- `ryco_settings_summary`, `ryco_propose_settings_change`: the closed non-secret boolean preference
  allowlist. Provider credentials, connection settings and Agent Control policy are excluded.
- `ryco_usage_limits`: the usage limits Ryco last read for each enabled provider instance, or one
  by `instanceId`, and for each enabled CLIProxyAPI hub's accounts. Each window has the label the
  Limits page uses, the percent used, the reset time and the pace at the read; each instance has
  the read time and says when the numbers are re-served after a failed or throttled read. Hub
  accounts are numbered (`Account 1`, `Account 2`…) in the hub's order, with their provider. An
  instance a hub serves lists no windows of its own and points at that hub's entry. It never asks
  a provider or a hub for a new reading, so a hub shows accounts only after the Limits page or the
  composer's usage popup read it. It needs the `diagnostics.read` grant and no active turn, and
  leaves out emails, account names, ids, credential files, plans and credits (see
  [Usage limits](./providers/usage-limits.md#agents)).
- `ryco_browser`, `ryco_computer`: browser tabs and native app interaction when the desktop bridge
  and the corresponding user permissions are available. Browser `open` accepts `visible: true`.
  Browser `wait` works in every browser; `console`, `network`, `resize`, `appearance` and `upload`
  (files from the thread's workspace, as copies), network idle waits and automatic page-dialog
  answers (`dialog`/`promptText`) are Ryco-browser only.
- `ryco_device`: tap, swipe, type, hardware buttons, scroll to an element, launch an installed app
  and simulator settings on the simulator or emulator attached to the caller's thread (and to no
  other thread), plus describe, wait and app logs. Inputs return the settled screen as text. The
  first input of each task asks the user once with an "Allow Device for this task" card in the chat;
  the tool answers `pending` with a `proposalId` to wait on. An approved or declined card holds
  for the rest of the task, messages sent into it while the agent works included; Stop ends the
  task. Full-access threads skip the card. Boot, attach, install, URLs, recording and
  shutdown stay `ryco_propose_device_*` approvals. Not available to OpenCode sessions, whose Agent
  Control lease covers Computer Use only.
- `ryco_task_status`, `ryco_task_cancel`: status, results and cancel for tasks this chat delegated
  with `returnToOrigin` (see [Delegated tasks](#delegated-tasks)).
- `ryco_queue_list`, `ryco_queue_edit`, `ryco_queue_remove`: a thread's follow-up queue on the
  node. The list (the `read` grant) shows every entry, next first, with its revision and `mine`:
  whether this chat's agent queued it with `ryco_send_message` (`delivery: "queue"`) and no
  person has edited it since. Edit and remove (the `threads.send-message` grant and exact
  active-turn authority, run at once) change only those entries, before the node sends them and
  not while one is being steered: an edit replaces the text at the revision the list showed and
  keeps the entry's place, attachments, model and modes (a retry after a lost reply finds its
  edit applied); a removal of several is all or nothing. The node checks the ownership again
  when it applies the change. A person's entries (and an agent's entry a person edited), another
  chat's agent's and a schedule's stay out of reach. Private sessions only.
- `ryco_list_local_tasks`, `ryco_read_local_task`, `ryco_create_local_task`,
  `ryco_update_local_task`, `ryco_add_local_task_file`, `ryco_remove_local_task_file`,
  `ryco_start_local_task_chat`, `ryco_propose_local_task_delete`: the user's Tasks page (see
  [Tasks](#tasks)).
- `ryco_link_pull_request`: link a pull request the agent opened (or names, by number or URL) to
  its own chat's workspace, so Ryco shows it beside the chat, follows its state and settles the
  chat when it merges, without watching it. Same checks as watching: the repository must be the
  checkout's, and a pull request the user removed from the workspace stays removed. A chat on the
  project's main checkout is refused (the main workspace's pull requests are not shown with
  chats; watch the pull request instead). The answer says whether this chat's workspace or
  another workspace of the project has the link. Needs the pull request grant and an active turn. Thread search (inbox and palette) finds a chat by its
  workspace's pull requests: `#123`, `owner/repo#123` or the URL.
- `ryco_watch_pull_request`, `ryco_unwatch_pull_request`: have Ryco wake a chat with a pull
  request's news instead of polling (see [Pull request watches](#pull-request-watches)).
- `ryco_read_pull_request`, `ryco_read_ci_logs`, `ryco_propose_pull_request_respond`,
  `ryco_propose_pull_request_update`, `ryco_propose_ci_rerun`, `ryco_propose_pull_request_merge`:
  read the chat's pull requests and failing CI logs through the node's forge sign-in, and ask the
  user to post a reply, change a pull request, re-run failed checks or merge it (a whole native
  stack in one merge, or a chain of ordinary pull requests one by one) (see
  [Pull requests and CI](#pull-requests-and-ci)).
- `ryco_watch_command`, `ryco_unwatch_command`, `ryco_list_command_watches`: have Ryco run a shell
  command for the caller's own chat on an interval and wake it only when the output changes (see
  [Command watches](#command-watches)).
- `ryco_worktree_handoff`, `ryco_worktree_status`: move the caller's own chat out of the project's
  shared checkout into a new worktree on a new branch and continue there (see
  [Worktree handoff](#worktree-handoff)).
- `ryco_request_secret`: ask the user for a secret (an API key, a token) on a private card
  instead of in the chat (see [Secret requests](#secret-requests)).
- `ryco_html_preview`, `ryco_html_render`: check a self-contained HTML page in Ryco's headless
  browser, then show it inline above the reply as a sandboxed page that follows the user's theme,
  with a card at the end of the reply (see [HTML renders](./user/html-renders.md)). Both need the
  `html.render` grant and exact active-turn authority; a render counts toward the turn's attachment
  budget. Its result, like `ryco_attach_file`'s, names the stored artifact's id. A published page
  can call `ryco.send(text)` to send the reader's answer to its thread once they confirm it (see
  [Answering from a page](./user/html-renders.md#answering-from-a-page)).
- `ryco_list_nodes`, `ryco_suggest_project_destination`, `ryco_propose_project_import`,
  `ryco_propose_project_copy`: the user's other devices running Ryco, and setting a project up on
  this node or copying one to another node, always with the user's approval (see
  [Projects on other nodes](#projects-on-other-nodes)).

Mutation calls return a durable receipt. Reuse `requestId` when retrying the same action, then use
`ryco_wait_for_control_request` with `waitFor: "terminal"` to get dispatch results and created thread
IDs. Successful dispatch is not task completion: for delegated work, end the turn and let Ryco
wake the chat (below); use `ryco_wait_threads` only to follow other threads. An agent must never
approve its own pending requests.

### Model options

A model selection is `{ instanceId, model, options? }`, and `options` is a list of
`{ id, value }`. The ids and values a model accepts are the ones `ryco_capabilities` lists for
that model, on the private and the standalone endpoint alike, and nothing else is accepted: an
unknown id, a value of the wrong type or a select value the model does not offer refuses the
request.

- A boolean option takes `true` or `false`. The speed tiers are boolean: `{ "id": "fastMode",
  "value": true }` for Fast and `{ "id": "ultrafastMode", "value": true }` for Ultrafast, on the
  models that list them.
- A select option takes one of its listed values, for example `{ "id": "reasoningEffort",
  "value": "high" }`. The option's id differs between providers, so read it from the list.

`ryco_create_threads`, `ryco_update_thread` and the other tools with a `modelSelection` take the
options inside it. `ryco_create_task` on the standalone endpoint and the automation proposal tools
take `model` and `options` side by side. `ryco_update_thread` replaces the thread's whole
selection: changing the model without sending the options again drops them, Fast included.

## Specialist presets

With Agent Control enabled, select `/delegate-reviewer`, `/delegate-qa` or
`/delegate-implementation` in the desktop or tablet composer. Each shortcut drafts an editable
request for one worker to report back. Add the task and any files or directories to focus on,
then send when ready. The coordinator uses the existing delegation and approval flow.

An agent can also set `specialist` per entry in `ryco_create_threads`, locally or on a linked
machine. The `reviewer` preset requests prioritized findings without edits. The `qa` preset
requests test evidence, failures and reproduction steps. The `implementation` preset requests
changes, focused tests and remaining risks. Each asks for test commands and results or an
explanation of what went untested.

With a preset, `focusPaths` accepts 1–12 files or directories relative to the worker checkout,
up to 256 characters each, using forward slashes. These paths are guidance only. The preset
expands into the first message before review and request hashing. Permissions, checkout,
model selection and `returnToOrigin` remain explicit.

## Delegated tasks

An agent delegates by calling `ryco_create_threads` with `returnToOrigin: true` on each entry,
confirms the request with `ryco_wait_for_control_request` (`waitFor: "terminal"`), and ends its
turn. It does not poll. When a delegated task reaches a terminal state, Ryco wakes the delegating
chat with one automatic message, a normal queued turn that starts or resumes its session.

- **Batching.** Tasks that finish while the chat is busy, or together, arrive in one message with
  one section per task (at most 10 sections and 100,000 characters; the rest follow in the next
  message). Each section links the child and the originating chat.
- The desktop and tablet recap links to each known worker on its own machine. When available,
  open the exact turn diff, the worker's test report or failure message, current approvals and
  the workspace's PR checks. **Reply to coordinator** adds a reference to the report in the
  originating chat's draft. It keeps existing draft text and leaves sending to you.
- **Results and notices.** A finished task returns its final answer as JSON-escaped, untrusted
  reference data (the first 8,000 characters; the wake says when there is more), never as
  instructions or approval. A task that was
  interrupted, stopped (for example by a restart; it is not resumed), failed to start, received
  someone else's follow-up, was archived or deleted, whose request failed, or that did not finish
  within 24 hours of starting (or did not start within 7 days, for a task that waited for a
  free slot) returns a server-written notice instead, with no child text. A task that itself
  delegated returns its output after its own delegated work came back; if that follow-up run fails
  to start, or a restart cuts it off and none of its own delegated work is left to wake it again,
  it returns a stopped notice.
- **When it is delivered.** The chat must be idle: no running or starting session, no pending
  approval or question, no working background agents (a watcher-only "monitoring" state does not
  count) and no turn start waiting to bind. It does not matter whether the chat moved on to other
  work, its session was stopped by the idle reaper, or the server restarted. Starting a cold session
  for a wake is limited to one at a time.
- **Scope.** A wake never runs with more privilege or in a different checkout than the delegation
  had: if the chat's runtime mode was raised or its worktree changed, delivery waits. It also waits
  while Agent Control is disabled. A captured return that cannot be delivered within 24 hours fails
  without a message; open the child instead.
- **Stopping.** If you stop the chat while it is delegating or processing a delegation message,
  the remaining results are not sent automatically, and tasks still waiting for a free slot never
  start on their own. For a request with `maxConcurrent`, a Stop pressed before you approved it
  does not count, for its waiting tasks or for its results. Their queued first messages stay,
  paused, so you can still start one with Resume. Interrupts from agents, startup reconciliation
  and the server do not count. Deleting or archiving the chat, or archiving its worktree, cancels
  its returns too.
- **Task tools.** `ryco_task_status` lists up to 20 of this chat's returnToOrigin tasks (or one by
  `taskId`) with the run state, the return status and the redacted, untrusted result, or the
  notice for a task that ended without one. A task still waiting for a free slot of a capped
  request reports the run state `waiting`, with why; its 24 hours count from when it starts, and
  it is given up if it does not start within 7 days. Pending questions are reported only as a flag. Reading
  one finished task by `taskId` during the chat's own turn acknowledges it, so no separate
  automatic message is sent for it; a list never acknowledges, because a long list may not reach
  the agent in full. `ryco_task_cancel` stops the automatic return first and then interrupts the
  task's running turn through the normal routine interrupt request. A task whose first message
  was not sent yet (it waits for a free slot) has that message and the agent's own queued
  follow-ups taken out of its queue instead: it never starts, takes no slot, and reads as
  `interrupted`. A person's own queued messages stay. If the return is changing at
  that moment, it does not interrupt and asks for a retry.
- **Long results and messages.** A result read by `taskId` comes in pages of 8,000 characters:
  the reply is redacted as a whole first, so a page never shows part of a secret, and each page
  carries `version`, `offsetChars`, `totalChars` and `nextOffsetChars`. Passing `result: { version,
  offsetChars }` reads on. `ryco_read_thread` does the same for any message it cuts short (a
  message over 8,000 characters, or older messages past the page's 80,000-character budget): pass
  `message: { messageId, version, offsetChars }` to read up to 20,000 more characters. A message
  that is still streaming has no continuation yet, and a continuation of a message that changed
  since is refused. Offsets count UTF-16 code units and a page never splits a surrogate pair.
- **Stalled tasks.** A task that still runs but needs attention tells its delegating chat once per
  episode, with an automatic message that says it is still running and its result comes later:
  its first message started no turn within 3 minutes (`never-started`), it has waited 5 minutes
  for the person's approval or answer (`waiting-on-you`), or its provider was reported quiet on
  its running turn (`silent`, after the 15-minute liveness notice) and nothing happened since.
  `ryco_task_status` shows the current one as `run.stalled`. The message waits behind the same
  checks as results (the chat idle, in scope, not reverting, not stopped by the person, the
  delegating turn not reverted away) and, like a result, may start a chat's ended session through
  the shared cold-start budget. Stopping the turn a notice started stops that turn only; the
  task's result still returns. A task sends at most 3 such messages. Ryco never nudges,
  re-sends, interrupts or answers for a stalled task: that stays with the person or the
  delegating agent (`ryco_task_cancel`). The thresholds follow Synara's worker health.
- **Scope of the tools.** They cover only tasks created with `returnToOrigin` by this chat. Local
  Tasks and the standalone integrations' `ryco_read_task` / `ryco_wait_for_task` are separate.
  Return progress is also visible as `completionReturns` on the delegation request
  (`ryco_read_control_request`) and on its proposal card.
- **Returned artifacts.** A finished task's result brings back copies of the pages and files it
  published during its run (the newest 8; never ones that were handed over to it). They are
  attached to the automatic message, so the delegating agent receives them like an upload and they
  show in the chat's Artifacts tab, marked with the task they came from. A batch carries at most 8
  and 50 MiB in all; the message says how many stayed in their tasks. A returned artifact that is
  gone (its task was reverted) is left out.

### Delegation limits

Delegated tasks get the same Agent Control tools as the chat that started them, so a task can
delegate in turn. Settings → Agent Control → **Delegation limits** can stop that from running away.
These limits are off until the person sets them. Agents cannot change them.

- A delegation tree starts at a chat that was not delegated itself (a chat the person started, a
  fork, an automation run). Its tasks sit one level down, their tasks two levels down.
- **How deep tasks can go** (1 to 10 levels). A task at the last level gets no delegation tools
  at all: `ryco_create_threads` and `ryco_start_local_task_chat` are not offered to it. A request
  from deeper down is refused with a message that names the limit.
- **Tasks per chat** (1 to 1,000). How many tasks one tree may create in all, finished, stopped
  and archived ones included. A task the person deletes no longer counts. A request whose batch
  does not fit is refused as a whole before it is approved or run.
- The depth and tree limits are checked when a request is made, again before it runs, and once more for each
  task as it is created, so requests running at the same time cannot overshoot a budget.
- **Concurrent tasks on this machine** (1 to 32) controls automatic first starts across local
  delegation trees. Every new worker waits until its request commits. Ryco counts released
  queues, pending starts and running foreground turns across requests. A request can still
  apply a tighter `maxConcurrent`, which also waits for its own background work and unanswered
  questions. Lowering the machine limit leaves running work alone. Raising or clearing it
  releases eligible queues. A manual Resume can exceed the limit. The machine limit does
  not govern linked-node requests, external integration roots or later follow-ups.
- Limits apply to new requests. Tasks that already exist keep running, and a session that started
  before a lower depth limit keeps its tools until it restarts (its requests are still refused).
- Automation runs and chats a person starts are never children, so the limits do not cover them;
  automations have their own limit of 25 active per project.

## Pull request watches

An agent that waits on a pull request's checks or reviews calls `ryco_watch_pull_request` and ends
its turn, instead of polling, sleeping or running a watcher. The server reads the pull request every
2 minutes, with no app open, and wakes the chat with an automatic message when a check fails, the
required checks pass, someone else comments or reviews, or the branch starts to conflict (see
[Pull request watch](./pull-request-watch.md) for the reads, the fences and the limits).

- **Which pull request.** By default the one of the woken chat's workspace; one the agent just
  opened is discovered and linked first. A `number` or `url` may name a pull request of any
  workspace in the project, or one Ryco links to the woken chat's workspace once its repository
  matches the checkout's. The woken chat is the caller's own unless `threadId` names another chat
  of the project; the usual project, runtime-permission and worktree-isolation rules apply to it.
  Unwatching without a `number` or `url` stops the one pull request the chat watches (of several,
  the one of its own workspace); otherwise the answer asks which to stop.
- **Routine and quick.** Both tools need the `pull-requests.watch` grant and exact active-turn
  authority. The request runs at once and the tool waits up to 25 seconds for its outcome: the
  receipt's `result.detail` says what is watched and how the pull request stands now (failing checks
  are reported there, and only later changes wake the chat), or why it cannot be watched. When the
  answer says `timedOut`, follow it with `ryco_wait_for_control_request`.
- **Delegated chats.** A chat delegated with `returnToOrigin` whose result is still awaited cannot
  watch, and no chat can make it watch: it reports the pull request in its result, and the
  delegating chat watches it (a number or URL from another workspace of the project works).
- **Ending.** `ryco_unwatch_pull_request` stops the news; call it before handing the work back so the
  chat can settle (a watched chat never settles on its own). The user's Auto-fix CI keeps running.
  A watch also ends on merge, close, 8 failed reads in a row, 10 comment-only updates in a row,
  settling, archiving or a user Stop. A wake is news, not a merge decision.
- **Scope.** Agents cannot turn Auto-fix CI on or off. While Agent Control is off, an agent-started
  watch holds its news. Standalone integrations cannot watch pull requests.

## Pull requests and CI

Agents read and act on the pull requests of their own chat through the node's source-control
providers, with the node's sign-in for each host, instead of running `gh` or `glab` with the user's
own quota. Every tool takes an optional `number` or `url`; without one it means the pull request of
the chat's workspace, resolved like a watch's (see above). The tools need the
`pull-requests.manage` grant; Standalone integrations never get them. Each host serves what its
provider supports, and says so when it does not.

- **Reads run directly.** `ryco_read_pull_request` answers with compact core state: title, state,
  draft, branches, `headSha`, mergeability, review decision and reviewers, native stack layers, a
  checks summary (failed, pending, passed) and the unresolved review thread count. `include` adds
  `body`, `checks` (every check), `threads` (unresolved review threads with the ids the reply tool
  takes; `includeResolved` adds resolved ones) and `comments` (conversation comments and reviews).
  `ryco_read_ci_logs` returns the end of each failing CI job's log on the head commit (`maxLines`,
  default 150), with the steps that failed; `check` names one job or workflow.
- **Every write waits for the user.** `ryco_propose_pull_request_respond` (a comment, or a reply in
  a review thread and/or resolving or reopening it), `ryco_propose_pull_request_update` (title,
  description, draft, close or reopen), `ryco_propose_ci_rerun` (the failed jobs of the head's
  failing runs) and `ryco_propose_pull_request_merge` create a `pullRequestAction` request. It is
  never routine, in any runtime mode: the approval card shows the exact text posted, the runs
  re-run, or the merge method, head and stack layers. Each needs exact active-turn authority; follow
  the receipt with `ryco_wait_for_control_request`.
- **Merges are pinned.** A merge names `expectedHeadSha` (from `ryco_read_pull_request`). Right
  before it runs, the node reads the pull request again and refuses when the head moved, or when
  the open stack layers below it differ from the ones the user approved.
- **Stacks.** On GitHub, merging a layer of a native stack lands every open layer below it in the
  same merge. The merge tool refuses that unless it gets `stack: true`, and the card lists the
  layers it lands; to land a whole stack in one call, name its top layer with `stack: true`.
- **Chains.** A chain is ordinary pull requests that each target the previous one's head branch
  (not a native stack). Merging them one at a time with `expectedHeadSha` does not work well: each
  merge needs its own approval, and nothing retargets the next pull request, so it would merge into
  the previous head branch instead of the base. Pass `chain` instead: every pull request bottom
  first, each `{ number or url, expectedHeadSha }` (2 to 10), with no top-level `number`, `url`,
  `expectedHeadSha` or `stack`; `method` and `deleteBranch` apply to every merge. Proposing checks
  that they are all open, not drafts, in one repository, outside native stacks, at the heads named,
  and each based on the head branch of the one before. The card lists every pull request with its
  number, title, branches and exact head. The request is never routine, like every merge.
  Approved, the node first checks that every pull request is still at its head and base, and
  merges nothing otherwise. Then, bottom first, for each one it waits until the host has worked
  out whether it can merge (up to a minute), checks it, retargets the next pull request onto the
  bottom one's base, and merges it at its pinned head. Retargeting before the merge means deleting
  or squashing the merged branch never closes or strands the next one, on any host. The run stops
  at the first pull request whose head or base moved, that is closed, a draft, conflicting, behind
  a base it must be up to date with, blocked by the host's rules, has failing or running checks, or
  lacks a review the host requires, or that the host refuses to merge. Ryco never forces a merge
  and never asks for an admin or bypass merge. When it stops, the receipt says which pull requests
  merged, where it stopped and why, and which did not merge; a next pull request it had retargeted
  for the failed merge is set back to its old base. A merge the host queues (a merge queue) must
  land within the same minute before the next one merges, or the run stops there; the top one may
  stay queued. Chains work on every host that merges from Ryco (GitHub, GitLab, Bitbucket, Forgejo,
  Azure DevOps): all of them change a pull request's base through the same update call. Approved
  requests run one at a time on the node, so a long chain delays other approved requests while it
  waits. A restart in the middle fails the request like any other action (below): read the pull
  requests to see which merged, then propose the rest as a new chain.
- **Restarts.** Each host call is recorded as it completes and comments carry a marker, so nothing
  is posted twice. An action a restart interrupts is not replayed: the request fails and says to
  read the pull request first.

## Command watches

An agent that waits on something that is not a pull request (an issue reply, another
repository's CI, a deploy, a release) calls `ryco_watch_command` with a read-only check, a label
and an interval, and ends its turn. Ryco runs the check with no model involved and wakes the chat
only when its output changes (see [Command watch](./command-watch.md) for the rules and numbers).

- **Own chat only.** The tools take no thread id: a watch always belongs to the caller's chat.
  Starting or stopping needs the `commands.watch` grant and exact active-turn authority; listing
  needs the grant. They run at once (no approval) and never reach standalone integrations.
- **Full access only.** The chat must be in Full access and default mode, because Ryco runs the
  command later without asking. Leaving either ends its watches.
- **Delegated chats.** A chat delegated with `returnToOrigin` whose result is still awaited cannot
  watch; it reports what to watch, and the delegating chat watches it.
- **Ending.** `ryco_unwatch_command` stops one watch or all of them; call it before handing the
  work back so the chat can settle. A watch also ends after 10 wakes, 7 days, 8 failed runs in a
  row or output over 4 KB, and with the chat's Stop, settle, archive or Trash. The user can stop
  one with the `thread.command-watch.stop` command. A chat's watches wake it at most 30 times a
  day. While Agent Control is off, no run starts and no wake is sent.
- **Visibility.** The command is visible to anyone who may replay the chat's events, as the
  agent's own tool call already is: keep secrets out of it.

## Worktree handoff

An agent that started in the project's shared checkout and finds the work needs its own branch
calls `ryco_worktree_handoff` with a new `branch`, and optionally `baseRef` (default: the branch
the shared checkout is on), `startFromOrigin` (fetch the base from origin first; default off),
`runSetupScript` (default on) and `continuationPrompt` (its next step, up to 120,000 characters).
`ryco_worktree_status` says whether the chat already works in its own worktree and which branch a
handoff would start from.

- **Own chat only.** The tools take no thread id. A handoff needs the `workspaces.manage` grant
  and exact active-turn authority (the status needs the grant). It is a routine request: it runs
  at once and the tool waits up to 50 seconds for the outcome. Standalone integrations cannot use
  it, and a delegated chat whose result is still awaited cannot move.
- **Refusals.** A chat that already has its own worktree, an archived or settled chat, a project
  that is not a Git repository, a branch that exists already, and a branch name Git rejects or
  that would shadow another ref. Branch names must be printable ASCII: anything else (accents,
  emoji, spaces, invisible and text-direction characters, look-alike letters) is refused, so a
  name never reads differently from what Git stores and never names an existing ref in another
  Unicode form. Refused as shadowing: names that start with `refs/`, `heads/`, `tags/`, `remotes/`
  or a configured remote's name and a slash (such as `origin/main`); Git's pseudo-refs (`HEAD` and
  every `*_HEAD` such as `FETCH_HEAD`, `AUTO_MERGE` and the others Git keeps beside them); names of
  4 or more hex digits only (they read as abbreviated commit ids); names of an existing branch, tag
  or remote branch; and names Git already resolves (a commit, `stash`). All of these compare
  without letter case, because a checkout on macOS or Windows keeps its refs in a file system that
  ignores case: there `MAIN` is `main`'s ref, and a worktree on it would move the shared
  checkout's `main` with every commit.
- **Same worktree as every other.** The worktree is made like a delegated worktree (path policy,
  setup ownership, `.worktreeinclude`, submodules) and gets its workspace record. The project's
  setup script starts in a terminal unless the agent skips it or the user turned setup scripts
  off. Uncommitted changes in the shared checkout stay there.
- **Order with the turn.** The chat is re-pointed at the worktree (`thread.meta.update` and
  `thread.attach-to-worktree`), and the continuation joins the chat's follow-up queue as the
  agent's. The turn that asked keeps running in the shared checkout, so the agent ends it right
  after the call; the queue sends the continuation once the chat is idle, and that turn starts in
  the worktree with the conversation carried over (a resume, or a context handoff for providers
  that keep conversations per directory). Without a continuation the chat waits there for the
  next message.
- **Stop.** The handoff checks the turn that asked one last time after the worktree is made and
  just before the chat moves. A Stop of that turn (or a newer turn in the chat) before that check
  rolls the handoff back: the worktree and its branch are removed, and nothing is queued. A Stop
  after it keeps the move, and the continuation is queued with the queue held, with the hold a
  Stop records (`interrupted`), so nothing starts until the person resumes the queue. The queue
  decides that hold together with the add (`thread.queue.add`'s `holdIfTurnInterrupted`), so a
  Stop that lands just before the add is held too; a newer turn pauses the queue instead.
- **Rollback.** If the chat is archived, settled, moved or deleted while the worktree is made, or
  the move is refused (the chat's branch changed since the check), the worktree and its branch
  are removed again. Once the chat points at the worktree, nothing removes it: a later failure
  (linking the chat to the worktree's record, queueing the continuation, starting the setup
  script) is reported in the answer. A setup script that fails to start is named in fixed words
  (such as "the worktree folder was not found"); the error itself goes to the server log. A restart in
  the middle finishes the move when the chat already points at the worktree (linking it to the
  worktree's record and queueing the continuation with the queue held, as after every restart),
  and otherwise removes the worktree and its branch. The worktree stays when the chat is deleted.
- **Answer.** The receipt plus `worktreePath`, `branch`, `baseRef`, `startedFromOrigin`,
  `setupScript` (`started`, `no-script`, `skipped`, `failed`), `continuation` (`queued`, `held`,
  `skipped`, `failed`), `worktreeAttached` (whether the chat was linked to the worktree's record)
  and a `note` for the agent. The worktree path is the chat's own new
  checkout; it is read from the chat for the answer, and neither the receipt nor its `note`
  keeps it. When the outcome is not in within the wait, the answer says so (`timedOut`) and its
  `note` tells the agent to end its turn. Calling again with the same `requestId` answers with
  that request's receipt, also once the chat has moved.

## User action requests

Some steps only the user may take: a sign-in with a real account, a one-time code, a passkey, a
captcha, a consent screen. A surface hands its target to the user for them and waits: the browser
(`ryco_browser` action `handoff`, a Ryco browser tab) and the terminal. The request is
node-owned, like a secret request, and the same for every surface
(`apps/server/src/userActionRequests/userActionRequests.ts`):

- **Recorded.** `user-action.requested` (surface, a fixed `need`: `sign-in`, `verification`,
  `captcha`, `consent` or `input`, the agent's message of at most 300 characters, an optional
  target such as a tab or terminal id, and the expiry) and one `user-action.resolved` (outcome:
  `done`, `declined`, `timeout`, `cancelled`, `closed` or `condition-met`). Ids derive from the
  thread and the caller's own `requestId`, so a repeated call finds the same request; the first
  outcome wins. A thread holds at most 3 pending requests. They expire after 10 minutes by default
  (a surface may ask for 10 s to 1 h); the node records the expiry, also after a restart.
- **Pending input.** A pending request counts as pending user input, like a question: it holds
  settlement, queued wakes and restart continuation, and the phone's "input" alert names it by a
  fixed label only ("Login required in browser"), never the agent's message, a URL or page text.
- **The card.** Done and Won't do (`userActions.answerRequest`, owner only, never replayed), and
  Show where the client can show the surface (the desktop app for its own browser tabs). Other
  clients say "Continue on your desktop". The web phone tier shows no card.
- **Remote view.** A browser hand-off recorded with `remoteView` can be watched and driven by the
  node's owner from the phone app or another browser while it is pending: the node-browser tab id
  `handoff-<32 hex>` (from the request id) is served in front of the node's own browser runtime,
  owner only, through `nodeBrowser.read` stills, `nodeBrowser.input`, the frame socket and the
  relay frame tunnel (`docs/relay-frame-tunnel.md`). Every still, input batch and frame checks the
  request on the node and the desktop's own pending hand-off with the Ryco browser still enabled
  (`apps/desktop/src/computerUse/browserHandoffs.ts`), so the view stops the moment the request
  ends, expires, its tab closes, its thread is removed or the Ryco browser is turned off (which
  also ends the hand-off as cancelled). Only the node can call the desktop's bridge (bearer
  token); the per-hand-off viewer token only marks the hand-off's generation, so stale callers are
  refused. The card offers Open tab there; without
  `remoteView` it says to continue on the desktop.
- **Waiting.** A surface's tool waits at most 45 s per call (every Agent Control call is cut at
  60 s) and answers pending; the agent calls again with the same `requestId`. The surface may also
  watch its own condition (`watchUserActionRequest`, for example the browser's `done_when`), and
  every end, however it came, runs the surface's hook (`surfaceHooks.ts`), which gives the tab or
  terminal back.
- **Hints.** A surface may record `user-action.hint` activities for a pending request: links
  (http and https only, never with a user name before the host, each stored with the host the
  node's URL parser found; cards show that host beside the link and parse nothing themselves, and
  flag an international (punycode) host as one to check) and one-time codes it found, at most 3 of each and 4 updates per request,
  the newest replacing earlier ones. The card shows them with Open and Copy. They are never a
  timeline row, never in an alert, and their summary never carries the text.

## Secret requests

An agent that needs a secret calls `ryco_request_secret` with an environment variable name
(`key`, `^[A-Z_][A-Z0-9_]{0,127}$`), a one-line `purpose` and a dotenv `file` relative to its own
thread's checkout (default `.env`). The user answers on a private card (web desktop and the native
app, not the frozen web phone tier), and the node writes `KEY='value'` into that file
([Secret requests](./user/secret-requests.md) has the user's side).

- **Grant and authority.** The `secrets.request` grant, issued to private provider sessions like
  the others, and exact active-turn authority. Never on the standalone endpoint. The card is shown
  in, and the file written to, the caller's own thread and checkout: there is no `threadId`.
- **Checked when asked.** The file must be a plain relative dotenv path (`.env`, `.env.*`,
  `name.env`, `.dev.vars`, not a code or config extension such as `.env.js`) with no `..`, link,
  trailing-dot or `.git` segment, inside the checkout and in the checkout's own repository (not a
  nested one or a submodule). Git must ignore it (`git check-ignore`) and track no file of that
  name in any letter case (`git ls-files ':(icase)<file>'`), and an existing file must be named
  exactly so. A bad file fails at once and opens no card. A thread holds at most 5 unanswered
  requests, also when the agent asks in parallel.
- **Waiting.** The call waits up to `waitMs` (default 30 s, at most 45 s) and answers `pending`,
  `provided`, `declined` or `expired`, with the key and file, never the value. Calling again with
  the same `requestId` (and the same key and file) waits on the same card; a `requestId` reused for
  another key or file is refused. While pending, the agent may end its turn instead.
- **Recorded.** The thread records only `secret.requested` (key, purpose, file, expiry and an
  opaque `checkoutId` of the checkout, never its path) and one `secret.resolved` (status)
  activity. A pending request counts as pending user input: it holds settlement, queued wakes and
  restart continuation, survives a turn's end and a restart, and expires after 24 hours (the node
  records the expiry, also after a restart, and retries a failed record with backoff; past its
  expiry a request no longer counts as pending even unrecorded).
- **The answer.** `secrets.answerRequest` is owner-only and never replayed. It is written only
  while the thread's checkout has the recorded `checkoutId` (a removed worktree or a moved thread
  is refused, never redirected to the project's folder). The node checks the file again and
  writes it atomically with mode 0600 (other lines kept, the key's old assignment replaced),
  through a temporary file in the repository's Git directory, one write per file at a time, and
  only then records `provided`. Values with `$` or a backslash are refused (dotenv-expand and
  python-dotenv change them even in single quotes). Refusals carry a fixed reason, never the
  value.
- **Transport.** The value travels over the answering client's connection, and the node takes it
  only from a connection it saw as encrypted or as never on a network in the clear. The RPC
  principal records how the connection reached the node, from the node's own state, never from a
  client's claim (`RpcPrincipal.connection`, classified by `ws/rpcConnectionPath.ts`):
  - **Taken:** a relay channel in `e2ee` mode, on every tier (native IK, and web NX, whose records
    are sealed between the browser and the node, so the Hub relays ciphertext; the Hub still
    serves the web code, which no transport check can lift); a peer on this machine without
    forwarding headers: a loopback peer, or one whose address is the node's own end of the socket
    (the desktop app, a browser on the node, also at the node's LAN address, an SSH port
    forward); a TLS socket, or a peer on this machine whose forwarding headers say HTTPS
    (`X-Forwarded-Proto` or `Forwarded` `proto`, the last entry of each, every one present saying
    `https`), such as Tailscale Serve; a peer in Tailscale's range (`100.64.0.0/10` or
    `fd7a:115c:a1e0::/48`) that reached the node on one of the node's own Tailscale addresses, as
    `tailscale status` lists them (read with the answer, cached for a minute). The range alone is
    not enough: carrier-grade NAT and some cluster pod networks (kops, EKS) are numbered in it
    too. When the node cannot read its Tailscale addresses (no `tailscale` CLI on its `PATH`),
    a Tailscale peer is refused.
  - **Refused** with `SecretRequestError` `unencrypted-connection`, before the value is checked,
    written or recorded: a relay channel in `legacy` mode (or still negotiating, or closed), plain
    `ws://` from another machine, a loopback proxy that names a plain protocol or none, and a
    principal without connection facts. Forwarding headers from a non-loopback peer are ignored.
  - A decline carries no value and is taken over every connection, so a request can always be
    closed.
  - Not covered: the value has already crossed the connection when the node refuses it (the card
    cannot see the connection's state before it sends); a local proxy that passes a client's own
    `X-Forwarded-Proto` or `Forwarded` through untouched (one that sets only `X-Forwarded-For`,
    say), or a plain TCP forwarder on the node (`socat`, say), looks like the case it imitates;
    Tailscale Serve over plain HTTP is refused (Ryco sets Serve up over HTTPS); a Tailscale
    subnet router that masquerades (SNAT, its default) makes a client on its remote LAN look like
    a Tailscale peer, though the hop from that client to the router was plain.
  - A reverse proxy in front of the node must set the protocol header itself, overwriting
    whatever the client sent. With nginx: `proxy_set_header X-Forwarded-Proto $scheme;` (and no
    `Forwarded` passed through). Tailscale Serve already does.
- **Who else can read it.** Operators of a shared node can read the saved file with
  `projects.readFile`. Older clients and the web phone tier show the thread as waiting but have
  no card, so they can neither answer nor decline; the request then waits for its 24 hours.
- **Instructions.** Agents are told never to ask for secrets in chat, and to load a provided key
  from the environment without printing it or reading the file to see it.

## Terminals

`ryco_terminal` lets an agent use its own thread's terminals: the shells the user sees in the
terminal drawer (web, desktop and the phone app) and can type in at any time. One tool with an
`action`:

| Action      | What it does                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------ |
| `run`       | Types a command at the prompt and waits (at most 45 s) for its end; returns output and exit code |
| `read`      | `new` output since the thread's last look, the last `command`'s output (paged), or the `screen`  |
| `wait`      | Until the running command ends or `for_text` appears (at most 45 s)                              |
| `send`      | Types text and presses named keys (`Enter`, `Ctrl+C`, `Up`, ...)                                 |
| `interrupt` | Ctrl+C, then waits up to 5 s for the command to end                                              |
| `create`    | Opens another terminal of the agent's (`agent-<n>`)                                              |
| `list`      | The thread's terminals: owner, state, running command, last exit code                            |
| `close`     | Closes a terminal the agent opened                                                               |

- **What the agent sees.** A headless xterm.js per terminal an agent uses renders its output as
  the user sees it (carriage returns, colours and full-screen programs interpreted). Output is
  cut to `max_chars` (default 20,000, at most 60,000) keeping the end, a very long line is cut in
  its middle, and every cut names the exact call that reads the rest. Each thread has its own read
  position per terminal. Mirrors start from the retained history the first time an agent uses a
  terminal, follow its output events off the output path, keep 2,000 lines of at most 250
  columns (about 4 MB for a busy 120-column terminal, 7.4 MB at most), and are dropped after 10
  minutes without an agent call, also while a command runs (8 at most; a timer sweeps them, and
  the next call rebuilds one from the history; never one a wait or a hand-off holds, and when
  all are held a new one is refused, naming them). Read positions and the agent's commands are
  kept as output cursors outside the mirror, so after a rebuild `new` output, a command's output
  and its exit code are still right.
- **Command ends and exit codes.** zsh and bash terminals start with startup files that mark
  prompts, command starts and command ends (OSC 133, `terminal/shellIntegration.ts`) and then source
  the user's own (`$ZDOTDIR` or `~` for zsh, `/etc/bash.bashrc` and `~/.bashrc` for bash). Every
  mark carries a nonce made for that shell's spawn (`ryco=<nonce>`, handed over in
  `RYCO_SHELL_MARK_NONCE` and unset before any user file runs; afterwards it lives only in the body
  of the one function that prints the marks, which `typeset -f` / `declare -f` typed in that shell
  still shows; on Linux `/proc/<pid>/environ` also keeps the spawn's environment after the unset.
  Both stay inside that one terminal: every spawn gets a new nonce). Only marks carrying it count,
  so output that prints a look-alike mark (a file, a test, a remote host, iTerm2's or VS Code's own
  integration) never ends a command. The terminal manager reads the marks (at the prompt, typed at
  since, the last exit code) and removes them from the history it stores and from what clients
  receive: the nonce is never in a history file, `ryco_inspect_thread` or a client. Only the agent
  mirror gets the raw stream. The files are safe under `setopt nounset` and `set -u`. Other shells,
  or `RYCO_TERMINAL_SHELL_INTEGRATION=0` in the node's environment, fall back to a guess: the output
  went quiet at something that looks like a shell prompt and the process table shows the shell idle
  again; the exit code is then unknown, and results say so.
- **Still running.** A command that outlives its wait keeps running; the result says what it is
  doing: `working`, `waiting-for-input`, `full-screen` or `silent`, with `secret` when the prompt
  asks for hidden input and `sign-in` with the link and code of a device-code or browser sign-in.
  Hidden input is read from the tty itself where the node can: echo off in line mode is what
  `getpass`, `sudo`, `ssh` and `read -s` set up (Bun reads the flags directly, node-pty through
  `stty` on the pty device, a few milliseconds, only when a waiting command's output paused);
  otherwise from a secret word at the end of the cursor's own line. `run` and `wait` stop early
  when new output leaves the command waiting for input.
- **Every agent write is checked first,** in the terminal manager under the thread's lock, so
  nothing changes between the check and the write. `run` types only once the shell drew its prompt
  (with marks; a shell whose startup files wait for a key passphrase is refused), when no command
  runs, when nobody typed at that prompt since (a half-typed line is never extended), and never into
  hidden input. Keys typed while the command before ran are forgotten at the next prompt: what the
  command read (a pager's `q`) must never leave a refusal behind, so a line typed ahead that the
  shell then shows can still get the agent's command added to it. The command begins only once the
  agent mirror parsed every mark the manager had read at that prompt (the mirror parses later), and
  the write is refused, then tried once more, when the shell printed a mark since: an earlier
  command's end never counts as the agent's. Where the platform can read the tty's flags and the
  read fails, nothing is typed; where it cannot (Windows), the screen is the only sign and results
  say so.
- **Secrets.** `send` reads the tty's flags on every call and refuses to type text or characters
  while a hidden-input prompt shows, also right after it appeared or when no command seems to run (keys
  such as Ctrl+C and Escape still go through), and the tool tells the agent never to type a
  secret it was not given and never to ask for one in chat. What anyone types at a hidden prompt
  is never echoed, so it never reaches the mirror or the agent. Text the terminal displays does,
  including what the user typed at a prompt that echoes.
- **Access.** Only the caller's own thread's terminals (other threads stay readable through
  `ryco_inspect_thread`). Terminals the agent opened (`agent-<n>`) are its own. A terminal the
  user opened can be read; typing into it (`run`, `send`, `interrupt`) needs the user's consent
  for the task, a `terminalControlConsent` card, except in a Full access thread. A decline binds
  the task and keeps the agent from asking again for 10 minutes; only the user closes their
  terminals. The `terminals.control` grant, exact active-turn authority, private sessions only.
- **Clients.** A terminal an agent opens appears as an "Agent <n>" tab without opening or
  focusing the drawer, on the web and on the phone.
- **Hand-off.** `handoff` gives a terminal to the user for what the agent must not or cannot do: a
  password or sudo prompt, a 2FA code, `gh auth login` or another device-code or browser sign-in,
  a decision. It is a user action request (surface `terminal`, target the terminal id; see
  [User action requests](#user-action-requests)) with the agent's `requestId` and `message`, an
  optional `need` (default `sign-in` when the screen shows a sign-in, else `input`), optional
  `command` to start first and `expires_in_seconds` (30 to 3600, default 600). It ends when that
  command (or the one already running) finishes (`condition-met`, with its exit code), the user
  clicks Done or Won't do, it expires, the terminal closes or exits, or the agent cancels. While it
  waits, `run`, `send`, `interrupt` and `close` on that terminal are refused, read from the
  thread's own record (and refused too when that record cannot be read); `read` and `wait` still
  work. A shell never outlives the node, so the restart pass ends pending terminal hand-offs as
  `closed`. The node watches the terminal
  every second and records the sign-in links and device codes it shows as hints for the card. The
  result steers the agent (declined: do not ask again; timeout: ask in chat first) and carries the
  rendered output since the hand-off. The card's Show opens the terminal: the web drawer on that
  tab, the phone's terminal screen through the `terminalId` route parameter. The terminal's tab
  shows an amber marker while it waits.

## Tasks

The Tasks page is the user's to-do list on the node (problems, ideas, follow-ups), each task with
notes, a due day, a project, links (pull requests, issues, Jira items, branches, chats, pages) and
up to 20 files. Agents use it with the `ryco_*_local_task` tools. They are a different thing from
the runs a chat delegates (`ryco_task_status`).

- **Reading** needs the `local-tasks.read` grant: `ryco_list_local_tasks` (open, done or all tasks,
  by project or text, newest change first, with a notes preview; `offset` pages past the first
  answer's `nextOffset`) and `ryco_read_local_task` (one
  task whole, with its files and the chats started from it).
- **Changing** needs `local-tasks.manage` and exact active-turn authority, and runs at once.
  `ryco_create_local_task` takes a `requestId` that names the task, so a retry answers with the
  same one. `ryco_update_local_task` edits the title, notes, priority, due day, project or links
  (the whole list), and completes (`state: done`) or reopens a task; it passes the revision last
  read, and a task changed since fails until it is read again. `ryco_add_local_task_file` adds a
  regular file of the caller's workspace (a relative path, the same rules as `ryco_attach_file`);
  adding the same file again adds nothing. `ryco_remove_local_task_file` removes one.
- **Starting a chat**, `ryco_start_local_task_chat`, also needs `threads.create`. It submits a
  `ryco_create_threads` request with the entry's `localTaskId`, so the chat runs under that tool's
  project, runtime-mode and worktree rules, and `returnToOrigin` works as there. The first message
  is the task's title, notes and links unless a `prompt` is given. The chat is recorded under the
  task before it is dispatched and gets copies of the task's files; a task without a project joins
  the caller's, and one in another project can't be started from here. A completed task starts
  nothing. Starting a task's chat through `ryco_create_threads` needs `local-tasks.manage` too. A `ryco_create_threads` entry can carry
  `localTaskId` itself, but not together with `artifacts`.
- **Deleting** is never immediate: `ryco_propose_local_task_delete` asks the user, with the task's
  revision. The approved delete removes the task, its links and its files (its chats are kept), and
  fails if the task changed after it was requested.

Tasks are the node's own list, not one project's: these tools read and edit tasks of every
project. Only starting a chat is bound to the caller's project. Changes reach the Tasks page as
they happen. Standalone integrations have no task tools and cannot start a task's chat.

## Projects on other nodes

A node is one machine running Ryco (a laptop, a Mac mini, a server). Nodes only connect to each
other over links their owner created ([Linked nodes](linked-nodes.md), used by
[Threads on linked nodes](#threads-on-linked-nodes)); a project copy does not use them: the Ryco app
the user approves a request in holds connections to both and does the work. (What a
copy does, from the user's side: [Projects across nodes](features/cross-node-projects.md).) These
tools are for private sessions only; standalone integrations neither see them nor may propose
either kind.

- `ryco_list_nodes` (grant `nodes.read`): the node directory, the devices the user's own Ryco apps
  know and published to this node: `environmentId`, `label` (the name the user calls it, such as
  "Mac mini"), `platformOs`, `online`, `projectCopySupport` (`yes`, `no` or `unknown`),
  `isThisNode` and `lastPublishedAt`. When the publishing app knows them it adds `transport`
  (`direct`, or `relay` through the Hub, where one copy sends at most 24 MB of unpushed commits,
  changes or files), `defaultProjectDirectory` (the node's normal code directory) and `thisProject`
  (`{ present: true, path }` when this chat's repository is already a project there,
  `{ present: false }` when it is not; absent when the app does not know that node's projects).
  These are the user's own folder names; an agent uses them to avoid copying to a node that already
  has the project. When no other node is known, the answer says so: opening Ryco on a device
  connected to that node publishes its list.
- `ryco_suggest_project_destination({ name })` (grant `read`): this node's normal code directory
  (where its projects usually live) and a free folder in it for `name`, with that folder's state.
  Its paths are this node's only; it is the one tool whose result carries workspace paths, because
  the agent already runs on this node. For another node, `destination: { kind: "default" }` lets
  the approving app resolve that node's code directory.
- `ryco_propose_project_import` (grant `projects.import`): clone a repository into a folder on
  **this** node (by default `<normal code directory>/<repository name>`, missing or empty), register
  it as a project, then optionally run one setup command and start an agent thread that finishes
  setting it up. The node runs it once approved.
- `ryco_propose_project_copy` (grant `projects.copy`): copy a project of this node, or a
  repository URL, to **another** node. `target` is the node's `environmentId` or its label (a
  unique, case-insensitive match against the directory; zero or several matches fail and list the
  candidates). `destination` is `{ kind: "default" }` (the target's normal code directory, in a
  folder named after the source), `{ kind: "child-of-default", name }` or `{ kind: "path", path }`.
  The target clones from the project's remote; `bringCommits` and `bringChanges` also send unpushed
  commits and uncommitted changes (both default to true for a project, as in the copy dialog;
  nothing is sent when there is none), `copySettings` (default true for a project) its scripts,
  system prompt and avatar. `branch` checks out another branch, as the remote has it (then
  `bringCommits` and `bringChanges` default to false; changes on the source's own branch never come
  along). `setup: {}` takes the project's worktree setup script as it is when the request
  is made; `setup: { command }` names one. `followUpThread` starts an agent on the target after
  setup; without a `modelSelection` it uses the target's default model. A project that is a plain
  folder (not a git repository) has no remote: its files are sent node to node instead, without
  dependency folders such as `node_modules` and without `.env` files. `bringChanges` must stay true
  for that (it is what sends them), `branch` does not apply, and the approval card names the files
  it sends. Both nodes need a Ryco version with `capabilities.projectCopyFolders`.

After proposing, the agent ends its turn. When the request completes or fails, Ryco queues a short
note in the agent's chat (its follow-up queue, like `ryco_send_message`): it starts the agent's next
turn once the chat is idle, after the user's own queued messages. The note says where the project
is (node, folder, project id), how the setup command ended (its exit status), the setup thread's
title and id, and any warnings, or why it failed. The completed result carries the same as
`projectCopy` (`path`, `setup`, `followUpThreadId`, `warnings`). The note's ids follow from the
request, so a restart never queues it twice.

Both proposals are always approved by the user, never routine, and carry the risk tags
`creates-project`, `cross-node` (copies), `runs-commands` (a setup command or a setup thread) and
`copies-workspace-content` (commits or changes). The setup command is part of the approved plan and
is shown verbatim; nothing else ever runs as setup.

### Approving a copy

A copy is executed by the client that approves it, not by the node the request lives on:

1. The card shows the source, the target and the options, with what the copy brings and the setup
   command it runs (verbatim) without expanding the plan. Next to them, once the app has asked the
   target, it shows what approving does there: the folder (resolved from the target's path hints; "new folder",
   "renamed, folder exists" when the name is taken, or "existing checkout" when a checkout of the
   same repository is already there and becomes the project as it is) and the setup thread's model
   when the plan leaves it to the target's default. A problem (an option it can't honour, a remote
   the target can't reach, no ready provider for the setup thread) shows there too, and approving
   then changes nothing.
2. Only a Ryco app connected to the target can approve: the target must be in that app's own list
   of nodes and accept changes from it (through the Hub, as its owner). Phones, the mobile app and
   apps that do not know the target show "Approve in Ryco on a computer connected to <target>" and
   Reject.
3. Approving reads both nodes again and refuses if anything differs from what the card showed (the
   card then shows the new state), if an option can't be honoured exactly, or if the setup command
   would reach the target in any other form than the approved one. An agent's copy only clones (or
   links an existing checkout); a repository the target can't clone is copied from the Projects page
   instead, where the files can be sent.
4. The app accepts with a client-minted executor id (`executeOnClient`); the node binds the request
   to it, moves it to `executing` and hands the copy to no other app. The copy starts only once the
   proposal is `executing`, and shows the same progress toast as a copy from the dialog.
5. The app reports back: `started` once the target accepted the import (the node then waits up to
   six hours), then `completed` with the new project, its folder, how setup ended and the setup
   thread, or `failed` with the reason. The agent is woken with that outcome (see above). A request nobody reports on fails after two hours (six once started): "The app that
   approved this request did not report back".
6. Once the target runs the import, the app may close; it reports when it opens again. If it closed
   during the upload, it rebuilds the copy from the proposal while the node still runs it and goes on
   with the same ids; otherwise it cleans up what it left and reports `failed`.

### Example

The user asks the agent, in a chat of the project `ryco` on their laptop, to "set up ryco on my Mac
mini in the normal code directory". The agent:

1. calls `ryco_list_nodes` and finds `{ environmentId: "…", label: "Mac mini", online: true,
   projectCopySupport: "yes" }`;
2. calls `ryco_propose_project_copy` with
   `{ requestId, target: "Mac mini", destination: { kind: "default" }, setup: {}, followUpThread: { prompt: "Install the toolchain this repository needs and check that its tests run." } }`
   (the source defaults to this chat's project);
3. tells the user it waits for approval, then ends its turn.

The user's laptop app shows the card: "Copy to Mac mini · ryco", the folder
`/Users/me/Code/ryco` (new folder, Mac mini's code directory), the setup command `bun install`
and the setup thread's model. After Approve the copy runs, the Mac mini clones the repository,
registers the project, runs `bun install` and starts the setup thread there; the agent is woken
with where the project is on the Mac mini, that `bun install` succeeded and the setup thread's id,
and tells the user.

## Threads on linked nodes

A node the owner linked to this one ([Linked nodes](linked-nodes.md)) is reachable from this node's
agents: the thread tools take an optional `node`, the linked node's `environmentId` or its label.
Only links from this node to the target count (outbound links). The match is the exact
`environmentId`, else a case-insensitive exact label, else a unique partial label; none or several
fail and list the linked nodes. Without `node` every tool works on this node as before.
`ryco_list_nodes` marks linked nodes with `linked: { role, agentWrites, reachable }` and lists them
even when no app published them.

- Use `ryco_capabilities` with `node` to discover the target's providers and models.
  `ryco_list_projects`, `ryco_read_project`, `ryco_list_threads`, `ryco_search_threads`,
  `ryco_read_thread`, `ryco_inspect_thread`, `ryco_read_thread_diff`, `ryco_read_thread_file`,
  `ryco_wait_threads` and `ryco_queue_list` read the target directly. Search identifies the node
  on each hit. File reads and terminal inspection require an operator link.
- An operator link supports `ryco_create_threads`, `ryco_send_message`, `ryco_interrupt_thread`,
  `ryco_update_thread`, `ryco_queue_edit` and `ryco_queue_remove`. These return control request
  receipts. Each request pins the link and identifies the node on the approval card. A removed,
  replaced or downgraded link stops the operation. Archiving and permission changes still need
  approval. Only the chat pursuing a goal can report its completion or blocked status.
- Queue a message to start the next turn when idle. A steer follows the exact turn observed at
  submission. A rejected steer falls back to the queue unless the provider may already have it.
  The node checks queue ownership by link and chat. Updating both nodes enables editing and
  removing newly queued messages. Older entries without ownership information stay read-only
  for agents. A person's edit ends agent ownership.
- The caller's ceilings apply as on this node: a thread on the target never gets a more privileged
  runtime mode than the caller, and a worktree-isolated caller only creates worktree threads and
  only reaches threads in worktrees. Execution checks them again on the target thread (or project)
  it reads right before each command, so a target that became more privileged, left its worktree
  or was archived after approval is not acted on. `maxConcurrent`, `artifacts` and `localTaskId`
  do not apply on a linked node and are refused.
- The caller's delegation limits apply too: a chat at `maxDepth` may not create threads on a
  linked node, and every task started on one counts toward its tree's `maxTasksPerTree`.
- Work received over a link can continue over another outbound link with explicit user approval.
  This applies to chats started or steered from a linked node, chats that ran messages queued
  from that node and their descendants, including when both links are set to `auto`.
- This node executes the write: it sends the target the same commands the target's own clients
  send, with ids that follow from the request, so a restart resumes it without doing a step twice.
  The target checks them against the link's role like any other client.

`returnToOrigin` works across nodes. The completion-return row stays on this node and records the
node; the delivery worker reads the task over the link every few seconds, also after either node
restarts, and wakes the caller with its result or why it ended without one. When a follow-up on
the target started before a check saw the task's turn end, the worker reads that turn from the
thread's history (its messages and checkpoint) and still returns its result; only a turn it cannot
find there ends as `advanced`. The wake names the node
(`Node: "Mac mini" (environmentId)`), and `ryco_read_thread` with that `node` reads the rest. A
link removed before the task ends stops the return with a notice. `ryco_task_status` reports such
tasks too. Reading a single task checks the target for live state and its original reply. If it
is offline, the saved result remains available. Cancellation stops the automatic return and
requests an interrupt only when the original linked turn can be verified.

Standalone integrations neither see `node` nor may pass it.

## Handing over artifacts

A thread's artifacts are the pages it published with `ryco_html_render`, the files it attached with
`ryco_attach_file`, and the ones handed over to it. The user's own uploads are not artifacts.
`ryco_list_artifacts` lists them with ids of the form `messageId:attachmentId`.

A `ryco_create_threads` entry's `artifacts` takes up to 20 of those ids (50 MiB in all). Each must be
one of the calling thread's own artifacts, checked when the request is submitted and again before
it runs, since a revert in between can drop one. Standalone integrations cannot hand over
artifacts. The new thread gets a copy of each, attached to its first message, so its agent receives
them like files the user uploaded (a page as its `.html` source) and they show in its Artifacts tab,
marked with the thread they came from. A copy never shares the source's file: deleting or reverting
either thread leaves the other's copy alone. A handed-over artifact is the receiving thread's own,
so it can hand it on to a thread it delegates in turn. The handover is provenance only: it grants
no access to the thread it came from.

## Ryco sessions versus standalone clients

There are two connection paths.

### Ryco-managed sessions

When Agent Control is enabled, supported provider sessions started by Ryco receive it automatically.
There is nothing to install in the provider's persistent MCP configuration. Access is private,
runtime-scoped, and revoked with the session or turn that received it.

A thread whose session started while Agent Control was off, or lost it when Agent Control was turned
off, gets it from its next message once Agent Control is on again. A Claude session gets the server
added while it runs (the SDK's `setMcpServers`), so it keeps its process and context. Codex, Grok Build,
Copilot, Devin and Pi take MCP servers only when a session starts, so Ryco restarts and resumes the session
before that message, the same way a runtime-mode change does; a turn already running finishes
without the tools. Idle threads are not touched until they are used. A session whose Agent Control
server failed to connect is not retried on every message; it gets the tools when it next restarts
for another reason. OpenCode sessions, which do not support Ryco-managed Agent Control, are unchanged.

The Integrations page reports this under **Ryco sessions**. Its purpose is to show which configured
providers support automatic access and which do not.

### Connect another app

Use [the external MCP setup guide](user/outside-agents.md) for Codex, Claude Desktop, SSH,
permission presets, host requirements and the headless `ryco mcp setup` command. The new
integration form starts with **Read only**. Existing integrations keep their grants.

### Standalone provider clients

A Codex, Claude Code, Copilot, Grok Build, or supported OpenCode client started outside Ryco needs
a durable external connection. Under **Standalone provider clients**, choose a detected provider
profile and select **Connect**. Ryco will:

1. create a separately scoped external integration;
2. store its credential in Ryco's private owner-readable runtime directory;
3. add a credential-free stdio bridge entry through that provider's native MCP authority;
4. re-read the native entry; and
5. launch the installed command, negotiate MCP, and verify the Agent Control tool catalog.

The installation is shown as connected only after all five steps succeed. The browser, provider
configuration, logs, and child-process environment never receive the raw credential.

The default connection can list allowed projects, request one task at a time, and read or wait for
tasks created by that integration. It covers current and future projects, allows 60 control calls
per minute, and has no expiry. Every requested Ryco mutation still needs approval. `ryco_wait_for_task`
returns as soon as the task's request is decided or finished. It re-checks the integration whenever
it changes and at least every 5 seconds, so revoking the integration ends a wait in progress at
once, and an expired integration or disabled Agent Control ends it within 5 seconds.

### Standalone read grants

The standalone provider installer leaves extra read grants off by default. Set them in
**Settings → Agent Control** for each integration. Project data stays within the granted scope. A thread, project, or workspace outside that scope reads exactly like one that does not
exist.

| Grant                       | Tools                                                                                                      |
| --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `external.threads.read`     | `ryco_list_threads`, `ryco_read_thread`, `ryco_search_threads`, `ryco_wait_threads`, `ryco_inspect_thread` |
| `external.reviews.read`     | `ryco_read_thread_diff` and the `review` section of `ryco_inspect_thread`                                  |
| `external.files.read`       | `ryco_read_thread_file`                                                                                    |
| `external.workspaces.read`  | `ryco_read_project`, `ryco_list_workspaces`, `ryco_read_workspace`                                         |
| `external.settings.read`    | `ryco_settings_summary` for machine-wide streaming, update and worktree defaults                           |
| `external.diagnostics.read` | `ryco_diagnostics_summary`, `ryco_usage_limits`                                                            |

These tools return the same bounded, redacted results as the private-session tools, with two
differences. Standalone inspection never returns terminal output, because that is where secrets
most often appear. Workspace reads have no calling thread, so no workspace is reported as
`current`. `ryco_usage_limits` covers every enabled provider instance whatever the project scope,
because usage belongs to the account, not to a project. `ryco_wait_threads` re-checks the integration whenever it changes and at least every 5
seconds, so revoking a grant or narrowing the scope ends a wait in progress at once, and disabling
Agent Control ends it within 5 seconds. Workspace files can include local
configuration such as `.env`, so grant `external.files.read` only to clients you would also let
read the checkout directly.

Integrations that can propose changes also get `ryco_read_control_request` and
`ryco_wait_for_control_request`. They return receipts only for requests that integration created,
for example an automation proposal awaiting approval.

### Standalone control requests

Three more opt-in grants let a standalone client request changes. Every such request waits for a
Ryco user's approval, regardless of runtime mode; standalone requests never execute as routine
actions. Retrying with the same `requestId` and plan returns the original receipt, even after the
target changed; reusing a `requestId` with a different plan is refused.

| Grant                        | Tools                                                               |
| ---------------------------- | ------------------------------------------------------------------- |
| `external.threads.control`   | `ryco_send_message`, `ryco_interrupt_thread`, `ryco_update_thread`  |
| `external.worktrees.create`  | `ryco_create_worktree` creates a standalone checkout after approval |
| `external.workspaces.manage` | `ryco_plan_workspace_lifecycle`, `ryco_propose_workspace_lifecycle` |

A standalone client has no thread of its own, so its authority over a thread is the same ceiling
that bounds the tasks it can create. Without `external.runtime.full-access` it can only target
threads in `approval-required` mode and cannot raise a thread's runtime mode. Without
`external.checkout.shared` it can only target threads in an isolated worktree. A target outside
the project scope is reported exactly like a missing thread. The request captures the target's
state, and approval is refused at execution if that state changed (for example, the turn it meant
to interrupt already finished) or if the integration lost the grant.

Workspace lifecycle requests follow the [governed workspace lifecycle](#governed-workspace-lifecycle)
rules unchanged. A standalone client has no current workspace, so none is protected as current;
main, active, and unverifiable workspaces stay blocked.

Standalone integrations cannot create or remove projects, change settings, or use devices, the
computer, or the browser.

### Connected apps

An assistant that reaches this node through its Hub ([hub-apps.md](hub-apps.md)) is an external
integration too: `hubConnectionId` marks it, its access follows the Hub's within the node's own
ceilings (`ServerSettings.hubApps`), and it has no credential here. It differs in three ways:

- It works while Agent Control is off, and Agent Control being on does not let it in. The proposal
  queue, its approvals and expiry run while either is on (`AgentControlPolicy.requirePipelineEnabled`);
  a request runs only while its requester's own feature is on (`requireEnabledFor`).
- With approvals off on both sides, its principal carries `routine`, and the routine changes listed in
  `agentControl/connectedApps.ts` run without waiting. Execution checks that both sides still allow it.
- It alone may be granted `external.runtime.auto-accept-edits`, `external.runtime.auto`,
  `external.projects.manage` (adding a project always waits for approval), `external.queue.manage`
  (remove queued messages it did not queue itself), `external.commands.run` (run a command in a
  thread's folder), `external.commands.routine` (without asking) and `external.routine`.

Revoking it blocks the app on this node; deleting it forgets it, and its next request makes a new one.

## Repair and disconnect

Use **Repair** after an interrupted install, a missing credential file, or a failed protocol check.
Ryco revalidates durable state and replaces only missing material or configuration it still owns.
Incomplete installations are also reconciled after a server restart.

Use **Disconnect** to revoke the external integration and remove its private credential. Ryco removes
the provider entry only when its current fingerprint still matches the installed version. If you
edited that entry, Ryco preserves it and reports that manual cleanup remains.

If both `ryco` and `ryco-agent-control` already name unrelated MCP servers, Ryco reports a conflict
instead of overwriting them. Rename one of those entries in the provider's native configuration and
retry.

## Manual setup

Advanced manual pairing remains available for unsupported clients or configuration environments
Ryco cannot mutate safely. It creates the same external security principal but requires you to run
the displayed pairing command and copy the generated MCP entry yourself. Pairing codes are
short-lived; do not place them or the resulting credential in provider configuration.

Provider-specific MCP behavior is documented in [Provider MCP management](./providers/mcp.md).

## Governed workspace lifecycle

Private Ryco sessions expose these project-scoped tools:

- `ryco_list_workspaces({ projectId, after?, limit? })`: pages of up to 50 workspace
  records and synthetic session groups, including archived and missing checkouts. Pass
  `nextCursor` as `after`. IDs are stable within the project. `origin: "manual"` does
  not imply a synthetic group: check `registration` and `worktreeId`.
- `ryco_read_workspace({ projectId, workspaceId })`: bounded session membership,
  archive/current/main protection, checkout existence, Git registration, commit IDs,
  dirty/unmerged state, and inspection blockers. No file contents or Git stderr are returned.
- `ryco_plan_workspace_lifecycle({ projectId, workspaceId, action, checkoutMode,
  sessions, deleteBranch })`: read-only preflight returning `{ plan, planDigest, blockers }`.
- `ryco_propose_workspace_lifecycle({ requestId, plan })`: submit the exact returned plan.
  Requires the `workspaces.manage` grant and exact active-turn authority. Every lifecycle
  action requires human approval, including in Full Access. Do not approve your own request.

Supported combinations:

| Action    | Checkout mode                      | Sessions                        | Branch                                                          |
| --------- | ---------------------------------- | ------------------------------- | --------------------------------------------------------------- |
| `archive` | `remove-checkout` or `record-only` | `preserve`                      | Retain by default; explicit deletion only with checkout removal |
| `delete`  | `remove-checkout` or `record-only` | Explicit `preserve` or `delete` | Same                                                            |
| `restore` | `restore-checkout`                 | `preserve`                      | Must still exist; `deleteBranch: false`                         |

`record-only` requires both the exact path and its Git registration to be absent. It
never removes files, prunes Git registrations, or deletes a branch. This is the supported
cleanup for a retained registered **Manual** entry after external Git worktree removal.
Archiving a thread alone does not remove this workspace record. Synthetic groups have
no record to archive/delete; the tool reports that limitation without deleting history.

Checkout removal never uses force. It requires a registered checkout with no tracked,
untracked, or ignored changes and a branch merged into the project's current HEAD, or
proven merged the way workspace management proves it (the remote default branch contains
it, or its pull request merged at exactly its commit; see `docs/storage-management.md`).
Branch deletion uses the approved commit as an atomic compare-and-delete guard. Main,
current, overlapping, locked, active, or unverifiable workspaces are blocked. Restore
requires an archived record, an absent checkout, and a retained branch. A Git registration
left at the missing path (storage cleanup keeps one) is replaced when the checkout is
recreated; a locked one blocks.

Deleting with `sessions: "preserve"` atomically moves the exact associated sessions to
an existing registered main workspace and clears their removed checkout paths; history
and archive state survive. `sessions: "delete"` explicitly authorizes deletion of the
listed session histories. The authoritative orchestration command checks workspace and
project revisions, path, branch and session membership again before changing records.
No batch cleanup, rename, broad reconciliation, force option, or arbitrary command tool
is exposed by this workflow.

The normal immutable plan digest, request ID, approval and durable receipt protocol applies.
Retry an identical request ID/plan to recover its original receipt. A changed plan needs a
new request ID and approval. Read/wait for the receipt's terminal result. On failure,
`execution.workspaceLifecycle.completedSteps` records intent and completion checkpoints:
a `*-started` step without its `*-completed` counterpart has an **unknown outcome**.
Filesystem and record changes cannot share a transaction. A later failure can therefore
leave the checkout removed while its Ryco record remains. Recovery never repeats deletion
or recreates user files; inspect current state and prepare a new approved plan for any
remaining work. A failed receipt is not a claim that nothing changed.

Standalone integrations with `external.workspaces.read` can list and read workspaces in
allowed projects. Only `external.workspaces.manage` adds the plan and propose lifecycle tools,
and those requests always need approval (see
[Standalone control requests](#standalone-control-requests)). The private catalog is shared across supported
provider injection paths. No hosted, mobile authorization, or service-worker policy changes
are involved.
