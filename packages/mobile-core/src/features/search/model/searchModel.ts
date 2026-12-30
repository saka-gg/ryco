import type { EnvironmentId, MessageId, ProjectId, ThreadId } from "@ryco/contracts";

// Global search: one field across chats, message text, pull requests and
// tasks. Each kind of thing is a scope, served by a search source
// (`../sources.ts`). Pure, so scopes, grouping and limits are testable.

/** Everything a source can find, in the order Search lists them. */
export const SEARCH_SCOPES = ["chats", "messages", "pullRequests", "tasks"] as const;

export type SearchScope = (typeof SEARCH_SCOPES)[number];

/** The chip that searches every scope at once. */
export type SearchScopeFilter = "everything" | SearchScope;

export const SEARCH_SCOPE_CHIP_LABELS: Readonly<Record<SearchScopeFilter, string>> = {
  everything: "Everything",
  chats: "Chats",
  messages: "Messages",
  pullRequests: "PRs",
  tasks: "Tasks",
};

/** The heading over a scope's results. */
export const SEARCH_SCOPE_TITLES: Readonly<Record<SearchScope, string>> = {
  chats: "Chats",
  messages: "In messages",
  pullRequests: "Pull requests",
  tasks: "Tasks",
};

/** The scopes some source serves. Search shows a chip for each. */
export const AVAILABLE_SEARCH_SCOPES: ReadonlySet<SearchScope> = new Set(SEARCH_SCOPES);

/** Under Everything each scope shows its first few results and offers the rest. */
export const SEARCH_EVERYTHING_RESULTS_PER_SCOPE = 3;

/** Where a result leads, as the app's links name it. */
export type SearchResultRoute =
  | {
      readonly name: "Thread";
      readonly params: {
        readonly environmentId: EnvironmentId;
        readonly threadId: ThreadId;
        /** The matched message, which the chat opens at. */
        readonly messageId?: MessageId;
      };
    }
  | {
      readonly name: "TaskDetail";
      readonly params: { readonly environmentId: EnvironmentId; readonly taskId: string };
    }
  | {
      readonly name: "ProjectPullRequest";
      readonly params: {
        readonly environmentId: EnvironmentId;
        readonly projectId: ProjectId;
        readonly number: string;
      };
    };

/** SF Symbols. */
export type SearchIcon =
  | "arrow.triangle.pull"
  | "bubble.left"
  | "checklist"
  | "checkmark.circle"
  | "exclamationmark.bubble"
  | "text.bubble";

/** One thing a search found. */
export interface SearchResult {
  /** Unique within its scope. */
  readonly key: string;
  readonly scope: SearchScope;
  readonly icon: SearchIcon;
  /** The query's words are highlighted in the title and the snippet. */
  readonly title: string;
  /** Where it lives: "web · needs approval", "saka-gg/ryco · merged". */
  readonly detail?: string;
  /** Matched text from inside it, such as a message. */
  readonly snippet?: string;
  /** A short trailing note: an age, a due day. */
  readonly trailing?: string;
  readonly accessibilityLabel: string;
  readonly route: SearchResultRoute;
  /** A temporary chat, or a message of one. */
  readonly temporary?: true;
  /** The thread woke from snooze then: opening it counts as having seen that. */
  readonly wokeAt?: string;
}

/** What one scope found for the current query. */
export interface SearchGroup {
  readonly scope: SearchScope;
  readonly results: ReadonlyArray<SearchResult>;
  /** The source is still asking (a node search in flight). */
  readonly loading: boolean;
  readonly notice?: {
    readonly savedAt: number | null;
    readonly message: string;
    readonly retry?: () => void;
  };
}

export interface SearchSection {
  readonly scope: SearchScope;
  readonly title: string;
  readonly results: ReadonlyArray<SearchResult>;
  /** Results left out under Everything; the section offers to show them. */
  readonly hiddenCount: number;
  readonly loading: boolean;
}

/** The scope chips: Everything, then every scope a source serves, in scope order. */
export function searchScopeChips(
  available: ReadonlySet<SearchScope>,
): ReadonlyArray<SearchScopeFilter> {
  return ["everything", ...SEARCH_SCOPES.filter((scope) => available.has(scope))];
}

/** The scopes a chip searches. */
export function scopesForFilter(
  filter: SearchScopeFilter,
  available: ReadonlySet<SearchScope>,
): ReadonlySet<SearchScope> {
  if (filter === "everything") return available;
  return available.has(filter) ? new Set([filter]) : new Set();
}

