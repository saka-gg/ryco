import { retainIssueChanges } from "@ryco/client-runtime/state/issues";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { nodeRoleAllows } from "@ryco/mobile-core/connection/nodeRoleAccess";
import { useEnvironmentServerConfigs } from "../../state/environmentServerConfigs";
import { useHomeEnvironments } from "../home/useHomeEnvironments";
import type {
  EnvironmentId,
  ProjectId,
  SourceControlIssueDetail,
  SourceControlWorkflowJobLogResult,
  SourceControlWorkflowRun,
  SourceControlWorkflowRunJobsResult,
  WorkItemDetail,
  WorkItemStateFilter,
} from "@ryco/contracts";
import {
  EXPLORER_SEARCH_LIMIT,
  explorerSearchNotice,
  explorerSearchResults,
  type ExplorerState,
} from "@ryco/shared/sourceControlSearch";
import { useEffect, useEffectEvent, useMemo, useState } from "react";

import {
  refreshProjectExplorerReads,
  issueAssigneesQuery,
  issueDetailQuery,
  issueLabelsQuery,
  issueListQuery,
  issueSearchQuery,
  jiraProjectLinkQuery,
  workflowJobLogQuery,
  workflowRunJobsQuery,
  workflowRunsQuery,
  workItemDetailQuery,
  workItemListQuery,
  workItemSearchQuery,
} from "../../rpc/projectExplorerAtoms";
import { useOnScreen } from "../../platform/useAppActive";
import {
  useEnvironmentConnection,
  useMobileQuery,
  type MobileQueryResult,
} from "../../rpc/useMobileQuery";
import {
  deriveIssueListScreen,
  ISSUE_LIST_LIMIT,
  planIssueSearch,
  type IssueListScreen,
  type IssueStateFilter,
} from "./issuesModel";
import { describeExplorerProblem, type ExplorerProblem } from "./projectExplorerModel";
import {
  findWorkflowRun,
  isWorkflowRunActive,
  WORKFLOW_RUN_LIST_LIMIT,
  WORKFLOW_RUN_POLL_MS,
  workflowRunRows,
  type WorkflowRunRow,
} from "./workflowRunsModel";
import {
  isJiraConfigured,
  planWorkItemSearch,
  WORK_ITEM_LIST_LIMIT,
  workItemRow,
  type WorkItemRow,
} from "./workItemsModel";

/**
 * The project explorer's reads, as hooks over the bounded explorer cache
 * (`rpc/projectExplorerAtoms`). The rules live in the React-free models beside
 * this file; these only wire reads to them.
 */

const SEARCH_SETTLE_MS = 250;

/** The value once it has stopped changing for `delayMs`. */
export function useSettledValue<T>(value: T, delayMs: number = SEARCH_SETTLE_MS): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs, value]);
  return settled;
}

function problemOf(error: Error | null, what: string): ExplorerProblem | null {
  return error === null ? null : describeExplorerProblem(error, what);
}

// ── Issues ───────────────────────────────────────────────────────────

function useExplorerSearchText(
  environmentId: EnvironmentId | null,
  scopeId: string | null,
  state: ExplorerState,
  query: string,
) {
  const settledQuery = useSettledValue(query.trim());
  const scope = JSON.stringify([environmentId, scopeId, state, query.trim()]);
  const [expanded, setExpanded] = useState<string | null>(null);
  return { settledQuery, searchAll: expanded === scope, expand: () => setExpanded(scope) };
}

interface ExplorerSearchData {
  readonly onSearchAll: (() => void) | null;
  readonly searching: boolean;
  readonly notice: string | null;
}

export interface IssueListData extends ExplorerSearchData {
  readonly screen: IssueListScreen;
  readonly refreshing: boolean;
  readonly refresh: () => void;
}

/** No background connection demand. Lists and detail share a single change stream. */
function useExplorerIssueChanges(
  environmentId: EnvironmentId | null,
  cwd: string | null,
  projectId: ProjectId | null,
) {
  const connection = useEnvironmentConnection(environmentId);
  const onScreen = useOnScreen();
  const role = useHomeEnvironments().find((entry) => entry.environmentId === environmentId)?.role;
  const configs = useEnvironmentServerConfigs();
  const enabled =
    environmentId &&
    configs.get(environmentId)?.environment.capabilities.issueChanges === true &&
    (role === undefined || nodeRoleAllows(role, WS_METHODS.issuesSubscribeChanges));
  useEffect(() => {
    if (!environmentId || !enabled || !onScreen || !connection) return;
    const scope = cwd
      ? { kind: "repository" as const, cwd }
      : projectId
        ? { kind: "jira" as const, projectId }
        : null;
    if (!scope) return;
    return retainIssueChanges(connection.client.issues, scope, (ref) => {
      refreshProjectExplorerReads({
        environmentId,
        scope: scope.kind === "repository" ? scope.cwd : scope.projectId,
        family: scope.kind === "repository" ? "issues" : "work-items",
        changedKey: ref?.key,
      });
    });
  }, [environmentId, enabled, onScreen, connection, cwd, projectId]);
}

