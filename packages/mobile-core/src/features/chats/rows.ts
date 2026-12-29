import type { TopicValue } from "../../bridge/implement.ts";
import { relativeTime } from "../../model/relativeTime.ts";
import type { chatsContract } from "./contract.ts";
import { type InboxListItem, showMoreLabel } from "./model/inboxListModel.ts";
import type { InboxThreadRow } from "./model/inboxModel.ts";
import {
  ARCHIVE_TASK_ACTION_ID,
  buildInboxRowMenuActions,
  buildInboxSnoozeMenuActions,
  inboxRowResetKey,
  type InboxRowMenuAction,
  inboxRowSwipes,
  type InboxSnoozeMenuPreset,
  PIN_TASK_ACTION_ID,
  UNPIN_TASK_ACTION_ID,
} from "./model/inboxRowActions.ts";
import { inboxRowDismisses } from "./model/inboxRowCommand.ts";
import { inboxRowText } from "./model/inboxRowText.ts";
import {
  type ProjectListRow,
  projectMachineShowsStatus,
  projectMachineStatusLabel,
  projectRowAccessibilityLabel,
  projectRowCounts,
} from "./model/projectsModel.ts";
import type { MachineFactsOf } from "./sources.ts";

type ListTopic = (typeof chatsContract)["topics"]["list"];
type ListValue = TopicValue<ListTopic>;
export type WireRow = ListValue["lists"]["rows"][number];
export type WireProject = ListValue["lists"]["projects"][number];
export type WireActions = ListValue["state"]["actionSets"][number];

const wireAction = ({ id, title, attributes }: InboxRowMenuAction) => ({
  id,
  title,
  enabled: !attributes.disabled,
  dismisses: inboxRowDismisses(id),
});

/** The menu and swipes a row offers now, named by what they hold so rows can share them. */
export function rowActions(
  row: InboxThreadRow,
  presets: ReadonlyArray<InboxSnoozeMenuPreset>,
): WireActions {
  const menu = buildInboxRowMenuActions(row, presets).map(wireAction);
  const swipes = inboxRowSwipes(row);
  const find = (id: string) => menu.find((action) => action.id === id)!;
  return {
    id: menu.map(({ id, enabled }) => `${id}${enabled ? "" : "-"}`).join(" "),
    menu,
    snooze: swipes.snooze ? buildInboxSnoozeMenuActions(row, presets).map(wireAction) : [],
    archive: swipes.archive ? find(ARCHIVE_TASK_ACTION_ID) : null,
    pin: find(row.pinned ? UNPIN_TASK_ACTION_ID : PIN_TASK_ACTION_ID),
    pinned: row.pinned,
  };
}

type MachineKind = ReturnType<MachineFactsOf>["kind"];

export interface RowContext {
  readonly presets: ReadonlyArray<InboxSnoozeMenuPreset>;
  readonly factsOf: MachineFactsOf;
  /** Whether the machine answers `projectIcon` now. */
  readonly readsIcons: (environmentId: string) => boolean;
}

/** What a chat's row shows beyond the inbox row itself. */
interface ChatFacts {
  readonly nested: boolean;
  readonly actionsId: string;
  readonly timeLabel: string;
  readonly machineKind: MachineKind;
  readonly iconReadable: boolean;
}

