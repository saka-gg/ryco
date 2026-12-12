# Linked nodes: agents that work across machines

Status: proposed (2026-12-12)

## Goal

An agent in a chat on node A (say "Laptop") can list, read, start, steer and stop threads on node B
("Mac mini"), including threads in new worktrees and new projects there, and get delegated results
back in its own chat, the way `ryco_create_threads` with `returnToOrigin` works on one node. It
works in both directions, over a direct connection (LAN, Tailscale, HTTPS, SSH tunnel) or through
the Hub.

People can already do all of this from one Ryco app connected to both nodes. What is new is that
**nodes connect to each other**, which until now they never did ("Nodes never talk to each other"
in `docs/agent-control.md` and `docs/features/cross-node-projects.md`). That rule becomes: nodes
talk to each other only over a **link** the owner created, with the rights the link grants.

## Decisions (from the user, 2026-12-12)

- Direct and Hub transport ship together.
- Agent writes on a linked node (create threads, send, steer, interrupt, import projects) follow a
  per-link setting: **ask** (default; every write waits for approval) or **auto** (routine, like on
  the agent's own node). Reads never ask.
- One link action links both directions; either side can drop its own direction.

## Model

A **link** is directional: `A → B` lets A act on B. Linking two nodes creates `A → B` and `B → A`.

On the acting node A, an **outbound link** record:

| field               | meaning                                              |
| ------------------- | ---------------------------------------------------- |
| `linkId`            | random id, shared by both ends of this direction     |
| `peerEnvironmentId` | B's `EnvironmentId`                                  |
| `peerLabel`         | the name the user calls B                            |
| `role`              | `viewer` or `operator` on B                          |
| `agentWrites`       | `ask` or `auto`                                      |
| `transports`        | `direct` (B's endpoints) and/or `hub` (B's Hub node) |
| `createdAt`         |                                                      |

The secrets (a direct bearer session on B, A's link E2EE key) live in `ServerSecretStore`
(`<stateDir>/secrets`, 0600), never in the record, settings, logs or the node directory.

On the target node B, an **inbound link** record with the same `linkId`, A's environment id,
label, Hub node id, the role it grants, and A's pinned link key. B's settings list inbound links;
revoking one closes its sessions and channels at once.

### Authority on B

A link's calls reach B as an ordinary RPC principal, so B's `RpcAccessPolicy` decides every call
exactly as for an app:

- **Direct:** a new session subject `node-link:<linkId>`, issued only through a link. Like a
  Hub-linked direct session, its principal role is the inbound link's `role` (today a direct
  `client` session can only be `viewer`, and only `owner` passes operator methods). Revoking the
  inbound link revokes the session. The token rotates through `/api/auth/bearer/rotate` with the
  existing `createSavedSessionRenewal`, so links outlive the 30-day session TTL.
- **Hub:** a relay channel whose `channel.open` names the client principal as node A. B maps it to
  the inbound link and takes the lower of the Hub's effective role and the link's role.
- Turns started over a link carry `TurnOrigin.connection: "node-link"` with A's label, so B's UI
  shows "from an agent on Laptop".

### Creating a link

From an owner app connected to both nodes (Settings → Connections → **Linked nodes** → **Link
nodes**): pick the two nodes, the role each grants the other (default operator), and Ask/Auto for
agent writes (default Ask).

1. The app asks B for a one-time link credential (new owner RPC `nodeLinks.prepareInbound`,
   15 minutes, single use, bound to `linkId` and the role) and B's direct endpoints. It is a
   bearer secret: it records A's environment id, but redeeming it does not prove A's identity, so
   the app hands it to A directly and never displays it.
2. The app hands it to A (`nodeLinks.addOutbound`). A generates its link key, redeems the
   credential at B over a direct endpoint it can reach (pinning B's key), and stores the result.
   If no direct endpoint answers, the link is Hub-only.
3. For the Hub, the app registers the link with the Hub using the user's session (new Hub route),
   so the Hub will let A open channels to B with that role.
4. Then the same for `B → A`.

The CLI gets `ryco link list` and `ryco link remove <peer>`. Creating a link needs an app connected
to both nodes, or `ryco link add <peer> <link-url>` with a link URL minted on B by
`ryco link invite`.

## Agent tools

These tools take an optional `node` (environment id or label, resolved like
`ryco_propose_project_copy`'s `target`): `ryco_list_projects`, `ryco_list_threads`,
`ryco_read_thread`, `ryco_inspect_thread`, `ryco_read_thread_file`, `ryco_wait_threads`,
`ryco_create_threads`, `ryco_send_message`, `ryco_interrupt_thread`, `ryco_queue_list`,
`ryco_propose_project_import`. Without `node`, nothing changes.

- `ryco_list_nodes` shows each node's link: `linked: { role, agentWrites, transports, reachable }`.
- New grant `nodes.control`: reads need `nodes.read` and the link; writes also need `nodes.control`
  and the tool's own grant.
- **Reads** are served by a `LinkedNodeClient` on A (one pooled, reconnecting RPC connection per
  peer, closed when idle). It calls B's `orchestration.getThreadShells`, `getThreadWindow`,
  `getThreadHistoryPage`, `projects.readFile` and so on, and shapes the answer like the local tool.
  `ryco_wait_threads` subscribes to B's shell stream for the threads it waits on.
- **Writes** go through the proposal pipeline as today, with the node in the plan, so they are
  audited and can wait for approval. The approval card names the node. With `agentWrites: auto`
  they are routine. Execution dispatches over the link:
  - create thread (with or without worktree): `thread.turn.start` with
    `bootstrap.createThread` / `prepareWorktree` / `runSetupScript` (what `ryco thread start
    --remote` already does);
  - send and steer: `thread.queue.add` / `thread.turn.steer`; interrupt: `thread.turn.interrupt`;
  - project import: B's project import RPC.
- **returnToOrigin across nodes:** the completion-return row records the child's node. A
  `LinkedChildWatcher` on A follows the child on B (shell subscription, with a poll fallback after
  reconnects), and when its turn ends it hands the delivery worker the same facts a local child
  produces (settled, output text, failure). The wake is a local turn on A, unchanged. A node
  restart on either side resumes the watch from the ledger. Delegation limits and
  `maxConcurrent` count only local children; remote entries start at once and queue on B.
- Artifacts are not handed over across nodes in this change.

## Hub transport

Public Ryco (contracts land first; the Hub pins them):

- Contract for a node-proof ticket request (`NodeHubProof`, like `nodeProofPost.ts`) and the ticket
  answer.
- Relay 1.4: `channel.open` may carry `clientPrincipal: { kind: "node", nodeId }`. A node that
  doesn't understand it refuses channels that carry it.
- Node A: a relay client on the server built from `HostedRelayEngine` with an injected Node
  WebSocket, opening one channel per peer on a new `/v1/relay/node-client` route.
- E2EE: A is the Noise initiator with suite `0x01` (IK). A's link key is approved on B when the
  link is created (a §13.6 client-key record bound to the link), and B's key is pinned on A. Trust
  never comes from the Hub; the Hub only routes. A link without that record is refused when B
  requires native E2EE.

ryco-hub:

- Additive migration: `node_links(space_id, link_id, source_node_id, target_node_id, role,
  created_by_account_id, created_at, revoked_at)`.
- Owner routes to create, list and revoke links (session-authenticated, CSRF).
- `POST /api/node/relay/tickets`: node-proof authenticated; checks the same space, both nodes not
  revoked, the link active and the creator still an owner; issues a 60 s single-use ticket bound to
  the source node's current key.
- `/v1/relay/node-client` upgrade without ambient credentials; the channel and connection types get
  a principal union (account session | node), and revocation fans out on link revoke, node revoke
  and key rotation.
- Pin bump to the public commit with the contracts.

## Delivery

1. Public PR 1: link model, direct transport, link management UI and CLI, node-aware tools,
   cross-node returns, docs.
2. Public PR 2: Hub contracts (ticket, relay 1.4 principal), node relay client, B-side mapping and
   E2EE link keys.
3. ryco-hub PR: node links, ticket route, node-client route, revocation, pin bump to PR 2.

## Out of scope

- Artifacts and file attachments across nodes.
- Viewer-only links for apps (apps keep their own pairings).
- Chaining: B never acts on C through A's link.