export function useIssueList(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly state: IssueStateFilter;
  readonly query: string;
}): IssueListData {
  const { environmentId, cwd, state, query } = input;
  useExplorerIssueChanges(environmentId, cwd, null);
  const { settledQuery, searchAll, expand } = useExplorerSearchText(
    environmentId,
    cwd,
    state,
    query,
  );
  const list = useMobileQuery(
    issueListQuery,
    { environmentId, cwd, state, limit: ISSUE_LIST_LIMIT },
    environmentId,
  );
  const plan = useMemo(
    () => planIssueSearch({ items: list.data ?? [], query, settledQuery, state, searchAll }),
    [list.data, query, settledQuery, state, searchAll],
  );
  const search = useMobileQuery(
    issueSearchQuery,
    {
      environmentId,
      cwd,
      query: settledQuery,
      state,
      limit: EXPLORER_SEARCH_LIMIT,
      enabled: plan.searchHost,
    },
    environmentId,
  );
  const screen = useMemo(
    () => deriveIssueListScreen({ list, search, plan, query, state }),
    [list, plan, query, search, state],
  );
  return {
    screen,
    onSearchAll: plan.canSearchAll ? expand : null,
    searching: plan.searchHost && search.isFetching,
    notice: explorerSearchNotice(plan, search.data, state),
    refreshing: list.isFetching && list.data !== null,
    refresh: () => {
      void list.refetch();
      if (plan.searchHost) void search.refetch();
    },
  };
}

export interface IssueData {
  readonly detail: MobileQueryResult<SourceControlIssueDetail>;
  readonly problem: ExplorerProblem | null;
}

export function useIssue(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly number: number | null;
}): IssueData {
  useExplorerIssueChanges(input.environmentId, input.cwd, null);
  const detail = useMobileQuery(issueDetailQuery, input, input.environmentId);
  return { detail, problem: problemOf(detail.error, "issue") };
}

/** Labels and assignees the new-issue form offers; empty until read (or where the host has none). */
export function useIssueMeta(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
}) {
  const labels = useMobileQuery(issueLabelsQuery, input, input.environmentId);
  const assignees = useMobileQuery(issueAssigneesQuery, input, input.environmentId);
  return { labels: labels.data, assignees: assignees.data };
}

// ── Workflow runs ────────────────────────────────────────────────────

export interface WorkflowRunsData {
  readonly rows: ReadonlyArray<WorkflowRunRow>;
  readonly loading: boolean;
  readonly problem: ExplorerProblem | null;
  readonly refreshing: boolean;
  readonly refresh: () => void;
}

/** The checkout's latest runs: the list and each run screen read the same entry. */
function useWorkflowRunList(environmentId: EnvironmentId | null, cwd: string | null) {
  return useMobileQuery(
    workflowRunsQuery,
    { environmentId, cwd, limit: WORKFLOW_RUN_LIST_LIMIT },
    environmentId,
  );
}

/**
 * Re-reads while `active` and the screen is on screen, so a running run's status moves while the
 * user looks. The interval outlives re-renders: `refresh` is read when it fires.
 */
function usePollWhile(active: boolean, refresh: () => void): void {
  const onScreen = useOnScreen();
  const poll = useEffectEvent(refresh);
  useEffect(() => {
    if (!active || !onScreen) return;
    const timer = setInterval(() => poll(), WORKFLOW_RUN_POLL_MS);
    return () => clearInterval(timer);
  }, [active, onScreen]);
}

export function useWorkflowRuns(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
}): WorkflowRunsData {
  const runs = useWorkflowRunList(input.environmentId, input.cwd);
  const data = runs.data;
  const rows = useMemo(() => (data === null ? [] : workflowRunRows(data.runs)), [data]);
  const active = useMemo(
    () => (data === null ? false : data.runs.some((run) => isWorkflowRunActive(run, null))),
    [data],
  );
  const { refetch } = runs;
  usePollWhile(active, () => void refetch());
  return {
    rows,
    loading: runs.isLoading || (data === null && runs.error === null),
    problem: problemOf(runs.error, "workflow runs"),
    refreshing: runs.isFetching && data !== null,
    refresh: () => void refetch(),
  };
}

export interface WorkflowRunData {
  /** Null when the run is not among the latest runs read (an older run's link). */
  readonly run: SourceControlWorkflowRun | null;
  readonly jobs: MobileQueryResult<SourceControlWorkflowRunJobsResult>;
  readonly problem: ExplorerProblem | null;
  readonly refreshing: boolean;
  readonly refresh: () => void;
}

