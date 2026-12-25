import type { TopicValue } from "../../bridge/implement.ts";
import type { chatsContract } from "./contract.ts";
import { showMoreLabel } from "./model/inboxListModel.ts";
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
    ? action(UNPIN_TASK_ACTION_ID, "Unpin", "pin")
    : action(PIN_TASK_ACTION_ID, "Pin", "pin");
  const snooze = row.snoozedUntil
    ? action("unsnooze", "Unsnooze", "clock", row.canUnsnooze === true)
    : action(TOMORROW, "Snooze until tomorrow", "clock", row.canSnooze === true, "Snooze");
  const archive = action(ARCHIVE_TASK_ACTION_ID, "Archive", "archive", row.canArchive);
  const menu = [
    pin,
    snooze,
    row.attentionState === "settled"
      ? action("unsettle", "Move to Active", "check", canSettle)
      : action("settle", "Settle", "check", canSettle),
    row.hiddenByUser === true
      ? action("unhide", "Show in list", "eye", row.hideActionEnabled === true)
      : action("hide", "Hide", "eye", row.hideActionEnabled === true),
    archive,
    // Reads nothing from the machine, so it works offline too.
    action(COPY_TASK_ID_ACTION_ID, "Copy task ID", "copy"),
  ];
  const snoozes = snooze.id === TOMORROW && snooze.enabled;
  const snoozeTimes = snoozes
    ? buildInboxSnoozeMenuActions(row, presets).map(({ id, title }) => action(id, title, "clock"))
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

export interface RowContext {
  readonly presets: ReadonlyArray<InboxSnoozeMenuPreset>;
  readonly factsOf: (chat: HomeChat) => Omit<HomeRowFacts, "layout" | "nested">;
  /** Whether the machine answers `projectIcon` now. */
  readonly readsIcons: (environmentId: string) => boolean;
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

const chats = (count: number) => `${count} ${count === 1 ? "chat" : "chats"}`;
const SHELF_TITLE = { snoozed: "Snoozed", settled: "Settled", hidden: "Hidden" } as const;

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
      const facts = { ...context.factsOf(chat), layout, nested };
      const key = JSON.stringify([facts, place, presetsKey]);
      const known = written.get(item.key);
      if (known?.chat === chat && known.key === key) return known;
      const actions = rowActions(chat.row, context.presets);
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
        title: "Working",
        count: item.count,
        expanded: item.expanded,
        longestLabel: "longest",
        longestStartedAt: item.longest.startedAt,
        accessibilityLabel: `Working, ${chats(item.count)}`,
      };
    case "delegated": {
      const summary = delegatedLine(item.host.children);
      return {
        kind: "delegated",
        hostId: item.host.key,
        summary,
        accessibilityLabel: `${summary}, from ${item.host.row.title}`,
        expanded: item.expanded,
      };
    }
    case "outside":
      return {
        kind: "outside",
        label: `${item.count} more ${item.count === 1 ? "waits" : "wait"} outside this filter`,
        actionLabel: "Show",
      };
    case "note":
      return { kind: "note", text: item.text };
    case "shelf": {
      const title = SHELF_TITLE[item.shelf];
      return {
        kind: "shelf",
        shelf: item.shelf,
        label: `${title} ${item.count}`,
        accessibilityLabel: `${title}, ${chats(item.count)}`,
        expanded: item.expanded,
      };
    }
    case "show-more":
      return { kind: "show-more", label: showMoreLabel(item.remaining) };
    case "archived":
      return {
        kind: "archived",
        label: `Archived ${item.count}`,
        accessibilityLabel: `Archived, ${chats(item.count)}`,
      };
    case "add-project":
      return { kind: "add-project", label: "Add project" };
  }
}
