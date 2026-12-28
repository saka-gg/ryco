# Token saving

`ServerSettings.tokenSaving` is one switch per device for everything that shortens answers or
condenses output: the token modes (Off, Balanced, Aggressive) and the plugins Ryco offers for them
(RTK, Caveman, Token Optimizer, Token Savior, LeanCTX). It is shared across devices like the other
[shared settings](shared-device-settings.md) and sits in **Settings → Plugins**.

It is off unless somebody chose it. A device whose default token mode was Balanced or Aggressive
when it updated keeps token saving on (`migrateLegacyServerSettings` writes the choice to its
settings file). A client reads an older device, which has no such key, from its default mode the
same way (`tokenSavingOn` in `packages/shared/src/tokenSaving.ts`).

## Off

- **No controls.** The composer, its compact and phone menus, the phone's thread composer and its
  schedule editor offer no token mode, and the settings show the switch alone.
- **No instructions.** Every session starts with the mode `off` (`effectiveTokenMode`), so no
  provider gets token instructions or the RTK hint. Threads, drafts, queued messages, automations
  and Agent Control callers keep the mode they stored or name; it applies again once the switch is
  on, from the thread's next turn.
- **Installed plugins stay out of Claude and Codex sessions Ryco starts**, without a change to any
  file in a provider home. Claude Code gets `enabledPlugins: { …: false }` for Caveman and Token
  Optimizer in the session's own settings, and both agents get `CAVEMAN_DEFAULT_MODE=off`,
  `LEAN_CTX_DISABLED=1` and `RTK_DISABLED=1` (`apps/server/src/tokenReduction.ts`).

## What the switch cannot reach

- **RTK's command hook.** `rtk init -g` registers `rtk hook claude` in Claude's `settings.json`, and
  `rtk init -g --codex` a hook in `$CODEX_HOME/hooks.json`. That hook reads no environment variable
  (checked with 0.37.2 and 1.4.0), so commands keep being rewritten, also in sessions Ryco starts.
  Ryco finds it by reading those files and shows the command that removes it next to the switch:
  `rtk init -g --uninstall` or `rtk init -g --codex --uninstall`.
- **Token Optimizer in Codex.** It has no switch for the whole plugin; remove it in Codex.
- **Token Savior** is an MCP server, turned off like any other
  ([MCP servers and skills](mcp-servers-and-skills.md)). Its hooks are off by default.
- Sessions a person starts outside Ryco are never affected.
