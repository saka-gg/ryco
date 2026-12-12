import type { ChangeRequest, EnvironmentId } from "@ryco/contracts";
import { SearchIcon, RotateCwIcon } from "lucide-react";
import { useCallback, useMemo, type RefObject } from "react";
import {
  invalidateSourceControlChangeRequestLists,
  useSourceControlChangeRequestList,
  useSourceControlChangeRequestSearch,
} from "~/rpc/useSourceControl";
import {
  ExplorerSearchScope,
  useExplorerSearchPlan,
  useExplorerSearchResults,
} from "./ExplorerSearch";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { cn } from "~/lib/utils";
import { useSettings } from "~/hooks/useSettings";
import { resolveSourceControlRefreshDelay } from "~/rpc/sourceControlRefreshPolicy";
import { PullRequestList } from "./PullRequestList";
import { getPrCheckStatusFromChangeRequest, shouldRefreshPrCheckStatus } from "./prCheckStatus";
import {
  ChangeRequestStateFilterButtons,
  type ChangeRequestStateFilter,
} from "./StateFilterButtons";
import { usePrCheckPassNotifications } from "./usePrCheckPassNotifications";
import { errorMessage } from "~/lib/errorMessage";

interface PullRequestsTabProps {
  environmentId: EnvironmentId | null;
  cwd: string | null;
  searchInputRef: RefObject<HTMLInputElement | null>;
  query: string;
  onQueryChange: (value: string) => void;
  selectedKey?: string | null;
  stateFilter: ChangeRequestStateFilter;
  onStateFilterChange: (state: ChangeRequestStateFilter) => void;
  onSelect: (changeRequest: ChangeRequest) => void;
  density?: "default" | "compact";
}

export function PullRequestsTab(props: PullRequestsTabProps) {
  const sourceControlRefreshMode = useSettings((settings) => settings.sourceControlRefreshMode);

  const resolveListIntervalMs = useCallback(
    (data: ReadonlyArray<ChangeRequest> | null): number | false => {
      const hasActiveChecks =
        data?.some((pr) => shouldRefreshPrCheckStatus(getPrCheckStatusFromChangeRequest(pr))) ??
        false;
      return resolveSourceControlRefreshDelay({
        mode: sourceControlRefreshMode,
        phase: hasActiveChecks ? "active" : "settled",
      });
    },
    [sourceControlRefreshMode],
  );

  const listQuery = useSourceControlChangeRequestList(
    {
      environmentId: props.environmentId,
      cwd: props.cwd,
      state: props.stateFilter,
      limit: 100,
    },
    resolveListIntervalMs,
  );

  const { plan, input, onSearchAll } = useExplorerSearchPlan(listQuery, props);
  const serverSearchQuery = useSourceControlChangeRequestSearch(input);
  const { items, isLoading, error, isFetching, searching, notice } = useExplorerSearchResults(
    listQuery,
    serverSearchQuery,
    plan,
    props.stateFilter,
  );

  const notificationTargets = useMemo(
    () =>
      items.map((pr) => ({
        environmentId: props.environmentId,
        cwd: props.cwd,
        provider: pr.provider,
        number: pr.number,
        title: pr.title,
        url: pr.url,
        status: getPrCheckStatusFromChangeRequest(pr),
      })),
    [items, props.cwd, props.environmentId],
  );

  usePrCheckPassNotifications(notificationTargets);

  const refreshPullRequests = useCallback(() => {
    if (props.environmentId === null || props.cwd === null) {
      return;
    }
    invalidateSourceControlChangeRequestLists({
      environmentId: props.environmentId,
      cwd: props.cwd,
    });
  }, [props.environmentId, props.cwd]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        className={cn(
          "flex items-center gap-2 border-border/60 border-b",
          props.density === "compact" ? "px-2 py-1.5" : "px-4 py-2.5",
        )}
      >
        <div className="relative flex-1">
          <SearchIcon className="-translate-y-1/2 absolute top-1/2 left-2 size-3.5 text-muted-foreground" />
          <Input
            ref={props.searchInputRef}
            value={props.query}
            onChange={(event) => props.onQueryChange(event.target.value)}
            placeholder="Search pull requests by title or number…"
            className="h-8 pl-7 text-sm"
          />
        </div>
        <ChangeRequestStateFilterButtons
          value={props.stateFilter}
          onChange={props.onStateFilterChange}
        />
        <Button
          type="button"
          size="icon"
          variant="ghost"
          onClick={refreshPullRequests}
          disabled={isFetching}
          aria-label="Refresh"
        >
          <RotateCwIcon className={isFetching ? "size-3.5 animate-spin" : "size-3.5"} />
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <ExplorerSearchScope onSearchAll={onSearchAll} searching={searching} notice={notice} />
        {error ? (
          <p
            className={cn(
              "text-destructive text-sm",
              props.density === "compact" ? "px-2.5 py-4" : "px-4 py-6",
            )}
          >
            {errorMessage(error, "Failed to load pull requests.")}
          </p>
        ) : null}
        {error && items.length === 0 ? null : (
          <PullRequestList
            {...(props.density ? { density: props.density } : {})}
            items={items}
            isLoading={isLoading}
            emptyText={
              props.query.trim().length > 0
                ? "No pull requests match this search."
                : "No pull requests to show."
            }
            selectedKey={props.selectedKey}
            onSelect={props.onSelect}
          />
        )}
      </div>
    </div>
  );
}
