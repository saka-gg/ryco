import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { mobileProjectWorkItemsMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectWorkItems";
import type {
  AtlassianProjectLink,
  ChangeRequestState,
  WorkItemDetail,
  WorkItemState,
  WorkItemStateFilter,
  WorkItemSummary,
  WorkItemTransition,
} from "@ryco/contracts";
import { epochMillis } from "@ryco/shared/changeRequestChecks";

import { splitVisible } from "../projectExplorer/model.ts";

const english = sourceTranslator(mobileProjectWorkItemsMessages);

/**
 * A project's Jira work items on the phone, as the web's Jira tab reads them:
 * only for a project linked to Jira projects, one list per state, narrowed on
 * the device as the reader types and searched on the host on request or if
 * nothing read matches. React-free.
 */

export function stateOptions(t = english): ReadonlyArray<{
  readonly value: Exclude<WorkItemStateFilter, "closed">;
  readonly label: string;
}> {
  return (["open", "in_progress", "done", "all"] as const).map((value) => ({
    value,
    label: t(`state.${value}`),
  }));
}

export const WORK_ITEM_STATE_OPTIONS = stateOptions();

function stateLabel(item: WorkItemSummary, t: typeof english) {
  return item.stateName?.trim() || t(`state.${item.state}`);
}

/** The web's Jira tab reads the same amounts. */
export const WORK_ITEM_LIST_LIMIT = 100;
const WORK_ITEM_ROW_LABELS = 3;

/** Work items are read only for a project linked to a Jira connection and at least one Jira project. */
export function isJiraConfigured(link: AtlassianProjectLink | null): boolean {
  return link !== null && link.jiraConnectionId !== null && link.jiraProjectKeys.length > 0;
}

export { filterWorkItems, planWorkItemSearch } from "@ryco/shared/sourceControlSearch";

export type WorkItemTone = "open" | "progress" | "done" | "closed" | "unknown";

export function workItemTone(state: WorkItemState): WorkItemTone {
  switch (state) {
    case "open":
      return "open";
    case "in_progress":
      return "progress";
    case "done":
      return "done";
    case "closed":
      return "closed";
    case "unknown":
      return "unknown";
  }
}

export interface WorkItemRow {
  readonly key: string;
  readonly title: string;
  readonly stateLabel: string;
  readonly tone: WorkItemTone;
  readonly issueType: string | null;
  readonly priority: string | null;
  readonly assignee: string | null;
  readonly labels: ReadonlyArray<string>;
  readonly moreLabels: number;
  readonly updatedAtMs: number | null;
}

/** Expo passes this directly to Array.map. */
export function workItemRow(item: WorkItemSummary): WorkItemRow {
  return translatedWorkItemRow(item, english);
}
export function translatedWorkItemRow(item: WorkItemSummary, t: typeof english): WorkItemRow {
  const { shown, more } = splitVisible(item.labels ?? [], WORK_ITEM_ROW_LABELS);
  return {
    key: item.key,
    title: item.title,
    stateLabel: stateLabel(item, t),
    tone: workItemTone(item.state),
    issueType: item.issueType ?? null,
    priority: item.priorityDetail?.name ?? item.priority ?? null,
    assignee: item.assignee,
    labels: shown,
    moreLabels: more,
    updatedAtMs: epochMillis(item.updatedAt),
  };
}

// ── One work item ────────────────────────────────────────────────────

export interface WorkItemField {
  readonly label: string;
  readonly value: string;
}

export interface WorkItemCommentRow {
  readonly key: string;
  readonly author: string;
  readonly body: string;
  readonly atMs: number | null;
}

export interface WorkItemLinkedChange {
  readonly key: string;
  readonly number: number;
  readonly title: string;
  readonly state: ChangeRequestState;
  readonly url: string;
}

export interface WorkItemDetailView {
  readonly key: string;
  readonly title: string;
  readonly stateLabel: string;
  readonly tone: WorkItemTone;
  readonly url: string;
  readonly fields: ReadonlyArray<WorkItemField>;
  readonly labels: ReadonlyArray<string>;
  /** Null when the item has no description. */
  readonly description: string | null;
  readonly comments: ReadonlyArray<WorkItemCommentRow>;
  readonly transitions: ReadonlyArray<WorkItemTransition>;
  readonly linkedChanges: ReadonlyArray<WorkItemLinkedChange>;
  readonly truncated: boolean;
}

function field(label: string, value: string | null | undefined): ReadonlyArray<WorkItemField> {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? [{ label, value: trimmed }] : [];
}

export function deriveWorkItemDetail(detail: WorkItemDetail, t = english): WorkItemDetailView {
  const description = detail.description.trim();
  return {
    key: detail.key,
    title: detail.title,
    stateLabel: stateLabel(detail, t),
    tone: workItemTone(detail.state),
    url: detail.url,
    fields: [
      ...field(t("field.type"), detail.issueType),
      ...field(t("field.priority"), detail.priorityDetail?.name ?? detail.priority),
      ...field(t("field.assignee"), detail.assignee ?? t("field.unassigned")),
      ...field(t("field.reporter"), detail.reporter),
      ...field(t("field.parent"), detail.parentKey ?? detail.epicKey),
      ...field(t("field.start"), detail.startDate),
      ...field(t("field.due"), detail.dueDate),
    ],
    labels: detail.labels ?? [],
    description: description.length > 0 ? detail.description : null,
    comments: detail.comments.map((comment, index) => ({
      key: comment.id ?? `comment-${index}`,
      author: comment.author,
      body: comment.body,
      atMs: epochMillis(comment.createdAt),
    })),
    transitions: detail.transitions,
    linkedChanges: detail.linkedChangeRequests.map((change) => ({
      key: `${change.provider}:${change.number}`,
      number: change.number,
      title: change.title,
      state: change.state,
      url: change.url,
    })),
    truncated: detail.truncated,
  };
}

/** "Move to Done": a transition named after its target says so once. */
export function transitionLabel(transition: WorkItemTransition): string {
  const target = transition.toStateName?.trim();
  if (!target || target.toLowerCase() === transition.name.trim().toLowerCase()) {
    return transition.name;
  }
  return `${transition.name} → ${target}`;
}

export type WorkItemDetailItem =
  | { readonly kind: "description"; readonly key: string; readonly body: string }
  | {
      readonly kind: "section";
      readonly key: string;
      readonly title: string;
      readonly detail: string;
    }
  | { readonly kind: "linked"; readonly key: string; readonly change: WorkItemLinkedChange }
  | { readonly kind: "comment"; readonly key: string; readonly row: WorkItemCommentRow }
  | { readonly kind: "note"; readonly key: string; readonly text: string };

/** The work item screen's rows under its header: description, linked changes, comments. */
export function deriveWorkItemDetailItems(
  view: WorkItemDetailView | null,
  t = english,
): ReadonlyArray<WorkItemDetailItem> {
  if (view === null) return [];
  const items: Array<WorkItemDetailItem> = [];
  if (view.description !== null) {
    items.push({ kind: "description", key: "description", body: view.description });
  }
  if (view.linkedChanges.length > 0) {
    items.push({
      kind: "section",
      key: "linked",
      title: t("linked"),
      detail: String(view.linkedChanges.length),
    });
    for (const change of view.linkedChanges) {
      items.push({ kind: "linked", key: `l:${change.key}`, change });
    }
  }
  items.push({
    kind: "section",
    key: "comments",
    title: t("comments"),
    detail: String(view.comments.length),
  });
  for (const row of view.comments) items.push({ kind: "comment", key: `c:${row.key}`, row });
  if (view.comments.length === 0) {
    items.push({ kind: "note", key: "no-comments", text: t("noComments") });
  }
  if (view.truncated) {
    items.push({
      kind: "note",
      key: "truncated",
      text: t("truncated"),
    });
  }
  return items;
}

/** Route and RPC keys use Jira's uppercase spelling. */
export function normalizeWorkItemKey(input: string | null): string | null {
  const key = input?.trim().toUpperCase();
  return key && /^[A-Z][A-Z0-9_]*-\d+$/u.test(key) ? key : null;
}

/** Links from a work item may open a web page. Never follow a deep link into another app. */
export function workItemWebUrl(input: string): string | null {
  if (!/^https?:\/\//iu.test(input)) return null;
  try {
    const url = new URL(input);
    return url.hostname && !url.username && !url.password ? input : null;
  } catch {
    return null;
  }
}
