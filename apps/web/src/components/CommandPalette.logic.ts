import {
  type EnvironmentId,
  type KeybindingCommand,
  type FilesystemBrowseEntry,
  type OrchestrationThreadMessageSearchResult,
} from "@ryco/contracts";
import {
  buildCommandPaletteRootGroups,
  buildCommandPaletteRows as buildSharedCommandPaletteRows,
  COMMAND_PALETTE_RECENT_THREAD_LIMIT,
  filterCommandPaletteGroups as filterSharedCommandPaletteGroups,
  findHighlightedCommandPaletteItem as findSharedHighlightedCommandPaletteItem,
  type CommandPaletteRow as SharedCommandPaletteRow,
  type CommandPaletteRows as SharedCommandPaletteRows,
} from "@ryco/client-runtime/commandPalette/search";
import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@ryco/client-runtime/scoped";
import type { ThreadLifecycleAction } from "@ryco/client-runtime/state/threads";
import type { SidebarThreadSortOrder } from "@ryco/contracts/settings";
import { type ReactNode } from "react";
import type { CurrentThreadLifecycle, ThreadSnoozeOption } from "../commandPaletteStore";
import { sortThreads } from "../lib/threadSort";
import { formatRelativeTimeLabel } from "../timestampFormat";
import { type Project, type SidebarThreadSummary } from "../types";
import type { SettingsSearchEntry } from "./settings/settingsSearchIndex";

export const RECENT_THREAD_LIMIT = COMMAND_PALETTE_RECENT_THREAD_LIMIT;
/** Settings results show only while typing, under Threads, at most this many. */
export const SETTINGS_SEARCH_RESULT_LIMIT = 8;
export const ITEM_ICON_CLASS = "size-4 text-muted-foreground/80";
export const ADDON_ICON_CLASS = "size-4";
/**
 * Above this many selectable results the list renders only the rows in view (a
 * one-letter query can match every thread). Shorter lists keep the plain grouped list.
 */
export const COMMAND_PALETTE_VIRTUALIZE_AFTER_ITEMS = 60;

/**
 * Content shown beside an item's title, or a function that builds it when the row
 * mounts, so a list with an item per thread builds no elements for rows it never shows.
 */
export type CommandPaletteItemContent = ReactNode | (() => ReactNode);

export interface CommandPaletteItem {
  readonly kind: "action" | "submenu";
  readonly value: string;
  readonly searchTerms: ReadonlyArray<string>;
  /** IDs that find the item when the query is an ID or ID fragment; such matches list last. */
  readonly idSearchTerms?: ReadonlyArray<string>;
  /** The query a server already found the item for; see `CommandPaletteSearchItem`. */
  readonly matchedQuery?: string;
  readonly title: ReactNode;
  readonly description?: string;
  readonly timestamp?: string;
  readonly icon: ReactNode;
  readonly disabled?: boolean;
  /** Optional content rendered inline before the title text. */
  readonly titleLeadingContent?: CommandPaletteItemContent;
  /** Optional content rendered inline after the title text (before the timestamp). */
  readonly titleTrailingContent?: CommandPaletteItemContent;
  readonly shortcutCommand?: KeybindingCommand;
}

export interface CommandPaletteActionItem extends CommandPaletteItem {
  readonly kind: "action";
  readonly keepOpen?: boolean;
  readonly run: () => Promise<void>;
}

export interface CommandPaletteSubmenuItem extends CommandPaletteItem {
  readonly kind: "submenu";
  readonly addonIcon: ReactNode;
  readonly groups: ReadonlyArray<CommandPaletteGroup>;
  readonly initialQuery?: string;
}

export interface CommandPaletteGroup {
  readonly value: string;
  readonly label: string;
  readonly items: ReadonlyArray<CommandPaletteActionItem | CommandPaletteSubmenuItem>;
}

export interface CommandPaletteView {
  readonly addonIcon: ReactNode;
  readonly groups: ReadonlyArray<CommandPaletteGroup>;
  readonly initialQuery?: string;
}

export type CommandPaletteMode = "root" | "root-browse" | "submenu" | "submenu-browse";

