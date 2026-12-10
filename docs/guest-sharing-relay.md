# Guest sharing over the Hub relay

- **Status**: Design. The guest wire contracts (`@ryco/contracts/guest-share-relay`), the node's
  admission check and its guest channel handler (`apps/server/src/guestShare/guestRelay.ts`) are
  shipped; nothing in production opens a guest channel yet. The connector hook, the relay support,
  and the hosted guest page each need their own approval (see
  [section 8](#8-lifecycle-changes-to-approve)).
- **Builds on**: [guest thread sharing](./guest-sharing.md), [relay protocol](./relay-protocol.md),
  [relay E2EE protocol](./relay-e2ee-protocol.md), [hub connector](./hub-connector.md),
  [hosted Hub client](./hosted-hub-client.md).
- **Supersedes**: the "Hosted relay" sketch in [guest-sharing.md](./guest-sharing.md), which
  forwarded the guest HTTP routes. This design forwards no HTTP.
- **References**: a bare § number refers to the [relay E2EE protocol](./relay-e2ee-protocol.md); this
  document's own parts are named "section N".

## 1. Goal and non-goals

Goal: a guest link works for a guest who cannot reach the node directly, through the Hub relay the
node already keeps open, with the same guarantees as the direct guest routes: the guest sees only
the guest projection, can only propose messages, and loses access the moment the link expires or is
revoked. The Hub forwards ciphertext and never holds the link token.

Non-goals:

- No new guest powers. A guest over the relay can do exactly what a direct guest can (join, watch,
  propose, leave) and nothing else.
- No Hub accounts, sessions, or roles for guests. A guest is never a Hub user and never a node
  session.
- No change to owner channels. `ryco.rpc` channels, their roles, their E2EE tiers, and the hosted
  owner lifecycle are untouched.
- No HTTP over the relay. The relay still carries relay frames only; the node's HTTP server is not
  reachable through it.
- No operator-proof guest page. The Hub serves the hosted guest page's code; section 3.4 states the ceiling
  that follows.
- No caching or mirroring of guest content anywhere off the node.

## 2. What the relay carries

| Carried                                                           | Not carried                                        |
| ----------------------------------------------------------------- | -------------------------------------------------- |
| Relay frames of one `ryco.guest` channel per guest connection     | HTTP requests or responses of any kind             |
| E2EE negotiation records and envelopes inside `data.payload`      | Effect RPC messages on a guest channel             |
| Inside the envelopes: guest wire messages (below), one per record | Frame tunnel streams (`0xFE`) on a guest channel   |
|                                                                   | §4.6 compressed frames (`0xFF`) on a guest channel |
|                                                                   | Guest wire messages on an owner `ryco.rpc` channel |

A new relay channel capability, `ryco.guest` (`GUEST_RELAY_CHANNEL_CAPABILITY` in contracts), sits
beside `ryco.rpc`. A guest channel carries guest requests only. The node never builds an RPC byte
session for it, never mounts the RPC group, and never hands its bytes to the RPC parser; an inner
record that does not decode as a guest wire message ends the channel. In the other direction an
owner channel never accepts a guest message: it stays an RPC channel exactly as today.

### 2.1 Guest wire (inside the channel)

After E2EE decryption each inner RPC record (`innerType` `0x01`, relay-e2ee-protocol.md §3.4) holds
exactly one UTF-8 JSON object. The inner record type is reused, not a new one: the E2EE registry is
normative and a new inner type would be an E2EE protocol change, while the record body is already
"opaque application bytes" to that layer.

Client to node:

```text
{"v":1,"id":n,"kind":"request","route":"join"|"stream"|"send"|"leave","guestToken"?:string,"body"?:object}
{"v":1,"id":n,"kind":"cancel"}
```

Node to client:

```text
{"v":1,"id":n,"kind":"response","status":int,"body":object}
{"v":1,"id":n,"kind":"item","item":GuestStreamItem}
{"v":1,"id":n,"kind":"end"}
```

- `route` names one entry of `GUEST_HTTP_ROUTES`. `join` carries the link token and display name in
  `body` (`GuestJoinInput`); the other routes carry the guest's own token in `guestToken`, which is
  what the direct routes read from `Authorization: Bearer`.
- `status` is the HTTP status the direct route would have answered, and `body` the same JSON body
  (`GuestJoinResult`, `GuestSendResult`, or a `GuestRefusal`). A `stream` request answers `response`
  first, then `item`s (`GuestStreamItem`, the NDJSON lines of the direct stream), then `end`.
- `cancel` ends the open request with that `id`; the node answers `end`.
- The node runs the same handlers as the direct routes: the same token checks, projection
  (`GUEST_EVENT_POLICY`), redaction (`redactGuestText`), limits (`GUEST_SHARE_LIMITS`), and failed-join
  limiter. The transport is the only difference.

Per channel: at most one open stream, at most four requests in flight, and client messages of at
most 32 KiB (the direct routes' body limit). A fifth request or a second stream is answered `429`
`too_many`. Node-to-client messages are bounded by the channel's E2EE plaintext ceiling instead,
because a snapshot of up to 100 messages can exceed 32 KiB. A larger client message, one that is not
JSON, an unknown `kind` or `route`, an `id` still in use, or `v` other than 1 ends the channel.

The direct route's `Origin` check has no counterpart and needs none: it defends against a hostile
page using ambient browser credentials, and a guest channel has no ambient credential. Every request
names its token explicitly.

**Binding.** A guest channel binds to the first link a successful `join` or a valid `guestToken`
resolves to. A later request naming another link is refused `unauthorized`. One channel therefore
belongs to one link, which is what lets expiry and revocation close it (section 5).

## 3. Authenticating a guest without an account

A guest has no Hub account, no owner session, no device key, and no node session. Two separate
things are authenticated, by two separate parties:

| What                                   | Who checks it  | How                                                                    |
| -------------------------------------- | -------------- | ---------------------------------------------------------------------- |
| May this browser open a guest channel? | The Hub        | An anonymous guest relay ticket                                        |
| Is the far end the node in the link?   | The guest page | The node identity fingerprint in the link, checked in the NX handshake |
| May this guest see this thread?        | The node       | The link token, then the guest token, inside the E2EE channel          |

### 3.1 Guest relay ticket

The Hub issues an anonymous, short-lived, single-use, node-scoped ticket that opens exactly one
`ryco.guest` channel. It is bought without a cookie, an Authorization header, or any account state,
and it names only the node id. It authorizes nothing on the node: it lets the Hub route one channel,
the same way an owner ticket does, and the node still authenticates the guest from the link token.

Rules for the relay (public protocol, not deployment policy):

- A guest ticket yields `channel.open` with `capability: "ryco.guest"` and `effectiveRole:
  "viewer"`, and can never yield a `ryco.rpc` channel. An account or native ticket can never yield
  a `ryco.guest` channel.
- The relay opens a `ryco.guest` channel only to a node whose current connection listed the
  `guest-share-relay` feature (`GUEST_RELAY_NODE_FEATURE`) in its `auth` frame. Otherwise it refuses
  the ticket the same way as for an offline node, so a ticket request does not reveal which nodes
  accept guests beyond what presence already reveals.
- The client side of the connection uses the unchanged relay `auth` frame (`peer: "client"`,
  `relayTicket`). The guest connection carries one channel, is not the account socket of
  [hub-session-protocol.md](./hub-session-protocol.md), and has no `openNode`.
- The guest endpoint reads no cookie and no Authorization header, even when the browser sends one.

### 3.2 `effectiveRole` on a guest channel

Protocol 1.2 requires `effectiveRole` on every `channel.open`, and the E2EE context block binds it:
elements 12 and 14 (relay-e2ee-protocol.md §8.3), with exact equality, and for NX element 12 must
equal the received value. The relay therefore sends the least role, `viewer`. The node passes it
into the E2EE context unchanged, so a relay that shows different values to the two ends still fails
the handshake, and ignores it for authorization: nothing on a guest channel consults a role.

Considered instead: omit `effectiveRole`, or add a `guest` role, for `ryco.guest` channels. Either
changes a field the 1.2 schema requires and the E2EE context block encodes, so it needs relay
protocol 1.4 and a reviewed amendment to the normative E2EE context, for no security gain: the role
is not an authority on a guest channel either way. Rejected.

### 3.3 Capability in the E2EE layer

§8.3 element 11 must be a member of `RELAY_CAPABILITY_LITERALS`, which the E2EE protocol delegates to
the relay contract and does not extend. Adding `ryco.guest` to the relay contract's capability set
(`RelayCapability`) is therefore what admits it to the context block, with no E2EE wire change. The
§3.2 constants row that lists the set as `{ "ryco.rpc" }` is then updated to the new set. The
`capabilitySet` of approved native client records (§13.6) never contains `ryco.guest`: a guest
channel is NX only, and an IK hello on it is refused.

### 3.4 Handshake and key pinning

A guest channel runs the unsigned web tier: Noise NX, suite `0x01` (§3.4, §8). Today the hosted web
client pins no node identity: it validates a self-signed statement and treats its key as agreed
material, not evidence ([hosted-hub-client.md](./hosted-hub-client.md), "Relay payload encryption in
the browser"). The guest page does better, because the link brings an anchor from outside the Hub:

1. The link fragment carries the node identity fingerprint (`ryco.node-key.v1`, §7.1).
2. The page validates the capability statement as §5.2 requires (steps 0–9), with the link
   fingerprint in the place of a verified pin: the statement's identity fingerprint must equal it,
   or, after an identity rotation, the continuity chain must authenticate the current key back to it
   (§5.2 step 6, §13.3). Anything else is fatal; the page never offers a "continue anyway".
3. Context element 9 is the fingerprint the link-anchored check accepted, never a value taken from a
   later relay frame (§8.3). The NX responder-static check (§8.7) ties the agreement prekey the node
   proves possession of to that identity through the cross-signed prekey certificate.
4. The selection is latched from the start: an absent, late, or invalid statement is fatal, and the
   page never sends plaintext (§12.1). The node, for its part, refuses legacy on a guest channel
   whatever its policy, so a plaintext first message ends it.
5. The first guest request is the implicit finish (§8.9). The node runs no guest handler before it
   authenticates, and the page sends its first request as soon as it enters `e2ee`.

This needs no wire change: what a client accepts as an anchor is its trust hook's decision (§5.2).
It is a new trust source for the web tier, and the E2EE document should name it ("link-anchored web
pin") when this ships.

What the pin is worth is bounded twice:

- **By the link's provenance.** The node puts its own fingerprint and node id in the link-creation
  response; the owner client never takes them from the Hub directory. The pin is as trustworthy as
  the owner's channel to the node when the link was made: strong from a direct, desktop or locally
  verified native connection, and from a hosted browser only as strong as that browser's unpinned
  channel.
- **By the served code (§2.4).** The Hub serves the guest page. A malicious or compelled Hub can serve
  a page that skips the check, or that reads the token and the plaintext. The pin defeats a relay that
  substitutes its own node key while the served page is honest; it does not make the page
  operator-proof. The guest page states this in one sentence, as the hosted owner disclosure does.

### 3.5 Link format

```text
https://<guest page origin>/#v=1&n=<node id>&k=<fingerprint, base64url>&t=<link token>
```

Everything is in the fragment, which browsers never send to a server, a proxy, or a referrer. The
page reads it once and removes it from the address bar before doing anything else. The Hub origin is
fixed per guest page build, so the link does not carry it; the page connects only to that origin,
and §5.2 step 4 checks the statement's Hub origin against it. The node id goes to the Hub in the
ticket request; the fingerprint and the token never leave the page except, for the token, inside the
E2EE channel. A relay link also works for a guest who could reach the node directly; a direct link
(`<node address>/guest#<token>`) never goes through the relay.

## 4. Where content is in the clear

Only on the node and in the guest's browser. Everything in between is ciphertext:

- The relay routes `data.payload` without parsing it and must not log or persist it
  ([relay-protocol.md](./relay-protocol.md), "Opaque data boundary").
- On an `e2ee` channel the only route to the node's handlers is an authenticated encrypted record;
  plaintext after the handshake ends the channel (§4.3, §4.4).
- No application data may appear in a Noise handshake payload (§8.1), and the NX message-1 payload
  is empty (§8.5). The link token and the guest token therefore first appear inside an envelope
  after the handshake.
- The guest wire uses no §4.6 compression, so the compression-length side channel (§4.6.6) does not
  apply. Message sizes and timing remain visible, as on every channel (§2.5).

What the Hub still sees (§2.5): that some anonymous browser opened a guest channel to this node,
when, for how long, the capability and role in `channel.open`, frame sizes and timing, and transfer
accounting. It also sees the client's network address and the node id it asked a ticket for. It
never sees the link token, the guest token, the guest's name, the thread, or any projected content.

The NX client is never authenticated at the Noise level (§8.10): the Hub can originate a guest
channel itself. That gains it nothing it could not get by asking for a ticket: without a link token
the node answers every route `unauthorized`.

## 5. Expiry and revocation on an open guest connection

The node alone ends guest access; the relay is not involved and is not trusted to do it.

- **Revocation, guest removal, thread archived or deleted.** The change-driven re-check in
  `guestStream.ts` ends the stream with an `ended` item carrying the reason (`revoked`, `removed`,
  `thread-unavailable`), then `end`.
- **Expiry.** Every guest stream, direct or relayed, arms a timer for its link's exact expiry time
  (`guestStream.ts`). At that time it ends the stream with `ended` `expired`. The 15-second
  keepalive re-check stays as a backstop, not as the mechanism.
- **Then the channel closes.** After a stream ended because access ended, the node sends `end` and
  closes the channel (`guest-access-ended`); the connector hook then runs the authenticated close (§10: `E2EEClose`, then the outer `channel.close` after the peer proof
  or `T_CLOSE`), and the channel's slot is free. A channel that bound to an ended link has no further
  use, because it can never bind to another (section 2.1).
- **Owner turns guest relay off**, or narrows the E2EE policy so web NX is no longer admitted: the
  node closes every open guest channel at once, like a policy withdrawal (§12.6), and refuses new
  ones even if the relay still opens them before the feature list changes.
- **Ticket expiry** does not end an open channel. As for owner channels, the ticket gates opening
  only.

The guest page treats `ended` as final and says why. A channel that closes without `ended` is a
transport loss: the page reconnects with backoff, a fresh ticket, a fresh channel and handshake, and
resumes with `stream` and its guest token. A reconnect never joins again, so it does not use up the
link's guest slots.

## 6. Abuse limits

Numbers below are protocol-level suggestions or existing node constants; deployment values for the
Hub are its own.

| Scope        | Limit                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Per node     | Guest channels share the connection's `maxChannels` (at most 8) with owner channels, so the node admits at most a fixed share of them as guest channels and keeps the rest for `ryco.rpc`; a guest open beyond that share is rejected. Guest handshakes draw from their own token bucket, so they cannot spend the per-Hub-origin handshake budget owner channels rely on (§15). No shell warm-up runs for a guest channel. |
| Per link     | Only links created with relay access (`relay_access`) answer over the relay; a direct-only link refuses every relay request `unauthorized`, the same answer as an unknown token. The existing caps still apply: 10 guests per link, 20 waiting proposals per link, 5 links per thread, 100 per node. A cap on concurrent guest channels per link keeps one leaked link from taking every guest slot.                        |
| Per guest    | The existing proposal bucket (burst 3, one every 20 seconds, 5 waiting).                                                                                                                                                                                                                                                                                                                                                    |
| Per channel  | One stream, four requests in flight, 32 KiB per client message, bound to one link. A channel that has not bound to a link within a short deadline after the handshake is closed, so idle channels cannot hold slots. Repeated refusals on one channel close it.                                                                                                                                                             |
| Failed joins | The node's failed-join limiter is per node and counts relay and direct failures together; once it trips, joins over both paths are refused until the window passes.                                                                                                                                                                                                                                                         |
| Transfer     | The relay's per-channel transfer budget applies to guest channels as to any channel, and the node paces its sends with its own copy of the meter (`relayTransferMeter.ts`), so a busy stream slows instead of ending with `transfer_limit`. The relay may give guest channels a smaller budget than owner channels.                                                                                                         |
| Tickets      | Issuance is single-use, short-lived, node-scoped, and rate-limited by the Hub per client and per node; it is refused for a node that did not list `guest-share-relay` or is offline.                                                                                                                                                                                                                                        |
| Relay caps   | The relay bounds concurrent guest connections per node and per client, counts them separately from account channels, applies its usual idle, queue and slow-consumer rules, and never queues past the negotiated limits.                                                                                                                                                                                                    |

A possible later hardening, not part of version 1: the node registers with the Hub a one-way digest
of a value derived from each relay link's token, and the Hub issues a guest ticket only to a page
that presents the matching derived value. Scanners that only know a node id could then not make the
node run handshakes. It costs a new control frame and tells the Hub how many relay links exist and
when they end, so it waits until the rate limits above prove insufficient.

## 7. Changes per side

### 7.1 Node

Shipped now (inert):

- `GUEST_RELAY_CHANNEL_CAPABILITY` (`ryco.guest`) and `GUEST_RELAY_NODE_FEATURE`
  (`guest-share-relay`) in contracts.
- `admitGuestRelayChannel` in `apps/server/src/guestShare/guestRelay.ts`: admits a channel only when
  the relay advertised `guest-share-relay` for this connection, the channel's capability is
  `ryco.guest`, and the channel is end-to-end encrypted (never `legacy`). `openGuestRelayChannel`
  serves an admitted channel: it decodes each decrypted message, enforces the per-channel bounds and
  the binding to one link, runs `runGuestRequest` (`guestRequests.ts`, the same function the direct
  routes call), sends the replies and stream items, and closes the channel when guest access ends.
  Nothing in production calls either; `guestHttp.test.ts` ("guest requests over a relay") does.
- The per-link `relay_access` flag in persisted links (default off; no owner control yet). Over a
  relay, joining a link without it and using a guest token of one are refused `unauthorized`.

What the connector hook needs (not implemented):

- `RelayChannelRegistry.#open` (`apps/server/src/hubConnector/RelayChannelRegistry.ts`) rejects every
  capability other than `ryco.rpc` before a channel exists; it must ask `admitGuestRelayChannel` for
  `ryco.guest` and apply the guest share of `maxChannels`.
- `channelFactory.open` in `apps/server/src/hubConnector/HubConnectorLive.ts` dispatches by
  capability. For `ryco.guest` it builds the E2EE channel session (`makeNodeE2eeChannelSession`) with
  legacy refused, NX only, no account-grant context, and the guest handshake limiter; it does not call
  `makeRpcByteSession`, `makeLazyRelayFrameTunnel`, `relayChannelAuthority` or
  `onDeviceChannelOpened`, and routes decrypted records to a guest dispatcher over the shared
  handlers.
- `instrumentRelayChannelOpens` skips `relayChannelShellWarmUp` for guest channels.
- The `features` list passed to `HubConnector` adds `GUEST_RELAY_NODE_FEATURE` only while the owner's
  guest relay setting is on. Features travel in the `auth` frame (`RelayConnectionSession`), so
  turning the setting on takes effect at the next connection; the connector rebuilds the connection
  at the owner's confirmation, because a rebuild closes every live channel. Turning it off takes
  effect at once through admission (section 5) and drops the feature at the next connection.
- The owner's link-creation RPC returns the node id and identity fingerprint from the node's own
  identity state, for the link (section 3.4).

### 7.2 Relay (public protocol)

- Capability `ryco.guest` added to the relay contract's capability set and to
  [relay-protocol.md](./relay-protocol.md), with the rule that a capability that comes with a feature
  is opened only on a node connection whose `auth` listed it. Older nodes never receive it, since they
  never list the feature, so this needs no minor version: guest channels use 1.2 `channel.open`
  unchanged, `effectiveRole` `viewer`. Canonical fixtures gain a `channel.open` with `ryco.guest`.
- Node feature `guest-share-relay`, documented beside `linked-access-check` and `automation-hooks`.
- Ticket kind: the anonymous guest relay ticket of section 3.1, its issuance endpoint and its guest client
  endpoint, both on the canonical Hub origin. They are new Hub HTTP and WebSocket routes, not relay
  frames; their paths are the Hub's to choose and the guest page's to configure.
- The Hub announces support in its directory features so the owner UI offers relay access only where
  it can work.

### 7.3 Hosted guest page

A separate, self-contained entry page built from this repository, outside the app shell:

- Served from its own origin (for example `https://guest.hub.example/`), not under the app's origin
  or service-worker scope, so it shares no cookies, storage, or service worker with the app. It
  registers no service worker. It is sent with a strict CSP (`connect-src` only the Hub origin,
  `frame-ancestors 'none'`), `Referrer-Policy: no-referrer`, and `Cache-Control: no-store`, like the
  node's own guest page.
- It does not load the React app, `packages/client-runtime`'s hosted lifecycle, `HostedHubApi`, or
  the account socket. It uses the shared relay codec, chunking, and web E2EE primitives as libraries,
  and the guest wire of section 2.1. Rendering is text-only, as on `/guest`.
- Key material, handshake state and the link fingerprint live in memory only. The guest token may be
  kept in that origin's `sessionStorage` (tab-scoped; the origin holds nothing else), exactly as the
  node's guest page does, so a reload resumes without joining again. The link token is never stored.
- If a deployment cannot give it its own origin, its path must be network-only in the hosted service
  worker and excluded from navigation fallback, and every request it makes must omit credentials.
  This is the fallback, not the design.

## 8. Lifecycle changes to approve

Each item below changes a lifecycle owner and needs the owner's approval on its own:

1. **Channel dispatch by capability** in the hub connector: `RelayChannelRegistry.#open` admission
   through `admitGuestRelayChannel`, and the guest branch of `channelFactory.open` (§7.1), including
   the guest share of `maxChannels` and the separate guest handshake limiter.
2. **The `features` list** passed to `HubConnector` and the connection rebuild when the owner turns
   guest relay on; closing open guest channels when it is turned off or the E2EE policy stops
   admitting web NX.
3. **The relay contract's capability set** (`RelayCapability` in `packages/contracts/src/relay.ts`)
   gains `ryco.guest`, with an audit of every consumer that today assumes `ryco.rpc`: the client
   relay engine's `channel.open` check (`packages/client-runtime/src/relay/relayEngine.ts`), the
   account-grant verifier, the native client authorization store's capability set, and
   `HUB_SESSION_OPEN_NODE_CAPABILITIES` (unchanged: the account socket never opens guest channels).
4. **Hosted service worker**: none if the guest page has its own origin, as designed. Only under the
   same-origin fallback, the guest path is added to the network-only lists in
   `apps/web/src/pwa/buildArtifacts.ts`.
5. **Hosted lifecycle in `apps/web/src/hostedHub` and `packages/client-runtime`: no change.** The
   guest page never goes through the hosted session lifecycle: no session revalidation, no authorized
   directory, no relay attempts of the hosted coordinator, no shell snapshot, no mutation readiness,
   and no `canAdoptHostedEnvironmentSession`. A guest has no mutation capability to gate, and nothing
   in the guest page may publish readiness, roles, snapshots, or authority into the hosted app.
   Should the guest page reuse the relay engine, the engine takes the capability as a parameter; its
   hosted callers keep passing `ryco.rpc`.

## 9. Rejected alternatives

| Alternative                                                             | Why rejected                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Guest requests on an owner `ryco.rpc` channel                           | Mixes an anonymous credential into a channel whose authority is a Hub-asserted role, so one parser and one access policy would have to keep two trust levels apart. A guest would also need an owner channel to exist, carrying the owner's role, for a stranger. |
| Hub-terminated TLS or HTTP reverse proxy to `/guest` and `/api/guest/*` | The Hub would see the link token, the guest token and the projected thread in plaintext, contradicting the E2EE layer's purpose (§1.1, §2.5), and the relay would have to carry HTTP, which it does not define.                                                   |
| Hub-hosted guest accounts                                               | Makes the Hub the authority for who may read a thread, turns an anonymous link into an identity the Hub stores, and adds account lifecycle (sign-up, recovery, deletion) for a one-off link. The node already authenticates guests with tokens it alone holds.    |
| A frame-tunnel target on an owner channel                               | The tunnel rides an owner's channel and lifecycle (`hostedEnvironmentResumeReadiness`), so the guest would depend on an owner being connected, and the stream would inherit the owner's role and transfer budget.                                                 |
| Giving guests a viewer session                                          | `viewer` reads every thread, project, and setting the read-only RPCs expose. The guest projection exists precisely because a guest must see far less than a viewer; a session would also enter `SessionCredentialService`, which guest credentials must never do. |
| Node pushes the projected stream to a Hub cache                         | The Hub would store thread content in the clear (or keys to it), revocation would depend on the Hub deleting it, and expiry would no longer be enforced by the node alone. The service worker and cloud-history rules forbid this data plane.                     |
| Hosted guest page inside the app shell                                  | It would share the app's origin, cookies, storage, and service worker, and an owner opening a guest link while signed in would send their session with every request the page makes.                                                                              |
| `effectiveRole` omitted or a new `guest` role                           | Needs relay 1.4 and an E2EE context amendment for no gain (section 3.2).                                                                                                                                                                                          |

## 10. Rollout and testing

Rollout, each step behind the previous one:

1. Contracts and node admission (shipped, inert).
2. Node hook behind the owner's guest relay setting, off by default; links default to direct-only.
3. Relay support for the capability, the feature gate, and guest tickets, announced in the Hub's
   directory features.
4. The hosted guest page.
5. Owner UI: the "allow over the Hub relay" option on link creation, offered only when the node's
   setting is on, the Hub announces support, and the node's E2EE policy admits web NX
   (`compatibility` or `require-e2ee`). Under `require-native-e2ee` or stricter the signed statement
   omits NX, so a conforming guest page cannot send a hello (§5.2 step 9); the option is shown as
   unavailable with that reason.

Tests:

- Node: `admitGuestRelayChannel` (feature absent, capability `ryco.rpc`, both present). The guest
  dispatcher runs the direct route test table of `guestHttp.test.ts` through the guest wire, so both
  transports answer every case alike. Relay-only cases: a direct-only link is refused
  `unauthorized`; an RPC message, a frame tunnel message, a `0xFF` frame, or a plaintext first message
  on a guest channel ends it; a guest message on a `ryco.rpc` channel is refused; per-channel bounds;
  binding to one link; expiry at the exact time under a test clock; revocation sends `ended`, then the
  authenticated close; turning the setting off closes open guest channels; guest opens never use
  owner channel slots or the owner handshake budget. The E2EE channel harness
  (`nodeE2eeChannelHarness.ts`) and the multi-node harness (`hostedMultiNodeHarness.ts`) run with
  capability `ryco.guest`.
- Contracts: relay fixtures regenerated for the new capability (`bun run generate:relay-fixtures`, an
  intentional contract change); guest wire schema round trips and rejections.
- Guest page: pin accepted, pin mismatch fatal, rotated key accepted through the continuity chain,
  absent statement fatal with nothing sent, fragment removed before any request, nothing written to
  storage except the guest token.
