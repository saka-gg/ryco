import type {
  EnvironmentId,
  IssueDetail,
  IssueRef,
  IssuesListResult,
  IssueTrackerKind,
  LinearConnectionSummary,
  ProjectId,
  WorkItemStateFilter,
} from "@ryco/contracts";
import {
  createKeyedQueryRegistry,
  defineKeyedQueryByKey,
  KEY_SEP,
  type KeyedQueryByKey,
  type KeyedQueryEnabledInput,
} from "@ryco/client-runtime/rpc";

import { requireEnvironmentConnection } from "~/environments/runtime";
import {
  isPastStaleTime,
  KEYED_QUERY_STATE_BUILDERS,
  type KeyedQueryState,
} from "./keyedQueryState";

// ---------------------------------------------------------------------------
// The Issues page's reads: every tracker a project has (`issues.list`), one
// issue (`issues.get`), and the node's Linear connection. Keyed by environment
// and project so a write can drop exactly what it changed.
// ---------------------------------------------------------------------------

const LIST_STALE_TIME_MS = 60_000;
const DETAIL_STALE_TIME_MS = 60_000;
const CONNECTION_STALE_TIME_MS = 5 * 60_000;

export type IssueQueryState<T> = KeyedQueryState<T>;

const issuesRegistry = createKeyedQueryRegistry<IssueQueryState<unknown>>({
  labelPrefix: "issues",
  ...KEYED_QUERY_STATE_BUILDERS,
});

const { controllers, runController } = issuesRegistry;

type IssueQuery<TInput, TData> = KeyedQueryByKey<TInput, TData, IssueQueryState<TData>>;

function issuesClient(environmentId: EnvironmentId) {
  return requireEnvironmentConnection(environmentId).client.issues;
}

function linearClient(environmentId: EnvironmentId) {
  return requireEnvironmentConnection(environmentId).client.linear;
}

export interface IssueListInput {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  /** Only these trackers; every tracker the project has when empty. */
  readonly trackers: ReadonlyArray<IssueTrackerKind>;
  readonly state: WorkItemStateFilter;
  readonly query: string;
  readonly enabled?: boolean;
}

type EnabledIssueListInput = KeyedQueryEnabledInput<IssueListInput, "environmentId" | "projectId">;

export const issueListQuery = defineKeyedQueryByKey(
  issuesRegistry,
  {
    label: "list",
    staleTime: LIST_STALE_TIME_MS,
    isEnabled: (input: IssueListInput): input is EnabledIssueListInput =>
      (input.enabled ?? true) && input.environmentId !== null && input.projectId !== null,
    buildKey: (input: IssueListInput) =>
      [
        input.environmentId,
        input.projectId,
        input.trackers.toSorted().join(","),
        input.state,
        input.query.trim(),
      ].join(KEY_SEP),
    resolveEnvironmentId: (input: EnabledIssueListInput) => input.environmentId,
    createControllerFields: (input: EnabledIssueListInput) => ({ projectId: input.projectId }),
    run: (input: EnabledIssueListInput) => {
      const query = input.query.trim();
      return issuesClient(input.environmentId).list({
        projectId: input.projectId,
        state: input.state,
        ...(input.trackers.length > 0 ? { trackers: [...input.trackers] } : {}),
        ...(query.length > 0 ? { query } : {}),
      });
    },
  },
  isPastStaleTime,
) as IssueQuery<IssueListInput, IssuesListResult>;

export interface IssueDetailInput {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly ref: IssueRef | null;
  readonly enabled?: boolean;
}

type EnabledIssueDetailInput = KeyedQueryEnabledInput<
  IssueDetailInput,
  "environmentId" | "projectId" | "ref"
>;

export const issueDetailQuery = defineKeyedQueryByKey(
  issuesRegistry,
  {
    label: "detail",
    staleTime: DETAIL_STALE_TIME_MS,
    isEnabled: (input: IssueDetailInput): input is EnabledIssueDetailInput =>
      (input.enabled ?? true) &&
      input.environmentId !== null &&
      input.projectId !== null &&
      input.ref !== null,
    buildKey: (input: IssueDetailInput) =>
      [input.environmentId, input.projectId, input.ref?.tracker ?? "", input.ref?.key ?? ""].join(
        KEY_SEP,
      ),
    resolveEnvironmentId: (input: EnabledIssueDetailInput) => input.environmentId,
    createControllerFields: (input: EnabledIssueDetailInput) => ({ projectId: input.projectId }),
    run: (input: EnabledIssueDetailInput) =>
      issuesClient(input.environmentId).get({ projectId: input.projectId, ref: input.ref }),
  },
  isPastStaleTime,
) as IssueQuery<IssueDetailInput, IssueDetail>;

export interface LinearConnectionInput {
  readonly environmentId: EnvironmentId | null;
  readonly enabled?: boolean;
}

type EnabledLinearConnectionInput = KeyedQueryEnabledInput<LinearConnectionInput, "environmentId">;

export const linearConnectionQuery = defineKeyedQueryByKey(
  issuesRegistry,
  {
    label: "linear-connection",
    staleTime: CONNECTION_STALE_TIME_MS,
    isEnabled: (input: LinearConnectionInput): input is EnabledLinearConnectionInput =>
      (input.enabled ?? true) && input.environmentId !== null,
    buildKey: (input: LinearConnectionInput) => `${input.environmentId}`,
    resolveEnvironmentId: (input: EnabledLinearConnectionInput) => input.environmentId,
    createControllerFields: () => ({ projectId: null }),
    run: (input: EnabledLinearConnectionInput) =>
      linearClient(input.environmentId).getConnection({}),
  },
  isPastStaleTime,
) as IssueQuery<LinearConnectionInput, LinearConnectionSummary>;

/** Drops the environment's issue reads (all, or one project's) and reruns the watched ones. */
export function invalidateIssues(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId | null;
}): void {
  for (const controller of controllers.values()) {
    if (controller.environmentId !== input.environmentId) continue;
    const projectId = (controller as { readonly projectId?: ProjectId | null }).projectId ?? null;
    if (input.projectId && projectId !== null && projectId !== input.projectId) continue;
    controller.hasData = false;
    controller.lastFetchedAt = 0;
    issuesRegistry.cancel(controller);
    if (controller.subscriberCount > 0) void runController(controller);
  }
}

export function resetIssuesAtomsForTests(): void {
  issuesRegistry.resetForTests();
}
