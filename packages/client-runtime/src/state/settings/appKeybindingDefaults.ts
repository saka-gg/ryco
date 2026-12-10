import type { KeybindingRule } from "@ryco/contracts/keybindings";
import {
  compileResolvedKeybindingsConfig,
  NODE_DEFAULT_KEYBINDINGS,
} from "@ryco/shared/keybindings";

/*
 * This app's default shortcuts. Nodes send the shared `NODE_DEFAULT_KEYBINDINGS` in
 * ServerConfig.keybindings to clients that decode its commands strictly, so a default for a
 * newer command must never go there: older apps could no longer read the node's config. New
 * defaults go into the client-only groups below, which no node writes or serves. Superseding a
 * node rule changes only this app's defaults; nodes keep serving their list unchanged.
 *
 * A new command takes four places, each with one group per feature: the command in contracts'
 * keybindings.ts, its default key here (if it has one), its title in the web app's
 * keybindingCategories.ts, and its entry in KEYBINDINGS.md. Never add it to the node list.
 */

/** Node default rules this app replaces, matched by key, command and `when`. */
export const SUPERSEDED_NODE_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  // Quick open takes mod+p; the Files panel moves to mod+shift+e.
  { key: "mod+p", command: "workspace.files", when: "!terminalFocus" },
];

// Commands outside the feature groups below.
const CORE_CLIENT_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  { key: "mod+alt+n", command: "chat.newWithoutProject", when: "!terminalFocus" },
];

// Quick open and find in files.
const FILE_SEARCH_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  { key: "mod+p", command: "workspace.quickOpen", when: "!terminalFocus" },
  { key: "mod+shift+f", command: "workspace.findInFiles", when: "!terminalFocus" },
  { key: "mod+shift+e", command: "workspace.files", when: "!terminalFocus" },
];

// Settle, snooze, archive, mark unread and undo for threads.
const THREAD_LIFECYCLE_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  { key: "mod+alt+shift+d", command: "thread.settle", when: "!terminalFocus" },
  { key: "mod+alt+shift+s", command: "thread.snooze", when: "!terminalFocus" },
  { key: "mod+alt+shift+a", command: "thread.archive", when: "!terminalFocus" },
  { key: "mod+alt+shift+u", command: "thread.markUnread", when: "!terminalFocus" },
  { key: "mod+z", command: "thread.undo", when: "!terminalFocus" },
];

// The next thread that needs attention.
const THREAD_ATTENTION_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  { key: "mod+alt+a", command: "thread.attention.next", when: "!terminalFocus" },
];

// Back and forward, and the thread commands that ship with them.
const NAVIGATION_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  { key: "mod+[", command: "navigation.back", when: "!terminalFocus" },
  { key: "mod+]", command: "navigation.forward", when: "!terminalFocus" },
  { key: "mod+.", command: "thread.interrupt", when: "!terminalFocus" },
  { key: "mod+shift+c", command: "thread.copyReference", when: "!terminalFocus" },
];

// Close and reopen views and tabs. A browser tab keeps mod+w and mod+shift+t for itself and never
// passes them to the page, so each command also has a key a tab does pass on, listed last so
// shortcut labels show it, as chat.new's mod+shift+o does for the browser's mod+n.
const VIEW_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  { key: "mod+w", command: "view.close", when: "!terminalFocus" },
  { key: "mod+shift+t", command: "view.reopenClosed", when: "!terminalFocus" },
  { key: "mod+alt+w", command: "view.close", when: "!terminalFocus" },
  { key: "mod+alt+shift+t", command: "view.reopenClosed", when: "!terminalFocus" },
];

// Open or minimize the current thread's side chat: ⌘⌥S on macOS, Ctrl+Alt+S elsewhere.
const SIDE_CHAT_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  { key: "mod+alt+s", command: "sideChat.toggle", when: "!terminalFocus" },
];

// Step through the hunks of the diff panel. Only the focused diff panel takes them, and never
// from a text field, where Alt+Up and Alt+Down move the caret.
const DIFF_HUNK_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  { key: "alt+arrowdown", command: "diff.hunk.next", when: "!terminalFocus" },
  { key: "alt+arrowup", command: "diff.hunk.previous", when: "!terminalFocus" },
];

// The next or previous open chat tab, Synara's keys: Cmd+Ctrl+Left/Right on macOS, which no
// text field, terminal or system chord uses (so they also work from the terminal), and
// Ctrl+PageUp/PageDown elsewhere, left to a focused terminal.
const THREAD_TAB_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  { key: "mod+ctrl+arrowright", command: "threadTab.next", when: "isMac" },
  { key: "mod+ctrl+arrowleft", command: "threadTab.previous", when: "isMac" },
  { key: "ctrl+pagedown", command: "threadTab.next", when: "!terminalFocus && !isMac" },
  { key: "ctrl+pageup", command: "threadTab.previous", when: "!terminalFocus && !isMac" },
];

// Send, then open the next thread of the sidebar's list, from the focused composer. While the Send
// shortcut is one of the Mod+Enter options, Mod+Enter sends: a `mod+enter` binding of this command
// then takes Mod+Shift+Enter instead (the web app's `shortcutForContext`), the key that does the
// opposite of the follow-up setting while a turn runs.
const SEND_AND_NEXT_THREAD_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  { key: "mod+enter", command: "composer.sendAndNextThread", when: "composerFocus" },
];

// Sharing mode on or off, everywhere including the terminal: it hides private threads at once.
const SHARING_MODE_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  { key: "mod+alt+shift+h", command: "sharingMode.toggle" },
];

export const CLIENT_ONLY_DEFAULT_KEYBINDINGS: readonly KeybindingRule[] = [
  ...CORE_CLIENT_DEFAULT_KEYBINDINGS,
  ...FILE_SEARCH_DEFAULT_KEYBINDINGS,
  ...THREAD_LIFECYCLE_DEFAULT_KEYBINDINGS,
  ...THREAD_ATTENTION_DEFAULT_KEYBINDINGS,
  ...NAVIGATION_DEFAULT_KEYBINDINGS,
  ...VIEW_DEFAULT_KEYBINDINGS,
  ...SIDE_CHAT_DEFAULT_KEYBINDINGS,
  ...DIFF_HUNK_DEFAULT_KEYBINDINGS,
  ...THREAD_TAB_DEFAULT_KEYBINDINGS,
  ...SEND_AND_NEXT_THREAD_DEFAULT_KEYBINDINGS,
  ...SHARING_MODE_DEFAULT_KEYBINDINGS,
];

/** The node's rules minus the superseded ones, in node order, then the client-only rules. */
export function composeAppDefaultKeybindings(
  nodeDefaults: readonly KeybindingRule[],
  superseded: readonly KeybindingRule[],
  clientOnly: readonly KeybindingRule[],
): readonly KeybindingRule[] {
  const isSuperseded = (rule: KeybindingRule) =>
    superseded.some(
      (entry) =>
        entry.key === rule.key && entry.command === rule.command && entry.when === rule.when,
    );
  return [...nodeDefaults.filter((rule) => !isSuperseded(rule)), ...clientOnly];
}

export const APP_DEFAULT_KEYBINDINGS = composeAppDefaultKeybindings(
  NODE_DEFAULT_KEYBINDINGS,
  SUPERSEDED_NODE_DEFAULT_KEYBINDINGS,
  CLIENT_ONLY_DEFAULT_KEYBINDINGS,
);

export const APP_DEFAULT_RESOLVED_KEYBINDINGS =
  compileResolvedKeybindingsConfig(APP_DEFAULT_KEYBINDINGS);
