# Usage limits and pace

Provider usage limits describe an account's allowance, including usage from other apps and devices.
They are separate from Ryco's transcript token totals and estimated costs.

Where a provider reports usage, a window duration and a reset, Ryco compares the reported usage
with evenly using that allowance across the window. For example, 40% used at a check made 60% of
the way through the window is **20 percentage points below even pace** (a reserve). 80% used at
that check is **20 percentage points above even pace** (a deficit).

The comparison is labelled **at last check**. Time passing does not improve the comparison without
a new provider snapshot. It is neither a forecast nor banked credit or debt. Refresh provider status
for another check. Each window is displayed separately; duplicate instances of one account and
different accounts are never added or averaged into a combined allowance.

Pace is unavailable for disconnected, disabled, unavailable, unready or unauthenticated providers,
missing or invalid inputs, clock inconsistencies, and windows that have reset. Missing usage is
unavailable, never zero. Small differences within two percentage points and the first 3% of a
window have no pace label. Existing usage amounts, credits, reset times and accounting are unchanged.

Statistics → Limits lists the accounts provider instances sign in to directly, grouped by
provider, next to the accounts pooled in CLIProxyAPI hubs (see
[CLIProxyAPI hubs](./cliproxyapi.md)). An account signed in on several nodes or instances shows
once, with its freshest reading and the nodes it was seen on. Instances count as one account when
they report the same provider, email and plan; a node that reports no plan joins only when that is
unambiguous. Banked Codex resets come from the newest read that reported them. Instances routed
through a hub show a note instead of their own limits, and direct accounts never enter a hub's
pooled average. The iOS app's Limits tab lists accounts the same way, naming the devices each is
signed in on, with a banked-reset block for each device's Codex instance.

Every surface lists each window a provider reports, labelled the same way for direct and hub
accounts. A direct Claude account shows its 5-hour and weekly windows, its model-scoped weekly
windows such as **Weekly · Opus**, and its cloud session credits; older nodes report only the
5-hour and weekly windows. Ryco re-reads usage between full provider checks, so pace is judged
at the time the usage was read, not at the provider's last check.

