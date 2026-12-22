# Selected thread status relay (staging contract)

The staging connector constructor can attach a selected-status sender to an authenticated TLS relay session. Normal Ryco composition does not supply the staging dependencies, so it neither advertises nor sends it by default. This is not a real-account pilot.

- The only proposed direction is **authenticated node → Hub**, using the existing relay control path, never the encrypted data path. A node advertises `ryco.selected-status.v1` only when a local pilot is on; it must wait for an authenticated Hub acknowledgment on the same connection. The node uses the existing authentication feature list and accepts a matching feature in the authenticated Hub's existing READY control message; these are transport configuration, not a consent credential. The exact already-authenticated socket has to remain active. An old peer gets no new frames. Cap candidate frames at 512 bytes before parsing, and do not accept this type on a client or linked-node channel.
- `node.selected-status.publication` carries a Hub-issued opaque grant UUID and either the closed status enum, Unix-seconds observation time and monotonic revision, or a terminal grant withdrawal. No node, account, project or thread ID is taken from the frame, and no title, prompt, message or error detail is serialized.
- Do not use global shell presence, a cached list, or the thread read cache as visibility proof. The injected staging authority must consult current local sharing and explicit opt-in for the exact account, project and thread. The authority is checked before querying status and again after the asynchronous projection and before sending. No staging authority is installed by the normal connector. A fixture proves lifecycle decisions, not actual opt-in. Add a dedicated narrow projection query; don't hydrate detail, history or message text. If the selection is deleted, hidden, withdrawn or moved, stop publishing; terminally withdraw if the local decision is definitive. On disconnection or uncertainty, publish nothing and let the existing last value go unavailable.
- Bind any future publisher lifetime to the authenticated `RelayConnectionSession` from `HubConnectorLive`, and invalidate in-flight results on reconnect, re-enrollment, revocation and runtime shutdown. Persist monotonic revision per grant or require a new grant on revision-store loss. A send or a recent stored observation is not a substitute for rechecking current visibility when a connector reads.

Before rollout, qualify two isolated staging accounts with two distinct nodes and two projects, including hidden/unshared threads, old peers, unsupported direction, revocation during an in-flight lookup, stale/replayed observations, and a reconnect with a fresh observation. Confirm a real opted-in node can publish only the selected status/time, another account cannot read it, no encrypted data frames change, and no legacy node advertises or sends this frame. Unit tests for this contract are not that qualification.

The internal node authority reads one computed status column from the existing projection tables.
A direct, locally authenticated owner and the exact currently enrolled account must independently
approve one immutable local grant for one project and thread. A remote/linked owner is not enough.
A revoked, displaced or expired binding cannot resume. The SQL lookup refuses hidden, archived,
trashed or deleted rows and never selects titles, messages, errors, or identifiers for transmission.
Only the already negotiated status frame leaves the node. The integration fixture supplies approval
and revisions for a disposable database; it is not an enrollment flow. The real caller must check
session/enrollment liveness, resolve the owner-approved binding without trusting wire coordinates,
and allocate durable revisions (or require new consent if lost). Nothing mounts this source by default.
