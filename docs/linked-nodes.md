# Linked nodes

A node is one machine running Ryco. Linking two nodes lets the agents on each one work with the
other: an agent in a chat on your laptop can list, read, start and steer threads on your Mac mini,
start them in new worktrees there, and get their results back in its own chat. The Mac mini's
agents can do the same on the laptop.

You can already do all of this yourself from any Ryco app connected to both nodes. A link is what
lets the nodes do it without you.

## Linking two nodes

Open **Settings → Devices & connections → Linked devices** in a Ryco app that is connected to both
nodes as their owner, and choose **Link devices…**:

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

The link's session is renewed every week, in the background as well as when the link connects, so
a link nobody uses does not expire. A renewal that fails shows on the link (Settings, or
`ryco link list`) and is tried again a few hours later. The session shows on the target among its
sessions as "Linked node: <name>".

A node that can't be reached is not tried again at once: the next attempt waits 15 seconds, then
twice as long after each failure up to 5 minutes, and the link shows when it tries again. A link
the Hub refused (revoked, or registered by an owner who no longer is one) waits a minute, doubling
up to 30 minutes. Until then an agent's request to that node fails right away instead of waiting.
Changing the link (for example whether agents ask) tries it again at once.

### Through the Hub

When both nodes are connected to the same Ryco Hub, a link can also go through it. The app makes
the link this way when both nodes support it:

1. The acting node makes a **link key** for this link (`nodeLinks.prepareOutbound`). It keeps the
   private half in its protected secret store (the Keychain on macOS when available) and hands the app only the public
   half.
2. The target pins that public key on its inbound link (`nodeLinks.prepareInbound` with
   `peerLinkKey`) and puts its own Hub identity in the invite: the Hub, its node id, its identity
   fingerprint and its continuity id.
3. The acting node adds the link (`nodeLinks.addOutbound`). It records the target's Hub identity,
   and the link tries its direct addresses first and the Hub second. When no direct address
   answers at setup, the link goes through the Hub alone. If a link with both transports
   later falls back to the Hub, it prefers that route for five minutes. It tries direct
   immediately if the Hub becomes unavailable.
4. The app registers the link with the Hub (`createNodeLink` in the Hub API), from the acting
   node's Hub environment to the target's, with the link's role. The Hub then issues relay tickets
   for that pair of nodes only. The hosted app registers it with the browser's Hub session. The
   Desktop app registers it from its main process, with Desktop's own Hub session
   (`createHubNodeLink` on the desktop bridge), because the window never holds that session.
   Either way, the owner must be signed in to the Hub.

Through the Hub, the acting node opens a relay channel that is end-to-end encrypted with the relay
E2EE protocol ([relay-e2ee-protocol.md](relay-e2ee-protocol.md)): the acting node proves its link
key, and checks that the target is the node it pinned. The target admits the channel only when its
inbound link pinned that exact key, for that link; the Hub only routes the encrypted bytes. The
channel acts with the lower of the link's role and the role the Hub states for it.

After sleep or a gap in heartbeats, Ryco checks a quiet connection with a read before sending
the next request. If the check fails, it tries the other route first. When a direct address times
out, Ryco tries the Hub before working through more direct addresses.

If a connection drops, the next request opens a fresh one. Ryco never automatically repeats a
call that might already have reached the other node.

Removing the link on the target closes its Hub channels at once. Revoking the link on the Hub stops
new channels, and closes open ones.

A link made by an app that did not exchange a link key works directly only: the target refuses
any Hub channel for a link that pinned no key, so a Hub could not forge one.

## What agents can do

An agent picks a node by name, for example "Mac mini", in its Ryco tools (`node` in
[Agent Control](agent-control.md#threads-on-linked-nodes)):

- discover providers and models, list projects and threads, and search conversations
- read messages, thread info, subagents, plans, activities, checkpoints and diffs
- read workspace files and retained terminal output over an operator link
- start threads, queue messages, steer or interrupt a running turn, and edit or remove
  follow-ups queued by the same chat over the same link
- update titles, models, modes, goals and archive state
- delegate a task, inspect its progress, cancel it or get its result back in the calling chat

A thread that receives work over a link shows where it came from. That thread and its descendants
can still use their own node's outbound links. Each further write needs user approval even when
the link normally runs automatically. This prevents unattended loops between nodes. Delegation
limits still count tasks started on linked nodes.

Threads an agent starts or messages on the other node are listed with its own thread in one
[work group](work-groups.md).

## Repairing a link

In **Linked devices**, choose **Load links** beside an idle Hub device to connect to it. When
both devices are connected, Ryco matches each outgoing link with the corresponding incoming
permission and shows that direction once. The same server can have a local id and a Hub id.
Ryco uses the server's reported identity to match them. Device names alone are ambiguous.

A two-way link has two directions. An interrupted setup on an older client can leave a
direction registered with the Hub even though the receiving device never got its key.
If one device has lost its matching record or a connection keeps failing, choose **Relink…**
on the affected direction. Check the devices, role and approval setting before linking again.
Ryco never restores a removed permission automatically.

## Removing a link

For a matched direction, **Remove** revokes access on the receiving device first, then
removes the outgoing link. The other direction is independent. When only one side is available,
or when using the CLI, removing a link affects that side alone. Removing an incoming permission
closes its sessions and relay channels immediately.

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
- Through the Hub, the target trusts the acting node's link key, not the Hub: a Hub that forged
  a channel could not authenticate as the acting node. The Hub sees which nodes talk and when,
  not what they say.
- If the file of links (`<state dir>/node-links.json`) can't be read, Ryco moves it aside to
  `node-links.json.corrupt-<time>` and starts with no links, instead of writing over it. Links
  this release can't read (made by a newer one) are kept as they are.
- A link reaches only the node it names. It is never passed on: a node linked to your Mac mini
  can't use the Mac mini's own links.