// Browse palette values have two shapes:
//   - `browse:${fullPath}` for regular directories and symlinks
//   - `browse:alias:${name}:${fullPath}` for macOS Finder aliases, where two
//     aliases in the same listing can resolve to the same target and we need
//     the visible name to disambiguate them.
// The consumer never parses this string — it recomputes the value via
// buildBrowseItemValue(entry) and compares. That way filename characters
// (colons, spaces, …) never collide with the `:` delimiter.
export function buildBrowseItemValue(
  entry: Pick<FilesystemBrowseEntry, "name" | "fullPath" | "isAlias">,
): string {
  return entry.isAlias
    ? `browse:alias:${entry.name}:${entry.fullPath}`
    : `browse:${entry.fullPath}`;
}

export function filterBrowseEntries(input: {
  browseEntries: ReadonlyArray<FilesystemBrowseEntry>;
  browseFilterQuery: string;
  highlightedItemValue: string | null;
}): {
  filteredEntries: FilesystemBrowseEntry[];
  highlightedEntry: FilesystemBrowseEntry | null;
  exactEntry: FilesystemBrowseEntry | null;
} {
  const lowerFilter = input.browseFilterQuery.toLowerCase();
  const showHidden = input.browseFilterQuery.startsWith(".");

  const filteredEntries = input.browseEntries.filter(
    (entry) =>
      entry.name.toLowerCase().startsWith(lowerFilter) &&
      (showHidden || !entry.name.startsWith(".")),
  );

  let highlightedEntry: FilesystemBrowseEntry | null = null;
  const highlighted = input.highlightedItemValue;
  if (highlighted && highlighted.startsWith("browse:")) {
    highlightedEntry =
      filteredEntries.find((entry) => buildBrowseItemValue(entry) === highlighted) ?? null;
  }

  const exactEntry =
    input.browseFilterQuery.length > 0
      ? (filteredEntries.find((entry) => entry.name === input.browseFilterQuery) ?? null)
      : null;

  return { filteredEntries, highlightedEntry, exactEntry };
}

export function buildProjectActionItems(input: {
  projects: ReadonlyArray<Project>;
  valuePrefix: string;
  icon: (project: Project) => ReactNode;
  runProject: (project: Project) => Promise<void>;
}): CommandPaletteActionItem[] {
  return input.projects.map((project) => ({
    kind: "action",
    value: `${input.valuePrefix}:${project.environmentId}:${project.id}`,
    searchTerms: [project.name, project.cwd],
    title: project.name,
    description: project.cwd,
    icon: input.icon(project),
    run: async () => {
      await input.runProject(project);
    },
  }));
}

export type BuildThreadActionItemsThread = Pick<
  SidebarThreadSummary,
  "archivedAt" | "branch" | "createdAt" | "environmentId" | "id" | "projectId" | "title"
> & {
  updatedAt?: string | undefined;
  latestUserMessageAt?: string | null;
};

export function buildThreadActionItems<TThread extends BuildThreadActionItemsThread>(input: {
  threads: ReadonlyArray<TThread>;
  /** The open thread's `scopedThreadKey`. */
  activeThreadKey?: string | null;
  /** Keyed by `scopedProjectKey`: machines can share project IDs. */
  projectTitleByKey: ReadonlyMap<string, string>;
  sortOrder: SidebarThreadSortOrder;
  icon: ReactNode;
  /** Optional content rendered inline before the title text per-thread, once its row mounts. */
  renderLeadingContent?: (thread: TThread) => ReactNode;
  /** Optional content rendered inline after the title text per-thread, once its row mounts. */
  renderTrailingContent?: (thread: TThread) => ReactNode;
  /** Extra terms that find the thread: its workspace's pull requests (`#123`, URL, title). */
  extraSearchTerms?: (thread: TThread) => ReadonlyArray<string>;
  runThread: (thread: Pick<SidebarThreadSummary, "environmentId" | "id">) => Promise<void>;
  limit?: number;
}): CommandPaletteActionItem[] {
  const sortedThreads = sortThreads(
    input.threads.filter((thread) => thread.archivedAt === null),
    input.sortOrder,
  );
  const visibleThreads =
    input.limit === undefined ? sortedThreads : sortedThreads.slice(0, input.limit);
  const { renderLeadingContent, renderTrailingContent } = input;

  return visibleThreads.map((thread) => {
    // Machines can share thread IDs too (an imported session), so rows go by the scoped key.
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const projectTitle = input.projectTitleByKey.get(
      scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
    );
    const descriptionParts: string[] = [];

    if (projectTitle) {
      descriptionParts.push(projectTitle);
    }
    if (thread.branch) {
      descriptionParts.push(`#${thread.branch}`);
    }
    if (threadKey === input.activeThreadKey) {
      descriptionParts.push("Current thread");
    }

    return Object.assign(
      {
        kind: "action" as const,
        value: `thread:${threadKey}`,
        searchTerms: [
          thread.title,
          projectTitle ?? ``,
          thread.branch ?? ``,
          ...(input.extraSearchTerms?.(thread) ?? []),
        ],
        idSearchTerms: [thread.id],
        title: thread.title,
        description: descriptionParts.join(` · `),
        timestamp: formatRelativeTimeLabel(
          thread.latestUserMessageAt ?? thread.updatedAt ?? thread.createdAt,
        ),
        icon: input.icon,
      },
      renderLeadingContent ? { titleLeadingContent: () => renderLeadingContent(thread) } : {},
      renderTrailingContent ? { titleTrailingContent: () => renderTrailingContent(thread) } : {},
      {
        run: async () => {
          await input.runThread(thread);
        },
      },
    );
  });
}

