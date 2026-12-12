import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  IssueDetail,
  IssueTrackerKind,
  IssuesListResult,
  LinearConnectionSummary,
  ProjectId,
} from "@ryco/contracts";
import { RepositoryIssueTrackerKind } from "@ryco/contracts";
import { mergeIssueLists } from "@ryco/shared/issueLists";
import { useCallback, useEffect, useMemo } from "react";

import { requireEnvironmentConnection } from "~/environments/runtime";
import { selectEnvironmentState, useStore } from "~/store";
import {
  addTrackerComment,
  invalidateIssues,
  issueDetailQuery,
  refreshChangedIssue,
  issueListQuery,
  linearConnectionQuery,
  type IssueDetailInput,
  type IssueListInput,
  type IssueQueryState,
  type LinearConnectionInput,
} from "./issuesAtoms";
import { useIssueChanges } from "./useIssueChanges";
import { useMutation } from "./useMutation";

export { invalidateIssues, type IssueListInput } from "./issuesAtoms";

export interface IssueQueryResult<T> extends IssueQueryState<T> {
  readonly refetch: () => void;
}

// A linked issue can open without the Issues page or its list. Follow the
// project's own root, which is the checkout the tracker RPC resolves by ID.
function useIssueRoot({ environmentId, projectId, cwd }: IssueDetailInput) {
  return useStore(
    (state) =>
      cwd ??
      (environmentId && projectId
        ? (selectEnvironmentState(state, environmentId).projectById[projectId]?.cwd ?? null)
        : null),
  );
}

function useTrackerChanges(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
  cwd: string | null,
  enabled: boolean,
) {
  const scope = useMemo(
    () => (enabled && projectId && cwd ? { kind: "tracker" as const, projectId, cwd } : null),
    [enabled, projectId, cwd],
  );
  return useIssueChanges(environmentId, scope, refreshChangedIssue);
}

function useTrackerList(input: IssueListInput): IssueQueryResult<IssuesListResult> {
  const {
    environmentId,
    projectId,
    cwd = null,
    trackers,
    state: stateFilter,
    query,
    enabled,
    configuredOnly,
  } = input;
  const trackerKey = trackers.join(",");
  const cacheKey = issueListQuery.keyOf(input);
  useEffect(
    () =>
      issueListQuery.watch({
        environmentId,
        projectId,
        cwd,
        trackers:
          trackerKey.length > 0 ? (trackerKey.split(",") as IssueListInput["trackers"]) : [],
        state: stateFilter,
        ...(configuredOnly ? { configuredOnly: true } : {}),
        query,
        ...(enabled !== undefined ? { enabled } : {}),
      }),
    [environmentId, projectId, cwd, trackerKey, stateFilter, query, enabled, configuredOnly],
  );
  const state = useAtomValue(issueListQuery.getAtom(cacheKey));
  const refetch = useCallback(() => issueListQuery.refresh(cacheKey), [cacheKey]);
  return { ...state, refetch };
}

/** Publish each tracker as it resolves. A selected tracker uses one RPC. */
export function useIssueList(
  input: IssueListInput & { readonly cwd: string | null },
): IssueQueryResult<IssuesListResult> & {
  readonly retryTracker: (tracker: IssueTrackerKind) => void;
  readonly retryFailed: () => void;
} {
  const { environmentId, projectId, cwd } = input;
  // Nodes predating configuredOnly return the original aggregate response.
  const incremental = useTrackerChanges(environmentId, projectId, cwd, input.enabled !== false);
  const all = incremental && input.trackers.length === 0;
  const split = { ...input, configuredOnly: true, enabled: all && input.enabled !== false };
  const primary = useTrackerList(
    all ? { ...split, trackers: RepositoryIssueTrackerKind.literals } : input,
  );
  const jira = useTrackerList({ ...split, trackers: ["jira"] });
  const linear = useTrackerList({ ...split, trackers: ["linear"] });
  const data = useMemo(() => {
    if (!all) return primary.data;
    const ready = [primary.data, jira.data, linear.data].filter((result) => result !== null);
    return ready.length === 0
      ? null
      : {
          issues: mergeIssueLists(ready.map((result) => result.issues)),
          sources: ready.flatMap((result) => result.sources),
        };
  }, [all, primary.data, jira.data, linear.data]);
  return {
    data,
    isLoading: primary.isLoading || jira.isLoading || linear.isLoading,
    isFetching: primary.isFetching || jira.isFetching || linear.isFetching,
    isError: primary.isError || jira.isError || linear.isError,
    error: primary.error ?? jira.error ?? linear.error,
    retryTracker: (tracker) => {
      if (!all) primary.refetch();
      else if (tracker === "jira") jira.refetch();
      else if (tracker === "linear") linear.refetch();
      else primary.refetch();
    },
    retryFailed: () => {
      for (const result of [primary, jira, linear]) {
        if (result.isError) result.refetch();
      }
    },
    refetch: () => {
      primary.refetch();
      jira.refetch();
      linear.refetch();
    },
  };
}

