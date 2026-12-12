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
import { RepositoryIssueTrackerKind, WS_METHODS } from "@ryco/contracts";
import {
  createKeyedQueryRegistry,
  defineKeyedQueryByKey,
  KEY_SEP,
  type KeyedQueryByKey,
  type KeyedQueryControllerBase,
  type KeyedQueryEnabledInput,
} from "@ryco/client-runtime/rpc";

import { readEnvironmentConnection, requireEnvironmentConnection } from "~/environments/runtime";
import { readHostedRpcCapability } from "~/hostedHub/capabilities";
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

interface IssueScope {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly cwd?: string | null;
  readonly enabled?: boolean;
}

const repositories = new Set<IssueTrackerKind>(RepositoryIssueTrackerKind.literals);

/** Project IDs can survive a checkout move. Jira and Linear have no checkout dependency. */
function repositoryRoot(input: IssueListInput | IssueDetailInput): string | null {
  const readsRepository =
    "ref" in input
      ? input.ref && repositories.has(input.ref.tracker)
      : input.trackers.length === 0 || input.trackers.some((tracker) => repositories.has(tracker));
  return readsRepository ? (input.cwd ?? null) : null;
}

export interface IssueListInput extends IssueScope {
  /** Only these trackers; every tracker the project has when empty. */
  readonly trackers: ReadonlyArray<IssueTrackerKind>;
  readonly configuredOnly?: boolean;
  readonly state: WorkItemStateFilter;
  readonly query: string;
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
        repositoryRoot(input),
        input.trackers.toSorted().join(","),
        input.configuredOnly ? "configured" : "explicit",
        input.state,
        input.query.trim(),
      ].join(KEY_SEP),
    resolveEnvironmentId: (input: EnabledIssueListInput) => input.environmentId,
    createControllerFields: (input: EnabledIssueListInput) => ({
      projectId: input.projectId,
      cwd: repositoryRoot(input),
      trackers: input.trackers,
    }),
    run: (input: EnabledIssueListInput) => {
      const query = input.query.trim();
      return issuesClient(input.environmentId).list({
        projectId: input.projectId,
        state: input.state,
        ...(input.configuredOnly ? { configuredOnly: true } : {}),
        ...(input.trackers.length > 0 ? { trackers: [...input.trackers] } : {}),
        ...(query.length > 0 ? { query } : {}),
      });
    },
  },
  isPastStaleTime,
) as IssueQuery<IssueListInput, IssuesListResult>;

export interface IssueDetailInput extends IssueScope {
  readonly ref: IssueRef | null;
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
      [
        input.environmentId,
        input.projectId,
        repositoryRoot(input),
        input.ref?.tracker,
        input.ref?.key,
      ].join(KEY_SEP),
    resolveEnvironmentId: (input: EnabledIssueDetailInput) => input.environmentId,
    createControllerFields: (input: EnabledIssueDetailInput) => ({
      projectId: input.projectId,
      cwd: repositoryRoot(input),
      ref: input.ref,
    }),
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

type Controller = KeyedQueryControllerBase &
  Record<string, unknown> & {
    readonly projectId?: ProjectId | null;
    readonly cwd?: string | null;
    readonly trackers?: ReadonlyArray<IssueTrackerKind>;
    readonly ref?: IssueRef;
  };

function stale(controller: Controller): void {
  controller.hasData = false;
  controller.lastFetchedAt = 0;
  issuesRegistry.cancel(controller);
  if (controller.subscriberCount > 0) void runController(controller);
}

function includesTracker(controller: Controller, tracker: IssueTrackerKind): boolean {
  if (controller.ref) return controller.ref.tracker === tracker;
  if (controller.trackers)
    return controller.trackers.length === 0 || controller.trackers.includes(tracker);
  return tracker === "linear";
}

function matchesIssue(
  controller: Controller,
  cwd: string | null | undefined,
  ref: IssueRef | null,
) {
  if ((!ref || repositories.has(ref.tracker)) && cwd && controller.cwd && cwd !== controller.cwd)
    return false;
  return (
    !ref ||
    (includesTracker(controller, ref.tracker) &&
      (!controller.ref || controller.ref.key === ref.key))
  );
}

/** Credential changes also refresh the connection. Project writes never do. */
export function invalidateIssues(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId?: ProjectId | null;
  readonly tracker?: IssueTrackerKind;
}): void {
  for (const controller of controllers.values()) {
    if (controller.environmentId !== input.environmentId) continue;
    if (input.projectId && controller.projectId !== input.projectId) continue;
    if (input.tracker && !includesTracker(controller, input.tracker)) continue;
    stale(controller);
  }
}

/** Remote writes only stale lists for their tracker and the exact issue detail. */
export function refreshChangedIssue(
  environmentId: EnvironmentId,
  scope: { readonly projectId: ProjectId; readonly cwd?: string | null },
  ref: IssueRef | null,
) {
  for (const entry of controllers.values()) {
    const controller: Controller = entry;
    if (controller.environmentId !== environmentId || controller.projectId !== scope.projectId)
      continue;
    if (!matchesIssue(controller, scope.cwd, ref)) continue;
    stale(controller);
  }
}

/** Linear belongs to the node. Repository and Jira reads are scoped to a project. */
export async function addTrackerComment(
  input: EnabledIssueDetailInput,
  body: string,
): Promise<IssueDetail | null> {
  const { environmentId, projectId, ref } = input;
  const key = issueDetailQuery.keyOf(input);
  const target = key === null ? undefined : controllers.get(key);
  const token = target?.fetchToken;
  const client = issuesClient(environmentId);
  const detail = await client.addComment({ projectId, ref, body });
  // The write succeeded. Don't hand its contents to a different session or
  // start follow-up reads if the current one can no longer read the issue.
  if (
    readEnvironmentConnection(environmentId)?.client.issues !== client ||
    !readHostedRpcCapability(WS_METHODS.issuesGet, environmentId).allowed
  )
    return null;
  for (const entry of controllers.values()) {
    const controller: Controller = entry;
    if (controller.environmentId !== environmentId || !controller.projectId) continue;
    if (ref.tracker !== "linear" && controller.projectId !== projectId) continue;
    if (!matchesIssue(controller, input.cwd, ref)) continue;
    // Never install a delayed response over a newer comment, a different
    // connection, or a detail recreated after the original subscription left.
    if (
      controller === target &&
      controller.fetchToken === token &&
      detail.tracker === ref.tracker &&
      detail.key === ref.key
    ) {
      issuesRegistry.cancel(controller);
      issuesRegistry.markLocalWrite(controller);
      controller.hasData = true;
      controller.lastFetchedAt = Date.now();
      issuesRegistry.setQueryState(
        controller.compositeKey,
        KEYED_QUERY_STATE_BUILDERS.buildSuccessState(detail),
      );
    } else {
      stale(controller);
    }
  }
  return detail;
}

export function resetIssuesAtomsForTests(): void {
  issuesRegistry.resetForTests();
}
