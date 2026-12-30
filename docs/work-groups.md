# Work groups

Threads that work together are listed together in the Inbox, whichever machine they run on. A
group is one line with a title, how many of its threads are finished (`3 / 6`), its projects and
machines, and how long it has been running. Open it to see its threads.

## Which threads form a group

- **Started by a thread.** A thread an agent starts joins the group of the thread that started it,
  on the same node or on a [linked one](linked-nodes.md). Forks are independent and do not join.
- **Messages.** A thread nobody started joins the threads it exchanges messages with. Two groups
  whose threads message each other stay two groups. ⇄ marks threads that message a thread other
  than the ones they started or were started by.
- **Pinned threads** leave their group and lead their own when they started others. Snoozed and
  hidden threads are in no group.
- **A machine you are not connected to.** A thread whose starting thread is not listed stands on
  its own and says where it came from: "from Studio".

A group is open while one of its threads still has work, and closes when all are finished. Your
own choice to open or close it stands until that changes.

## The title

A group defaults to the title of its first thread. Grouping does not read conversation text or
automatically send it to a text generation model. Older, already generated group titles remain
available. **Rename group…** in the group's menu replaces the default; "Use default title" brings it
back. A renamed group keeps yours when an older thread joins it.

## Needs you

Every listed thread that waits for you has a card above the list, grouped or not. Command and file
approvals are answered there with **Allow** (once) or **Decline**; questions and plans open their
thread. The first three show, the rest fold.

A search or a status filter lists plain threads, without groups and cards.

## In the iPhone app

The native app (`apps/ios`) has no section of its own for groups. A group is one row in the section
it belongs to: Working while one of its chats works, Settled once all of them are settled, else
Recent. It starts closed; tap it to open or close it. Its row counts its chats, and while one of
them waits for you it has a button that opens that chat at its request.

- A number always counts chats, those inside a group included, never groups. The chips Needs you,
  Working and Done list every chat on a row of its own that names its group.
- **By project** groups the chats of each project; a chat whose coordinator is in another project
  stands alone there. A filter for a machine or a project applies before the grouping.
- The search also finds groups by their name and lists them above the chats.
- Press and hold a group to open the chat that waits, rename the group, pin it, or settle or archive
  its finished chats. Archiving asks first; both have one Undo for all chats. The coordinator is
  archived only together with all the others, because without it they are no group.
- Pinning a chat that another one started takes it out of its group; unpinning brings it back.

## In the Expo app

**Chats** shows the same groups under **All**, in their own Work groups section. Tap a group to
open or close it; press and hold it to rename it, settle its finished threads, or see how many
threads are in which state.

Threads that wait for you are listed under **Needs you**, and in their group as well. A standalone
pinned chat stays in Pinned. Tap a waiting chat to open its thread and review the request; approvals
are answered in the thread view, not from the moving list. The other chips list plain threads.

A group whose first thread is pinned stays in Pinned; one whose threads are all settled rests in
Done.

## What is recorded

Each thread records only its own side, in `workGroup` (`packages/contracts/src/threadWorkGroup.ts`):

- `startedBy`: the thread on a linked node that started it, with that node's environment id and
  label. The receiving node takes the environment id and label from its own link record, never from
  the request. Threads started on the same node are linked by `lineage` as before. That is the
  node's own id; a client may list the node under its Hub id instead, and then finds the thread by
  its thread id.
- `peers`: the threads that sent it a message, newest first, at most 16.
- `title` and `customTitle`: a legacy generated title (if present) and the user's explicit title,
  kept by the first thread.

This is for display only: it grants no access and does not count against
[delegation limits](agent-control.md#delegation-limits). `planWorkGroups` in
`packages/client-runtime/src/state/threads/workGroups.ts` puts the groups together in the client,
because one node does not know the others' threads. `groupWorkRows` in `workGroupRows.ts` beside it
sums up each group's line for web and the mobile app.

Nodes that keep it report the `threadWorkGroups` capability. Both nodes of a link need it for a
thread started across the link to be grouped; threads started before that stay on their own.
