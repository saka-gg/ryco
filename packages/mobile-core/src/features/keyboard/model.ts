import { MVP_ALL_ROOT_ROUTES, type MvpAnyRootRouteName } from "../navigation/model/routeTable.ts";
import type { MainTabName } from "../navigation/model/mainTabs.ts";

/** Where the app is; see the topic's parameters. */
export interface Place {
  readonly tab: string;
  readonly screen: string | null;
  readonly front: string | null;
  readonly inSheet: boolean;
}

export type ShortcutTitle = "newTask" | "search" | "back" | "chat";

export interface ShortcutRule {
  readonly id: string;
  readonly key: string;
  readonly title: ShortcutTitle;
  readonly action: "new-task" | "search" | "back" | "chat";
  readonly position: number | null;
  readonly applies: (place: Place) => boolean;
}

const CHATS: MainTabName = "Chats";
const NEW_TASK: MvpAnyRootRouteName = "NewTask";
const SEARCH: MvpAnyRootRouteName = "Search";
const CHAT_PATH = MVP_ALL_ROOT_ROUTES.Thread.linking;

const isRoute = (name: string): name is MvpAnyRootRouteName =>
  Object.hasOwn(MVP_ALL_ROOT_ROUTES, name);

/** The list of chats, or a screen of a chat: where the list's order means something. */
const isAmongChats = ({ tab, screen }: Place): boolean =>
  screen === null
    ? tab === CHATS
    : isRoute(screen) && `${MVP_ALL_ROOT_ROUTES[screen].linking}/`.startsWith(`${CHAT_PATH}/`);

/** Over a sheet a search would open inside it. */
const canSearch = ({ front, inSheet }: Place): boolean => !inSheet && front !== SEARCH;

const rule = (
  id: string,
  key: string,
  action: ShortcutRule["action"],
  title: ShortcutTitle,
  applies: ShortcutRule["applies"],
  position: number | null = null,
): ShortcutRule => ({ id, key, action, title, applies, position });

/**
 * Every shortcut, in the order iOS lists them. The keys are the Expo app's on an iPhone, and
 * Command-1 to Command-9, which it has on an iPad only.
 */
const SHORTCUTS: ReadonlyArray<ShortcutRule> = [
  rule("new-task", "n", "new-task", "newTask", ({ front }) => front !== NEW_TASK),
  rule("search", "k", "search", "search", canSearch),
  rule("find", "f", "search", "search", (place) => canSearch(place) && place.front === null),
  rule("back", "[", "back", "back", ({ front }) => front !== null),
  // Over a sheet too: a jump closes it.
  ...Array.from({ length: 9 }, (_, position) =>
    rule(`chat-${position + 1}`, `${position + 1}`, "chat", "chat", isAmongChats, position),
  ),
];

export const shortcutsAt = (place: Place): ReadonlyArray<ShortcutRule> =>
  SHORTCUTS.filter(({ applies }) => applies(place));
