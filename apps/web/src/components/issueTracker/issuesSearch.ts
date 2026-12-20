import type { IssueTrackerKind, WorkItemStateFilter } from "@ryco/contracts";
import { ISSUE_TRACKER_LABELS } from "@ryco/client-runtime/state/issues/labels";

/**
 * URL state for `/issues`: everything that decides what the page shows, so a
 * reload, back/forward or a shared link opens the same list and issue. Saved
 * views are named copies of these fields (`issueViews`).
 */
export interface IssuesSearch {
  readonly env?: string | undefined;
  readonly project?: string | undefined;
  readonly tracker?: IssueTrackerKind | undefined;
  readonly state?: WorkItemStateFilter | undefined;
  readonly q?: string | undefined;
  readonly assignee?: string | undefined;
  /** `true` shows only rows nobody is assigned to; ignored with `assignee`. */
  readonly unassigned?: boolean | undefined;
  readonly label?: string | undefined;
  readonly scope?: string | undefined;
  /** The open issue, as `issueRefKey` writes it (`linear:ENG-12`). */
  readonly issue?: string | undefined;
}

/** The fields a saved view keeps: the list's filters, not the open issue or the project. */
export type IssuesFilterSearch = Omit<IssuesSearch, "env" | "project" | "issue">;

const STATES: ReadonlySet<string> = new Set(["open", "in_progress", "done", "closed", "all"]);
const MAX_TEXT = 200;
const MAX_ID = 256;

function text(value: unknown, max = MAX_TEXT): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : undefined;
}

export const DEFAULT_ISSUE_STATE: WorkItemStateFilter = "open";

export function parseIssuesSearch(raw: Record<string, unknown>): IssuesSearch {
  const tracker = text(raw.tracker);
  const state = text(raw.state);
  const search: Record<string, unknown> = {
    env: text(raw.env, MAX_ID),
    project: text(raw.project, MAX_ID),
    tracker: tracker && tracker in ISSUE_TRACKER_LABELS ? tracker : undefined,
    state: state && STATES.has(state) && state !== DEFAULT_ISSUE_STATE ? state : undefined,
    q: text(raw.q),
    assignee: text(raw.assignee),
    unassigned: raw.unassigned === true || raw.unassigned === "true" ? true : undefined,
    label: text(raw.label),
    scope: text(raw.scope),
    issue: text(raw.issue, MAX_ID),
  };
  return Object.fromEntries(
    Object.entries(search).filter(([, value]) => value !== undefined),
  ) as IssuesSearch;
}

/** `search` without empty fields, so the URL stays short. */
export function compactIssuesSearch(search: IssuesSearch): IssuesSearch {
  return parseIssuesSearch(search as Record<string, unknown>);
}
