# Guest thread sharing

An owner shares one thread with a link. A guest opens the link, watches the conversation live, and
proposes messages. A proposal reaches the agent only when the owner approves it, and then as the
owner's own queued follow-up.

## Two surfaces, kept apart

| Surface        | Who                  | Where                                          | Credential                         |
| -------------- | -------------------- | ---------------------------------------------- | ---------------------------------- |
| Owner controls | The node's **owner** | `guestShare.*` RPCs on the existing RPC socket | The owner's session (direct/relay) |
| Guest access   | Anyone with a link   | `GET /guest`, `/api/guest/{join,stream,…}`     | A guest token, bearer only         |

A guest credential is not a session. It is never stored in `SessionCredentialService`, so the RPC
socket (`/ws`), the relay, attachments, and every owner HTTP route reject it the same way they
reject any unknown bearer. The guest routes, in turn, read no cookie and accept no session: the only
thing they authenticate is a guest token. That is the allowlist: a guest can reach the four guest
endpoints and the guest page, nothing else.

All five `guestShare.*` RPCs are `owner` in `RPC_ACCESS_POLICY`, reads included: a viewer or an
operator (direct or relay) cannot create, list, watch, decide or revoke.

## Threat model

Assets: the thread's workspace (files, diffs, terminal output, tool inputs and outputs), the node's
other threads and projects, settings, secrets and environment, and the agent's ability to act.

Adversaries:

- **Anyone who gets a link** (forwarded, leaked in a chat log, guessed). Bounded by: 256-bit random
  tokens, only their SHA-256 kept on the node; expiry (5 minutes to 7 days, default 1 day);
  revocation at any time; a per-node failed-join limiter; and what a guest can do at all (below).
- **A guest acting in bad faith.** May try to read beyond the conversation, to steer the agent
  without approval, to flood the owner, to inject markup or spoof the UI. Bounded by the projection
  (default deny), the proposal queue, rate limits, and text-only rendering.
- **A hostile page in the guest's or owner's browser.** The guest routes refuse cross-origin
  mutations (`Origin` must match), use bearer tokens rather than cookies (no CSRF surface), and the
  guest page is served with a strict CSP, `frame-ancestors 'none'`, `no-referrer` and `no-store`.
- **A viewer or operator of the node** trying to use guest links to escalate. Every owner control is
  owner-only.