A Grok account signed in with `grok login` shows one window, the share of its billing period's
credits that is used, labelled **Weekly** or **Monthly** after the period Grok reports, or
**Credits** when Grok reports no period. Ryco reads it with the Grok CLI's own login, read-only,
and skips API-key instances and custom auth or endpoint setups (see [Grok](./grok.md#credit-usage)).
Grok accounts are listed under Grok, apart from a hub's xAI accounts.

When Claude, OpenCode Go or Grok throttles a usage read (HTTP 429) or the read fails, Ryco keeps
showing the last good numbers with the time they were read and a note that they are not current.
It does not ask that provider again until the cooldown ends: the provider's `Retry-After`, kept
between 1 and 15 minutes (5 without one), or 1 minute after a failure. Numbers older than an hour
and windows that have reset since are not shown. On Statistics → Limits, a full window in
re-served numbers still marks the account **Limit reached**, next to the note. Ryco never uses
re-served numbers to work out when a chat stopped by a usage limit can resume; only a fresh read
does that. A rejected login (401/403) or another account clears them at once. Codex reads its
limits through its app-server, which handles retries itself.

Claude instances with a separate home use that home's credential file for usage reads. They do not
fall back to the default account's global macOS Keychain entry. Refreshes are persisted only to the
credential store that supplied the account. Missing separate-home credentials mean usage is unavailable.

### Out of usage: other accounts

Ryco can have several accounts of one provider, one per provider instance (two Claude instances
with their own homes, for example). An account counts as **out of usage** when one of its
account-wide windows is full and its reset has not passed, also in re-served numbers. Missing usage
is unknown, never full. When a usage limit stops a thread, the node re-reads that instance's usage
once at once, so new threads see the account as out of usage without waiting for the next check.
One shared rule (`@ryco/shared/providerUsageLimit`) decides this for the node, web and the iOS app.

Two node settings under Settings → Usage limits, both on by default, decide what happens:

- **Switch accounts when a thread hits a limit** (`handOffLimitedThreads`). When a limit stops a
  thread, the node continues it right away on another account of the **same provider** that is
  ready, has usage left, and offers the thread's model: the first such instance in the node's
  provider order. It sends "Continue where you left off." on that account through a context
  handoff (see [Context handoffs](../context-handoffs.md)), with reason `usage-limit`. The timeline
  shows **Usage limit · switched account** with both accounts; its hover card says the previous
  account reached its limit. A thread never moves to another provider this way. The node only
  does this within an hour of the limit, while the thread is idle, not snoozed, settled or
  archived, and never ends live background tasks: it retries a few times, then leaves the thread
  to wait for its reset as before. An account that stopped a thread is never a target until its
  reset (an hour when the reset is unknown), so two exhausted accounts cannot pass a thread back
  and forth. With the setting off, or when no other account qualifies, the usage-limit banner
  still offers **Continue on <account>** when one does.
- **New threads skip accounts out of usage** (`newThreadsAvoidLimitedAccounts`). When the model a
  new draft would open on (the project or node default, or the last-used model) is on an account
  that is out of usage, the draft opens on the same model on another account of that provider,
  else on another account of it with that account's last-used, favorite or default model, when one
  is ready and has usage left. With the setting off, a provider that has another account never
  falls back to a different provider either. A model you chose explicitly is never replaced. The
  composer says which account is out of usage, what the thread uses instead and when the account
  resets, and offers **Use <default> anyway**.

### Out of usage: other providers

When no other account of the provider can take a new thread (there is none, or every one is
out of usage, signed out or otherwise unusable), Ryco can use another configured provider.
**Other providers for new threads** (`newThreadsProviderFallback`, Settings → Usage limits) decides
how:

- **Offer another provider** (the default). The draft keeps its model. The composer says which
  account is out of usage and until when, names the provider it could use instead, and offers
  **Use <provider · model>**. A different provider is a bigger change than a different account, so
  Ryco asks.
- **Switch automatically.** The draft opens on the other provider, the composer says so and offers
  **Use <default> anyway**.
- **Off.** The draft keeps its model.

The candidate opens on your last-used model for that instance (with its options), else your first
favorite there, else the provider's default; a remembered model the instance no longer offers is
passed over. Candidates are tried in the order of **Fallback providers** (`usageFallbackProviders`,
shown under the setting while it is not off): instances listed there come first, then the
last-used provider, then the node's order. Turning one off there excludes it. The order names this
node's provider instances, so it is stored per device and never shared.

A candidate is skipped when it is turned off, its driver is unavailable, its last check failed or
has not finished, it is signed out, its own account is out of usage, the settings exclude it, or it
cannot run the thread as configured: with Agent Control on, a provider whose Ryco sessions do not
receive Agent Control (`providerSessionsReceiveAgentControl`, kept in step with the node's support
matrix) when the default's did, a model that cannot run in Auto mode when the draft is in Auto, or
a provider without Plan or Ask mode when the draft uses it. The banner lists every instance it
skipped and why ("Skipped: Codex (signed out), Grok (out of usage until Fri 09:00)."). When none
qualifies, it says that no other provider with usage left can take the thread, until when the
default is limited, and what was skipped. Ryco has no per-provider worktree limit: every provider
runs in the worktree the node makes.

This applies to new threads only. A running thread is never moved to another provider: a usage
limit there is handled by the account switch above, the banner's **Continue on <account>**, or a
resume at the reset. **Automations and Agent Control threads** (`ryco_create_threads`, scheduled
runs) keep the provider and model they name, whatever the setting says: nobody is there to accept
an offer, and an unattended run must not change provider on its own. Agents that want headroom read
`ryco_usage_limits` and choose an instance themselves.

The decision is one function in the shared client runtime (`resolveNewDraftUsageFallback`, with
`resolveNodeNewDraftUsageFallback` reading the node's settings); its copy is
`describeNewDraftUsageFallback`, all in `@ryco/client-runtime/state/settings/usageFallback`. Web
and the iOS app use both; web loads the module only when one of the node's accounts is out of usage.
The node remains the source of the usage and readiness it reads. Nodes advertise the variant with `usageLimitProviderFallback`; on an
older node new threads never fall back to another provider.

Nodes that predate these settings show them disabled; their threads keep waiting for the reset.

### Hiding usage-limit warnings

**Show usage-limit warnings** is a preference of each app, not of the node (`usageLimitWarnings` in
the client settings; on the iOS app, Settings → Workspace → Usage limits). Web and desktop show it
in Settings → Usage limits, under the node's rows, marked as this app's. It is on by default. One
shared rule (`usageLimitNoticePresentation` in `@ryco/client-runtime/state/threads`) decides what a
chat shows with it off:

- **Warnings are hidden:** the banner of a limit that has already reset ("Usage limit reset"), and
  a new draft's notes that only inform: that it opened on another account or switched to another
  provider, or that no other provider with usage left can take it (the model picker still shows
  the model the draft uses).
- **An offer of another provider still shows.** With **Other providers for new threads** set to
  **Offer another provider**, the composer's banner that offers **Use <provider · model>** stays,
  in full: the owner chose "offer" in that setting, and an offer is an action, not a warning. To
  stop it, set that setting to **Off** or **Switch automatically**.
- **A stop is still explained.** While a limit holds, the thread is stopped and its queued
  follow-ups wait for the reset, so the banner stays, compact: its title and reset line, without
  the Continue, Resume, auto-resume and snooze actions. The node's own settings (auto-resume,
  switching accounts, snoozing) keep working, and sending a message still resumes the thread.

Ryco has no banner for a limit that is near but not reached; the composer's usage meter shows
the windows and their pace.

### Agents

With Agent Control on, agents read the same numbers with `ryco_usage_limits` (see
[Agent Control](../agent-control.md)), for example to send work to an instance with headroom or
to stop before a limit. It lists each enabled instance's windows, labelled as on the Limits page,
with the percent used, the reset time, the pace at the read, the read time, and whether the
numbers are re-served after a failed or throttled read. Each enabled CLIProxyAPI hub gets one
entry with its accounts numbered in the hub's order (`Account 1`, `Account 2`…), their provider
and their windows, labelled and paced as on the hub cards. An instance routed through a hub lists
no windows of its own and points at the hub's entry. The tool reads what Ryco already holds and
never asks a provider or a hub for a new reading: a hub's accounts appear once the Limits page or
the composer's usage popup has read the hub since the server started, and keep the time of that
read. Emails, account names, ids, credential files, plans and credits are left out.

### Codex banked resets

Codex provider settings show the reported banked reset count, available detail rows,
expiry, and account label. The native Statistics → Limits surface provides the same
confirmation and recovery flow. The desktop conversation usage popover also shows
the count and points to provider settings. A missing detail list means only the count
is known; an empty list means details were fetched with no rows. The count is
independent of list length because Codex can cap the returned rows.

Ryco only redeems after **Use one reset → Confirm redemption**. The server uses the
configured provider's normal Codex app-server and credential store. It cross-checks
`account/read.workspaceRouting.chatgptAccountId` against
`account/rateLimits/read.accountId`, reads the actual subprocess account again before
consumption, and revalidates provider configuration. Older runtimes or accounts
without this identity evidence can display reported credits but cannot redeem.
The focused identity decoders were verified against the installed Codex 0.157.0
experimental JSON schema; they do not require regenerating unrelated protocol APIs.
There is no private endpoint fallback, credential-store override, or automatic reset.

One logical attempt has one UUID. Its provider/account binding and key are saved in
the existing platform KV store before dispatch, scoped to environment and provider.
No credentials are stored. An uncertain response, reconnect, remount, or app reload
keeps that key. **Retry same reset attempt** rechecks the original account and reuses
the key, even if its available count is now zero. Switching accounts blocks the
pending attempt until the original account is restored. A storage failure before
dispatch blocks spending. Authoritative outcomes clear the pending attempt; failed
completion storage retains it for reconciliation with the same key.

`reset` and `alreadyRedeemed` are confirmed success. `noCredit` and `nothingToReset`
are confirmed non-consumption outcomes. Limits and credits are fetched again after
an outcome; refresh failure is shown separately and never invents updated balances.
Owner authorization and the shared connection mutation-readiness policy apply.
Tests use fixture clients and do not redeem real credits.

Protocol reference: [official Codex App Server documentation](https://learn.chatgpt.com/docs/app-server).
The [Synara v0.9.2 implementation](https://github.com/Emanuele-web04/synara/tree/v0.9.2)
and [changelog](https://www.trysynara.com/changelog) were reviewed as a reference;
this implementation uses Ryco's existing Effect transport and shared client runtime.