export type CommandPaletteMessageSearchResult = OrchestrationThreadMessageSearchResult & {
  readonly environmentId: EnvironmentId;
  /** The query the server found the message for. */
  readonly matchedQuery: string;
};

export function buildMessageSearchItems(input: {
  searchResults: ReadonlyArray<CommandPaletteMessageSearchResult>;
  /** Both keyed by `scopedThreadKey`. */
  threadTitleByKey: ReadonlyMap<string, string>;
  projectTitleByThreadKey: ReadonlyMap<string, string>;
  icon: ReactNode;
  runMessage: (result: CommandPaletteMessageSearchResult) => Promise<void>;
}): CommandPaletteActionItem[] {
  return input.searchResults.map((result) => {
    const threadKey = scopedThreadKey(scopeThreadRef(result.environmentId, result.threadId));
    const threadTitle = input.threadTitleByKey.get(threadKey) ?? "Thread";
    const projectTitle = input.projectTitleByThreadKey.get(threadKey);
    const description = [threadTitle, projectTitle].filter(Boolean).join(" · ");

    return {
      kind: "action" as const,
      value: `message:${result.environmentId}:${result.threadId}:${result.messageId}`,
      // The snippet alone keeps a row while a longer query is on its way to the server: a
      // thread title that matches says nothing about a message found for an earlier query.
      searchTerms: [result.snippet],
      matchedQuery: result.matchedQuery,
      title: result.snippet,
      description,
      timestamp: formatRelativeTimeLabel(result.timestamp),
      icon: input.icon,
      run: async () => {
        await input.runMessage(result);
      },
    };
  });
}

export function buildSettingsSearchItems(input: {
  entries: ReadonlyArray<SettingsSearchEntry>;
  /** Where the row lives, as the settings page names it. */
  describeEntry: (entry: SettingsSearchEntry) => string;
  icon: ReactNode;
  runEntry: (entry: SettingsSearchEntry) => void;
}): CommandPaletteActionItem[] {
  return input.entries.map((entry) => ({
    kind: "action" as const,
    value: `settings:${entry.storage}:${entry.section}:${entry.title}`,
    // The shown language first; `matchText` adds the English, so either language finds it.
    searchTerms: [entry.title, entry.description, entry.keywords ?? "", entry.matchText ?? ""],
    title: entry.title,
    description: input.describeEntry(entry),
    icon: input.icon,
    run: async () => {
      input.runEntry(entry);
    },
  }));
}

/**
 * The open thread's "Snooze until" view: each time, with when it wakes the
 * thread, then "Custom…" when `pickCustom` asks the user for a time.
 */
export function buildSnoozeUntilGroups(input: {
  options: ReadonlyArray<ThreadSnoozeOption>;
  icon: ReactNode;
  snooze: (snoozedUntil: string) => void;
  /** Resolves the time the user picked, or null when they dismissed it. */
  pickCustom?: (() => Promise<string | null>) | undefined;
}): CommandPaletteGroup[] {
  const { pickCustom } = input;
  return [
    {
      value: "snooze-until",
      label: "Snooze until",
      items: [
        ...input.options.map((option) => ({
          kind: "action" as const,
          value: `snooze-until:${option.id}`,
          searchTerms: [option.label, option.timeLabel],
          title: option.label,
          description: option.timeLabel,
          icon: input.icon,
          run: async () => {
            input.snooze(option.snoozedUntil);
          },
        })),
        ...(pickCustom
          ? [
              {
                kind: "action" as const,
                value: "snooze-until:custom",
                searchTerms: ["custom", "date", "time", "duration"],
                title: "Custom…",
                description: "A date and time, or a duration",
                icon: input.icon,
                run: async () => {
                  const snoozedUntil = await pickCustom();
                  if (snoozedUntil) input.snooze(snoozedUntil);
                },
              },
            ]
          : []),
      ],
    },
  ];
}

