# Forking a thread

A fork is a new thread that starts with a copy of another thread's conversation up to one reply.
You keep working in the fork while the original stays exactly as it was. Use it to try another
approach from an earlier point, or to continue a conversation in a fresh worktree. To rewind the
thread itself and resend an earlier prompt, use [Edit from here](edit-from-here.md).

## Where to fork

**Fork from here** appears on the reply of a completed turn: its last message from the agent. A
page or file the agent attached with a tool after writing its reply does not take the reply's
place; the fork still inherits it, together with system notes the turn added after the reply. A
turn whose only output is an attached page or file is forked from that attachment.

- On desktop and tablet layouts, it is an icon button next to **Copy** on that reply.
- In the native mobile app, it is a button below that reply.

It is not offered on your own messages, on commentary the agent wrote in the middle of a turn, on
a reply followed by a message you sent into the running turn (also one with only an image), on a
reply that is still being written, on a turn that was interrupted or failed, or on messages that
are not saved on the node yet. Clients and the node pick a turn's reply with the same shared rule;
the node also checks the turn's outcome (see [Limitations](#limitations)). The frozen web phone
layout does not offer forks.

Forking needs operator access to the thread's node, and a node that supports forks. A node running
an older Ryco shows no fork button.

The dialog shows the thread and the reply you fork from, where the fork works, and how its agent
continues. **Cancel** creates nothing. **Fork** creates the thread and opens it; the original stays
in your history, so **Back** returns to it. While the request is on its way, the dialog cannot be
closed; see [Retries, interruptions and restarts](#retries-interruptions-and-restarts) for what it
shows when the outcome is not known yet.

## What the fork contains

The fork inherits every message of every turn up to and including the turn of the reply you
picked, and nothing after it. Messages keep their original text, order and time. Later messages of
the original are never copied, even when a later message was sent while the picked turn was still
running.

Also copied:

- attachments of inherited messages, as the fork's own copies, so deleting or reverting the
  original never removes them,
- proposed plans of inherited turns (a plan carried out after the picked reply counts as not
  carried out in the fork),
- tool activity of inherited turns, for display.

Not copied: approvals and questions, checkpoints, setup-script output, model-switch dividers, and
other state that belongs to the original's sessions. The fork has no turn of its own yet: nothing
is sent to the agent until you send a message, and the composer starts empty, except after
[Continue as thread](side-chat.md#continue-as-thread), which puts the side chat there as a draft.

The fork is titled `<original title> (fork)` and uses the original's model, access mode,
interaction mode and token mode. Its timeline starts with the inherited conversation, followed by
a **Forked from “<original title>”** divider that links to the reply you forked from. Once the
original is deleted, the divider says so instead. The fork appears at the top of recently used
lists, like a new thread: the inherited messages do not count as activity of the fork, and usage
statistics and daily recaps leave out the inherited turns. Unlike a new thread, a fork already
holds a conversation before you send anything in it, so it can be archived, and removing its
workspace's checkout archives it with the workspace's other conversations.

A fork can inherit at most 2,000 messages; a longer conversation cannot be forked. When older
proposed plans or tool activity do not fit (200 plans, 2,000 tool events), the newest are kept and
the divider notes it.

## Where the fork works

The choices depend on the original thread:

| Original thread        | Destinations                                                                |
| ---------------------- | --------------------------------------------------------------------------- |
| Project with Git       | **This worktree** or **The current checkout** (shared), or **New worktree** |
| Project without Git    | **This folder** (shared)                                                    |
| Chat without a project | **New chat**                                                                |

### Sharing the current checkout

The fork works in the same checkout as the original: the same folder, branch and workspace. No
file is copied, changed or rewound, and Ryco runs no Git command. The files are whatever the
checkout contains now, which may differ from the point you forked from. Both threads change the
same files from then on.

### New worktree

Ryco creates a new branch, `<worktree branch prefix>/fork-<8 characters>`, and a worktree for it in
the project's worktree root, named like other managed worktrees. Pick how it starts:

- **Saved checkpoint of this turn.** Files match the end of the picked turn. Ryco checks out the
  original checkout's current commit, then lays the turn's checkpoint over it. Tracked files and
  new files that were not ignored match the turn; commits made after the turn show as uncommitted
  changes. Ignored files, such as `.env`, dependencies and build output, are not included, and
  neither are the contents of nested repositories and submodules. Only available when the turn
  has a saved checkpoint and the original's checkout still exists; otherwise pick a branch or
  commit.
- **Branch or commit.** A clean checkout of the branch, tag or commit you enter. Its files may
  differ from the point in the conversation you forked from.

Ryco never copies uncommitted or ignored files from the original checkout, and never changes the
original checkout or other worktrees. When the project's **Run setup script** preference is on, the
setup script starts in the new worktree, as for other new worktrees. It starts once Ryco has
recorded the fork as created, and at most once: if the node stops in that very moment, the script
does not start, and Ryco never runs it a second time in a worktree the fork's agent may already
work in.

### New chat

Forking a chat creates a new chat with its own, empty folder. Files from the original chat's
folder are not copied. Ryco's apps keep one thread per chat, so a chat cannot be forked into the
same folder.

## How the agent continues

| Provider                                                    | Continues with                                                    |
| ----------------------------------------------------------- | ----------------------------------------------------------------- |
| Codex                                                       | An independent copy of its session that ends with the picked turn |
| Claude                                                      | An independent copy of its session that ends with the picked turn |
| OpenCode, GitHub Copilot, Cursor, Grok and other ACP agents | A fresh session that receives the conversation as context         |

**Native copy (Codex, Claude).** Ryco asks the provider to copy the original's session through the
picked turn: Codex `thread/fork` with that turn as the last turn, and Claude's session fork up to
the turn's last transcript entry. Ryco finds that entry in the original's transcript the moment you
fork and copies up to exactly it later, so turns the original runs while the fork is prepared never
reach the copy. Ryco reads the copy back and uses it only when it is exactly the original's
conversation through that turn, in the fork's folder. The fork's agent then resumes this copy, with
its tool results and reasoning, on your first message.

**Context handoff (everything else).** The fork's first message starts a fresh session on the same
provider instance. Ryco sends a context document built from the fork's own inherited history ahead
of your message, as described in [Context handoffs](context-handoffs.md#forks). The timeline shows
a divider when it is delivered. Native tool state and reasoning are not carried over, inherited
attachments are not sent to the provider, and very long conversations are trimmed to the provider's
input limit.

These providers continue by handoff because their native fork cannot stop exactly at a picked
turn: OpenCode's fork cuts by message position, which Ryco cannot yet prove matches its turns;
GitHub Copilot's fork is experimental and needs provider event ids Ryco does not record; and the
Agent Client Protocol fork used by Cursor, Grok and other ACP agents copies the whole session with
no cutoff.

A Codex or Claude fork also continues by handoff when an exact copy is not possible or not proven:

- the original has no resumable session on the instance it uses (for example, it never ran, or its
  model was switched to another instance),
- the picked turn is not part of that session anymore (for example, it predates a model switch, or
  a Claude checkpoint revert is still pending),
- for Claude, you forked the newest reply while the original was running, or about to run, another
  turn: where the picked turn ends in the transcript cannot be proven then,
- the provider configuration changed after you forked, or the provider refused the copy,
- Ryco could not confirm whether the provider made the copy. Ryco then never tries again and never
  uses that copy; the divider notes that an unused copy may exist. When the provider did return the
  copy's id, Ryco records it and removes the copy once the fork is created. A copy the provider
  confirmed but the node could not record is removed right away.

The fork and the original are independent from then on. The fork has its own provider session.
Sending, stopping or reverting in the fork never touches the original's session or files, and the
other way around. A checkpoint revert in the fork only reaches back to the fork's own turns: the
inherited conversation always stays. A native fork can undo its first own turn; its agent then
rewinds to the end of the inherited conversation. A fork that continued by handoff cannot undo its
first own turn, because that turn carried the inherited context into the new session: the node
refuses it, exactly as it refuses undoing the turn of a model switch (see
[Context handoffs](context-handoffs.md#forks)). Fork the original again instead.

## Retries, interruptions and restarts

Every fork request carries a fork key. The node records the fork under its key before it creates
anything and creates at most one fork per key; every error it reports also says what it still holds
for the key: nothing, a fork attempt that stopped, or one that is still being prepared. The web and
mobile apps follow one shared set of rules on top of that:

- Retrying never creates a second thread, worktree or provider copy. A retry after success opens
  the existing fork, and so does opening **Fork from here** on the same reply when a fork finished
  while its dialog was gone. If that fork's thread was deleted since, the dialog starts a new
  attempt instead.
- The dialog cannot be closed while a request is on its way. Once it can, closing it keeps an
  attempt that is not settled yet: opening **Fork from here** on the same reply again shows that
  attempt, with the same key and choices, instead of starting a new one.
- If the connection drops while forking, Ryco cannot tell whether the fork was created; the fork
  continues on the node. The dialog keeps your choices locked and offers **Retry**, which sends the
  same request under the same key and either joins the fork or returns its result.
- If the node restarts while forking, it finishes the fork once it is ready again, from the last
  recorded step.
- If a step fails in a way that can pass (for example, the node could not publish the fork or check
  its folder for a moment, or the run stopped unexpectedly), the fork stays recorded where it
  stopped and the node reports it as still being prepared. The node then finishes it on its own: it
  tries again after a few seconds, then at growing intervals of up to 10 minutes, and again when it
  restarts. The choices stay locked and **Check again** continues it right away. The dialog never
  starts another fork meanwhile.
- The node does not try forever. Once 10 of its attempts in a row stopped (about an hour), or 3 once
  the fork has not advanced for a day (for example on a node that keeps restarting), it stops
  trying: it removes what it created for the fork and reports the failure, so the dialog no longer
  shows the fork as being prepared. When the fork stopped while its checkout was being prepared,
  **Retry** starts it again with the same choices; when it stopped later, fork again, because Ryco
  never asks the provider for a second copy under one key. A fork that was already created is never
  undone this way; the node only completes it.
- When the node refused a request before recording anything (for example, the reply is no longer
  the end of its turn, or the branch or commit you entered does not exist), you can change your
  choices and fork again from the same dialog. When the turn's checkpoint cannot start a worktree,
  the dialog switches to **Branch or commit**, prefilled with the original's branch (or `HEAD`)
  unless you already typed one. When Git could not run or a folder could not be read for a moment,
  the node says the request can be retried, and the dialog keeps your choices, including the
  checkpoint start.
- When an attempt stopped after Ryco removed what it had created (for example, Git could not create
  the worktree), **Retry** with the same choices starts it again under the same key. Changing the
  choices sends them as a new attempt under a new key; the stopped attempt never resumes.
- If a fork can no longer be created (for example, its project or folder was deleted or moved, the
  project is no longer a Git repository, the worktree root setting or the node's workspace access
  policy does not allow the new worktree's folder, or the original's checkout was removed before
  the fork was created), Ryco removes what it created for this fork (the new worktree and branch, a
  native copy, an empty new chat folder, copied attachments) and only then reports the failure. The
  node checks the project's folder and Git repository before it reserves a folder for a new
  worktree, so such a fork fails at once instead of being retried. Until that cleanup succeeds, the
  fork stays recorded as still being prepared and the node keeps retrying the cleanup, as a retry or
  a restart also does. When the project's repository itself was deleted, or lost its Git data, Git
  can no longer remove the new worktree, so Ryco removes the worktree's folder directly. A new chat
  a fork is still preparing is never removed by the startup cleanup of unused chats.
- Ryco never removes anything it did not create. It deletes the fork's branch only while the branch
  still points at the commit the fork started from, so a branch someone else created or moved under
  the same name stays.
- A fork that stopped and is never retried keeps its start commits reachable for 7 days, then Ryco
  releases them and the fork can no longer be retried. Fork again instead. This holds however long
  the node keeps running: a retry after the 7 days is refused, and the node releases the commits
  within about 15 minutes.
- A fork whose thread was deleted later is not recreated by a retry.
- The apps remember an unsettled attempt only while they run. After an app restart the dialog starts
  a new attempt; the node still finishes (or, as above, stops) a fork it recorded on its own, and a
  finished fork then appears in the thread list.

Each node prepares at most two forks at a time; further forks wait their turn. Asking again about a
fork that already finished, or that stopped for good, is answered right away.

## Limitations

- Clients only know the outcome of a thread's latest turn. For an older reply, the node checks the
  turn and refuses a turn that was interrupted or failed. In a fork this includes the turns it
  inherited: each keeps how it ended in the original, so a fork of a fork never starts from a reply
  of a turn that was interrupted or failed.
- Turns are ordered by the time the sending device stamped on them. When a device's clock was so far
  off that this order disagrees with the order the node recorded, the node refuses to fork from the
  affected replies rather than guess where they end.
- An inherited attachment whose file is missing on the node, or could not be copied, is left out
  of the fork, and the divider notes it.
- When settings leave a new worktree's submodules uninitialized, the fork's divider says so, with
  the same notice other new worktrees show.
- A fork made with **Fork from here** runs on the original's node. To continue on another node,
  see [Continue on another machine](#continue-on-another-machine).
- A fork of a fork works the same way. Its lineage points to the thread it was forked from.

## Continue on another machine

A fork can also start on another of your machines (nodes). Your app carries the conversation: it
reads it from the original's node and sends it to the other node, which creates the fork. The two
nodes never talk to each other, and the other node is not told how to reach the original's node.
Both threads stay live afterwards; nothing moves.

In the web and desktop apps, **Fork from here** shows **Continue on: This machine / Another
machine** when another connected machine can take the fork. **Another machine** lists the machines
that:

- are connected, and where you may fork (operator or owner, so not a viewer or a paired device
  that is not the owner's; on a hosted connection, once that machine's own session is ready for
  changes);
- run a Ryco that supports it;
- have exactly one copy of the same project (the same repository and folder in it), or chats for a
  chat without a project.

A machine without an enabled provider of the same kind as the thread's is listed but cannot be
picked. The list holds still while a request is in flight. The dialog says which branch and commit
the other machine starts from: the branch must track the branch of the same name on `origin` (a
local `main` that tracks `upstream/main` does not qualify), with nothing left to push. It offers
**Push** while the branch has commits that are not pushed (or is not on `origin` yet). **Push** and
**Archive the original afterwards** are changes on this machine, so they follow the same access
rules as every other change here (on a hosted connection, this machine's session must be ready).
**Archive the original afterwards** (off by default) archives the original on this machine, as you
would yourself, once the other machine has created the fork. **Fork** reads the conversation from
this machine, sends it to the other one, and opens the fork there; **Retry** sends the same request
under the same key. If the request changed in between (the thread was renamed, its model or modes
changed), the other machine refuses that key and the next try uses a new one. The native mobile app
does not offer it yet.

What travels: the messages you and the agent wrote up to and including the picked reply, with their
times and turns, proposed plans, which turns were interrupted or failed, the original's title, the
name of its machine, and its model by provider kind. What stays on the original's machine:
attachments, tool activity, checkpoints, approvals, the provider's own session, and every file,
including uncommitted changes and commits that are not pushed.

The other node:

- checks that you may fork there with your own access to it (operator), before it reads the
  conversation;
- refuses a conversation over 3.5 MB, with more than 2,000 messages, 200 proposed plans or 2,000
  turn outcomes, or with a message over 200,000 characters, before it records anything; fork from an
  earlier reply instead;
- refuses a conversation that does not end with a reply of a turn that completed, has messages out
  of order or turns split apart, names a turn it does not carry, or has a time more than five
  minutes in its future (a time up to five minutes ahead is taken as its own current time);
- runs the fork on its own instance of the same provider kind (its default instance of that kind,
  otherwise the first one by id) with the original's model name, access mode and interaction mode,
  and refuses when it has no enabled instance of that kind;
- continues by [context handoff](context-handoffs.md#forks): your first message there starts a fresh
  session that receives the carried conversation, built on that node. The divider reads **Forked from “<title>”**, or
  for a [move](#continue-on-another-computer) **Moved from Laptop to Mac mini: “<title>”** (the
  destination's name is the one the moving app showed; the node records it only on a move). It
  links to the original on its own machine when your app is connected to it, and never calls the
  original gone from here: this node can't tell. Older apps show a plain divider whose link says
  the original is not available.

Where the fork works on the other node:

- **A project with Git:** a new worktree of that node's own copy of the project, on a new
  `<worktree branch prefix>/fork-<8 characters>` branch that starts at the commit the original's
  checkout is at. The original's checkout must track the branch of the same name on `origin` with
  nothing left to push. The request names that commit. The other node fetches the branch from its own
  `origin` with its own credentials (always a new fetch, even right after another one), and starts
  the worktree from that commit only when its own `origin/<branch>` is that commit or a later one.
  So a newer push does not change what the fork starts from, and a node whose `origin` is another
  repository, or a branch rewritten since, is refused. The fetch happens before the fork takes one
  of the node's fork slots, so a slow remote holds up no other fork. Refusals leave nothing recorded.
- **A chat without a project:** a new chat with an empty folder.

The fork's divider and lineage name the original by a placeholder id that ends in `:origin`. That
ending is reserved: a node refuses to create any thread whose id ends in it, so the placeholder can
never point to a thread of the other node.

Retries work as for every fork: the request carries a fork key, the node records the fork with the
carried conversation before it answers, a retry with the same key and conversation returns the same
fork, and the same key with a different conversation is refused. Once the fork is created (or stops
for good), the node drops the carried conversation from its record of the request; the fork's own
thread keeps it.

Your app knows how a thread's latest turn ended and, for a fork, how the turns it inherited ended
(it reads all of the thread's activity to find that record); an older turn that was interrupted on
the original's machine arrives as completed.

## Continue on another computer

**Continue on another computer…** in a thread's menu (or the command palette, for the thread you
are viewing) moves the thread, with its work, to another of your machines. It continues there in a new worktree; the original here is archived. Unlike
[Continue on another machine](#continue-on-another-machine), the work moves too: the commits the
thread's checkout has that its `origin` lacks, and its uncommitted changes (staged, unstaged and
untracked files that git does not ignore).

The menu offers it for a thread of a project whose machine supports it, and only while the thread is
at rest, by the rule **Move to project** uses: no turn starting or running, no approval or question
waiting, no queued turn, no context handoff or checkpoint revert in progress, no background work.
Otherwise the entry is disabled and says why (the palette entry opens the dialog, which says it). The dialog lists every other connected machine; one
that cannot take the thread is listed disabled, with the reason: not connected, a Ryco that does not
support it, no enabled provider of the thread's kind, no copy of the project (with **Copy project
there…**, which opens the project copy dialog for that machine), or two copies of it.

What happens, in order. Your app carries everything; the machines never talk to each other:

1. It reads the conversation on this machine, up to the newest finished reply.
2. It exports the thread's checkout here and sends the commits bundle, the changes patch and a
   patch of what is staged to the other machine, as a [project copy](superpowers/specs/2026-10-22-cross-node-project-copy-design.md)
   does: the same chunked, resumable transfers, the same 24 MB cap over a relay, and the same leases
   and checks on each machine's connection.
3. It asks the other machine for the thread (`threads.forkCarried` with a `workspace` start). That
   machine claims the files, adds the commits to its own copy of the repository (fetching its own
   `origin` once when the commits build on ones it lacks), builds the uncommitted changes into a
   pinned checkpoint without touching any checkout (and what was staged into a second one, which
   becomes the new worktree's index), creates the worktree from them and publishes the
   thread, all before it answers. Its session starts in approval-required mode. It continues by
   [context handoff](context-handoffs.md#forks), as for Continue on another machine.
4. Only then, with the move verified, it marks the original here: a **Moved to <machine>** activity
   and an archive, both in one command, which this machine refuses if the thread got busy in the
   meantime. Every client drops the archived original from its thread lists, including clients
   that never saw the move and while the other machine is offline. The original's banner names the
   machine, with **Open** when your app is connected to it. Unarchive the original to keep working
   here; its worktree and branch were never touched.

The app opens the thread on the other machine as soon as it exists there; marking the original
finishes behind it.

A machine that supports it (`threadForkCarriedArriving`) takes the move in two steps, so you are on
the thread before the work has been packed and sent. Step 3 comes first, with the conversation
alone (`threads.forkCarried` with an `arriving` start): the other machine publishes the thread at
the project's root with its state, held queue and attachments' references, and records that its
files are still arriving. Your app opens it right away. There the composer shows **Files still
arriving from <machine>**, with the upload's progress when your app is the one sending it, and
sending is blocked: the machine itself refuses a turn (and a queued follow-up) for the thread until
its files are there, so no turn can start in a checkout that does not exist yet, and never in the
project's own checkout. Step 2 then runs, and `threads.forkCarriedArrive` hands the files over under
the same key: the other machine lays them into the new worktree exactly as above and moves the
thread into it in one command, which also lifts the block. Only after that answer is the original
marked (step 4). When the files cannot arrive, the half-made thread there goes to Trash, your app
returns to the original, which never changed, and says why; a thread left arriving (the app closed
mid-way) offers **Discard**. A machine without this support gets the one-step move.

A move that fails or is interrupted at any point before step 4 leaves the original as it was and
fully usable: nothing here changes before the other machine confirms. The other machine refuses
without recording anything when the commits or changes do not apply there; what was sent expires
there on its own and pin refs are removed. **Try again** sends the very same request when the other
machine may already have it (no answer came, or its connection was not ready), so it answers with
the thread it made rather than making a second one; otherwise it starts afresh. If the original
cannot be marked (it got busy, or its connection dropped), the move still stands and the app says
so; archive the original yourself.

Besides the conversation, a move carries the thread's state, applied by the other machine with
the thread itself so it never shows without it: the persistent goal (with the time and tokens it
used), its tags, a snooze still running, your settle or auto-settle opt-out, the Hidden shelf, the sidebar
status and position, and the follow-up queue. The queue arrives held ("Moved from <machine>.
Resume to send.", or your own pause as it was), each follow-up with its model by provider kind and
in approval-required mode, so nothing is sent on a machine you have not looked at yet. Attachments
of the carried messages and queued follow-ups travel as one more file of the move
(`thread-attachments`), packed on this machine from the thread's own attachments only, and stored
there under ids of the moved thread. They count toward the 24 MB relay cap: when the move goes
through the Hub, the dialog says so before you confirm, and the move stops after reading the thread,
before anything is packed, when it would pass the cap.

Once the thread exists there and the original is marked, the app moves what lives beside the
thread: each pull request the original's workspace links is linked to the new workspace; each watch
on them starts again on the moved thread with the same news and Auto-fix CI choices (the original's
end with its archive, or are stopped when it could not be marked); each Task of this machine that
links the original, or started it, now links the moved thread (a link to a chat on another machine,
shown as "Chat on <machine>"); and this browser's pin and unsent draft (its text and images) move to
the new thread. What could not move is reported, never lost silently. Before you confirm, the
dialog also says what does not move.

What travels, and what stays with the original:

| Per-thread state                                                                                                           | Travels                                                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Messages (user and assistant text) up to the newest finished reply, proposed plans, which turns failed or were interrupted | Yes                                                                                                                       |
| A prompt after the newest finished reply (its turn never replied)                                                          | Yes, as a queued follow-up that waits for you: sent there only when you retry it ([below](#a-prompt-that-got-no-reply))   |
| Title, model (by provider kind), interaction mode, token mode                                                              | Yes                                                                                                                       |
| Access mode                                                                                                                | No: the moved thread starts in approval-required mode                                                                     |
| Unpushed commits, uncommitted changes                                                                                      | Yes, uncommitted, with staged and unstaged changes kept apart (a file only staged arrives staged)                         |
| Branch                                                                                                                     | Named in the marker; the new worktree gets its own branch, as every fork does                                             |
| Tool activity, reasoning, checkpoints, the provider's own session                                                          | No                                                                                                                        |
| Attachments (images and files on messages and queued follow-ups), agent pages and handed-over artifacts                    | Yes, stored under the moved thread's ids                                                                                  |
| Queued follow-ups                                                                                                          | Yes, held until you resume them, in approval-required mode                                                                |
| Composer draft                                                                                                             | Yes, in the browser that moved it (drafts live in each browser, not on the machine)                                       |
| Persistent goal                                                                                                            | Yes, with the time and tokens used                                                                                        |
| Auto-settle opt-out, your settle, snooze, Hidden shelf, sidebar status and position                                        | Yes (a snooze already over is dropped)                                                                                    |
| Tags                                                                                                                       | Yes                                                                                                                       |
| Usage limit                                                                                                                | No: it is this machine's account                                                                                          |
| Pin                                                                                                                        | Yes, in the browser that moved it (pins live in each browser)                                                             |
| Manual-rename flag                                                                                                         | Nothing to carry: titles are not renamed automatically once a thread has replies                                          |
| Linked pull requests and their watches                                                                                     | Yes: linked to the new workspace and watched from the moved thread with the same choices                                  |
| Command watches                                                                                                            | No: they run commands on this machine; the original's end when it is archived                                             |
| MCP server and skill switches of the thread                                                                                | No: they name the servers and skills this machine is set up with                                                          |
| Guest links                                                                                                                | No: they end when the original is archived                                                                                |
| Servers the thread started                                                                                                 | No: they run on this machine                                                                                              |
| Linked Tasks                                                                                                               | The Tasks stay here and link the moved thread; its divider there names them ([below](#linked-tasks))                      |
| Delegated child threads                                                                                                    | No: they stay on this machine                                                                                             |
| Files ignored by git, submodules, Git LFS objects                                                                          | No, as for a project copy; the other machine fetches LFS files from its own `origin` ([below](#git-lfs))                  |
| The original thread                                                                                                        | Stays here, archived and marked **Moved to <machine>**; the moved thread's divider reads **Moved from <here> to <there>** |

Limits: the thread must belong to a project with Git on both machines, with exactly one copy of the
project on the other machine; a chat without a project cannot move. A checkout with merge conflicts
cannot move.

### A prompt that got no reply

A thread moves only at rest, so a prompt after its newest finished reply is one whose turn ended
without a reply (it failed or was interrupted) or never started. Each such prompt travels as a
follow-up at the head of the moved thread's queue, in the order you sent them and ahead of the
queued ones, with its attachments, the thread's model (by provider kind), interaction mode and token
mode. It is marked **Sent on <machine>, where it got no reply. It wasn't sent here yet: retry to
send it, or remove it.** and waits like a follow-up whose start failed: resuming the queue does not
send it, only **Retry** on it does, once, or you remove it. So it arrives in a defined state, is
never dropped, and is never sent twice by Ryco. The original keeps the prompt as it was, archived.

A move stops before anything is packed when those prompts and the queued follow-ups are more than a
move carries (20), or a prompt is longer than a turn takes. A prompt you send while the move runs
makes this machine refuse to mark the original (it got busy): the move stands without that prompt,
and the original stays here, unarchived, with the prompt and its reply.

### Git LFS

A move never carries Git LFS objects. The other machine downloads them from its own `origin`, with
its own Git LFS and credentials, when it creates the new worktree, so the move checks both sides
before that could go wrong:

- **Here, before anything is packed.** The dialog reads which LFS files changed
  (`projects.exportInspect` answers `lfsChanges`). Uncommitted changes to LFS files stop the move:
  commit and push them first. Unpushed commits that touch LFS files stop it too, because their
  contents reach `origin` only with a push. A source that predates that answer still lists each LFS
  file it left out of the changes patch (`lfs: <path>`), and the move stops on it before the other
  machine gets anything.
- **In the patches.** Neither the changes patch nor the staged patch carries an LFS file (both
  leave out paths whose `filter` attribute is `lfs`), so applying one never replaces a file's
  contents with a pointer. The other machine refuses a patch that would lay LFS pointer files (from
  a source that predates this).
- **There.** A repository whose commit names `filter=lfs` in a `.gitattributes` needs Git LFS on the
  other machine; without it the move is refused there, before any worktree exists (for a two-step
  move, both when the thread opens and when the files arrive), with a message to install it. When
  Git LFS cannot download the files while the worktree is created, nothing is kept and the error
  says so; **Try again** retries.

### Crashes during arrival

Before Git creates the new worktree, the other machine records the arrival in its fork ledger (the
worktree's folder, branch and base commit), and it clears that record once the thread moved into the
worktree or the attempt removed what it made. A record left behind means the machine stopped
mid-arrival (a crash or a restart). It is settled at the next start and, before anything else, by
the next arrival for the same key:

- While the thread still waits for its files, nobody has worked in the folder: the thread never
  moved into it and no turn could run. Its worktree is removed only while it is a linked worktree
  still at the base commit (or missing), and its branch only while it still points there; the pin
  refs go too. Uncommitted files in that folder are the arrival's own copy of the changes, which the
  original still has. A worktree with commits of its own is kept, and the arrival is refused with
  its path, so you can look at it before moving again.
- Once the thread moved into the worktree (the crash came after that), or when the thread is gone,
  nothing is removed; only the record is cleared.

The thread stays **Files still arriving** meanwhile, and **Try again** sends the very same arrival:
it lays the files again from a clean start, or, when they had arrived, answers with the same worktree.
An arrival is idempotent for its key.

### Linked Tasks

Tasks belong to the machine they were made on; a move does not copy them, since a copy would drift
from the original. Each Task here that links the thread, or started it, links the moved thread
instead: **Chat on <machine>**, which opens it there while your app is connected to that machine
and otherwise says **Lives on <machine>. Connect to it to open the chat.** instead of a dead link.

The moved thread's divider names those Tasks (up to 10, newest first): **Task “<title>” lives on
<machine>.**, with **Open task** when the app can show that machine's Tasks (in the web app, when it
is the machine whose Tasks page you see; in the native app, while connected to it), and otherwise
**Connect to <machine> to open it.** A machine that predates this
(`threadForkCarriedTasks` not advertised) gets no names.

### Through a Hub relay

The machines never talk to each other: your app holds two connections, one to each machine, and
over a Hub relay both are relay channels whose payloads the relay forwards without reading them. A
move through a relay needs exactly this from it. These are protocol requirements on any relay; they
name no deployment.

| Call                                                                                                                                                                 | Channel      | Caller's role on that machine | Sizes the machines assume                                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Reading the thread (`orchestration` reads)                                                                                                                           | app → source | viewer or above               | Ordinary RPC messages                                                                                                          |
| `projects.exportInspect`, `exportStart`, `exportReadChunk`, `exportDispose`                                                                                          | app → source | operator or above             | Chunks of at most 160 KiB raw (about 213 KiB base64)                                                                           |
| `projects.transferBegin`, `transferAppend`, `transferCommit`, `transferAbort` with purpose `commits-bundle`, `changes-patch`, `staged-patch` or `thread-attachments` | app → target | operator or above             | Chunks of at most 160 KiB raw; all artifacts of one move together at most 24 MiB raw (`PROJECT_COPY_RELAY_MAX_ARTIFACT_BYTES`) |
| `threads.forkCarried`                                                                                                                                                | app → target | operator or above             | The conversation at most 3.5 MiB of JSON, under the 4 MiB reassembled RPC message (`RELAY_MAX_RPC_MESSAGE_BYTES`)              |
| `threads.forkCarriedArrive`                                                                                                                                          | app → target | operator or above             | Small: the key, the workspace's transfer ids and at most 1,000 attachment references                                           |
| `orchestration.dispatchCommand` (`thread.continuation.record`)                                                                                                       | app → source | operator or above             | Ordinary RPC messages                                                                                                          |

- Every call goes from the app to one machine and its answer comes back on the same channel; a
  machine never calls the other or the relay.
- The relay must route these calls for a caller whose effective role on that machine is operator or
  owner; each machine checks the role itself (`rpcAccessPolicy`) and refuses a viewer.
- The transfer purpose is inside the payload. A relay never needs to see it, and on an encrypted
  channel cannot; one that filters by method must pass the methods above for all four purposes.
- A channel must carry a whole move: up to 24 MiB of artifacts as base64 (about 32 MiB) to the
  target and the same read from the source, on top of the session's own traffic, at the relay's
  paced rate ([relay protocol](relay-protocol.md#stable-close-reasons), `transfer_limit`). The app
  refuses a larger move before it packs anything, and says so in the dialog.

When the relay refuses or drops something, the move fails before the original is marked, and the
original stays usable:

- **A transfer** (a closed or rejected channel, `transfer_limit`, a rate limit): the app resumes it
  on a fresh channel from the bytes the target confirmed (`receivedBytes`). When it cannot, the move
  stops; what reached the target expires there, and a thread a two-step move opened goes to Trash.
- **`threads.forkCarried` or `threads.forkCarriedArrive`** with no answer: delivery is uncertain and
  never replayed by itself. **Try again** sends the same request under the same key, and the target
  answers with what it made (settling an interrupted arrival first) instead of making it twice.
- **Marking the original**: the move stands; the app says so, and you archive the original yourself.

In the native mobile app the entry sits behind **More** in the thread's ⋯ menu, disabled with the
same reasons, and opens a sheet with the same machines, notes and checks. The phone runs the very
same move, retry and carry-over; it switches to the moved thread as soon as it exists there, and the
rest of the move goes on behind it, shown in the app's top notice and ending in an alert when
something could not move (or, for a two-step move whose files failed, back on the original). The
phone takes the open thread's unsent text and pin along. While **Files still arriving** is visible,
the composer accepts edits and holds Send until the destination reports that its files arrived.
If a transfer started on the phone fails after the switch, the original reopens with the latest
unsent text. A Task's link to a chat on another machine opens that chat
there while the app is connected to that machine, and otherwise says where it lives; the moved
thread's divider names the Tasks it belongs to on the machine it came from, with **Open task** while
the app is connected there.
