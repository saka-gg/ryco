# Preview port forwarding

When a thread runs on another machine (a remote node), its dev server listens on _that_
machine's `localhost`. The desktop app can show it in its own Browser panel tabs on the computer
you sit at: Ryco forwards the port you open from the node to this computer and loads it there.

## Using it

In the desktop app, open the Browser panel of a thread on a remote environment and pick
**This computer** (the other choice, **Node**, streams tabs that run on the node). Type
`localhost:5173`, `127.0.0.1:5173` or `0.0.0.0:5173` in the address bar, or open a saved address.
Ryco forwards the node's port 5173 to this computer and opens the tab on it:

- the local port is the node's port number when that is free here, so the page keeps its
  origin (`http://localhost:5173`); otherwise any free port;
- the forward lasts as long as a tab that opened it, and stops when its last tab closes;
- only the ports you open are forwarded, one at a time; a page that links to _another_
  `localhost` port reaches this computer's port unless you open that port too. Open both and,
  when both numbers are free here, both keep their numbers, so cross-port links work.

A port nothing listens on says so before any tab opens. A forward whose node later refuses (the
dev server stopped, the session ended, forwarding was turned off) answers each new connection
with a short error page; it never falls back to this computer's port.

### Opening from the Servers list

A thread's **Servers** list ([thread servers](thread-servers.md)) uses the same forwards: in the
desktop app, **Open** on a remote node's server forwards its port and opens the page on the
forward, in this computer's Browser panel tabs or, for a thread without a Browser panel, in the
system browser.

- The forward is made on the first Open and reused: Open again (or the same `localhost` address
  in a tab) rides the same forward and the same local port.
- The window holds the forward for the server process (pid, start time and port), apart from any
  tab. The hold ends when the server leaves the thread's list (it stopped, or another process
  took the port), and when the environment disconnects. While it holds forwards for a thread, the
  window follows that thread's server list itself, so this works with the Servers list closed.
- When the environment's connection goes away (disconnected, removed, signed out), all its
  forwards stop and close what they carry, tab-held ones included. A reconnect of the same
  connection keeps them.
- A Browser panel tab that shows the page holds the forward too, until the tab closes, so its
  `localhost` never falls back to this computer's port; after the server stopped, each new
  connection gets the node's "nothing listens" page.
- A busy local port picks another free one, as above.
- A forward that cannot be made says why (a toast naming the reason) and opens nothing; a forward
  that later fails answers each connection with a short error page instead of a blank one.
- An environment that turns out to run on this computer (a saved route back to this machine)
  opens the page without a forward, as before.
- The plain web client is unchanged: it cannot listen on ports, so Open keeps its node tabs,
  frame or system browser.

**The node's owner can turn it off:** Settings → the device → **Access** → **Forward preview
ports** (`previewPortForwarding`, on by default). Off refuses new tunnels and closes the open
ones at once. It is node-scoped, owner-only, not shared between devices, and not in Agent
Control's settings allowlist.

## Where it works

