import { create } from "zustand";

import type { SettingsSearchEntry } from "./settingsSearchIndex";

/** A settings row to scroll to and focus once its section shows. */
export interface SettingsSearchTarget {
  /** An element id, a `data-settings-section` name, or a heading's text. */
  readonly targetId: string;
  /**
   * The same row's English text, for a search result shown in another language whose row has
   * no id and still shows English.
   */
  readonly alsoMatches?: string;
}

/** Where picking a search result scrolls: its row's id, else its title in either language. */
export function settingsSearchRevealTarget(
  entry: Pick<SettingsSearchEntry, "targetId" | "title" | "sourceTitle">,
): SettingsSearchTarget {
  if (entry.targetId) return { targetId: entry.targetId };
  return entry.sourceTitle && entry.sourceTitle !== entry.title
    ? { targetId: entry.title, alsoMatches: entry.sourceTitle }
    : { targetId: entry.title };
}

/**
 * Where Connections starts a pairing link: the Network access row. It decides
 * whether another device can reach this backend, and Authorized clients, where
 * links are created, follows once one can. No heading reads "Pairing link", so
 * the search result and first-run setup reveal the row by this id.
 */
export const PAIRING_LINK_TARGET_ID = "pairing-link";

/**
 * A row the command palette, first-run setup or a link such as the Usage
 * page's "Set prices" asked the settings page to reveal. They ask before the
 * page has mounted, so the request waits here until the page takes it. Only
 * lazy surfaces import this module: Settings, the palette, the setup dialog
 * and those links.
 */
export const useSettingsSearchRevealStore = create<{
  readonly request: SettingsSearchTarget | null;
}>(() => ({ request: null }));

export function requestSettingsReveal(target: string | SettingsSearchTarget): void {
  useSettingsSearchRevealStore.setState({
    request: typeof target === "string" ? { targetId: target } : target,
  });
}

/** The page took `request`: drop it, unless a newer request replaced it. */
export function takeSettingsReveal(request: SettingsSearchTarget): void {
  if (useSettingsSearchRevealStore.getState().request !== request) return;
  useSettingsSearchRevealStore.setState({ request: null });
}
