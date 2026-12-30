# Temporary chats

A temporary chat deletes itself: after a time without activity, when you close it, when you settle
it, or in any combination of these. Its node deletes it for good, with what the ordinary deletion
of a thread leaves in the database. You can keep the chat at any time before that.

![A temporary chat, with its time and Keep](images/temporary-chats/running.webp)

It is not a private session with the provider. What the agent reads and writes goes to the
provider as in any other chat, and the provider's own terms decide what it keeps.

## Starting one

- Press **Temporary** above the composer to make the draft temporary. Press it again to return to
  an ordinary chat. Right-click the button or use the keyboard's menu key to choose when new
  temporary chats are deleted.
- **New temporary chat** in the command palette.
- The `chat.newTemporary` shortcut, ⌘⌥⇧N on macOS and Ctrl+Alt+Shift+N elsewhere.

In a Git project, a temporary chat can use the project root or an existing worktree. If **New
worktree** was on, pressing **Temporary** switches the draft to the project root. Choose an
existing worktree in **Work in** to use it instead. Ryco also prevents handoffs and delegated
chats from creating worktrees for a temporary chat.

A chat that was already used cannot become temporary. The draft of a task offers no
button either, because the task keeps its chat. A node that does not support temporary chats
(`temporaryThreads` in its capabilities) shows no button. If you send a temporary draft to one,
you see an error and nothing is sent.

New temporary chats start with the rule behind that right-click, which is also under **Settings → Inbox &
threads → Temporary chats** and belongs to the app you use. Out of the box that is one hour without
activity. An open chat's own rule is behind the time in its header.

## What deletes it

The first of the chosen rules that applies deletes the chat.

- **Without activity for** a time: five minutes to seven days, or any custom time up to 30 days.
  The time runs from the last message, turn or change of the rule. Looking at the chat does not
  count as activity.
- **When I close it**: once no app shows the chat any more.
  - Two minutes after you go to another chat or page. **Settings** is another page.
  - Ten minutes after the app itself is gone: its window or tab was closed, it crashed, the
    network dropped, or the phone slept. The node cannot tell these apart, and ten minutes leave
    time to come back.
  - Also ten minutes when the agent was still working as you left (they run from the end of its
    work), or when its question is still open.
  - Opening the chat again on any device takes this back. A hidden tab or a second device that
    shows the chat keeps it open. A reload does not count as closing.
- **When I settle it**: ten seconds after the chat is settled, by you or by the node's automatic
  settling. Until then you can move it back.
- With none of these, only you delete it, from its menu.

A chat is never deleted while its agent works: a running turn, a queued follow-up, background
work, or a message that waits for its turn. A chat that waits for your approval or answer is only
deleted because you closed it.

The node decides alone. The time that an app shows is computed with the same function
(`@ryco/shared/temporaryThread`) from what it knows. The rule, and the time a closed chat goes,
are stored with the thread, so they hold across restarts. A chat whose time came while the node
was off goes shortly after the next start. Each minute the node notes that it is running, so a
chat that was open when it crashed counts as closed from then.

### Threads that belong to it

- A fork is temporary too, by the same rule and on its own time.
- A new chat that implements a plan takes the rule of the chat with the plan.
- Threads that its agent starts go with it, or are kept with it. One that still works goes once
  it is done.

## Keeping it

**Keep** over the composer, **Keep this chat** behind the time in the header, in the chat's menu
and on a phone make it an ordinary chat, together with the threads its agent started. Nothing has
been removed by then.

Deleting it by hand works like any other deletion, with **Undo**. Once undo is over, its content
is erased as described below.

## What is erased

Its messages, activities, plans, turns, approvals, questions and queue, its events except the
deletion itself, its search entries, attachments, terminal history, guest share links, checkpoint
refs and stored diffs, Ryco's provider event logs, and its title, tags, goal and branch. A chat
without a project also loses its folder when the folder is empty.

SQLite marks deleted text only as free space. While a node has a temporary chat it overwrites that
space (`secure_delete`), and it empties the write-ahead log after an erasure.

The provider's own copy on the device is deleted for Codex, Claude, OpenCode and GitHub Copilot.
If the provider or Git refuses, the node tries five times and then leaves that part where it is.

## What stays

- Files, commits, branches and worktrees that the agent made. Ryco never deletes them with the
  chat.
- The copy that Cursor, Grok, Pi, Devin, Antigravity and agents from the ACP registry keep on the
  device. Ryco has no way to delete it. The panel names the provider.
- What the provider's service keeps.
- The chat's usage totals, without text, so statistics stay right.
- The deletion and the ids of its commands, so that an app that was away learns of the deletion.
- Agent Control's audit records and proposals, and tasks and notes that you or the agent made.
- [Database backups](database-backups.md) made while the chat existed, and any backup or snapshot
  of the disk.

## Where it does not show up

- Search over all chats, on the node and in Agent Control. Search inside the chat itself works.
- Connected apps ([Hub apps](hub-apps.md)) and external Agent Control integrations: they neither
  list, find nor read it.
- The thread lists that other agents ask for, on this node and over a
  [node link](linked-nodes.md). An agent that knows the id can still read it.
- The daily recap.
- Notifications, except as "Temporary chat", without title and text.
- A [shared screen](sharing-mode.md), while sharing mode is on: every list leaves it out, and what
  another chat says of it does not name it. The chat you have open is covered until you choose
  **Show anyway**.
- [Saved cloud history](hub-connector.md) and the caches that apps keep of threads and messages. A
  device that is offline shows no temporary chat after a restart.
- **Continue on another computer**: keep the chat first.

It does show in the sidebar and the Inbox of every device that is connected to the node, marked
with a hat and glasses, with its time in the last ten minutes.

## Why not the providers' own temporary sessions

Codex and Claude can run a session that they do not store. Such a session cannot be resumed, and
Ryco resumes sessions all the time: it stops idle ones, restarts, and starts them again when you
change the model or a setting. The chat would lose its context each time. So Ryco uses ordinary
sessions and deletes their files with the chat.

## For developers

- Contracts: `@ryco/contracts/temporary-thread`. `thread.temporary.set` is the only command that a
  client can send. `thread.temporary.close` and `thread.temporary.delete` belong to the node.
- The node's side: `apps/server/src/orchestration/temporaryThreadRuntime.ts` (when),
  `temporaryThreadErase.ts` (what goes) and `temporaryThreadServices.ts` (wiring).
- An older app does not know the field: it shows an ordinary chat, which is then deleted. An older
  node refuses the command.
- A provider adapter deletes its copy with `deleteConversation`. Add its driver to
  `DRIVERS_DELETING_CONVERSATIONS` when you implement it, because the apps say what stays from
  that list.