| Client                              | Remote localhost                                                 |
| ----------------------------------- | ---------------------------------------------------------------- |
| Desktop, direct / LAN               | Forwarded                                                        |
| Desktop, Tailscale (direct address) | Forwarded                                                        |
| Desktop, SSH environment            | Forwarded, inside the SSH tunnel the environment already uses    |
| Desktop, environment over the Hub   | Not yet (see [Hub relay](#hub-relay)); **Node** tabs instead     |
| Desktop, its own backend            | Not needed: its localhost is this computer's                     |
| Plain web (and the hosted web app)  | Not forwarded: **Node** tabs stream the node's pages (see below) |

The Browser panel says which applies: forwarding, off on the node, or not possible over this
connection.

### The plain web client

A web page cannot listen on ports, so the web client does not forward. It keeps the two
options it has: **Node** tabs, which run the page on the node and stream it (the node's
`localhost` is the dev server's), and the sandboxed frame, whose `localhost` is the viewer's own
machine.

Serving a forwarded port from the node's own origin (`https://node/preview/5173/…`) was
rejected: the dev server's scripts would run on Ryco's origin, next to the session and its RPC
socket, and absolute URLs, HMR socket URLs and cookies would all break. A separate origin per
port (a subdomain or port with its own TLS certificate) would avoid both, but needs DNS and
certificates per node; it is the way to add web forwarding later.

## Design

```
 this computer                                      the node
 ┌──────────────────────────────┐                   ┌──────────────────────────────────┐
 │ Browser tab                  │                   │                                  │
 │  http://localhost:5173 ──┐   │                   │                                  │
 │                          ▼   │   one WebSocket   │  GET /ws/preview-tunnel?port=5173│
 │ desktop main: listener   ────┼──per connection──▶│   auth · tier · setting · port   │
 │  127.0.0.1:5173              │  (direct, Tailnet │   connect 127.0.0.1:5173 (::1)   │
 │                              │   or SSH forward) │          │                       │
 │ renderer: mints the URL      │                   │          ▼                       │
 │  (fresh wsToken each time)   │                   │      dev server                  │
 └──────────────────────────────┘                   └──────────────────────────────────┘
```

- **Node** (`apps/server/src/previewTunnel/`): `GET /ws/preview-tunnel?port=N&wsToken=…` is a
  WebSocket on the node's own origin that carries one TCP connection to `127.0.0.1:N` (then
  `::1`). The bytes pass through untouched, so HTTP keep-alive, streaming responses, server-sent
  events and WebSocket upgrades (Vite, webpack and Next HMR) work, with the `Host` and `Origin`
  the local browser sent. Every check runs before the upgrade; a refusal is an HTTP status with
  `x-ryco-preview-tunnel-refused: <reason>`. The node advertises the route as
  `ServerConfig.previewTunnel`.
- **Desktop main** (`apps/desktop/src/previewForward/`): `LoopbackForwards` owns the listeners.
  Each accepted connection asks the Ryco window for a fresh tunnel URL and opens one WebSocket.
  Main holds no credentials of the environment. The preview IPC opens the tab on the forward and
  binds the forward to the tab's lifetime.
- **Renderer** (`apps/web/src/browser/previewTunnelResolver.ts`,
  `environments/runtime/previewTunnel.ts`): a direct connection's `WsRpcClient.previewTunnel`
  mints the URL from the route the connection uses now, the same way the node browser's frame
  socket does. Hosted connections have none. The Browser panel decides with
  `resolvePreviewForwarding` (`browser/browserMode.ts`).
- **Protocol** (`@ryco/shared/previewTunnel`): path, parameters, refusal reasons, limits and the
  URL helpers both sides use.

**Why not SSH local forwarding or Tailscale Serve directly?** For SSH environments the tunnel
already rides SSH: the environment's origin is an SSH local forward, so tunnel sockets travel
inside it. A separate `ssh -L` per port would bypass the node's checks (its setting, the session,
the port rules) and need a second code path for the other transports. Tailscale Serve would
publish the port to every device on the tailnet, without a Ryco session, which fails the first
security requirement. One route on the node's origin works over every direct transport and keeps
one place that decides.

### Correctness for dev servers

- `Host` is what the local browser sent: `localhost:<local port>`. When the local port is the
  node's port (the usual case), it is exactly what the dev server sees from a local browser, so
  `allowedHosts` checks and HMR client URLs (`location.host`) work unchanged.
- `Origin` likewise: `http://localhost:<local port>`; a dev server that checks it sees the
  origin it expects when the port kept its number.
- A dev server that pins an HMR port different from its page port (`server.hmr.clientPort`)
  needs that port opened too.
- HTTPS dev servers work: the bytes, TLS included, are not touched. Their certificate is for the
  names it was issued for, as on the node.

### Performance

- Nothing buffers a whole response. Node side: the TCP side is read only while the WebSocket
  connection holds at most 1 MiB unsent, and the WebSocket is read only once the TCP side took
  the last batch (`ws` pauses its socket above 64 KiB). Desktop side: the WebSocket pauses while
  the local socket cannot write, and the local socket pauses while the WebSocket holds more than
  1 MiB.
- No compression (`perMessageDeflate` off): dev assets are often compressed already, and
  compression costs CPU on both ends.
- Each forward caps its concurrent connections at 64; the node caps tunnels at 128 per session
  and 512 in all.
- A tunnel ends when either side closes, when its session ends (revocation, expiry), when
  forwarding is turned off, and when its forward stops (its last tab closed).

## Security model

A forwarded port exposes whatever listens on the node's loopback, so:

1. **Authenticated, with the terminal tier.** Each tunnel is an authenticated socket upgrade
   (origin check and a short-lived `wsToken`), and the session must be an operator or owner:
   the sessions that can already open a terminal on the node and reach every loopback port
   from it. Paired viewers and Hub viewers are refused (`forbidden`). An open tunnel closes when
   its session ends.
2. **Loopback only, chosen by the node.** The client names a port, never a host: the node dials
   `127.0.0.1` and `::1` and nothing else. A request with any other parameter (a `host`, a
   second `port`) is refused, not ignored (`invalid-request`). DNS is never involved, so no
   rebinding.
3. **Not the node's own server.** The node's own port is refused (`forbidden-port`): it treats
   loopback peers as local, and a tunnel would arrive from loopback.
4. **Only ports the user opens.** The desktop forwards a port when a person opens a localhost
   address for that environment in the Browser panel; agents cannot open forwards, and nothing
   is forwarded speculatively.
5. **Off switch.** `previewPortForwarding` on the node; off refuses new tunnels and closes open
   ones. Owner-only to change.
6. **Same machine.** If an environment turns out to share this computer's loopback (a saved
   route back to this machine), forwarding is refused: a nonce sent through a tunnel to a port
   only the desktop listens on would come back. Without that check the tunnel could reach its own
   listener and loop.
