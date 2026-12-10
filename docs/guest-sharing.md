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

All six `guestShare.*` RPCs are `owner` in `RPC_ACCESS_POLICY`, reads included: a viewer or an
operator (direct or relay) cannot create, list, watch, decide or revoke.

## Threat model

Assets: the thread's workspace (files, diffs, terminal output, tool inputs and outputs), the node's
other threads and projects, settings, secrets and environment, and the agent's ability to act.

Adversaries:

- **Anyone who gets a link** (forwarded, leaked in a chat log, guessed). Bounded by: 256-bit random
  tokens, only their SHA-256 kept on the node (in memory and in the database), matched in constant
  time; expiry (5 minutes to 30 days, default 1 day; never "never"); revocation at any time; a
  per-node failed-join limiter; and what a guest can do at all (below).
- **Anyone who gets a copy of the node's database or a backup.** It holds digests of link and guest
  tokens, never the tokens, so it opens no link.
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
  or the thread is archived, trashed or deleted. Revocation and removal reach open streams at once
  (each change re-checks access), expiry at the link's exact expiry time (each stream holds a timer
  for it), and a keepalive re-checks every 15 seconds besides. The page then says why it ended.
- **Propose** a message of at most 4,000 characters. Rate-limited to a burst of 3, refilling one
  every 20 seconds per guest, at most 5 waiting per guest and 20 per link.
- **Leave**, which ends the guest's own access.

A guest cannot: start a turn, interrupt one, approve a tool call, answer a question, choose a model
or mode, attach files, read anything outside the projection, or see another guest's proposals.

## What the owner does

In the web app (desktop and tablet tiers; not the frozen web phone tier), on a thread:

- **Share thread with a guest…** in the command palette, or the composer banner, opens the dialog.
- **Create link**: chosen expiry (1 hour, 8 hours, 1 day by default, 7 days or 30 days); the link (`<node address>/guest#<token>`) is shown once. The token
  sits in the URL fragment, which browsers never send to servers, proxies or referrers, and the guest
  page removes it from the address bar as it loads.
- **See the active links**: each with when it was created, when it expires and when a guest last
  used it (joined, opened the stream or sent a message; "not used yet" before that).
- **See who joined** and who is watching right now (open guest connections per guest).
- **Approve or reject** each waiting message. Approving queues it as an ordinary follow-up of the
  thread (`thread.queue.add`, author `user`) with the thread's current model and modes, prefixed with
  `[Message from guest "<name>", approved by the thread's owner]`, so it is attributed and can never
  be read as a slash command. A proposal is decided once; the queue entry's message id is derived from
  the proposal, so a retried approval cannot queue it twice; when queueing fails the proposal stays
  waiting.
- **Remove a guest** (their waiting messages are rejected), **revoke** one link, or **revoke all**
  links of the thread (`guestShare.revokeAll`). Either closes the guests' open streams at once.

## State and lifetime

Links and their guests are stored in the node's database (`guest_share_links`,
`guest_share_guests`, migration 108; `GuestShareRepository.ts`), so they survive a node restart: a
guest whose page is open reconnects with the guest token it already holds. A link's row holds its
thread, its token's SHA-256 (never the token), who created it (the owner's pairing or device key,
`rpcPrincipalOwnerKey`), when it was created, when it expires, when it was revoked, when a guest
last used it, and whether it may be used through a relay (off; see
[guest-sharing-relay.md](./guest-sharing-relay.md)). A guest's row holds its link, its token's
SHA-256, its name, when it joined, was last seen and was removed. Last use is kept in memory at
once and written at most once a minute per link.

Waiting proposals and rate-limit buckets are not stored: a restart drops messages that were still
waiting for the owner (the guest can send them again) and refills every bucket.

Nothing of this loads at boot. The store loads with the first guest-sharing call (an owner
opening the dialog, a guest opening a link) and reads the rows then. A thread archived, trashed or
deleted revokes its links (`GuestShareService.ts`, from the orchestration events): through the store
when it is loaded, otherwise in the database alone. Joining and every stream also check the thread
first, as a backstop.

Every link expires: a link is a bearer secret, so a link that never expired would turn any leak
into lasting access, and owners forget links. The longest life is 30 days; a guest who needs more
gets a new link.

A revoked or expired link is kept for a day after it ended, so a guest is told it was revoked or
expired rather than that it never existed; it authenticates nothing. A cleanup deletes the rows of
links that ended more than a day ago, with their guests: first ten minutes after the node starts,
then every hour. Writes are serialized and idempotent; a write that fails is retried with the next
one. Creating a link fails when its row cannot be written (the owner sees an error and no link
exists); a revocation or removal that cannot be written still takes effect at once on the running
node, and the owner is told it would be undone by a restart.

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
| Unguessable, hashed, expiring, revocable tokens         | `GuestShareStore`, `guestShareTokens.ts`                                  | `GuestShareStore.test.ts`, `guestShareTokens.test.ts`            |
| Constant-time token matching                            | `guestShareTokens.ts` (`timingSafeEqual` on the whole digest)             | `guestShareTokens.test.ts`                                       |
| Links outlive a restart; the database holds no secret   | `GuestShareRepository.ts`, `guestShareRuntime.ts`                         | `GuestShareService.test.ts`                                      |
| A removed thread revokes its links                      | `GuestShareServiceLive`                                                   | `GuestShareService.test.ts`                                      |
| Ended links are deleted on a schedule, not at boot      | `GuestShareServiceLive`, `GuestShareRepository.deleteEndedBefore`         | `GuestShareService.test.ts`                                      |
| Revocation, removal and expiry close live streams       | `guestStream.ts` (change-driven re-check, expiry timer)                   | `guestHttp.test.ts`                                              |
| Rate limits and caps                                    | `GUEST_SHARE_LIMITS`                                                      | `GuestShareStore.test.ts`, `guestHttp.test.ts`                   |
| Cross-origin, content type and body size checks         | `guestHttp.ts`                                                            | `guestHttp.test.ts`                                              |
| Guest page: strict CSP, text-only rendering, no caching | `guestPage.ts`                                                            | `guestHttp.test.ts`                                              |

## Hosted relay

Guest links work for nodes a guest can reach directly (LAN, Tailscale, a public address). An owner
can manage shares through the hosted relay, but a guest cannot use the relay yet: its channels carry
authenticated owner, operator and viewer sessions only, and a guest has none.

The design for guest links through the relay is [guest-sharing-relay.md](./guest-sharing-relay.md):
a guest-only relay channel (`ryco.guest`), end-to-end encrypted to the node, carrying the same guest
requests as the routes above. The node's side of it ships off (`guestRelay.ts`); the relay, the
hosted guest page and the connector hook that would hand guest channels to it are separate changes.

## Not done yet

- No guest access over the hosted relay (above), and no owner controls in the native mobile app.
- Waiting guest messages do not survive a restart (above).
- Redaction of free text is best effort: an assistant may quote file contents in prose. The
  projection keeps tool payloads out structurally; prose is the owner's to judge before sharing.
- The guest page renders plain text (no Markdown).
