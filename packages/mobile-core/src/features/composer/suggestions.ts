import {
  detectComposerTrigger,
  ensureProjectProviderCommands,
  mergeProjectProviderCommands,
  projectProviderCommandsKey,
  projectProviderCommandsSupported,
  readProjectProviderCommands,
  subscribeProjectProviderCommands,
  type ComposerTrigger,
} from "@ryco/client-runtime/state/composer";
import {
  WORKSPACE_FILE_SEARCH_DEBOUNCE_MS,
  WORKSPACE_FILE_SEARCH_LIMIT,
  findThreadWorktree,
  normalizeWorkspaceFileSearchQuery,
  resolveThreadWorkspaceRoot,
} from "@ryco/client-runtime/state/files";
import {
  selectSidebarThreadsAcrossEnvironments,
  selectSidebarWorktreesAcrossEnvironments,
  useStore,
  visibleThreadsWhileSharing,
} from "@ryco/client-runtime/state/threads";
import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import type { ProjectEntry, ScopedThreadRef } from "@ryco/contracts";

import {
  collectComposerInlineTokens,
  type ComposerInlineToken,
} from "@ryco/shared/composerInlineTokens";

import { subscribeAll } from "../../bridge/source.ts";
import type { ChatFacts, ComposerServices } from "./chatFacts.ts";
import { composerChip, skillLabelsByName, type ComposerChip } from "./model/composerChips.ts";
import {
  buildComposerCommandItems,
  composerMenuEmptyText,
  composerMenuTitle,
  resolveComposerCommandSelection,
  type ComposerCommandItem,
} from "./model/composerCommandMenuModel.ts";
import { accessControlOf } from "./modelControl.ts";

const THREAD_MENTION_MARKER = "@thread:";
/** Top-level workspace rows a bare `@` lists before the user types a name. */
const BARE_MENTION_MAX_ENTRIES = 30;

interface Query {
  readonly trigger: ComposerTrigger;
  /** The last files found; kept while the next search runs. */
  readonly entries: ReadonlyArray<ProjectEntry>;
  readonly loading: boolean;
}

function workspaceRootOf({ thread, project }: ChatFacts): string | null {
  if (!thread) return null;
  const worktrees = selectSidebarWorktreesAcrossEnvironments(useStore.getState());
  return resolveThreadWorkspaceRoot({
    thread,
    worktree: findThreadWorktree(thread, worktrees),
    project: project ?? null,
  });
}

