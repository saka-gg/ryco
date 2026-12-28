# Adding devices

A computer joins an account by an enrollment: it makes a key, asks the Hub for a device code, and the
account's owner approves that code ([hub-connector.md](hub-connector.md)). This page is about finding
the computer, so that nobody has to type the code. The website cannot look at a network and keeps the
code field; everything below is the desktop app's.

## What a person sees

**Home → Add device**, or **Settings → Devices & connections → Add a device**, in the app that is
signed in shows these groups.

- **Found nearby**: Ryco on the same network that has no account yet. **Add** shows six digits here
  and there. A person at the other computer agrees to them (its **Settings → Account → Add from
  another device**, or `ryco hub nearby` in a terminal), then a person here chooses **Add device**, which is
  the Hub's approval, and may give it a name.
- **Your computers on Tailscale**: the person's own computers in `tailscale status`, with what runs on
  them. One without Ryco opens the ways there are: `npx ryco-cli setup`, which can put it on the
  account, or the app's own SSH support, which connects this app alone. Computers of the account are
  named in one line and not offered.
- **From your SSH configuration**, closed at first: the names in `~/.ssh/config`, with the same ways.

- **Without an account**: a code for a phone, a tablet or a browser to use this computer, and another
  Ryco by its address, with a pairing link or over SSH. It is all there is before signing in.

**Enter a code** is the page with the device code, as on the website.

![What the app found](images/adding-devices/found.webp)

![The code both computers show](images/adding-devices/agreed.webp)

## Why both sides agree

Two people could be in the way, and each side stops one of them. Whoever gets a computer's Hub code
can add it to an account of their own, and an account's owner runs terminals on its devices: so the
computer gives the code away only after a person at it agreed. And whoever answers in a computer's name
could be added in its place: so a person at the app agrees as well.

The six digits come from fresh X25519 keys and random values of both sides, and each side commits to
its own before it sees the other's (`packages/shared/src/nearbyAdding.ts`). Somebody in between has to
choose their values before the digits exist, and learns the digits of a side only once that side shows
them: one chance in a million for each request a person looks at, and none in secret. The computer
shows at most five requests in a row, then one every 20 seconds. The Hub code then travels encrypted for that app alone, and the app adds only what the Hub knows
under the same key fingerprint.

## What a computer says on the network

Nothing by itself. While it can be found it answers one question of multicast DNS service discovery,
"who offers `_ryco._tcp`?", with a random id made for this stretch of waiting, its name, its version of
Ryco, whether it is an app or a server, and a port. No account, no path, no project.

- The question must come from a private IPv4 address on the same link; one address gets five answers
  at once and one a second after that, everybody together twenty and five.
- The port opens with the first question, serves the four small requests of the conversation and
  nothing else of the node, takes connections only between two addresses of that network, and closes
  after five minutes without a question. Requests of web pages (`Origin`) are refused.
- One request is shown at a time and for two minutes. **Not mine** refuses that address until the
  computer stops being findable.
- With an account, all of it ends within five seconds.

The app asks the network only while **Add a device** is open, from a port of its own, and keeps what it
finds to itself: nothing goes to the Hub or into a log. An answer is a hint. It names no address (the
app takes the one the answer came from), and only the person's press connects to it. Tailscale's
computers are asked for their public descriptor (`/.well-known/ryco/environment`) at Tailscale Serve's
address and at port 3773. No other port and no other address is tried.

## When a computer can be found

`nearbyDiscovery` ("Can be found on the local network", on by default, one per computer) allows it at
all.

- A server that runs with the Hub on and has no account (`ryco serve --hub`) can be found until it has
  one: it was started to be added.
- A desktop app only for 15 minutes after **Let it be found**. macOS and Windows ask the person before
  a program uses the local network, and that question belongs to something they just chose, not to the
  first launch.

macOS (15 and later) asks once whether Ryco may find devices on the local network: on the app that
looks when **Add a device** opens for the first time, on the one to be added with **Let it be found**.
After a no, the list stays empty until it is allowed under **System Settings → Privacy & Security →
Local Network**. Windows asks on the computer to be added whether its firewall lets Ryco through;
private networks are enough, and **Windows Firewall** in Ryco's settings allows it later
([environment-routes.md](environment-routes.md#windows-firewall)). The device answers on UDP 5353 and
takes the conversation on TCP 3793 to 3797. Networks that keep their devices apart (guest Wi-Fi, many offices) pass no
such questions on: use a code there.

## Pieces

| Where                                                | What                                                                    |
| ---------------------------------------------------- | ----------------------------------------------------------------------- |
| `packages/shared/src/nearbyDiscovery.ts`             | the DNS messages, bounded                                               |
| `packages/shared/src/nearbyAdding.ts`                | the conversation of both sides                                          |
| `apps/server/src/nearby/`                            | when a node can be found, its answers, `GET` and `POST /api/hub/nearby` |
| `apps/desktop/src/nearbyDevices.ts`                  | looking and asking, behind `DesktopBridge.nearbyDevices`                |
| `packages/tailscale/src/devices.ts`                  | the person's own computers on Tailscale                                 |
| `apps/web/src/components/hostedHub/nearby/`          | the page                                                                |
| `apps/web/src/components/settings/HubNearbyRows.tsx` | the other computer's side                                               |
