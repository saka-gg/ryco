import { MVP_ALL_ROOT_ROUTES, type MvpAnyRootRouteName } from "../navigation/model/routeTable.ts";
import type { MainTabName } from "../navigation/model/mainTabs.ts";

/** Where the app is; see the topic's parameters. */
export interface Place {
  readonly tab: string;
  readonly screen: string | null;
  readonly front: string | null;
  readonly inSheet: boolean;
  /** What the chat in front has to open; null where no chat is. */
  readonly tools: {
    readonly filesVisible: boolean;
    readonly reviewVisible: boolean;
    readonly terminalVisible: boolean;
  } | null;
}

type Tool = "files" | "terminal" | "review";
export type ShortcutTitle = "newTask" | "search" | "back" | "chat" | Tool;

export interface ShortcutRule {
  readonly id: string;
  readonly key: string;
  readonly shift: boolean;
  readonly title: ShortcutTitle;
  readonly action: "new-task" | "search" | "back" | "chat" | Tool;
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
): ShortcutRule => ({ id, key, shift: false, action, title, applies, position });

/** Together with Shift, on the chat's own screen. */
const tool = (id: Tool, key: string, isThere: `${Tool}Visible`): ShortcutRule => ({
  ...rule(id, key, id, id, ({ inSheet, tools }) => !inSheet && tools?.[isThere] === true),
  shift: true,
});

/**
 * Every shortcut, in the order iOS lists them. The keys are the Expo app's on an iPhone, and
 * Command-1 to Command-9, which it has on an iPad only.
 */
const SHORTCUTS: ReadonlyArray<ShortcutRule> = [
  rule("new-task", "n", "new-task", "newTask", ({ front }) => front !== NEW_TASK),
  rule("search", "k", "search", "search", canSearch),
  rule("find", "f", "search", "search", (place) => canSearch(place) && place.front === null),
  rule("back", "[", "back", "back", ({ front }) => front !== null),
  tool("files", "f", "filesVisible"),
  tool("terminal", "t", "terminalVisible"),
  tool("review", "r", "reviewVisible"),
  // Over a sheet too: a jump closes it.
  ...Array.from({ length: 9 }, (_, position) =>
    rule(`chat-${position + 1}`, `${position + 1}`, "chat", "chat", isAmongChats, position),
  ),
];

export const shortcutsAt = (place: Place): ReadonlyArray<ShortcutRule> =>
  SHORTCUTS.filter(({ applies }) => applies(place));