/** What `/`, `$` and `@` offer at the caret, looked up while the person types. */
export function createSuggestions(
  services: ComposerServices,
  read: (ref: ScopedThreadRef) => ChatFacts,
) {
  const { apis, sharingMode } = services;
  const queries = new Map<string, Query>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();
  /** The chips each field shows, by chat. */
  const tokens = new Map<string, ReadonlyArray<ComposerInlineToken>>();
  const stopTimer = (key: string) => {
    const timer = timers.get(key);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(key);
  };
  const write = (key: string, query: Query | null) => {
    if (query === null) {
      if (!queries.delete(key)) return;
    } else queries.set(key, query);
    for (const listener of listeners) listener();
  };

  const providerOf = ({ providers, selectedModel }: ChatFacts) =>
    providers.find((provider) => provider.instanceId === selectedModel?.instanceId);

  async function findFiles(
    ref: ScopedThreadRef,
    trigger: ComposerTrigger,
    cwd: string,
  ): Promise<ReadonlyArray<ProjectEntry>> {
    const { projects } = apis.ensure(read(ref).environmentId);
    const query = normalizeWorkspaceFileSearchQuery(trigger.query);
    if (query.length === 0) {
      const { entries } = await projects.listEntries({ cwd });
      return entries
        .filter((entry) => !entry.path.includes("/"))
        .slice(0, BARE_MENTION_MAX_ENTRIES);
    }
    return (await projects.searchEntries({ cwd, query, limit: WORKSPACE_FILE_SEARCH_LIMIT }))
      .entries;
  }

  /** The caret moved or the text changed. A null caret (a selection, no focus) closes the list. */
  function suggest(ref: ScopedThreadRef, text: string, cursor: number | null): void {
    const key = scopedThreadKey(ref);
    const trigger = cursor === null ? null : detectComposerTrigger(text, cursor);
    const previous = queries.get(key);
    if (trigger === null) {
      stopTimer(key);
      write(key, null);
      return;
    }
    const same =
      previous?.trigger.kind === trigger.kind && previous.trigger.query === trigger.query;
    if (same) {
      write(key, { ...previous, trigger });
      return;
    }
    stopTimer(key);
    const chat = read(ref);
    const cwd = workspaceRootOf(chat);
    const entries = previous?.trigger.kind === "path" ? previous.entries : [];
    if (trigger.kind === "slash-command" || trigger.kind === "skill") {
      const provider = providerOf(chat);
      if (provider && cwd !== null) {
        ensureProjectProviderCommands({
          api: apis.read(chat.environmentId),
          supported: projectProviderCommandsSupported(chat.config),
          environmentId: chat.environmentId,
          instanceId: provider.instanceId,
          cwd,
        });
      }
    }
    if (trigger.kind !== "path" || cwd === null) {
      write(key, { trigger, entries: [], loading: false });
      return;
    }
    write(key, { trigger, entries, loading: true });
    const look = () => {
      timers.delete(key);
      const settle = (found: ReadonlyArray<ProjectEntry>) => {
        const current = queries.get(key);
        // Only the newest query's answer counts.
        if (current?.trigger.kind !== "path" || current.trigger.query !== trigger.query) return;
        write(key, { ...current, entries: found, loading: false });
      };
      findFiles(ref, trigger, cwd).then(settle, () => settle([]));
    };
    const bare = normalizeWorkspaceFileSearchQuery(trigger.query).length === 0;
    timers.set(key, setTimeout(look, bare ? 0 : WORKSPACE_FILE_SEARCH_DEBOUNCE_MS));
  }

  /** The provider's commands and skills, with the ones the chat's folder adds. */
  function commandsOf(chat: ChatFacts) {
    const provider = providerOf(chat);
    const cwd = provider ? workspaceRootOf(chat) : null;
    return mergeProjectProviderCommands(
      { skills: provider?.skills ?? [], slashCommands: provider?.slashCommands ?? [] },
      provider && cwd !== null
        ? readProjectProviderCommands(
            projectProviderCommandsKey({
              environmentId: chat.environmentId,
              instanceId: provider.instanceId,
              cwd,
            }),
          )
        : undefined,
    );
  }

  /** The chats a mention may name: none that the screen, while it is shared, must not show. */
  const threadsOf = ({ environmentId }: ChatFacts) =>
    visibleThreadsWhileSharing(
      selectSidebarThreadsAcrossEnvironments(useStore.getState()).filter(
        (thread) => thread.environmentId === environmentId,
      ),
      sharingMode.privacy(),
    );

  function itemsOf(
    chat: ChatFacts,
    trigger: ComposerTrigger,
    pathEntries: ReadonlyArray<ProjectEntry>,
  ): ReadonlyArray<ComposerCommandItem> {
    const { ref } = chat;
    const { skills, slashCommands } = commandsOf(chat);
    return buildComposerCommandItems({
      trigger,
      skills,
      slashCommands,
      offers: {
        model: chat.modelPicker !== null,
        interactionMode: (accessControlOf(chat)?.mode.length ?? 0) > 0,
        sideChat: chat.thread !== undefined && !chat.unstarted && chat.selectedModel !== null,
        goal: chat.thread !== undefined && !chat.unstarted,
      },
      threads: trigger.kind === "path" ? threadsOf(chat) : [],
      currentThreadId: ref.threadId,
      pathEntries,
    });
  }

  /** The mentions and skills in the text. The last one stays a chip once it was one. */
  function chips(ref: ScopedThreadRef, text: string): ReadonlyArray<ComposerChip> {
    const key = scopedThreadKey(ref);
    const found = collectComposerInlineTokens(text, {
      preserveTrailingFrom: tokens.get(key) ?? [],
    });
    if (found.length === 0) {
      tokens.delete(key);
      return [];
    }
    tokens.set(key, found);
    const mentionsThread = text.includes(THREAD_MENTION_MARKER);
    const chat = read(ref);
    const names = {
      skillLabels: skillLabelsByName(commandsOf(chat).skills),
      threadTitles: new Map(
        (mentionsThread ? threadsOf(chat) : []).map(({ id, title }) => [String(id), title]),
      ),
    };
    return found.map((token) => composerChip(token, names));
  }

  return {
    suggest,
    chips,
    read: (chat: ChatFacts) => {
      const query = queries.get(chat.key);
      const items = query ? itemsOf(chat, query.trigger, query.entries) : [];
      return {
        // A search for a file says that it found nothing; a slash may just be a slash.
        open: query !== undefined && (items.length > 0 || query.trigger.kind === "path"),
        loading: query?.loading ?? false,
        title: composerMenuTitle(query?.trigger.kind ?? null),
        hidesNames: sharingMode.privacy().active,
        emptyMessage: composerMenuEmptyText(query?.trigger.kind ?? null, query?.loading ?? false),
        items,
      };
    },
    /** The field after picking `id` at `cursor`, or null when the pick is out of date. */
    accept: (ref: ScopedThreadRef, id: string, text: string, cursor: number) => {
      const chat = read(ref);
      const trigger = detectComposerTrigger(text, cursor);
      const item =
        trigger &&
        itemsOf(chat, trigger, queries.get(chat.key)?.entries ?? []).find(
          (candidate) => candidate.id === id,
        );
      if (!trigger || !item) return null;
      write(chat.key, null);
      return resolveComposerCommandSelection({ draft: text, trigger, item });
    },
    remove: (key: string) => {
      stopTimer(key);
      tokens.delete(key);
      write(key, null);
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      const stop = subscribeAll(
        [subscribeProjectProviderCommands, sharingMode.subscribe],
        listener,
      );
      return () => {
        listeners.delete(listener);
        stop();
      };
    },
  };
}

export type Suggestions = ReturnType<typeof createSuggestions>;
