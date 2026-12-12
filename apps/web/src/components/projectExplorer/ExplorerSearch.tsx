import type {
  EnvironmentId,
  WorkItemStateFilter,
  WorkItemSummary,
  ProjectId,
} from "@ryco/contracts";
import {
  EXPLORER_SEARCH_LIMIT,
  explorerSearchResults,
  explorerSearchNotice,
  planWorkItemSearch,
  type ExplorerRow,
  type ExplorerState,
  planExplorerSearch,
  type ExplorerSummary,
  type ExplorerSearchPlan,
} from "@ryco/shared/sourceControlSearch";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useMemo, useState } from "react";
import type { SourceControlQueryState } from "~/rpc/useSourceControl";
import { Button } from "../ui/button";

type Read<T> = SourceControlQueryState<ReadonlyArray<T>>;

function useExplorerSearchText(
  environmentId: EnvironmentId | null,
  scopeId: string | null,
  state: ExplorerState,
  text: string,
) {
  const query = text.trim();
  const [settledQuery] = useDebouncedValue(query, { wait: 200 });
  const [expanded, setExpanded] = useState<string | null>(null);
  const scope = JSON.stringify([environmentId, scopeId, state, query]);
  return { query, settledQuery, searchAll: expanded === scope, expand: () => setExpanded(scope) };
}

export function useWorkItemSearchPlan(
  list: Read<WorkItemSummary>,
  props: {
    environmentId: EnvironmentId | null;
    projectId: ProjectId | null;
    stateFilter: WorkItemStateFilter;
    query: string;
  },
) {
  const { environmentId, projectId, stateFilter: state } = props;
  const { query, settledQuery, searchAll, expand } = useExplorerSearchText(
    environmentId,
    projectId,
    state,
    props.query,
  );
  const plan = useMemo(
    () => planWorkItemSearch({ items: list.data ?? [], query, settledQuery, state, searchAll }),
    [list.data, query, searchAll, settledQuery, state],
  );
  return {
    plan,
    input: { environmentId, projectId, query, state, limit: EXPLORER_SEARCH_LIMIT },
    onSearchAll: plan.canSearchAll ? expand : null,
  };
}

export function useExplorerSearchPlan<
  T extends ExplorerSummary,
  State extends ExplorerSummary["state"] | "all",
>(
  list: Read<T>,
  props: {
    environmentId: EnvironmentId | null;
    cwd: string | null;
    stateFilter: State;
    query: string;
  },
) {
  const { environmentId, cwd, stateFilter: state } = props;
  const { query, settledQuery, searchAll, expand } = useExplorerSearchText(
    environmentId,
    cwd,
    state,
    props.query,
  );
  const plan = useMemo(
    () => planExplorerSearch({ items: list.data ?? [], query, settledQuery, state, searchAll }),
    [list.data, query, searchAll, settledQuery, state],
  );
  return {
    plan,
    input: {
      environmentId,
      cwd,
      query,
      state,
      limit: EXPLORER_SEARCH_LIMIT,
      enabled: plan.searchHost,
    },
    onSearchAll: plan.canSearchAll ? expand : null,
  };
}

export function useExplorerSearchResults<T extends ExplorerRow>(
  list: Read<T>,
  search: Read<T>,
  plan: ExplorerSearchPlan<T>,
  state: ExplorerState,
) {
  const items = useMemo(
    () => explorerSearchResults(plan, search.data, state),
    [plan, search.data, state],
  );
  const searching = plan.searchHost && search.isFetching;
  return {
    items,
    isLoading: plan.waiting || list.isLoading || (plan.searchHost && search.isLoading),
    error: list.error ?? (plan.searchHost ? search.error : null),
    isFetching: list.isFetching || searching,
    searching,
    notice: explorerSearchNotice(plan, search.data, state),
  };
}

export function ExplorerSearchScope(props: {
  onSearchAll: (() => void) | null;
  searching: boolean;
  notice: string | null;
}) {
  if (props.onSearchAll) {
    return (
      <Button
        type="button"
        className="mx-2 my-1"
        size="sm"
        variant="ghost"
        onClick={props.onSearchAll}
      >
        Search all results
      </Button>
    );
  }
  if (!props.searching && !props.notice) return null;
  return (
    <p role="status" className="px-4 py-2 text-muted-foreground text-xs">
      {props.searching ? "Searching all results…" : props.notice}
    </p>
  );
}