export interface CurrentThreadLifecycleIcons {
  readonly settle: ReactNode;
  readonly moveToActive: ReactNode;
  readonly snooze: ReactNode;
  readonly snoozeAddon: ReactNode;
  readonly archive: ReactNode;
  readonly markUnread: ReactNode;
}

/**
 * Settle, snooze, archive and mark unread for the open thread, disabled with
 * the Inbox's reason when they cannot run (and all but mark unread while one
 * is pending). Settle and snooze toggle like the Inbox row's buttons.
 * `snoozeUntil` is the view of snooze times, null while the thread is snoozed.
 */
export function buildCurrentThreadLifecycleActions(input: {
  lifecycle: CurrentThreadLifecycle;
  icons: CurrentThreadLifecycleIcons;
  /** Asks for a custom snooze time; omitted, the snooze view lists only the presets. */
  pickCustomSnooze?: (() => Promise<string | null>) | undefined;
}): {
  items: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem>;
  snoozeUntil: CommandPaletteView | null;
} {
  const { lifecycle, icons } = input;
  const unavailable = (action: ThreadLifecycleAction) => {
    const reason = lifecycle.disabledReasons[action];
    if (reason !== null) return { description: reason, disabled: true };
    return lifecycle.pending && action !== "markUnread" ? { disabled: true } : {};
  };
  const snoozeUntil: CommandPaletteView | null = lifecycle.snoozed
    ? null
    : {
        addonIcon: icons.snoozeAddon,
        groups: buildSnoozeUntilGroups({
          options: lifecycle.snoozeOptions(),
          icon: icons.snooze,
          snooze: lifecycle.snooze,
          pickCustom: input.pickCustomSnooze,
        }),
      };
  const snoozeSearchTerms = ["snooze", "unsnooze", "later", "remind", "wake", "current thread"];
  const items: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [
    {
      kind: "action",
      value: "action:current-thread-settle",
      searchTerms: ["settle", "done", "move to active", "unsettle", "active", "current thread"],
      title: lifecycle.settled ? "Move current thread to Active" : "Settle current thread",
      icon: lifecycle.settled ? icons.moveToActive : icons.settle,
      shortcutCommand: "thread.settle",
      ...unavailable("settle"),
      run: async () => {
        lifecycle.setSettled(!lifecycle.settled);
      },
    },
    snoozeUntil === null
      ? {
          kind: "action",
          value: "action:current-thread-snooze",
          searchTerms: snoozeSearchTerms,
          title: "Unsnooze current thread",
          icon: icons.snooze,
          shortcutCommand: "thread.snooze",
          ...unavailable("snooze"),
          run: async () => {
            lifecycle.snooze(null);
          },
        }
      : {
          kind: "submenu",
          value: "action:current-thread-snooze",
          searchTerms: snoozeSearchTerms,
          title: "Snooze current thread…",
          icon: icons.snooze,
          shortcutCommand: "thread.snooze",
          ...unavailable("snooze"),
          ...snoozeUntil,
        },
    {
      kind: "action",
      value: "action:current-thread-archive",
      searchTerms: ["archive", "hide", "current thread"],
      title: "Archive current thread",
      icon: icons.archive,
      shortcutCommand: "thread.archive",
      ...unavailable("archive"),
      run: async () => {
        lifecycle.archive();
      },
    },
    {
      kind: "action",
      value: "action:current-thread-mark-unread",
      searchTerms: ["mark unread", "unread", "unseen", "current thread"],
      title: "Mark current thread unread",
      icon: icons.markUnread,
      shortcutCommand: "thread.markUnread",
      ...unavailable("markUnread"),
      run: async () => {
        lifecycle.markUnread();
      },
    },
  ];
  return { items, snoozeUntil };
}

