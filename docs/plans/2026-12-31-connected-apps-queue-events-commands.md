# Connected apps: events for ChatGPT

Status: the queue, commands and events for Claude Code are built, on the node and on the Hub, and
described in [hub-apps.md](../hub-apps.md). This is what is left of that plan (2027-01-01).

## Try what is built

None of it has been used with a real assistant and a real device yet. To try:

- Claude Code follows a thread and goes on by itself when it finishes, also after a lost connection.
- An app runs a command; **Disconnect** while a long one runs stops it.

## What each client can use today

| Client                    | MCP Events          | What that means                                                                                           |
| ------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------- |
| Claude Code               | Poll, push (beta)   | A local terminal session, signed in on Pro, Max or Ultra, with the Hub added directly, not as a connector |
| ChatGPT                   | Webhook             | Eligible cloud chats; follows an earlier draft of the spec                                                |
| Claude (web, desktop)     | Not listed          | Keeps `wait_for_threads`                                                                                  |
| Codex (CLI, IDE, desktop) | Not for own servers | Keeps `wait_for_threads`, or runs inside Ryco, where wakes work                                           |

Sources: the MCP repository's
[client matrix](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/extensions/client-matrix.mdx),
[Claude Code's MCP page](https://code.claude.com/docs/en/mcp#mcp-events), and Codex's source on
2026-12-28, where `events/stream` is wired to OpenAI's own apps server only.

`wait_for_threads` stays for everyone and is not deprecated.

## Thread events for ChatGPT

`thread.finished`, `thread.needs_you` and `request.decided` over `events/subscribe`. The node needs
nothing new: `events.wait` serves them too. On the Hub:

- A webhook subscription (callback address, secret, end time, cursor) must outlive a restart, so it is
  stored, encrypted, and removed with the app.
- `https` only, no private or local addresses and no redirects, the challenge before the first delivery,
  Standard Webhooks signatures, bounded retries.
- The app's page lists its subscriptions, each with **Stop**. The activity records deliveries, not
  contents.

**Check first:** ChatGPT is reported to want `webhook-id` equal to `eventId`, which the final
specification forbids. Read OpenAI's
[MCP Events page](https://developers.openai.com/plugins/build/mcp-events) and test against a real
ChatGPT before building. If it still differs, that difference stays in one adapter for recognized
ChatGPT connections.

## Left out

- Editing or reordering queued messages, and sending only when the queue is empty.
- Events for a queue or for each message.
- Commands without a thread, saved SSH hosts, interactive input.
- Claude Code [Channels](https://code.claude.com/docs/en/channels-reference): local only, a custom one
  needs a development flag, and Events cover the same need.
