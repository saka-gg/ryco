import type { KeybindingCommand, StaticKeybindingCommand } from "@ryco/contracts";
import { settingsKeyboardMessages } from "@ryco/client-runtime/i18n/messages/settingsKeyboard";

const ENGLISH = settingsKeyboardMessages.source;

/** A category's `label` and a command's `title` are English; the settings page shows them translated. */
export interface KeybindingCategory {
  readonly id: string;
  readonly label: string;
  readonly sortWeight: number;
}

/** Keyed by command prefix (`thread.next` → Threads). Categories without commands are not shown. */
export const KEYBINDING_CATEGORIES = {
  terminal: { id: "terminal", label: ENGLISH["category.terminal"], sortWeight: 10 },
  workspace: { id: "workspace", label: ENGLISH["category.workspace"], sortWeight: 20 },
  diff: { id: "diff", label: ENGLISH["category.diff"], sortWeight: 30 },
  commandPalette: {
    id: "commandPalette",
    label: ENGLISH["category.commandPalette"],
    sortWeight: 40,
  },
  sidebar: { id: "sidebar", label: ENGLISH["category.sidebar"], sortWeight: 50 },
  navigation: { id: "navigation", label: ENGLISH["category.navigation"], sortWeight: 55 },
  chat: { id: "chat", label: ENGLISH["category.chat"], sortWeight: 60 },
  sideChat: { id: "sideChat", label: ENGLISH["category.sideChat"], sortWeight: 65 },
  composer: { id: "composer", label: ENGLISH["category.composer"], sortWeight: 70 },
  editor: { id: "editor", label: ENGLISH["category.editor"], sortWeight: 80 },
  modelPicker: { id: "modelPicker", label: ENGLISH["category.modelPicker"], sortWeight: 90 },
  thread: { id: "thread", label: ENGLISH["category.thread"], sortWeight: 100 },
  threadTab: { id: "threadTab", label: ENGLISH["category.threadTab"], sortWeight: 103 },
  view: { id: "view", label: ENGLISH["category.view"], sortWeight: 104 },
  pane: { id: "pane", label: ENGLISH["category.pane"], sortWeight: 105 },
  pullRequests: { id: "pullRequests", label: ENGLISH["category.pullRequests"], sortWeight: 107 },
  projects: { id: "projects", label: ENGLISH["category.projects"], sortWeight: 108 },
  sharingMode: { id: "sharingMode", label: ENGLISH["category.sharingMode"], sortWeight: 109 },
  script: { id: "script", label: ENGLISH["category.script"], sortWeight: 110 },
} as const satisfies Record<string, KeybindingCategory>;

export interface KeybindingCommandMeta {
  readonly category: KeybindingCategory;
  readonly title: string;
  readonly sortWeight: number;
}

type StaticCommandMeta = Pick<KeybindingCommandMeta, "sortWeight">;
type StaticCommandMetaGroup = Partial<Record<StaticKeybindingCommand, StaticCommandMeta>>;

// Commands outside the feature groups below.
const CORE_COMMAND_META = {
  "terminal.toggle": { sortWeight: 1 },
  "terminal.split": { sortWeight: 2 },
  "terminal.new": { sortWeight: 3 },
  "terminal.close": { sortWeight: 4 },
  "workspace.files": { sortWeight: 1 },
  "workspace.review": { sortWeight: 2 },
  "workspace.terminal": { sortWeight: 3 },
  "workspace.simulator": { sortWeight: 4 },
  "diff.toggle": { sortWeight: 1 },
  "commandPalette.toggle": { sortWeight: 1 },
  "sidebar.showInbox": { sortWeight: 1 },
  "sidebar.showProjects": { sortWeight: 2 },
  "chat.new": { sortWeight: 1 },
  "chat.newLocal": { sortWeight: 2 },
  "chat.newWithoutProject": { sortWeight: 3 },
  "composer.stash": { sortWeight: 1 },
  "editor.openFavorite": { sortWeight: 1 },
  "modelPicker.toggle": { sortWeight: 1 },
  "modelPicker.jump.1": { sortWeight: 2 },
  "modelPicker.jump.2": { sortWeight: 3 },
  "modelPicker.jump.3": { sortWeight: 4 },
  "modelPicker.jump.4": { sortWeight: 5 },
  "modelPicker.jump.5": { sortWeight: 6 },
  "modelPicker.jump.6": { sortWeight: 7 },
  "modelPicker.jump.7": { sortWeight: 8 },
  "modelPicker.jump.8": { sortWeight: 9 },
  "modelPicker.jump.9": { sortWeight: 10 },
  "thread.find": { sortWeight: 1 },
  "thread.pinToggle": { sortWeight: 2 },
  "thread.previous": { sortWeight: 3 },
  "thread.next": { sortWeight: 4 },
  "thread.jump.1": { sortWeight: 5 },
  "thread.jump.2": { sortWeight: 6 },
  "thread.jump.3": { sortWeight: 7 },
  "thread.jump.4": { sortWeight: 8 },
  "thread.jump.5": { sortWeight: 9 },
  "thread.jump.6": { sortWeight: 10 },
  "thread.jump.7": { sortWeight: 11 },
  "thread.jump.8": { sortWeight: 12 },
  "thread.jump.9": { sortWeight: 13 },
  "pane.split": { sortWeight: 1 },
  "pane.close": { sortWeight: 2 },
  "pane.focusNext": { sortWeight: 3 },
  "pane.focusPrevious": { sortWeight: 4 },
  "pullRequests.open": { sortWeight: 1 },
  // Not "Show Projects": that is the sidebar mode (`sidebar.showProjects`).
  "projects.open": { sortWeight: 1 },
} satisfies StaticCommandMetaGroup;