function wireChat(
  row: InboxThreadRow,
  { nested, actionsId, timeLabel, machineKind, iconReadable }: ChatFacts,
): WireRow {
  const text = inboxRowText(row, { showParent: !nested });
  return {
    id: row.key,
    content: {
      kind: "chat",
      environmentId: row.environmentId,
      threadId: row.threadId,
      nested,
      actionsId,
      resetKey: inboxRowResetKey(row),
      title: row.title,
      timeLabel,
      state: row.state,
      status: text.status,
      woke: row.woke === true,
      parentTitle: text.parentTitle,
      roleLabel: row.roleLabel,
      queue:
        row.followUpQueue === null
          ? null
          : { label: row.followUpQueue.label, held: row.followUpQueue.held },
      snoozed: text.snoozed,
      projectLabel: row.projectLabel,
      projectIcon:
        row.isChat || row.project === null
          ? null
          : {
              environmentId: row.environmentId,
              projectId: row.project.id,
              revision: row.project.customAvatarContentHash ?? null,
              readable: iconReadable,
            },
      changeRequest: row.changeRequest,
      providerDriver: row.providerDriver,
      workspace: row.isChat ? "folder" : row.isWorktree ? "worktree" : "original",
      workspaceLabel: row.worktreeLabel,
      machineKind,
      machineLabel: row.nodeLabel,
      accessibilityLabel: text.accessibilityLabel,
    },
  };
}

/**
 * Writes the list's items as rows, with the action sets they name. A chat keeps
 * its row object while nothing it shows changed, so a live event costs only the
 * rows it touched.
 */
export function createRowWriter() {
  let written = new Map<string, { row: InboxThreadRow; facts: string; wire: WireRow }>();

  return (
    items: ReadonlyArray<InboxListItem>,
    context: RowContext,
  ): { readonly rows: ReadonlyArray<WireRow>; readonly actionSets: ReadonlyArray<WireActions> } => {
    const next: typeof written = new Map();
    const actionSets = new Map<string, WireActions>();
    const chat = (row: InboxThreadRow, nested: boolean): WireRow => {
      const actions = rowActions(row, context.presets);
      actionSets.set(actions.id, actions);
      const facts: ChatFacts = {
        nested,
        actionsId: actions.id,
        timeLabel: relativeTime(row.updatedAt),
        machineKind: context.factsOf(row.environmentId, row.nodeLabel).kind,
        iconReadable: context.readsIcons(row.environmentId),
      };
      const key = JSON.stringify(facts);
      const known = written.get(row.key);
      const wire = known?.row === row && known.facts === key ? known.wire : wireChat(row, facts);
      next.set(row.key, { row, facts: key, wire });
      return wire;
    };
    const rows = items.map((item): WireRow => {
      const id = item.key;
      switch (item.kind) {
        case "section": {
          const { sectionKey, title, count, expanded } = item;
          return sectionKey === "snoozed" || sectionKey === "settled" || sectionKey === "hidden"
            ? { id, content: { kind: "shelf", shelf: sectionKey, title, count, expanded } }
            : { id, content: { kind: "section", title, count, pinned: sectionKey === "pinned" } };
        }
        case "delegated-group":
          return {
            id,
            content: {
              kind: "delegated",
              hostId: item.hostKey,
              summary: item.summary,
              accessibilityLabel: `${item.summary}, from ${item.hostTitle}`,
              expanded: item.expanded,
            },
          };
        case "show-more":
          return { id, content: { kind: "show-more", label: showMoreLabel(item.remaining) } };
        case "thread":
          return chat(item.row, item.nested === true);
        case "work-group":
        case "work-group-more":
          // `list.ts` asks for no groups.
          throw new Error("This list shows no work groups.");
      }
    });
    written = next;
    return { rows, actionSets: [...actionSets.values()] };
  };
}

export function wireProject(row: ProjectListRow, context: RowContext): WireProject {
  const { environmentId, projectId } = row.open;
  return {
    id: row.key,
    icon: {
      environmentId,
      projectId,
      revision: row.customAvatarContentHash,
      readable: context.readsIcons(environmentId),
    },
    title: row.title,
    path: row.path,
    ...projectRowCounts(row),
    machines: row.machines.map((machine) => ({
      id: machine.environmentId,
      label: machine.label,
      kind: context.factsOf(machine.environmentId, machine.label).kind,
      notes: [
        ...(projectMachineShowsStatus(machine) ? [projectMachineStatusLabel(machine)] : []),
        ...(machine.role === "viewer" ? ["Viewer"] : []),
      ],
    })),
    accessibilityLabel: projectRowAccessibilityLabel(row),
  };
}
