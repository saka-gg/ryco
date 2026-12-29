import type { TopicValue } from "../../bridge/implement.ts";
import type { chatsContract } from "./contract.ts";
import type { InboxThreadRow } from "./model/inboxModel.ts";
import {
  ARCHIVE_TASK_ACTION_ID,
  buildInboxSnoozeMenuActions,
  COPY_TASK_ID_ACTION_ID,
  inboxRowResetKey,
  type InboxSnoozeMenuPreset,
  snoozeMenuPresetsKey,
  PIN_TASK_ACTION_ID,
  UNPIN_TASK_ACTION_ID,
} from "./model/inboxRowActions.ts";
import { inboxRowDismisses } from "./model/inboxRowCommand.ts";
import { delegatedLine, hitIn, type HomeChat, type HomeItem } from "./model/homeListModel.ts";
import { snoozeTimeText } from "./model/homeSnooze.ts";
import type { HomeTexts } from "./model/homeWords.ts";
import { rowNow, rowParts, rowSentence, type HomeRowFacts } from "./model/homeRowModel.ts";

type ListTopic = (typeof chatsContract)["topics"]["list"];
type ListValue = TopicValue<ListTopic>;
export type WireRow = ListValue["lists"]["rows"][number];
export type WireActions = ListValue["state"]["actionSets"][number];
type WireAction = WireActions["menu"][number];

/** The preset behind "Snooze until tomorrow". */
const TOMORROW = "tomorrow";

/** The long press and the swipes a chat offers now, named by what they hold so rows share them. */
export function rowActions(
  row: InboxThreadRow,
  presets: ReadonlyArray<InboxSnoozeMenuPreset>,
  t: HomeTexts,
): WireActions {
  const action = (
    id: string,
    title: string,
    icon: WireAction["icon"],
    enabled = true,
    shortTitle = title,
  ): WireAction => ({ id, title, shortTitle, icon, enabled, dismisses: inboxRowDismisses(id) });
  const canSettle = row.mutationEnabled && row.canSettle;
  // Pins live on this phone, so they work offline too.
  const pin = row.pinned
    ? action(UNPIN_TASK_ACTION_ID, t("action.unpin"), "pin")
    : action(PIN_TASK_ACTION_ID, t("action.pin"), "pin");
  const snooze = row.snoozedUntil
    ? action("unsnooze", t("action.unsnooze"), "clock", row.canUnsnooze === true)
    : action(
        TOMORROW,
        t("action.snoozeTomorrow"),
        "clock",
        row.canSnooze === true,
        t("action.snooze"),
      );
  const archive = action(ARCHIVE_TASK_ACTION_ID, t("action.archive"), "archive", row.canArchive);
  const menu = [
    pin,
    snooze,
    row.attentionState === "settled"
      ? action("unsettle", t("action.unsettle"), "check", canSettle)
      : action("settle", t("action.settle"), "check", canSettle),
    row.hiddenByUser === true
      ? action("unhide", t("action.unhide"), "eye", row.hideActionEnabled === true)
      : action("hide", t("action.hide"), "eye", row.hideActionEnabled === true),
    archive,
    // Reads nothing from the machine, so it works offline too.
    action(COPY_TASK_ID_ACTION_ID, t("action.copyId"), "copy"),
  ];
  const snoozes = snooze.id === TOMORROW && snooze.enabled;
  const snoozeTimes = snoozes
    ? buildInboxSnoozeMenuActions(row, presets).map(({ id, title }) =>
        action(id, snoozeTimeText(id, title, t), "clock"),
      )
    : [];
  return {
    id: [...menu, ...snoozeTimes].map(({ id, enabled }) => `${id}${enabled ? "" : "-"}`).join(" "),
    menu,
    pin,
    snooze: snoozes ? snooze : null,
    snoozeTimes,
    archive: archive.enabled ? archive : null,
  };
}

/** What a list knows of a row whatever the row stands next to. */
export type RowFacts = Omit<HomeRowFacts, "layout" | "nested" | "t">;

export interface RowContext {
  readonly t: HomeTexts;
  readonly presets: ReadonlyArray<InboxSnoozeMenuPreset>;
  readonly factsOf: (chat: HomeChat) => RowFacts;
  /** Whether the machine answers `projectIcon` now. */
  readonly readsIcons: (environmentId: string) => boolean;
}

/** Since when the longest work runs, of what is known to run: nobody knows it of a machine that is away. */
function longestStart(chats: ReadonlyArray<HomeChat>, context: RowContext): string | null {
  return chats.reduce<string | null>((longest, chat) => {
    const { startedAt } = chat;
    if (startedAt === null || context.factsOf(chat).away !== null) return longest;
    return longest === null || Date.parse(startedAt) < Date.parse(longest) ? startedAt : longest;
  }, null);
}