export function useWorkflowRun(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly runId: string | null;
}): WorkflowRunData {
  const { environmentId, cwd, runId } = input;
  const runs = useWorkflowRunList(environmentId, cwd);
  const jobs = useMobileQuery(workflowRunJobsQuery, { environmentId, cwd, runId }, environmentId);
  const run = useMemo(() => findWorkflowRun(runs.data?.runs ?? null, runId), [runs.data, runId]);
  const jobList = jobs.data?.jobs ?? null;
  const active = useMemo(() => isWorkflowRunActive(run, jobList), [jobList, run]);
  const refreshRuns = runs.refetch;
  const refreshJobs = jobs.refetch;
  const refresh = () => {
    void refreshRuns();
    void refreshJobs();
  };
  usePollWhile(active, refresh);
  return {
    run,
    jobs,
    problem: problemOf(jobs.error, "workflow jobs"),
    refreshing: (jobs.isFetching && jobs.data !== null) || (runs.isFetching && runs.data !== null),
    refresh,
  };
}

export function useWorkflowJobLog(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly runId: string | null;
  readonly jobId: string | null;
}): {
  readonly log: MobileQueryResult<SourceControlWorkflowJobLogResult>;
  readonly problem: ExplorerProblem | null;
} {
  const log = useMobileQuery(workflowJobLogQuery, input, input.environmentId);
  return { log, problem: problemOf(log.error, "job log") };
}

// ── Jira work items ──────────────────────────────────────────────────

export type JiraLinkStatus = "loading" | "linked" | "unlinked" | "problem";

export function useJiraLink(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
}): {
  readonly status: JiraLinkStatus;
  readonly problem: ExplorerProblem | null;
  readonly refresh: () => void;
} {
  const link = useMobileQuery(jiraProjectLinkQuery, input, input.environmentId);
  const problem = problemOf(link.error, "Jira link");
  const status: JiraLinkStatus =
    link.data !== null
      ? isJiraConfigured(link.data.link)
        ? "linked"
        : "unlinked"
      : problem !== null
        ? "problem"
        : "loading";
  const { refetch } = link;
  return { status, problem, refresh: () => void refetch() };
}

export interface WorkItemListData extends ExplorerSearchData {
  readonly rows: ReadonlyArray<WorkItemRow>;
  readonly loading: boolean;
  readonly problem: ExplorerProblem | null;
  readonly refreshing: boolean;
  readonly refresh: () => void;
}

export function useWorkItemList(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly state: WorkItemStateFilter;
  readonly query: string;
  readonly enabled: boolean;
}): WorkItemListData {
  const { environmentId, projectId, state, query, enabled } = input;
  useExplorerIssueChanges(environmentId, null, enabled ? projectId : null);
  const { settledQuery, searchAll, expand } = useExplorerSearchText(
    environmentId,
    projectId,
    state,
    query,
  );
  const list = useMobileQuery(
    workItemListQuery,
    { environmentId, projectId, state, limit: WORK_ITEM_LIST_LIMIT, enabled },
    environmentId,
  );
  const plan = useMemo(
    () => planWorkItemSearch({ items: list.data ?? [], query, settledQuery, state, searchAll }),
    [list.data, query, settledQuery, state, searchAll],
  );
  const search = useMobileQuery(
    workItemSearchQuery,
    {
      environmentId,
      projectId,
      query: settledQuery,
      state,
      limit: EXPLORER_SEARCH_LIMIT,
      enabled: enabled && plan.searchHost,
    },
    environmentId,
  );
  const rows = useMemo(
    () => explorerSearchResults(plan, search.data, state).map(workItemRow),
    [plan, search.data, state],
  );
  const error = list.error ?? (plan.searchHost ? search.error : null);
  return {
    rows,
    onSearchAll: plan.canSearchAll ? expand : null,
    searching: plan.searchHost && search.isFetching,
    notice: explorerSearchNotice(plan, search.data, state),
    loading: plan.waiting || list.isLoading || (plan.searchHost && search.isLoading),
    problem: problemOf(error, "work items"),
    refreshing: list.isFetching && list.data !== null,
    refresh: () => {
      void list.refetch();
      if (plan.searchHost) void search.refetch();
    },
  };
}

export function useWorkItem(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly key: string | null;
}): {
  readonly detail: MobileQueryResult<WorkItemDetail>;
  readonly problem: ExplorerProblem | null;
} {
  useExplorerIssueChanges(input.environmentId, null, input.projectId);
  const detail = useMobileQuery(workItemDetailQuery, input, input.environmentId);
  return { detail, problem: problemOf(detail.error, "work item") };
}
