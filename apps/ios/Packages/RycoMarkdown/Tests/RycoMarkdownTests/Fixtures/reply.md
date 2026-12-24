## What was going wrong

The reconnect loop **retried forever** because `ReconnectSupervisor` never saw the close code. The relay closes with `4401` when a ticket expires, but the wrapper in [apps/web/src/rpc/transport.ts](apps/web/src/rpc/transport.ts#L118) turned every close into the same `ConnectionLost` error, so the supervisor kept using the *old* ticket.

I traced it with three runs against a local relay. The log showed the same ticket id on every attempt, which matches what you saw on your phone.

### What I changed

1. `transport.ts` now keeps the close code on the error it raises.
2. `ReconnectSupervisor` asks for a fresh ticket when the code says the old one is spent:
   - on `4401`, right away
   - on `4409`, after the takeover grace period
     - ten seconds by default
     - configurable through `takeoverGraceMs`
3. The status pill reads its state from the supervisor instead of guessing it from the socket.

```ts
/** Whether trying again with the same ticket can work. */
export function needsFreshTicket(error: ConnectionError): boolean {
  if (error._tag !== "ConnectionLost") return false;
  // 4401: the ticket expired. 4409: another client took over.
  return error.code === 4401 || error.code === 4409;
}

const next = yield* needsFreshTicket(error)
  ? Effect.retry(issueTicket(session.id), { times: 3 })
  : Effect.succeed(ticket);
```

> The grace period matters. Without it, two devices that share a session would keep
> taking it from each other.
>
> - the first closes with `4409`
> - the second waits, then *asks*

### How the timings compare

| Case | Before | After | Notes |
| --- | ---: | ---: | --- |
| Expired ticket | never | **0.4 s** | See [transport.ts](apps/web/src/rpc/transport.ts:118) |
| Takeover | 32 s | 10.2 s | Waits for the grace period on purpose |
| Network change | 1.1 s | 1.1 s | ~~Slower~~ unchanged |

To try it yourself:

```bash
bun run --cwd apps/web test -- src/rpc/transport.test.ts
curl -s "$RELAY_URL/health" | jq '.status'  # expects "ok"
```

- [x] Unit tests for both close codes
- [x] Checked against a real relay
- [ ] Decide whether the grace period belongs in settings

---

The full background is in the [Effect retry guide](https://effect.website/docs/error-management/retrying/), and RFC 6455 lists the [reserved codes](https://www.rfc-editor.org/rfc/rfc6455#section-7.4). Let me know if you want `takeoverGraceMs` exposed in the UI.