/** The query a source should run for what the person typed, or null for none yet. */
export function searchQueryOf(text: string): string | null {
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * The sections Search lists: scope order, empty scopes left out unless they
 * are still loading. Everything trims each scope to its first few results.
 */
export function buildSearchSections(
  groups: ReadonlyArray<SearchGroup>,
  filter: SearchScopeFilter,
): ReadonlyArray<SearchSection> {
  const byScope = new Map(groups.map((group) => [group.scope, group] as const));
  const sections: SearchSection[] = [];
  for (const scope of SEARCH_SCOPES) {
    const group = byScope.get(scope);
    if (group === undefined) continue;
    if (filter !== "everything" && filter !== scope) continue;
    if (group.results.length === 0 && !group.loading) continue;
    const limit =
      filter === "everything" ? SEARCH_EVERYTHING_RESULTS_PER_SCOPE : group.results.length;
    sections.push({
      scope,
      title: SEARCH_SCOPE_TITLES[scope],
      results: group.results.slice(0, limit),
      hiddenCount: Math.max(0, group.results.length - limit),
      loading: group.loading,
    });
  }
  return sections;
}

/**
 * Whether Search's sources are mounted: from the first query on, and for the
 * rest of the visit. Until then the screen is only its field and chips, so
 * opening it never waits on every machine's threads, tasks or the PRs host.
 */
export function searchSourcesLive(live: boolean, query: string | null): boolean {
  return live || query !== null;
}

export type SearchEmptyState = "prompt" | "searching" | "no-results" | null;

/** What Search shows when it has no results to list. */
export function searchEmptyState(input: {
  readonly query: string | null;
  readonly sections: ReadonlyArray<SearchSection>;
}): SearchEmptyState {
  if (input.query === null) return "prompt";
  if (input.sections.some((section) => section.results.length > 0)) return null;
  return input.sections.some((section) => section.loading) ? "searching" : "no-results";
}

export const SEARCH_COPY = {
  placeholder: "Search",
  fieldLabel: "Search chats, messages, pull requests and tasks",
  scopesLabel: "Search in",
  repositoriesLabel: "PR repositories",
  searching: "Searching",
  retry: "Retry",
  prompt: {
    title: "Search Ryco",
    detail: "Find chats, words inside their messages, pull requests and tasks.",
  },
} as const;

/** Which repositories the PRs scope searches once it is chosen. */
export const SEARCH_REPOSITORY_CHIPS = [
  { key: "selected", label: "Selected repository" },
  { key: "all", label: "All repositories" },
] as const;

/** The button under a section Everything trimmed; null when it lists all it has. */
export function searchShowAllLabel(section: SearchSection): string | null {
  return section.hiddenCount > 0
    ? `Show all ${section.results.length + section.hiddenCount}`
    : null;
}

/** A matched message as a result shows it. */
export const searchSnippetText = (snippet: string) => `\u201c${snippet}\u201d`;

/** The words for "no-results". `partial`: some repositories may not have been searched. */
export function searchNoResultsCopy(input: {
  readonly query: string | null;
  readonly filter: SearchScopeFilter;
  readonly partial: boolean;
}): { readonly title: string; readonly detail: string } {
  if (input.partial) {
    return {
      title: "No matches in available results",
      detail: "Some repositories may still have matching pull requests.",
    };
  }
  const scope =
    input.filter === "everything" ? "" : ` in ${SEARCH_SCOPE_CHIP_LABELS[input.filter]}`;
  return { title: "No results", detail: `Nothing matches \u201c${input.query}\u201d${scope}.` };
}

/**
 * What the PRs scope says of its answer, over the results: under Everything only
 * beside pull requests that were found, and naming the scope.
 */
export function searchNotice(input: {
  readonly query: string | null;
  readonly filter: SearchScopeFilter;
  readonly groups: ReadonlyArray<SearchGroup>;
}): SearchGroup["notice"] {
  const { query, filter, groups } = input;
  if (query === null) return undefined;
  const notice = groups.find(
    (group) =>
      group.scope === "pullRequests" && (filter === "pullRequests" || group.results.length > 0),
  )?.notice;
  return notice && filter === "everything"
    ? { ...notice, message: `Pull requests · ${notice.message}` }
    : notice;
}
