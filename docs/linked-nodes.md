# Linked nodes

A node is one machine running Ryco. Linking two nodes lets the agents on each one work with the
other: an agent in a chat on your laptop can list, read, start and steer threads on your Mac mini,
start them in new worktrees there, and get their results back in its own chat. The Mac mini's
agents can do the same on the laptop.

You can already do all of this yourself from any Ryco app connected to both nodes. A link is what
lets the nodes do it without you.

## Linking two nodes

Open **Settings → Connections → Linked nodes** in a Ryco app that is connected to both nodes as
their owner, and choose **Link nodes…**:

- **The two nodes.** Both need this Ryco release or a newer one. A node you can't change (you are
  not its owner) or that is too old shows why.
- **What each may do on the other.** _Operator_ (the default): read threads and projects, start and
  steer threads, create worktrees. _Viewer_: read only. A link never grants more than operator: a
  linked node can't change settings, providers or access, and can't create links.
- **Agents ask before acting.** On by default: an agent's writes over the link (a new thread, a
  message, an interrupt) wait for your approval, like any other request. Off: they run like on the
  agent's own node. Reading never asks. You can change this per direction later.
- **Both directions.** On by default. Off links only the first node to the second.

From a terminal, `ryco link add <remote>` links this node with a remote you paired with
`ryco remote add` (as its owner), `ryco link list` shows this node's links, and
`ryco link remove <node>` removes them.

### How the nodes reach each other

A link connects directly, over an address the target advertises (its Tailscale address, its LAN
address when it listens on the network, its HTTPS address) or the address your app uses for it.
The node that acts must be able to reach that address: linking fails with "This node cannot reach
<node>" when it can't. Nodes on one Tailnet always can.

The link's session is renewed every week, so a link does not expire. It shows on the target among
its sessions as "Linked node: <name>".

## What agents can do

An agent picks a node by name, for example "Mac mini", in its Ryco tools (`node` in
[Agent Control](agent-control.md#threads-on-linked-nodes)):

- list the node's projects and threads, read a thread, wait for threads to finish;
- start threads there, in the project folder or in a new worktree, with the node's own providers
  and models;
- send or steer a message, interrupt a turn;
- delegate a task there and get its result back in its own chat (`returnToOrigin`).

A thread an agent starts over a link shows on the target like any other, its turns marked as sent
from the other node. That thread, and any task it delegates there, can read linked nodes but not
start, send to or interrupt threads on them: work that came over a link never sends more work
over a link, so two linked nodes cannot hand tasks back and forth. The same goes for a thread
created on the target itself once a message from the other node's agent reaches it (a queued one
when it is sent, or a steer into a running turn): from then on it counts as working for the other
node. Your delegation limits
(Settings → Integrations) also count the tasks a chat starts on linked nodes.

## Removing a link

**Remove** next to a link, on either node, removes that direction at once. Removing it on the
target ends the acting node's session right away, open connections included. Removing it on the
acting node forgets the session there; the target then lists it until you remove it there too.

## Security

- Only an owner can create, change or remove links, from an app or the CLI.
- A link's credential is used once, within 15 minutes. Until then it works for whoever holds it,
  like a pairing link, so the apps hand it straight from one node to the other and never show it.
  The acting node keeps the session it gets in its secret store (`<state dir>/secrets`, readable
  only by your user account), never in settings or logs.
- "Agents ask before acting" governs what agents do through Ryco's tools. An agent that can run
  shell commands as your user account can read that secret store, as it can already use the
  `ryco` CLI, so for agents you don't trust with the other node, use a viewer link or none.
- The target checks the link on every connection: a removed or narrowed link takes effect
  immediately.
- A link reaches only the node it names. It is never passed on: a node linked to your Mac mini
  can't use the Mac mini's own links.