Out of scope: an owner who approves a harmful message (approval is the owner's decision), and a node
whose owner session is already compromised.

## What a guest can see

The guest stream is built in `apps/server/src/guestShare/`. Every orchestration event type has an
explicit disposition in `GUEST_EVENT_POLICY` (`guestProjection.ts`); the table is checked to cover
exactly `OrchestrationEventType`, so a new event type fails the test until it is classified, and an
unknown type is denied at runtime.

Projected, and only these fields:

- **Title** of the thread (`thread.meta-updated`, title only).
- **User and assistant messages**: id, role, text, whether it is still streaming, time, and how many
  attachments it had (never the attachments). System messages are not projected.
- **Status**: idle or working (`thread.session-set`, `thread.turn-start-requested`).
- **Activity markers**: a category and a time only — "tool ran", "approval requested/resolved",
  "question asked/answered", "error". Never the tool's name, input, output, file paths or the
  question's text.
- **The guest's own proposals** and their status; never other guests' proposals or names.
- **That access ended**: revoked, expired, removed, or the thread is gone.

Message text passes through `redactGuestText` first: `<file_context>`, `<terminal_context>` and
`<browser_context>` blocks (also unterminated ones) are replaced by a marker, secret-looking values
are masked with the node's diagnostic redaction, and the project root, the worktree path and the
home directory are replaced with `<workspace>` and `~`.

Never projected (denied by the policy): diffs and checkpoints, turn diffs, file and terminal events,
tool payloads, approvals' contents, pending questions' contents, plans, proposed plans, queue
entries, goals, model and runtime settings, project and worktree data, source control, other threads,
and every event type not listed above.

The guest page knows nothing else: it is a self-contained page the node serves at `/guest`; it never
loads the Ryco app, its runtime, or its service worker.

## What a guest can do

- **Join** with a link token and a display name (cleaned of control and bidi characters, at most 40
  characters). Joining returns a separate guest token for that guest; the link token itself is
  never sent again. At most 10 guests per link.
- **Watch** one stream (NDJSON). It ends when the link is revoked or expires, the guest is removed,
  or the thread is archived, trashed or deleted. Revocation reaches open streams at once (each
  change re-checks access), and a keepalive re-checks every 15 seconds besides.
- **Propose** a message of at most 4,000 characters. Rate-limited to a burst of 3, refilling one
  every 20 seconds per guest, at most 5 waiting per guest and 20 per link.
- **Leave**, which ends the guest's own access.

A guest cannot: start a turn, interrupt one, approve a tool call, answer a question, choose a model
or mode, attach files, read anything outside the projection, or see another guest's proposals.

## What the owner does

In the web app (desktop and tablet tiers; not the frozen web phone tier), on a thread:

- **Share thread with a guest…** in the command palette, or the composer banner, opens the dialog.
- **Create link**: chosen expiry; the link (`<node address>/guest#<token>`) is shown once. The token
  sits in the URL fragment, which browsers never send to servers, proxies or referrers, and the guest
  page removes it from the address bar as it loads.
- **See who joined** and who is watching right now (open guest connections per guest).
- **Approve or reject** each waiting message. Approving queues it as an ordinary follow-up of the
  thread (`thread.queue.add`, author `user`) with the thread's current model and modes, prefixed with
  `[Message from guest "<name>", approved by the thread's owner]`, so it is attributed and can never
  be read as a slash command. A proposal is decided once; the queue entry's message id is derived from
  the proposal, so a retried approval cannot queue it twice; when queueing fails the proposal stays
  waiting.
- **Remove a guest** (their waiting messages are rejected) or **revoke** the link.

## State and lifetime

Links live in the node's memory only (`GuestShareStore`). A node restart ends every link and guest
session: sharing fails closed. Expired and revoked links are kept as tombstones until their expiry so
a guest is told why access ended. A link to a thread that is archived, trashed or deleted stops
working: open guest streams end and revoke the thread's links, and joining checks the thread first.

## Enforcement and tests

| Rule                                                    | Enforced in                                                               | Tested in                                                        |
| ------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Owner controls are owner-only                           | `RPC_ACCESS_POLICY`, `authorizeRpcPrincipal` in `ws/guestShareRpc.ts`     | `ws/RpcAccessPolicy.test.ts`, `ws/guestShareRpc.test.ts`         |
| Guests reach only the guest endpoints                   | `guestHttp.ts` (route allowlist, bearer-only auth, no sessions)           | `guestShare/guestHttp.test.ts`                                   |
| Default-deny projection for every event type            | `GUEST_EVENT_POLICY`, `projectEventForGuest`                              | `guestShare/guestProjection.test.ts` (poisoned payload per type) |
| Snapshot carries only the narrow fields                 | `projectThreadForGuest`                                                   | `guestProjection.test.ts`, `guestHttp.test.ts`                   |
| Context blocks, secrets and paths are redacted          | `guestRedaction.ts`                                                       | `guestProjection.test.ts`                                        |
| Proposals never reach the agent on their own            | `GuestShareStore.propose` (no dispatch), approval only in `decideMessage` | `ws/guestShareRpc.test.ts`                                       |
| Approve once, idempotent, failure keeps it waiting      | `GuestShareStore.decide`, derived message id, `undoDecision`              | `GuestShareStore.test.ts`, `ws/guestShareRpc.test.ts`            |
| Unguessable, hashed, expiring, revocable tokens         | `GuestShareStore`                                                         | `GuestShareStore.test.ts`                                        |
| Revocation and removal close live streams               | `guestStream.ts` (change-driven re-check)                                 | `guestHttp.test.ts`                                              |
| Rate limits and caps                                    | `GUEST_SHARE_LIMITS`                                                      | `GuestShareStore.test.ts`, `guestHttp.test.ts`                   |
| Cross-origin, content type and body size checks         | `guestHttp.ts`                                                            | `guestHttp.test.ts`                                              |
| Guest page: strict CSP, text-only rendering, no caching | `guestPage.ts`                                                            | `guestHttp.test.ts`                                              |

## Hosted relay

Guest links work for nodes a guest can reach directly (LAN, Tailscale, a public address). An owner
can manage shares through the hosted relay, but a guest cannot use the relay: its channels carry
authenticated owner, operator and viewer sessions only, and a guest has none.

Guest access through a hosted service would need, on that service's side:

- a public guest route per node that forwards only the guest endpoints (`/guest`,
  `/api/guest/*`) over a dedicated, guest-only channel kind, never over an owner/viewer channel;
- the node treating that channel as untrusted (the same guest handlers, the same token checks), so
  the service never sees more than ciphertext or the already-projected guest stream;
- no caching of guest responses by the service or its service worker;
- the node advertising whether it accepts guest channels, so the owner UI can offer hosted links.

The node side is shaped for this: the guest handlers take a request and return a response or an
NDJSON stream with no dependency on the socket they came from. Those service changes are not part of
this repository.

## Not done yet

- Links do not survive a node restart (by design for now; persisting them would need hashed
  storage and a migration).
- No guest access over the hosted relay (above), and no owner controls in the native mobile app.
- Redaction of free text is best effort: an assistant may quote file contents in prose. The
  projection keeps tool payloads out structurally; prose is the owner's to judge before sharing.
- The guest page renders plain text (no Markdown).