7. **Hosted boundaries.** The tunnel is a direct-connection socket; nothing in it goes through
   the Hub, the hosted lifecycle or its service worker. Forwarded pages load at
   `http://localhost:<port>` in the desktop's browser profile, a different origin from Ryco's,
   so no Ryco service worker can see or cache them.

Accepted, as with `ssh -L` and editor port forwarding: a forward listens on this computer's
`127.0.0.1`, so other programs on this computer, other signed-in users included, and web pages in
other browsers here can reach it while it is open. The desktop's browser profile is shared by all
its tabs, so cookies for `localhost` (cookies ignore ports) are shared between forwarded and
local pages.

## Hub relay

Environments reached through the Hub are not forwarded yet. The relay channel carries RPC
records only; the node's HTTP routes are not reachable through it. The design that fits:

- carry each forwarded connection as a stream of the existing
  [relay frame tunnel](./relay-frame-tunnel.md), with a new target kind for a loopback port:
  the same end-to-end encrypted inner records, which the Hub forwards as opaque ciphertext,
  opened by the client, refused by the node with the same reasons;
- on the node, hand the stream to the same pump and checks (`previewTunnelRoute.ts`): the
  channel's verified role in place of the socket token's session, `previewPortForwarding`, the
  port rules;
- in the desktop, let `LoopbackForwards` take a stream opener next to the WebSocket one.

That needs no change to the Hub's protocol, but forwarded traffic is far heavier than RPC, so it
waits on the Hub's capacity and fair-use limits for relayed bytes; until then hosted
environments use **Node** tabs.

## Validation

```sh
bun run --cwd packages/shared test src/previewTunnel.test.ts
bun run --cwd apps/server test src/previewTunnel src/server.test.ts -t "loopback port|refuses viewers|turned off"
bun run --cwd apps/desktop test src/previewForward
bun run --cwd apps/web test src/browser/browserMode.test.ts src/environments/runtime/previewTunnel.test.ts
```
