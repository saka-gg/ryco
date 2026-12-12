import type { WorkItemStateFilter, WorkItemSummary } from "@ryco/contracts";

/** What the search reads from a row; issues and change requests both have it. */
export interface SourceControlSearchable {
  readonly number: number;
  readonly title: string;
}

/**
 * Narrows already-read issue or change request rows to a typed query, best
 * match first: a number (or its prefix), then a title prefix, then a title
 * substring; ties go to the shorter title. An empty query keeps every row.
 */
export function searchSourceControlSummaries<T extends SourceControlSearchable>(
  items: ReadonlyArray<T>,
  query: string,
): ReadonlyArray<T> {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return items;

  const scored = items.flatMap((item) => {
    const title = item.title.toLowerCase();
    const number = String(item.number);
    if (number === q || number.startsWith(q)) return [{ item, score: 0 }];
    if (title.startsWith(q)) return [{ item, score: 1 }];
    if (title.includes(q)) return [{ item, score: 2 }];
    return [];
  });

  scored.sort((a, b) => a.score - b.score || a.item.title.length - b.item.title.length);
  return scored.map((s) => s.item);
}

export const EXPLORER_SEARCH_LIMIT = 50;

export interface ExplorerSummary extends SourceControlSearchable {
  readonly provider: string;
  readonly state: "open" | "closed" | "merged";
}

export type ExplorerRow = ExplorerSummary | WorkItemSummary;
export type ExplorerState = ExplorerSummary["state"] | WorkItemStateFilter;

export interface ExplorerSearchPlan<T extends ExplorerRow> {
  readonly local: ReadonlyArray<T>;
  readonly searchHost: boolean;
  readonly canSearchAll: boolean;
  readonly waiting: boolean;
}

interface SearchText {
  readonly query: string;
  readonly settledQuery: string;
  readonly searchAll?: boolean;
}

/** Never display a reply for the previous text during the debounce interval. */
function searchPlan<T extends ExplorerRow>(
  local: ReadonlyArray<T>,
  input: SearchText,
): ExplorerSearchPlan<T> {
  const query = input.query.trim();
  const settled = query.length > 0 && query === input.settledQuery.trim();
  const automatic = query.length >= 2 && local.length === 0;
  const searchHost = settled && (automatic || input.searchAll === true);
  return {
    local,
    searchHost,
    canSearchAll: settled && !searchHost,
    waiting: automatic && !settled,
  };
}

function matchesState(row: ExplorerRow, state: ExplorerState): boolean {
  if (state === "all" || row.state === state) return true;
  if ("number" in row) return false;
  // Match JiraWorkItemService's statusCategory clauses. In progress is open.
  if (state === "open") return row.state === "in_progress";
  return (
    (state === "done" || state === "closed") && (row.state === "done" || row.state === "closed")
  );
}

function inState<T extends ExplorerRow>(
  items: ReadonlyArray<T>,
  state: ExplorerState = "all",
): ReadonlyArray<T> {
  return state === "all" ? items : items.filter((row) => matchesState(row, state));
}

export function planExplorerSearch<T extends ExplorerSummary>(
  input: SearchText & {
    readonly items: ReadonlyArray<T>;
    readonly state?: ExplorerSummary["state"] | "all";
  },
): ExplorerSearchPlan<T> {
  return searchPlan(
    searchSourceControlSummaries(inState(input.items, input.state), input.query),
    input,
  );
}

/** The rows already read whose key, title or type contains the query. */
export function filterWorkItems(
  items: ReadonlyArray<WorkItemSummary>,
  query: string,
): ReadonlyArray<WorkItemSummary> {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return items;
  return items.filter(
    (item) =>
      item.key.toLowerCase().includes(needle) ||
      item.title.toLowerCase().includes(needle) ||
      (item.issueType?.toLowerCase().includes(needle) ?? false),
  );
}

export function planWorkItemSearch(
  input: SearchText & {
    readonly items: ReadonlyArray<WorkItemSummary>;
    readonly state?: WorkItemStateFilter;
  },
): ExplorerSearchPlan<WorkItemSummary> {
  return searchPlan(filterWorkItems(inState(input.items, input.state), input.query), input);
}

function explorerRowKey(row: ExplorerRow): string {
  return `${row.provider}:${"number" in row ? row.number : row.key}`;
}

/**
 * Keep local number/title matches, including on failure. A host may match body
 * text too. Its newer rows win, but old nodes can ignore the state filter.
 */
export function explorerSearchResults<T extends ExplorerRow>(
  plan: ExplorerSearchPlan<T>,
  remote: ReadonlyArray<T> | null | undefined,
  state: ExplorerState,
): ReadonlyArray<T> {
  if (!plan.searchHost || !remote?.length) return plan.local;
  const rows = new Map<string, T>();
  for (const row of plan.local) rows.set(explorerRowKey(row), row);
  for (const row of remote) {
    const key = explorerRowKey(row);
    if (matchesState(row, state)) rows.set(key, row);
    else rows.delete(key);
  }
  return [...rows.values()];
}

export function explorerSearchNotice(
  plan: ExplorerSearchPlan<ExplorerRow>,
  remote: ReadonlyArray<ExplorerRow> | null,
  state: ExplorerState,
): string | null {
  if (!plan.searchHost || !remote) return null;
  if (remote.some((row) => !matchesState(row, state))) {
    return "The server returned other states. Some matches may be missing.";
  }
  return remote.length >= EXPLORER_SEARCH_LIMIT
    ? `Showing up to ${EXPLORER_SEARCH_LIMIT} server matches. Refine your search to see others.`
    : null;
}
