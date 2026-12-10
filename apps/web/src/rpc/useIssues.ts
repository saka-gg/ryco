import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  IssueDetail,
  IssueRef,
  IssuesListResult,
  LinearConnectionSummary,
  ProjectId,
} from "@ryco/contracts";
import { useCallback, useEffect } from "react";

import { requireEnvironmentConnection } from "~/environments/runtime";
import {
  invalidateIssues,
  issueDetailQuery,
  issueListQuery,
  linearConnectionQuery,
  type IssueDetailInput,
  type IssueListInput,
  type IssueQueryState,
  type LinearConnectionInput,
} from "./issuesAtoms";
import { useMutation } from "./useMutation";

export { invalidateIssues, type IssueListInput } from "./issuesAtoms";

export interface IssueQueryResult<T> extends IssueQueryState<T> {
  readonly refetch: () => void;
}

/** Every tracker the project has, as one list, with each tracker's state in `sources`. */
export function useIssueList(input: IssueListInput): IssueQueryResult<IssuesListResult> {
  const { environmentId, projectId, trackers, state: stateFilter, query, enabled } = input;
  const trackerKey = trackers.join(",");
  const cacheKey = issueListQuery.keyOf(input);
  useEffect(
    () =>
      issueListQuery.watch({
        environmentId,
        projectId,
        trackers:
          trackerKey.length > 0 ? (trackerKey.split(",") as IssueListInput["trackers"]) : [],
        state: stateFilter,
        query,
        ...(enabled !== undefined ? { enabled } : {}),
      }),
    [environmentId, projectId, trackerKey, stateFilter, query, enabled],
  );
  const state = useAtomValue(issueListQuery.getAtom(cacheKey));
  const refetch = useCallback(() => issueListQuery.refresh(cacheKey), [cacheKey]);
  return { ...state, refetch };
}

export function useIssueDetail(input: IssueDetailInput): IssueQueryResult<IssueDetail> {
  const { environmentId, projectId, ref, enabled } = input;
  const tracker = ref?.tracker ?? null;
  const key = ref?.key ?? null;
  const cacheKey = issueDetailQuery.keyOf(input);
  useEffect(
    () =>
      issueDetailQuery.watch({
        environmentId,
        projectId,
        ref: tracker !== null && key !== null ? { tracker, key } : null,
        ...(enabled !== undefined ? { enabled } : {}),
      }),
    [environmentId, projectId, tracker, key, enabled],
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

/** Adds a comment through the issue's own tracker, then rereads that project's issues. */
export function useAddIssueCommentMutation(scope: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly ref: IssueRef | null;
}) {
  return useMutation({
    mutationFn: async (body: string) => {
      const { environmentId, projectId, ref } = scope;
      if (!environmentId || !projectId || !ref) throw new Error("No issue is open.");
      if (body.trim().length === 0) throw new Error("Write a comment first.");
      return requireEnvironmentConnection(environmentId).client.issues.addComment({
        projectId,
        ref,
        body: body.trim(),
      });
    },
    onSuccess: () => {
      if (scope.environmentId) {
        invalidateIssues({ environmentId: scope.environmentId, projectId: scope.projectId });
      }
    },
  });
}

/** Saves or removes the node's Linear API key; the key goes to the node's secret store only. */
export function useLinearApiKeyMutations(environmentId: EnvironmentId | null) {
  const afterChange = () => {
    if (environmentId) invalidateIssues({ environmentId });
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