function wireChat(chat: HomeChat, facts: HomeRowFacts, actionsId: string, titleHit: string | null) {
  const { row, status } = chat;
  return {
    kind: "chat" as const,
    environmentId: row.environmentId,
    threadId: row.threadId,
    nested: facts.nested,
    compact: facts.layout === "section" && (status === "working" || status === "connecting"),
    actionsId,
    resetKey: inboxRowResetKey(row),
    title: row.title,
    titleHit,
    now: rowNow(chat, facts),
    parts: rowParts(chat, facts),
    accessibilityLabel: rowSentence(chat, facts),
  };
}

const SHELF_TITLE = {
  snoozed: "shelf.snoozed",
  settled: "shelf.settled",
  hidden: "shelf.hidden",
} as const;

interface Written {
  readonly chat: HomeChat | null;
  readonly key: string;
  readonly row: WireRow;
  readonly actions: WireActions | null;
}

/**
 * Writes the list's items as rows, with the action sets they name. A row keeps its object while
 * nothing it shows changed, so a live event costs only the rows it touched.
 */
export function createRowWriter() {
  let written = new Map<string, Written>();

  return (
    items: ReadonlyArray<HomeItem>,
    context: RowContext,
  ): { readonly rows: ReadonlyArray<WireRow>; readonly actionSets: ReadonlyArray<WireActions> } => {
    const next: typeof written = new Map();
    const actionSets = new Map<string, WireActions>();
    const presetsKey = snoozeMenuPresetsKey(context.presets);

    const chatRow = (item: Extract<HomeItem, { kind: "chat" }>): Written => {
      const { chat, layout, nested, place } = item;
      const facts = { ...context.factsOf(chat), t: context.t, layout, nested };
      // The texts are a function: their language stands for them.
      const key = JSON.stringify([facts, context.t.locale, place, presetsKey]);
      const known = written.get(item.key);
      if (known?.chat === chat && known.key === key) return known;
      const actions = rowActions(chat.row, context.presets, context.t);
      const row = {
        id: item.key,
        ...place,
        content: wireChat(chat, facts, actions.id, hitIn(chat.row.title, facts.query)),
      };
      // Time passed, and nothing the row says is another.
      const same = known !== undefined && JSON.stringify(known.row) === JSON.stringify(row);
      return { chat, key, actions, row: same ? known.row : row };
    };
    const otherRow = (item: Exclude<HomeItem, { kind: "chat" }>): Written => {
      const place = "place" in item ? item.place : { card: false, first: true, last: true };
      const row = { id: item.key, ...place, content: otherContent(item, context) };
      const key = JSON.stringify(row);
      const known = written.get(item.key);
      return known?.key === key ? known : { chat: null, key, actions: null, row };
    };

    const rows = items.map((item): WireRow => {
      const entry = item.kind === "chat" ? chatRow(item) : otherRow(item);
      next.set(item.key, entry);
      if (entry.actions !== null) actionSets.set(entry.actions.id, entry.actions);
      return entry.row;
    });
    written = next;
    return { rows, actionSets: [...actionSets.values()] };
  };
}

function otherContent(
  item: Exclude<HomeItem, { kind: "chat" }>,
  context: RowContext,
): WireRow["content"] {
  const { t } = context;
  const chats = (count: number) => t("chats", { count });
  switch (item.kind) {
    case "heading": {
      const project = item.project?.row.project ?? null;
      return {
        kind: "section",
        title: item.title,
        count: item.count,
        project:
          project === null
            ? null
            : {
                environmentId: project.environmentId,
                projectId: project.id,
                revision: project.customAvatarContentHash ?? null,
                readable: context.readsIcons(project.environmentId),
              },
      };
    }
    case "working":
      return {
        kind: "working",
        title: t("section.working"),
        count: item.count,
        expanded: item.expanded,
        longestLabel: t("longest"),
        longestStartedAt: longestStart(item.chats, context),
        accessibilityLabel: t("section.workingLabel", { chats: chats(item.count) }),
      };
    case "delegated": {
      const summary = delegatedLine(item.host.children, t);
      return {
        kind: "delegated",
        hostId: item.host.key,
        summary,
        accessibilityLabel: t("delegated.label", { summary, title: item.host.row.title }),
        expanded: item.expanded,
      };
    }
    case "outside":
      return {
        kind: "outside",
        label: t("outside", { count: item.count }),
        actionLabel: t("outside.show"),
      };
    case "note":
      return { kind: "note", text: item.text };
    case "shelf": {
      const shelf = t(SHELF_TITLE[item.shelf]);
      return {
        kind: "shelf",
        shelf: item.shelf,
        label: t("shelf.counted", { shelf, count: item.count }),
        accessibilityLabel: t("shelf.label", { shelf, chats: chats(item.count) }),
        expanded: item.expanded,
      };
    }
    case "show-more":
      return { kind: "show-more", label: t("showMore", { count: item.remaining }) };
    case "archived":
      return {
        kind: "archived",
        label: t("shelf.counted", { shelf: t("archived"), count: item.count }),
        accessibilityLabel: t("shelf.label", { shelf: t("archived"), chats: chats(item.count) }),
      };
    case "add-project":
      return { kind: "add-project", label: t("addProject") };
  }
}