export function useIssueDetail(input: IssueDetailInput): IssueQueryResult<IssueDetail> {
  const { environmentId, projectId, ref, enabled } = input;
  const cwd = useIssueRoot(input);
  useTrackerChanges(environmentId, projectId, cwd, enabled !== false && ref !== null);
  const tracker = ref?.tracker ?? null;
  const key = ref?.key ?? null;
  const cacheKey = issueDetailQuery.keyOf({ ...input, cwd });
  useEffect(
    () =>
      issueDetailQuery.watch({
        environmentId,
        projectId,
        cwd,
        ref: tracker !== null && key !== null ? { tracker, key } : null,
        ...(enabled !== undefined ? { enabled } : {}),
      }),
    [environmentId, projectId, cwd, tracker, key, enabled],
  );
  const state = useAtomValue(issueDetailQuery.getAtom(cacheKey));
  const refetch = useCallback(() => issueDetailQuery.refresh(cacheKey), [cacheKey]);
  return { ...state, refetch };
}

export function useLinearConnection(
  input: LinearConnectionInput,
): IssueQueryResult<LinearConnectionSummary> {
  const { environmentId, enabled } = input;
  const cacheKey = linearConnectionQuery.keyOf(input);
  useEffect(
    () =>
      linearConnectionQuery.watch({
        environmentId,
        ...(enabled !== undefined ? { enabled } : {}),
      }),
    [environmentId, enabled],
  );
  const state = useAtomValue(linearConnectionQuery.getAtom(cacheKey));
  const refetch = useCallback(() => linearConnectionQuery.refresh(cacheKey), [cacheKey]);
  return { ...state, refetch };
}

/** Adds a comment through the issue's own tracker, then refreshes that tracker’s lists. */
export function useAddIssueCommentMutation(scope: IssueDetailInput) {
  const cwd = useIssueRoot(scope);
  return useMutation({
    mutationFn: async (body: string) => {
      const { environmentId, projectId, ref } = scope;
      if (!environmentId || !projectId || !ref) throw new Error("No issue is open.");
      if (body.trim().length === 0) throw new Error("Write a comment first.");
      return addTrackerComment({ environmentId, projectId, ref, cwd }, body.trim());
    },
  });
}

/** Saves or removes the node's Linear API key; the key goes to the node's secret store only. */
export function useLinearApiKeyMutations(environmentId: EnvironmentId | null) {
  const afterChange = () => {
    if (environmentId) invalidateIssues({ environmentId, tracker: "linear" });
  };
  const save = useMutation({
    mutationFn: async (apiKey: string) => {
      if (!environmentId) throw new Error("No node is selected.");
      return requireEnvironmentConnection(environmentId).client.linear.saveApiKey({
        apiKey: apiKey.trim(),
      });
    },
    onSuccess: afterChange,
  });
  const remove = useMutation({
    mutationFn: async () => {
      if (!environmentId) throw new Error("No node is selected.");
      return requireEnvironmentConnection(environmentId).client.linear.removeApiKey({});
    },
    onSuccess: afterChange,
  });
  return { save, remove };
}