/** The palette's search, shared with the mobile palette; see `filterCommandPaletteGroups` there. */
export function filterCommandPaletteGroups(input: {
  activeGroups: ReadonlyArray<CommandPaletteGroup>;
  query: string;
  isInSubmenu: boolean;
  projectSearchItems: ReadonlyArray<CommandPaletteActionItem>;
  threadSearchItems: ReadonlyArray<CommandPaletteActionItem>;
  settingsSearchItems?: ReadonlyArray<CommandPaletteActionItem>;
  messageSearchItems?: ReadonlyArray<CommandPaletteActionItem>;
}): CommandPaletteGroup[] {
  return filterSharedCommandPaletteGroups({
    activeGroups: input.activeGroups,
    query: input.query,
    isInSubmenu: input.isInSubmenu,
    searchGroups: [
      { value: "projects-search", label: "Projects", items: input.projectSearchItems },
      { value: "threads-search", label: "Threads", items: input.threadSearchItems },
      {
        value: "settings-search",
        label: "Settings",
        items: input.settingsSearchItems ?? [],
        limit: SETTINGS_SEARCH_RESULT_LIMIT,
      },
      { value: "messages-search", label: "Messages", items: input.messageSearchItems ?? [] },
    ],
  });
}

export type CommandPaletteRow = SharedCommandPaletteRow<
  CommandPaletteActionItem | CommandPaletteSubmenuItem
>;

export type CommandPaletteRows = SharedCommandPaletteRows<
  CommandPaletteActionItem | CommandPaletteSubmenuItem
>;

/**
 * Flattens groups into the rows a virtualized list renders: each group's label,
 * then its items. Disabled items get a row but no item index, as they are not
 * options the keyboard can reach.
 */
export function buildCommandPaletteRows(
  groups: ReadonlyArray<CommandPaletteGroup>,
): CommandPaletteRows {
  return buildSharedCommandPaletteRows(groups);
}

/** The enabled item Enter should run for a highlight, whether or not its row is mounted. */
export function findHighlightedCommandPaletteItem(
  groups: ReadonlyArray<CommandPaletteGroup>,
  highlightedItemValue: string | null,
): CommandPaletteActionItem | CommandPaletteSubmenuItem | null {
  return findSharedHighlightedCommandPaletteItem(groups, highlightedItemValue);
}

export function buildBrowseGroups(input: {
  browseEntries: ReadonlyArray<FilesystemBrowseEntry>;
  browseQuery: string;
  canBrowseUp: boolean;
  upIcon: ReactNode;
  directoryIcon: ReactNode;
  symlinkIcon: ReactNode;
  browseUp: () => void;
  browseTo: (name: string) => void;
  browseToPath: (fullPath: string) => void;
}): CommandPaletteGroup[] {
  const items: CommandPaletteActionItem[] = [];

  if (input.canBrowseUp) {
    items.push({
      kind: "action",
      value: "browse:up",
      searchTerms: [input.browseQuery, ".."],
      title: "..",
      icon: input.upIcon,
      keepOpen: true,
      run: async () => {
        input.browseUp();
      },
    });
  }

  for (const entry of input.browseEntries) {
    items.push({
      kind: "action",
      value: buildBrowseItemValue(entry),
      searchTerms: [input.browseQuery, entry.fullPath, entry.name],
      title: entry.name,
      icon: entry.isSymlink ? input.symlinkIcon : input.directoryIcon,
      keepOpen: true,
      run: async () => {
        // Finder aliases resolve to a target elsewhere on disk. Appending the
        // alias file name to the current path would fail to readdir, so we
        // jump straight to the resolved fullPath.
        if (entry.isAlias) {
          input.browseToPath(entry.fullPath);
        } else {
          input.browseTo(entry.name);
        }
      },
    });
  }

  return [{ value: "directories", label: "Directories", items }];
}

export function getCommandPaletteMode(input: {
  currentView: CommandPaletteView | null;
  isBrowsing: boolean;
}): CommandPaletteMode {
  if (input.currentView) {
    return input.isBrowsing ? "submenu-browse" : "submenu";
  }
  return input.isBrowsing ? "root-browse" : "root";
}

export function buildRootGroups(input: {
  actionItems: ReadonlyArray<CommandPaletteActionItem | CommandPaletteSubmenuItem>;
  recentThreadItems: ReadonlyArray<CommandPaletteActionItem>;
}): CommandPaletteGroup[] {
  return buildCommandPaletteRootGroups<CommandPaletteActionItem | CommandPaletteSubmenuItem>(input);
}

export function getCommandPaletteInputPlaceholder(mode: CommandPaletteMode): string {
  switch (mode) {
    case "root":
      return "Search commands, projects, and threads...";
    case "root-browse":
      return "Enter project path (e.g. ~/projects/my-app)";
    case "submenu":
      return "Search...";
    case "submenu-browse":
      return "Enter path (e.g. ~/projects/my-app)";
  }
}
