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

When an agent first starts or messages another thread, the node writes a short title for the whole
group with its text generation model. Until then the group has the title of its first thread.
**Rename group…** in the group's menu replaces it; "Use generated title" brings it back. The first
thread's node keeps the generated title. A renamed group keeps yours when an older thread joins it.

## Needs you

Every listed thread that waits for you has a card above the list, grouped or not. Command and file
approvals are answered there with **Allow** (once) or **Decline**; questions and plans open their
thread. The first three show, the rest fold.

A search or a status filter lists plain threads, without groups and cards.

## In the mobile app

**Chats** shows the same groups under **All**, in their own Work groups section. Tap a group to
open or close it; press and hold it to rename it, settle its finished threads, or see how many
threads are in which state.

Threads that wait for you are listed under **Needs you**, and in their group as well. An approval
stands under its thread there, with **Allow** and **Deny**, once the thread's machine is
connected. A tap within half a second of a card appearing or leaving is ignored, because the cards
have just moved. The other chips list plain threads.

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
- `title` and `customTitle`: the generated and the user's title, kept by the first thread.

This is for display only: it grants no access and does not count against
[delegation limits](agent-control.md#delegation-limits). `planWorkGroups` in
`packages/client-runtime/src/state/threads/workGroups.ts` puts the groups together in the client,
because one node does not know the others' threads. `groupWorkRows` in `workGroupRows.ts` beside it
sums up each group's line for web and the mobile app.

Nodes that keep it report the `threadWorkGroups` capability. Both nodes of a link need it for a
thread started across the link to be grouped; threads started before that stay on their own.
