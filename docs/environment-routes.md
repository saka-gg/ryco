# One machine over several routes

A machine on the Hub can also be reachable directly: over the local network, Tailscale, or a public
address. It stays one machine with one identity, reached over the first way that answers in the
person's order, the local network first by default, and it moves back to a better way when that
becomes reachable again.

This page is the design. Phase 1, the route model and its policy, is in
`packages/client-runtime/src/connection/environmentRoutes.ts`; the upgrade loop is
`environmentRouteUpgrader.ts`; the walk each attempt makes over a machine's linked routes is
`hubLinkedRoutes.ts`. Phase 2 (Desktop) and phase 3 (the phone) use them.

## Identity

- The canonical id stays the Hub id. A linked direct grant does not create a second environment;
  it adds routes to the first.
- A direct route records the machine's own direct id (`expectedDescriptorId`).
  - Before any credential is sent, the route's public descriptor
    (`/.well-known/ryco/environment`) must answer with exactly that id.
  - The connection then presents the canonical id, as a `hub-hosted` connection already does.
- The only proof that a direct id and a Hub id are the same machine is the linked direct grant,
  issued over the E2EE relay. A public descriptor proves nothing on its own, so a route is never
  learned from one.
- The grant names the node identity key that relay channel's handshake verified. Before a client
  redeems the grant's code or presents its bearer at a direct address, it posts a fresh random
  challenge and the origin it contacted to `/.well-known/ryco/environment/identity`; the node
  signs `["ryco.direct-route-identity.proof.v1", directEnvironmentId, origin, challenge]` with that
  key (`@ryco/shared/directRouteIdentity`), and only for an origin it advertises right now. An
  address that cannot answer gets nothing and is held until the link is renewed over the relay (a
  rotated key, or the machine's new addresses, arrive that way). A link from a node older than the
  proof names no key, so it is never used and is renewed instead.
- The origin is what keeps a reused address from borrowing the machine's answer: a device that now
  holds an address the machine had (a Tailscale or DHCP address given to another device, a host or
  tunnel name handed on) can pass the challenge through, or redirect it, to the machine, but the
  machine no longer advertises that origin and signs nothing; rewriting the origin gets a
  signature for another origin, which the client's own check refuses.
- The proof endpoint needs no credential, so it never takes the identity lock or starts identity
  repairs (only the process that already owns the identity answers), and it is paced per remote
  address under one ceiling for all.

### Why direct routes still need HTTPS or Tailscale

The proof shows that the machine holding the key answers for the origin the client contacted, now.
It cannot show that nobody sits between the client and that origin: the socket that follows is not
bound to the key, so on plain HTTP someone on the network can sit in front of the machine's own
address, pass the challenge through, then read and change everything after it, bearer included. Only an encrypted channel tied to the key (the relay's E2EE, or the same
E2EE over the direct socket) would close that. HTTPS and Tailscale close it at the transport: the
certificate names the host, WireGuard the peer. So the two checks are complementary:

- the transport rules out someone in between;
- the proof, bound to the origin, rules out the wrong machine at the end: an address that now
  belongs to another device (a reused Tailscale or DHCP address, a renamed host with a valid
  certificate, a tunnel name handed to someone else), or another node serving a copy of the public
  descriptor.

Plain LAN and public addresses therefore stay out, and linking never redeems a code at one. The
local network is reached over TLS instead, with a certificate tied to the machine (next).

### The local network

A machine's private address has no name a certificate authority could vouch for. The node therefore
makes a certificate of its own (`apps/server/src/localNetwork/localNetworkCertificate.ts`, kept with
its other secrets) and sends its SHA-256 fingerprint with its addresses in the linked grant, over
the relay channel whose end-to-end encryption already verified the node's identity key. A client
accepts exactly that certificate at exactly those addresses. This closes what plain HTTP leaves open:
nobody between the two can read or change the traffic without the node's private key. The identity
proof and the linked bearer then apply as on every direct route.

On the node (`apps/server/src/localNetwork/`):

- Nothing listens until a device that can check a certificate asks for the addresses over the relay
  (`localNetwork` in `auth.issueLinkedDirectAccess`). They stay open while a linked session is left,
  also across a restart, and close within 15 seconds of the last one's end.
- The listener is separate from the node's own bind host: a node that listens on loopback only still
  answers its account's devices here. It binds the machine's RFC 1918 addresses on real networks
  (not containers, virtual machines or VPNs), follows them as they change, and drops a peer that is
  not on a private network before TLS.
- It ends TLS 1.3 and hands on the descriptor, the identity proof, redeeming a code, the session,
  the socket token and `/ws`. Every other path is a 404: neither the web app nor any other API is
  served there.
- The port is 3783 or the next free one up to 3792, and is kept.
- `localNetworkConnections` in the device's settings turns it off. It is on by default.

On Desktop the window tells main which certificate belongs to which address
(`DesktopBridge.setLocalNetworkCertificates`), and main answers Electron's certificate check from
that list alone (`apps/desktop/src/localNetworkCertificates.ts`): private IPv4 addresses only, and
Chromium decides everything else. Chromium keeps a verdict for a while, so the window names a
certificate before it sends anything to the address.

The phone and the hosted browser cannot check a certificate this way. They do not ask for these
addresses and never see them, and neither does an older Desktop.

### Windows Firewall

Windows lets no other device reach a program until a rule allows it. When the node first listens,
Windows asks once, for the program that listens: `Ryco.exe` in the desktop app (its backend runs in it),
`node.exe` for a node started on the command line, and nobody is asked at all where no one is signed in
to the desktop. A dismissed prompt, or one answered by somebody who is not an administrator, leaves two
rules that _block_ the program (TCP and UDP). They win over every rule that allows it, and Windows does
not ask again ([Microsoft](https://learn.microsoft.com/windows/security/operating-system-security/network-security/windows-firewall/rules)).
The routes then fall back to Tailscale or the Hub, so nothing looks broken; it is only slower.

The desktop app therefore shows how things stand (**Windows Firewall** in the settings,
`DesktopBridge.windowsFirewall`):

| State            | Meaning                                                        | Offered                       |
| ---------------- | -------------------------------------------------------------- | ----------------------------- |
| `open`           | a rule lets the network in, or the firewall is off             | —                             |
| `closed`         | no rule does, or one blocks Ryco                               | **Allow in Windows Firewall** |
| `public-network` | Windows treats the network as public, where Ryco opens nothing | **Open network settings**     |
| `managed`        | everything incoming is blocked, or an organization decides     | —                             |

Reading needs no rights. The button makes Windows ask for an administrator once and then removes the
rules that block this app, and adds two that allow it: TCP 3783-3797 (the listener above, and the one
of [adding a device](adding-devices.md)) and UDP 5353, for this program only, on private networks only,
from the local subnet only. Uninstalling Ryco removes them, again after Windows asked. How it is kept
that narrow is in `apps/desktop/native/windows-firewall/README.md`.

A node on the command line has no such button. In a terminal opened as administrator:

```powershell
New-NetFirewallRule -DisplayName "Ryco (local network)" -Direction Inbound -Action Allow -Profile Private -RemoteAddress LocalSubnet -Protocol TCP -LocalPort 3783-3797 -Program (Get-Command node).Source
New-NetFirewallRule -DisplayName "Ryco (local network)" -Direction Inbound -Action Allow -Profile Private -RemoteAddress LocalSubnet -Protocol UDP -LocalPort 5353 -Program (Get-Command node).Source
```

If Windows once asked about `node.exe` and was dismissed, delete the two blocked `node.exe` entries under
**Windows Defender Firewall with Advanced Security → Inbound Rules** as well.

On a Mac the same question is **System Settings → Network → Firewall**: with the firewall on, Ryco has to be
allowed under **Options**, unless signed software is allowed there automatically, and **Block all
incoming connections** keeps every device out.

## Routes

| Kind   | Reach                                       | Credential                                     |
| ------ | ------------------------------------------- | ---------------------------------------------- |
| direct | `lan`, `tailnet-https`, `tailnet`, `public` | the linked bearer (4 days, renewed over relay) |
| relay  | —                                           | the relay's own E2EE session and tickets       |

A locally verified device's linked bearer lives 24 hours. The client still renews at three days, so
in between the node refuses the bearer, the attempt falls back to the relay, and the refusal renews
the link there.

- Order: the local network, Tailscale (its HTTPS name before a bare address), a public address, the
  Hub. A person can change it for every device (`nodeRouteOrder`, an app setting) and for one
  (`nodeRouteOrderByEnvironment`, by its Hub id), the Hub's place included. Routes behind the Hub are
  used only after a relay attempt failed. A new order applies at once.
- Credentials never cross route kinds. The linked bearer is node-wide, so every direct address of
  the machine shares it.
- The node revokes or narrows a linked bearer when the Hub withdraws or lowers the member's access
  ([hub-linked-access-check.md](hub-linked-access-check.md)).
- A link keeps every address the machine reported (`hubLink.addresses`), not only the one its code was
  redeemed at. Desktop asks for them again when the relay connects and when the network changes
  (`addressesOnly`, which makes no code), so a machine that moved to another network is found there.

## Choosing and upgrading

- Direct routes are checked in parallel. An attempt gives each 0.8 s, and once one has answered, the
  ones before it 150 ms more; the best that answered as the machine and opened its socket wins,
  otherwise the relay. Checks for a better route allow 2.5 s.
- A new order or a changed link calls off a running check or upgrade, waits for a replacement that
  already began, and is never held back by an earlier failure.
- Switching routes is a new socket attempt. Readiness and mutation authority reset and wait for a
  fresh shell snapshot, as after any reconnect. Relay attempts are still created and fenced by the
  hosted lifecycle owner; the route layer only picks which attempt to make.
- Desktop opens the better route's socket beside the live connection, once no request waits for an
  answer (10 s at most), and only then replaces it. An address that answers requests and refuses
  sockets costs nothing and is left alone for ten minutes. Subscriptions resume on the new socket;
  the shell snapshot is read anew, as the readiness rules ask.
- While on a worse route, better routes are checked every 60 s, and at once on `network-changed`
  or resume. One check runs at a time.
- An upgrade that lands elsewhere holds its target back for 5 minutes.
- A Desktop connection that loses its direct WebSocket tries the relay next, even when the
  direct address still answers HTTP requests. It then keeps a working relay for 30 s before it
  upgrades again, twice as long after each further loss, at most 5 minutes; a direct connection that
  lasted 5 minutes, or a network change, starts that over. If the relay also drops, the next retry
  checks every direct route again, the ones that did not answer before included. A terminal relay
  refusal still stops automatic retries.
- A network that drops packets closes nothing. When a request or a keepalive on a direct connection
  has brought no sound for 3 s, Desktop checks the address. If that does not answer either, it opens
  the next way beside the silent one, and moves once that is open: a machine that is itself
  frozen opens none, and keeps the connection it has. While nothing opens the address is asked again;
  once it answers and the old connection still does not, a new one replaces it.
- What the Hub says of a machine's presence does not end a direct connection: the machine may only
  have lost the Hub. The app tells Desktop main which machines it reaches directly, and those count as
  online until the direct connection has been gone for 30 s. A machine whose access the directory
  withdraws is still disconnected at once.

## What a surface can show

`@ryco/client-runtime/state/nodeRoutes` holds, per Hub environment id, the machine's routes in the
person's order with their address, state (`in-use`, `available`, `unchecked`, `unreachable`,
`refused`) and last check, which one is in use, since when, and the last keepalive's round trip.
Desktop writes it (`desktopHubLinkedRoutes.ts`); it measures nothing the connection does not do
anyway, and says nothing about links between other machines.

## Who uses it

Only native clients use routes: Desktop and the mobile app. The hosted browser keeps its single
relay lifecycle owner and never sees a route. `canAdoptHostedEnvironmentSession` is unchanged.

On the phone the hosted attempt factory (`HostedRelayAttemptFactory`) stays the one lifecycle owner
of a Hub machine's connection. Its binding gains two native-only ports, `resolveDirectRoute` and
`createDirectSocket`; the hosted browser binds neither and takes exactly the relay path it took
before. A direct attempt is an attempt like any other: it starts after the same admission checks,
is fenced by the session generation, publishes its role when its socket opens (the linked
session's role, which the node reports in `GET /api/auth/session` as `linkedRole`, since no relay
reports one there), and is ready only after its own fresh shell snapshot. A relay refusal holds
every direct route until a relay socket opens again.

## Phases

1. The route model and policy in client-runtime, pure and tested (this change), plus the mobile
   `network-changed` signal (#924).
2. Desktop (done):
   - the saved catalog keeps `hubLink` records apart (`linkedById`): they are routes of the Hub
     environment, never environments, so nothing lists or connects them, and what an earlier run
     kept under the direct id is dropped once;
   - linking again rewrites the stored address and bearer in place and asks the machine's
     connection to check its routes;
   - only addresses whose transport proves which machine answers may carry a Hub machine: HTTPS
     (the certificate names the host) or a Tailscale address (WireGuard names the peer). A plain
     LAN or public address never does: anyone on that network could answer with the machine's
     public descriptor and collect the linked bearer, while the relay is end-to-end encrypted with
     a pinned identity. Since the identity proof (above), each route also proves the key before
     the bearer goes there;
   - the Hub connection's socket factory walks the routes on every attempt
     (`apps/web/src/platform/desktopHubLinkedRoutes.ts`): linked addresses are checked in
     parallel, the best one that answers as the machine's direct id and proves its identity key
     gets a one-time socket token from the linked bearer, else the relay Desktop main owns;
   - a relay refusal (authorization withdrawn, not verified, update required) blocks every direct
     route and upgrade until a relay socket opens again: no route goes around the Hub's verdict;
   - a refused bearer holds its address until the link changes (no timer) and asks for a renewal
     over the relay;
   - while on the relay, better routes are checked every minute, when the network comes back and
     when the window is shown, and a new attempt is made when one answers; each check on the relay
     also renews a link that is due;
   - a link older than three days is not used, so the relay carries the machine and renews it;
   - a linked session's work has the same owner as the device's relay channel, so a Git action
     survives a route switch;
   - Desktop links a machine by itself once it is connected over the relay. "Remove direct access"
     has it reached only through the Hub (`hubOnlyEnvironmentIds`, an app setting) until direct
     access is added again; signing out of the Hub (or another account) forgets every link and its
     bearer; linking a machine again replaces an older link under another direct id.
   - A node accepts the socket of the app's page on another computer when its one-time token was
     bought with a bearer; a token bought with a browser's cookie stays with the node's own pages.
     Nodes older than this refuse the socket, and the relay keeps carrying them.
   - Not done: a linked session keeps the role it was linked with until it is renewed.
3. Mobile (done):
   - a Hub machine's row offers "Add direct access" while its relay session is ready, and
     "Remove direct access" once linked; the phone asks over the relay, proves the address's
     identity key and saves the link apart from environments, exactly as Desktop does;
   - every attempt of the machine's hosted connection walks its linked routes first
     (`apps/mobile/src/hostedHub/linkedDirectAccess.ts`), then the relay;
   - while on the relay, better routes are checked every minute, on a network change and on
     resume, and an aged link is renewed there; removing a link moves a connection on it back to
     the relay at once;
   - signing out of the Hub, or another account, forgets every link and its bearer;
   - the row says "Direct" while the machine's latest attempt took a direct route.
4. The local network for Desktop (done), as above. Open: the phone needs a native certificate check
   to use it; a node run by the desktop app does not advertise its MagicDNS name; links between
   nodes check who answers when they are made, not at each connection.