// Quick open and find in files.
const FILE_SEARCH_COMMAND_META = {
  "workspace.quickOpen": { sortWeight: 5 },
  "workspace.findInFiles": { sortWeight: 6 },
} satisfies StaticCommandMetaGroup;

// Settle, snooze, archive, mark unread and undo for threads (Threads, sort weights from 20).
const THREAD_LIFECYCLE_COMMAND_META = {
  "thread.settle": { sortWeight: 20 },
  "thread.snooze": { sortWeight: 21 },
  "thread.archive": { sortWeight: 22 },
  "thread.markUnread": { sortWeight: 23 },
  "thread.undo": { sortWeight: 24 },
} satisfies StaticCommandMetaGroup;

// The next thread that needs attention (Threads, sort weights from 30).
const THREAD_ATTENTION_COMMAND_META = {
  "thread.attention.next": { sortWeight: 30 },
  "thread.attention.previous": { sortWeight: 31 },
} satisfies StaticCommandMetaGroup;

// Back and forward (Navigation), and the thread commands that ship with them (Threads, sort
// weights from 40).
const NAVIGATION_COMMAND_META = {
  "navigation.back": { sortWeight: 1 },
  "navigation.forward": { sortWeight: 2 },
  "thread.interrupt": { sortWeight: 40 },
  "thread.copyReference": { sortWeight: 41 },
} satisfies StaticCommandMetaGroup;

// Close and reopen views and tabs.
const VIEW_COMMAND_META = {
  "view.close": { sortWeight: 1 },
  "view.reopenClosed": { sortWeight: 2 },
} satisfies StaticCommandMetaGroup;

// Open or minimize the current thread's side chat.
const SIDE_CHAT_COMMAND_META = {
  "sideChat.toggle": { sortWeight: 1 },
} satisfies StaticCommandMetaGroup;

// Step through the hunks of the diff panel (Diff, sort weights from 10).
const DIFF_HUNK_COMMAND_META = {
  "diff.hunk.next": { sortWeight: 10 },
  "diff.hunk.previous": { sortWeight: 11 },
} satisfies StaticCommandMetaGroup;

// The next or previous open chat tab in the chat header.
const THREAD_TAB_COMMAND_META = {
  "threadTab.next": { sortWeight: 1 },
  "threadTab.previous": { sortWeight: 2 },
} satisfies StaticCommandMetaGroup;

// Send, then open the next thread of the sidebar's list (Composer, sort weights from 10).
const SEND_AND_NEXT_THREAD_COMMAND_META = {
  "composer.sendAndNextThread": { sortWeight: 10 },
} satisfies StaticCommandMetaGroup;

// A new title for the open thread from its conversation (Threads, sort weights from 50).
const THREAD_TITLE_COMMAND_META = {
  "thread.regenerateTitle": { sortWeight: 50 },
} satisfies StaticCommandMetaGroup;

// Sharing mode on or off.
const SHARING_MODE_COMMAND_META = {
  "sharingMode.toggle": { sortWeight: 1 },
} satisfies StaticCommandMetaGroup;

// Typed over every static command, so a command without a title fails typecheck.
const STATIC_COMMAND_META: Readonly<Record<StaticKeybindingCommand, StaticCommandMeta>> = {
  ...CORE_COMMAND_META,
  ...FILE_SEARCH_COMMAND_META,
  ...THREAD_LIFECYCLE_COMMAND_META,
  ...THREAD_ATTENTION_COMMAND_META,
  ...NAVIGATION_COMMAND_META,
  ...VIEW_COMMAND_META,
  ...SIDE_CHAT_COMMAND_META,
  ...DIFF_HUNK_COMMAND_META,
  ...THREAD_TAB_COMMAND_META,
  ...SEND_AND_NEXT_THREAD_COMMAND_META,
  ...THREAD_TITLE_COMMAND_META,
  ...SHARING_MODE_COMMAND_META,
};

function isStaticCommand(command: KeybindingCommand): command is StaticKeybindingCommand {
  return Object.hasOwn(STATIC_COMMAND_META, command);
}

function categoryForCommand(command: KeybindingCommand): KeybindingCategory {
  const dotIndex = command.indexOf(".");
  const root = dotIndex === -1 ? command : command.slice(0, dotIndex);
  // `projectScript.*` joins `script.*` under Project scripts. Every static command has a category.
  return Object.hasOwn(KEYBINDING_CATEGORIES, root)
    ? KEYBINDING_CATEGORIES[root as keyof typeof KEYBINDING_CATEGORIES]
    : KEYBINDING_CATEGORIES.script;
}

/** The id of a command's row in the Keybindings panel, which settings search results reveal. */
export function keybindingRowId(command: KeybindingCommand): string {
  return `keybinding-${command}`;
}

export function getCommandMeta(
  command: KeybindingCommand,
  scriptTitle?: string,
): KeybindingCommandMeta {
  const category = categoryForCommand(command);
  if (isStaticCommand(command)) {
    const staticMeta = STATIC_COMMAND_META[command];
    return { category, title: ENGLISH[`command.${command}`], sortWeight: staticMeta.sortWeight };
  }
  // script.<id>.run — derive title from the id if no friendly title was provided.
  const match = command.match(/^script\.([a-z0-9][a-z0-9-]*)\.run$/);
  const scriptId = match?.[1] ?? command;
  return {
    category,
    title: scriptTitle ?? `Run: ${scriptId}`,
    sortWeight: 100,
  };
}
