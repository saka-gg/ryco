import * as Linking from "expo-linking";
import * as QuickActions from "expo-quick-actions";
import { Platform } from "react-native";

import { forgetReceivedURL, readLaunchURL } from "../../lib/launchUrl";
import { mobileKV } from "../../platform/kv";
import {
  buildShortcutActions,
  sanitizeRecentThreadShortcuts,
  shortcutPath,
  withRecentThreadShortcut,
  type RecentThreadShortcut,
} from "./appShortcuts";

const STORAGE_KEY = "ryco.recentThreadShortcuts";

export interface RecentThreadShortcutsDependencies {
  readonly load: () => Promise<ReadonlyArray<RecentThreadShortcut>>;
  readonly save: (recents: ReadonlyArray<RecentThreadShortcut>) => Promise<void>;
  readonly publish: (recents: ReadonlyArray<RecentThreadShortcut>) => Promise<void>;
}

/**
 * Keeps the home-screen list of recent threads. Recording waits for the saved
 * list, so the first thread opened after a cold start cannot replace older
 * entries. A failed read never saves over the saved history: each later open
 * reads it again, and only a successful read lets the list be saved.
 */
export function createRecentThreadShortcuts(dependencies: RecentThreadShortcutsDependencies) {
  let recents: ReadonlyArray<RecentThreadShortcut> | null = null;
  let persistable = false;
  let pending: RecentThreadShortcut[] = [];
  let reloading = false;
  // Serialized so an older list never overwrites a newer one.
  let saveQueue: Promise<unknown> = Promise.resolve();

  const commit = (next: ReadonlyArray<RecentThreadShortcut>) => {
    recents = next;
    if (persistable) {
      saveQueue = saveQueue.then(
        () => dependencies.save(next).catch(() => undefined),
        () => undefined,
      );
    }
    void dependencies.publish(next).catch(() => undefined);
  };
  const withPending = (list: ReadonlyArray<RecentThreadShortcut>) => {
    let next = list;
    for (const opened of pending) next = withRecentThreadShortcut(next, opened);
    pending = [];
    return next;
  };
  const read = () =>
    dependencies.load().then(
      (threads) => {
        persistable = true;
        commit(withPending(threads));
      },
      () => {
        // Shown on the icon, never saved: the saved list may still be there.
        commit(withPending(recents ?? []));
      },
    );

  const loaded = read();

  return {
    loaded,
    /** Shows the list on the icon again, for a change in what may be shown (sharing mode). */
    republish(): void {
      if (recents !== null) void dependencies.publish(recents).catch(() => undefined);
    },
    /** Resolves once every save issued so far has finished. */
    saved: () => saveQueue,
    record(opened: RecentThreadShortcut): Promise<void> {
      if (recents === null || !persistable) {
        pending.push(opened);
        if (recents === null || reloading) return loaded;
        reloading = true;
        return read().finally(() => {
          reloading = false;
        });
      }
      const next = withRecentThreadShortcut(recents, opened);
      if (next !== recents) commit(next);
      return Promise.resolve();
    },
  };
}

let shortcuts: ReturnType<typeof createRecentThreadShortcuts> | null = null;

function recentShortcuts() {
  return (shortcuts ??= createRecentThreadShortcuts({
    load: async () => {
      const raw = await mobileKV.getItem(STORAGE_KEY);
      return raw === null ? [] : sanitizeRecentThreadShortcuts(JSON.parse(raw));
    },
    save: (recents) => mobileKV.setItem(STORAGE_KEY, JSON.stringify(recents)),
    publish: (recents) =>
      QuickActions.setItems(buildShortcutActions(recents.map(shortcutWhileSharing))),
  }));
}

let presentShortcut: (recent: RecentThreadShortcut) => RecentThreadShortcut = (recent) => recent;

function shortcutWhileSharing(recent: RecentThreadShortcut): RecentThreadShortcut {
  return presentShortcut(recent);
}

/**
 * How the icon names each recent thread (sharing mode names a private one "Private thread",
 * docs/sharing-mode.md), and publishes the list again with it.
 */
export function presentRecentThreadShortcuts(
  present: (recent: RecentThreadShortcut) => RecentThreadShortcut,
): void {
  presentShortcut = present;
  shortcuts?.republish();
}

/** Puts the quick actions on the app icon (New task, and the recents once read). */
export function installAppShortcuts(): void {
  void recentShortcuts().loaded;
}

/** A thread screen came into view: it leads the recent threads on the app icon. */
export function recordRecentThreadShortcut(thread: RecentThreadShortcut): void {
  void recentShortcuts().record(thread);
}

function shortcutUrl(action: QuickActions.Action | null | undefined): string | null {
  const path = shortcutPath(action);
  return path === null ? null : Linking.createURL(path);
}

/** iOS can also deliver the launch action as an event; it already opened through getInitialURL. */
const LAUNCH_ACTION_ECHO_MS = 3_000;
let launchAction: { readonly id: string; readonly at: number } | null = null;
let launchActionConsumed = false;

/**
 * iOS delivers quick actions to the scene delegate, which opens their app path
 * as a URL in the app's own scheme (plugins/withIosSceneLifecycle.cjs): they
 * arrive here as ordinary deep links. Android delivers them to the module.
 */
const deliversActionsToJs = Platform.OS === "android";

/**
 * The navigation container's deep-link source with quick actions in it: an
 * action opens its app path through the same linking config as a `ryco://`
 * link, both from a cold start and while the app runs.
 */
export const shortcutAwareLinking = {
  async getInitialURL(): Promise<string | null> {
    // The launch action opens once; a remounted navigator must not replay it.
    const initial =
      launchActionConsumed || !deliversActionsToJs ? null : shortcutUrl(QuickActions.initial);
    launchActionConsumed = true;
    if (initial !== null && QuickActions.initial) {
      launchAction = { id: QuickActions.initial.id, at: Date.now() };
      return initial;
    }
    return readLaunchURL({ consume: true });
  },
  subscribe(listener: (url: string) => void): () => void {
    const links = Linking.addEventListener("url", ({ url }) => {
      forgetReceivedURL();
      listener(url);
    });
    if (!deliversActionsToJs) return () => links.remove();
    const actions = QuickActions.addListener((action) => {
      const echo =
        launchAction !== null &&
        launchAction.id === action.id &&
        Date.now() - launchAction.at < LAUNCH_ACTION_ECHO_MS;
      launchAction = null;
      if (echo) return;
      const url = shortcutUrl(action);
      if (url !== null) listener(url);
    });
    return () => {
      links.remove();
      actions.remove();
    };
  },
};
