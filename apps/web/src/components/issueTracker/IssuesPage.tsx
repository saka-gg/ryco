import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  filterIssueRows,
  ISSUE_TRACKER_LABELS,
  issueFacets,
  issueRef,
  issueRefKey,
  issueTaskLink,
  issueTaskTitle,
  issueTaskNotes,
  parseIssueRefKey,
  type IssueFacet,
} from "@ryco/client-runtime/state/issues";
import { selectLocalTasksEnvironment, useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import {
  fullThreadEntry,
  isThreadHiddenWhileSharing,
  threadTitleWhileSharing,
} from "@ryco/client-runtime/state/threads";
import {
  WS_METHODS,
  EnvironmentId,
  type IssueSummary,
  type IssueTrackerKind,
  type IssueTrackerSource,
  type ThreadId,
  type WorkItemStateFilter,
} from "@ryco/contracts";
import { excludeChatProjects } from "@ryco/shared/projectKind";
import { useRouter } from "@tanstack/react-router";
import { DateTime, Option } from "effect";
import {
  CircleDotIcon,
  ClipboardListIcon,
  LinkIcon,
  LockIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  SearchIcon,
} from "lucide-react";
import { memo, useEffect, useEffectEvent, useMemo, useState, type ReactNode } from "react";

import { PAGE_BAR_CLASS, PAGE_BAR_TRAILING_WCO_INSET_CLASS } from "~/appChrome";
import { isElectron, isHostedHubMode } from "~/env";
import { useNewTaskChat } from "~/hooks/useNewTaskChat";
import { useRelativeTimeTick } from "~/hooks/useRelativeTimeTick";
import { usePageLeadingInsetClass } from "~/hooks/usePageLeadingInsetClass";
import { useHostedRpcCapability } from "~/hostedHub/capabilities";
import { useHostedNodePageDemand } from "~/hostedHub/useHostedNodePageDemand";
import { usePrimaryEnvironmentId } from "~/environments/primary";
import { retainDesktopWorkspaceInteractiveScope } from "~/platform/desktopWorkspace";
import { errorMessage } from "~/lib/errorMessage";
import { cn } from "~/lib/utils";
import { getProjectOrderKey } from "~/logicalProject";
import { useIssueDetail, useIssueList } from "~/rpc/useIssues";
import { useSettingsDialogStore } from "~/settingsDialogStore";
import { selectEnvironmentState, useStore } from "~/store";
import { buildTaskCardLocation } from "~/tasksRoute";
import { buildThreadRouteParams } from "~/threadRoutes";
import { formatRelativeTimeLabel } from "~/timestampFormat";
import type { Project } from "~/types";
import { useUiStateStore } from "~/uiStateStore";

import { useSharingPrivacy } from "../../sharingMode";
import { HostedChooseNodePanel } from "../hostedHub/HostedChooseNodePanel";
import { ProjectCheckoutPicker } from "../ProjectCheckoutPicker";
import { LabelChip } from "../projectExplorer/LabelChip";
import { StateBadge } from "../projectExplorer/StateBadge";
import { StatePanel } from "../settings/statistics/parts";
import { orderItemsByPreferredIds } from "../Sidebar.logic";
import { KanbanLinks, kanbanTaskLocation, useSupportsKanban } from "../tasks/KanbanLinks";
import { useLocalTasksSync } from "../tasks/useLocalTasks";
import { useTasksEnvironment } from "../tasks/useTasksEnvironment";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { IssueTrackerDetail, issueStateBadgeKind } from "./IssueTrackerDetail";
import { IssueViewsMenu } from "./IssueViewsMenu";
import {
  addIssueToTasks,
  linkChatToIssue,
  openTasksForIssue,
  startChatFromIssue,
} from "./issueTaskActions";
import { DEFAULT_ISSUE_STATE, type IssuesSearch } from "./issuesSearch";

const STATE_LABELS: Record<WorkItemStateFilter, string> = {
  open: "Open",
  in_progress: "In progress",
  done: "Done",
  closed: "Closed",
  all: "All",
};
const ANY = "__any__";
const NOBODY = "__nobody__";
const SEARCH_DEBOUNCE_MS = 300;
const CHAT_OPTION_LIMIT = 30;

/**
 * The Issues page: one project's issues from every tracker it has (its
 * repository host, its Jira project, the node's Linear workspace), filtered,
 * searched and read in place. Starting or linking a chat goes through the
 * issue's task (`issueTaskActions`), so Tasks stays the only link between an
 * issue and its chats.
 */
export function IssuesPage(props: {
  readonly search: IssuesSearch;
  readonly onSearchChange: (next: IssuesSearch) => void;
}) {
  // Issues are read from the same node as Tasks, since an issue's chats are its task's.
  const tasks = useTasksEnvironment(
    props.search.env ? EnvironmentId.make(props.search.env) : undefined,
  );
  const primary = usePrimaryEnvironmentId();
  useEffect(() => {
    if (isElectron && tasks.environmentId && tasks.environmentId !== primary)
      return retainDesktopWorkspaceInteractiveScope(tasks.environmentId);
  }, [primary, tasks.environmentId]);
  useHostedNodePageDemand(tasks.environmentId);
  const capability = useHostedRpcCapability(WS_METHODS.issuesList, tasks.environmentId);
  if (tasks.denied || capability.kind === "role") {
    return (
      <IssuesPageLayout>
        <StatePanel
          icon={LockIcon}
          title="Issues aren’t available here"
          description={
            capability.reason ?? tasks.reason ?? "This session can’t read this node’s issues."
          }
        />
      </IssuesPageLayout>
    );
  }
  if (tasks.environmentId === null && isHostedHubMode()) {
    return (
      <IssuesPageLayout>
        <HostedChooseNodePanel description="Issues are read through one device. Open a thread on it, or choose it here." />
      </IssuesPageLayout>
    );
  }
  if (!tasks.allowed || tasks.environmentId === null) return <IssuesPageLayout />;
  return (
    <IssuesPageContent
      environmentId={tasks.environmentId}
      search={props.search}
      onSearchChange={props.onSearchChange}
    />
  );
}

function IssuesPageLayout(props: { readonly bar?: ReactNode; readonly children?: ReactNode }) {
  const leadingInset = usePageLeadingInsetClass(true, "pl-3");
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header
          data-issues-page-bar
          className={cn(
            PAGE_BAR_CLASS,
            leadingInset,
            "gap-2 pr-3",
            PAGE_BAR_TRAILING_WCO_INSET_CLASS,
          )}
        >
          {props.bar}
        </header>
        <div className="flex min-h-0 min-w-0 flex-1">{props.children}</div>
      </div>
    </SidebarInset>
  );
}

function useOrderedProjects(environmentId: EnvironmentId): ReadonlyArray<Project> {
  const projectIds = useStore((state) => selectEnvironmentState(state, environmentId).projectIds);
  const projectRecord = useStore(
    (state) => selectEnvironmentState(state, environmentId).projectById,
  );
  const projectOrder = useUiStateStore((state) => state.projectOrder);
  return useMemo(
    () =>
      orderItemsByPreferredIds({
        items: excludeChatProjects(projectIds.flatMap((id) => projectRecord[id] ?? [])),
        preferredIds: projectOrder,
        getId: getProjectOrderKey,
      }),
    [projectIds, projectOrder, projectRecord],
  );
}

/** The search box's text, written to the address once typing pauses. */
function useDebouncedQuery(value: string | undefined, commit: (next: string) => void) {
  const [text, setText] = useState(value ?? "");
  const [committed, setCommitted] = useState(value ?? "");
  // The address changed elsewhere (back/forward, a cleared filter): follow it.
  if ((value ?? "") !== committed) {
    setCommitted(value ?? "");
    setText(value ?? "");
  }
  // The latest `commit` without restarting the timer: only typing restarts it.
  const commitLatest = useEffectEvent(commit);
  useEffect(() => {
    if (text.trim() === committed.trim()) return;
    const timer = setTimeout(() => {
      setCommitted(text.trim());
      commitLatest(text.trim());
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [committed, text]);
  return [text, setText] as const;
}

function IssuesPageContent(props: {
  readonly environmentId: EnvironmentId;
  readonly search: IssuesSearch;
  readonly onSearchChange: (next: IssuesSearch) => void;
}) {
  const { environmentId, search, onSearchChange } = props;
  useLocalTasksSync(environmentId, true);
  const projects = useOrderedProjects(environmentId);
  // A deep link must never open the same issue number in another repository.
  const project = search.project
    ? projects.find((candidate) => candidate.id === search.project)
    : projects[0];
  const checkoutOptions = useMemo(
    () =>
      projects.map((item) => ({
        key: item.id,
        projectId: item.id,
        environmentId: item.environmentId,
        cwd: item.cwd,
        name: item.name,
        environmentLabel: null,
        customAvatarContentHash: item.customAvatarContentHash ?? null,
      })),
    [projects],
  );
  const projectId = project?.id ?? null;
  const stateFilter = search.state ?? DEFAULT_ISSUE_STATE;
  const update = (patch: Partial<IssuesSearch>) => onSearchChange({ ...search, ...patch });

  const [queryText, setQueryText] = useDebouncedQuery(search.q, (q) =>
    onSearchChange({ ...search, q: q.length > 0 ? q : undefined }),
  );

  const list = useIssueList({
    environmentId,
    cwd: project?.cwd ?? null,
    projectId,
    trackers: search.tracker ? [search.tracker] : [],
    state: stateFilter,
    query: search.q ?? "",
    enabled: projectId !== null,
  });
  const issues = list.data?.issues;
  const sources = list.data?.sources ?? [];
  const rows = useMemo(
    () =>
      filterIssueRows(issues ?? [], {
        assignee: search.assignee,
        unassigned: search.unassigned,
        label: search.label,
        scope: search.scope,
      }),
    [issues, search.assignee, search.label, search.scope, search.unassigned],
  );
  const facets = useMemo(() => issueFacets(issues ?? []), [issues]);

  const selectedRef = search.issue ? parseIssueRefKey(search.issue) : null;
  const selectedKey = selectedRef ? issueRefKey(selectedRef) : null;
  const selectedSummary =
    (selectedKey && issues?.find((issue) => issueRefKey(issueRef(issue)) === selectedKey)) || null;

  const bar = (
    <>
      <h1 className="font-semibold text-sm">Issues</h1>
      {projects.length > 0 ? (
        <ProjectCheckoutPicker
          current={checkoutOptions.find((o) => o.projectId === projectId) ?? null}
          options={checkoutOptions}
          className="h-7 max-w-48 text-xs"
          onSelect={({ projectId: value }) =>
            // A new project has other trackers, scopes and issues: keep only the state and text.
            onSearchChange({ env: search.env, project: value, state: search.state, q: search.q })
          }
        />
      ) : null}
      <IssueViewsMenu search={search} onSearchChange={onSearchChange} />
    </>
  );

  if (!project) {
    return (
      <IssuesPageLayout bar={bar}>
        <div className="mx-auto w-full max-w-[680px] px-6 pt-6">
          <StatePanel
            icon={CircleDotIcon}
            title={search.project ? "Project unavailable" : "No projects yet"}
            description={
              search.project
                ? "Reconnect to the selected device or choose another project."
                : "Add a project to read the issues of its repository, its Jira project and Linear."
            }
          />
        </div>
      </IssuesPageLayout>
    );
  }

  return (
    <IssuesPageLayout bar={bar}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col border-border/60 lg:border-r">
        <div className="flex flex-wrap items-center gap-1.5 border-border/60 border-b px-4 py-2">
          <div className="relative min-w-40 flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Search issues"
              placeholder="Search title, description or key"
              value={queryText}
              onChange={(event) => setQueryText(event.target.value)}
              className="h-7 pl-7 text-xs"
            />
          </div>
          <FilterSelect
            label="State"
            value={stateFilter}
            options={(Object.keys(STATE_LABELS) as WorkItemStateFilter[]).map((value) => ({
              value,
              label: STATE_LABELS[value],
            }))}
            onChange={(value) =>
              update({
                state: value === DEFAULT_ISSUE_STATE ? undefined : (value as WorkItemStateFilter),
              })
            }
          />
          <FilterSelect
            label="Tracker"
            value={search.tracker ?? ANY}
            options={[
              { value: ANY, label: "Every tracker" },
              ...trackerOptions(sources, search.tracker),
            ]}
            onChange={(value) =>
              update({ tracker: value === ANY ? undefined : (value as IssueTrackerKind) })
            }
          />
          <FilterSelect
            label="Assignee"
            value={search.assignee ?? (search.unassigned ? NOBODY : ANY)}
            options={[
              { value: ANY, label: "Anyone" },
              { value: NOBODY, label: "Nobody" },
              ...facetOptions(facets.assignees, search.assignee),
            ]}
            onChange={(value) =>
              update({
                assignee: value === ANY || value === NOBODY ? undefined : value,
                unassigned: value === NOBODY ? true : undefined,
              })
            }
          />
          {facets.labels.length > 0 || search.label ? (
            <FilterSelect
              label="Label"
              value={search.label ?? ANY}
              options={[
                { value: ANY, label: "Any label" },
                ...facetOptions(facets.labels, search.label),
              ]}
              onChange={(value) => update({ label: value === ANY ? undefined : value })}
            />
          ) : null}
          {facets.scopes.length > 1 || search.scope ? (
            <FilterSelect
              label="In"
              value={search.scope ?? ANY}
              options={[
                { value: ANY, label: "Everywhere" },
                ...facetOptions(facets.scopes, search.scope),
              ]}
              onChange={(value) => update({ scope: value === ANY ? undefined : value })}
            />
          ) : null}
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Refresh"
            title="Refresh"
            onClick={list.refetch}
          >
            {list.isFetching ? <Spinner className="size-3.5" /> : <RefreshCwIcon />}
          </Button>
        </div>
        <SourceNotices
          sources={sources}
          environmentId={environmentId}
          onRetry={list.retryTracker}
        />
        {list.data && list.isError ? (
          <p role="status" className="px-3 py-1 text-xs text-warning">
            Some issues could not be refreshed. {errorMessage(list.error, "Try refreshing again.")}
            <Button size="xs" variant="outline" onClick={list.retryFailed}>
              Retry failed reads
            </Button>
          </p>
        ) : null}
        <ScrollArea className="min-h-0 flex-1">
          <IssueRows
            rows={rows}
            selectedKey={selectedKey}
            loading={!issues?.length && (list.isLoading || list.isFetching)}
            error={
              list.data === null && list.isError
                ? errorMessage(list.error, "Couldn’t read the issues.")
                : null
            }
            filtered={(issues?.length ?? 0) > rows.length}
            onSelect={(issue) => update({ issue: issueRefKey(issueRef(issue)) })}
          />
        </ScrollArea>
      </div>
      {selectedRef && project ? (
        <IssueDetailPane
          key={selectedKey}
          environmentId={environmentId}
          project={project}
          issueRef={selectedRef}
          summary={selectedSummary}
          onClose={() => update({ issue: undefined })}
        />
      ) : (
        <div className="hidden min-w-0 flex-1 items-center justify-center text-muted-foreground text-sm lg:flex">
          Choose an issue to read it.
        </div>
      )}
    </IssuesPageLayout>
  );
}

function trackerOptions(
  sources: ReadonlyArray<IssueTrackerSource>,
  current: IssueTrackerKind | undefined,
): Array<{ value: string; label: string }> {
  const trackers = new Set<IssueTrackerKind>(sources.map((source) => source.tracker));
  if (current) trackers.add(current);
  return [...trackers].map((tracker) => ({ value: tracker, label: ISSUE_TRACKER_LABELS[tracker] }));
}

function facetOptions(
  facets: ReadonlyArray<IssueFacet>,
  current: string | undefined,
): Array<{ value: string; label: string }> {
  const options = facets.map((facet) => ({
    value: facet.value,
    label: `${facet.value} (${facet.count})`,
  }));
  // A filter from the address that the current page has no row for still shows what it is.
  if (current && !facets.some((facet) => facet.value === current)) {
    options.unshift({ value: current, label: current });
  }
  return options;
}

function FilterSelect(props: {
  readonly label: string;
  readonly value: string;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onChange: (value: string) => void;
}) {
  const selected = props.options.find((option) => option.value === props.value);
  return (
    <Select
      value={props.value}
      onValueChange={(value) => {
        if (typeof value === "string") props.onChange(value);
      }}
    >
      <SelectTrigger size="xs" aria-label={props.label} className="w-auto max-w-48">
        <SelectValue>
          <span className="truncate">{selected?.label ?? props.label}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {props.options.map((option) => (
          <SelectItem key={option.value} hideIndicator value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** Trackers that could not answer: not set up (Jira, Linear) or failing. */
function SourceNotices(props: {
  readonly onRetry: (tracker: IssueTrackerKind) => void;
  readonly sources: ReadonlyArray<IssueTrackerSource>;
  readonly environmentId: EnvironmentId;
}) {
  const openSettings = useSettingsDialogStore((state) => state.openSettings);
  const notices = props.sources.filter((source) => source.status !== "ready");
  if (notices.length === 0) return null;
  return (
    <ul className="space-y-1 border-border/60 border-b px-4 py-2 text-xs">
      {notices.map((source) => (
        <li
          key={source.tracker}
          className={cn(
            "flex items-center gap-2",
            source.status === "error" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium">{source.label}:</span>{" "}
            {source.detail ??
              (source.status === "unconfigured" ? "not set up" : "couldn’t be read")}
          </span>
          {source.status === "error" ? (
            <Button
              size="xs"
              variant="outline"
              aria-label={`Retry ${source.label}`}
              onClick={() => props.onRetry(source.tracker)}
            >
              Retry
            </Button>
          ) : null}
          {source.status === "unconfigured" ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() => openSettings("source-control", props.environmentId)}
            >
              Set up
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

const IssueRows = memo(function IssueRows(props: {
  readonly rows: ReadonlyArray<IssueSummary>;
  readonly selectedKey: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly filtered: boolean;
  readonly onSelect: (issue: IssueSummary) => void;
}) {
  const now = useRelativeTimeTick(60_000);
  if (props.error) {
    return (
      <p role="alert" className="px-4 py-6 text-destructive text-sm">
        {props.error}
      </p>
    );
  }
  if (props.loading) {
    return (
      <div className="flex items-center gap-2 px-4 py-6 text-muted-foreground text-sm">
        <Spinner className="size-3.5" /> Reading issues…
      </div>
    );
  }
  if (props.rows.length === 0) {
    return (
      <p className="px-4 py-6 text-muted-foreground text-sm">
        {props.filtered ? "No issue here matches these filters." : "No issues."}
      </p>
    );
  }
  return (
    <ul aria-label="Issues" className="divide-y divide-border/50">
      {props.rows.map((issue) => {
        const key = issueRefKey(issueRef(issue));
        const updated = Option.map(issue.updatedAt, DateTime.formatIso).pipe(Option.getOrNull);
        return (
          <li key={key}>
            <button
              type="button"
              aria-current={props.selectedKey === key ? "true" : undefined}
              onClick={() => props.onSelect(issue)}
              className={cn(
                "flex w-full min-w-0 items-start gap-2 px-4 py-2 text-left hover:bg-accent/50",
                props.selectedKey === key && "bg-accent/70",
              )}
            >
              <StateBadge
                kind={issueStateBadgeKind(issue.state)}
                iconOnly
                className="mt-0.5 shrink-0"
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm">{issue.title}</div>
                <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
                  <span>{ISSUE_TRACKER_LABELS[issue.tracker]}</span>
                  <span className="tabular-nums">{issue.displayKey}</span>
                  {issue.stateName ? <span>{issue.stateName}</span> : null}
                  {issue.assignees.length > 0 ? <span>{issue.assignees.join(", ")}</span> : null}
                  {issue.labels.slice(0, 3).map((label) => (
                    <LabelChip key={label.name} label={label} />
                  ))}
                </div>
              </div>
              {updated ? (
                <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                  {formatRelativeTimeLabel(updated, now)}
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
});

function IssueDetailPane(props: {
  readonly environmentId: EnvironmentId;
  readonly project: Project;
  readonly issueRef: NonNullable<ReturnType<typeof parseIssueRefKey>>;
  readonly summary: IssueSummary | null;
  readonly onClose: () => void;
}) {
  const { environmentId, project } = props;
  const router = useRouter({ warn: false });
  const handleNewTaskChat = useNewTaskChat();
  const supportsKanban = useSupportsKanban(environmentId);
  const sourceWorktrees = useHostedRpcCapability(
    WS_METHODS.gitCreateWorktreeForProject,
    environmentId,
  ).allowed;
  // The same read the detail panel watches: one request, shared.
  const detail = useIssueDetail({ environmentId, projectId: project.id, ref: props.issueRef });
  const issue = detail.data ?? props.summary;

  // Re-render when the node's tasks change: `openTasksForIssue` reads them (a short list).
  useLocalTasksStore((state) => selectLocalTasksEnvironment(state, environmentId));
  const linkedTasks = issue ? openTasksForIssue(environmentId, project, issue) : [];
  const summaries = useStore(
    (state) => selectEnvironmentState(state, environmentId).sidebarThreadSummaryById,
  );
  const threadIds = useStore(
    (state) => selectEnvironmentState(state, environmentId).threadIdsByProjectId[project.id],
  );
  const describeThread = (threadId: ThreadId) =>
    fullThreadEntry(
      selectEnvironmentState(useStore.getState(), environmentId).sidebarThreadSummaryById[threadId],
    )?.title ?? null;

  const linkedChatIds = new Set(
    linkedTasks.flatMap((task) =>
      task.links.flatMap((link) =>
        link.kind === "thread" && !link.environmentId ? [link.threadId] : [],
      ),
    ),
  );
  // The names a new chat's text gets stay real; the list on screen leaves private chats out.
  const privacy = useSharingPrivacy();
  const chatOptions = (threadIds ?? [])
    .flatMap((threadId) => {
      const summary = fullThreadEntry(summaries[threadId]);
      return summary &&
        summary.archivedAt === null &&
        !linkedChatIds.has(threadId) &&
        !isThreadHiddenWhileSharing(summary, privacy)
        ? [summary]
        : [];
    })
    .toSorted((left, right) =>
      (right.latestUserMessageAt ?? right.createdAt).localeCompare(
        left.latestUserMessageAt ?? left.createdAt,
      ),
    )
    .slice(0, CHAT_OPTION_LIMIT);

  const linkedChatTitle = (threadId: ThreadId) => {
    const summary = fullThreadEntry(summaries[threadId]);
    return (summary && threadTitleWhileSharing(summary, privacy).trim()) || "Chat";
  };

  const openChat = (owner: EnvironmentId, threadId: ThreadId) =>
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(owner, threadId)),
    });

  const actions = issue ? (
    <>
      <Button
        size="xs"
        onClick={() =>
          void startChatFromIssue({
            environmentId,
            project,
            issue,
            sourceWorktrees,
            describeThread,
            open: handleNewTaskChat,
          })
        }
      >
        <MessageSquarePlusIcon /> Start chat
      </Button>
      <Menu>
        <MenuTrigger
          render={<Button size="xs" variant="outline" disabled={chatOptions.length === 0} />}
        >
          <LinkIcon /> Link chat
        </MenuTrigger>
        <MenuPopup align="start" className="max-h-80">
          <MenuGroup>
            <MenuGroupLabel>Recent chats in {project.name}</MenuGroupLabel>
            {chatOptions.map((summary) => (
              <MenuItem
                key={summary.id}
                onClick={() =>
                  void linkChatToIssue({ environmentId, project, issue, threadId: summary.id })
                }
              >
                <span className="truncate">{summary.title.trim() || "Untitled chat"}</span>
              </MenuItem>
            ))}
          </MenuGroup>
        </MenuPopup>
      </Menu>
      {supportsKanban ? (
        <KanbanLinks
          environmentId={environmentId}
          projectId={project.id}
          link={issueTaskLink(issue)}
          title={issueTaskTitle(issue)}
          notes={detail.data ? issueTaskNotes(detail.data) : ""}
        />
      ) : linkedTasks.length === 0 ? (
        <Button
          size="xs"
          variant="outline"
          onClick={() => void addIssueToTasks({ environmentId, project, issue })}
        >
          <ClipboardListIcon /> Add to Tasks
        </Button>
      ) : null}
    </>
  ) : null;

  const linked =
    linkedTasks.length > 0 ? (
      <div className="space-y-1.5 rounded-md border border-border/60 px-3 py-2 text-xs">
        {linkedTasks.map((task) => {
          const chats = task.links.filter((link) => link.kind === "thread");
          return (
            <div key={task.taskId} className="space-y-1">
              <button
                type="button"
                className="flex min-w-0 items-center gap-1.5 font-medium hover:underline"
                onClick={() =>
                  void router.navigate(
                    supportsKanban && task.projectId
                      ? kanbanTaskLocation(environmentId, task.projectId, task.taskId)
                      : buildTaskCardLocation(environmentId, task.taskId),
                  )
                }
              >
                <ClipboardListIcon className="size-3.5 shrink-0" />
                <span className="truncate">{task.title}</span>
              </button>
              {chats.length > 0 ? (
                <ul className="space-y-0.5 pl-5">
                  {chats.map(({ threadId, environmentId: owner, machineLabel }) => (
                    <li key={JSON.stringify([owner ?? environmentId, threadId])}>
                      <button
                        type="button"
                        className="truncate text-muted-foreground hover:text-foreground hover:underline"
                        onClick={() => openChat(owner ?? environmentId, threadId)}
                      >
                        {owner
                          ? `Chat on ${machineLabel ?? "another machine"}`
                          : linkedChatTitle(threadId)}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="pl-5 text-muted-foreground">No chats yet.</p>
              )}
            </div>
          );
        })}
      </div>
    ) : null;

  return (
    <IssueTrackerDetail
      className="fixed inset-0 z-20 bg-background lg:static lg:z-auto lg:w-[min(560px,50%)] lg:shrink-0"
      environmentId={environmentId}
      projectId={project.id}
      issueRef={props.issueRef}
      summary={props.summary}
      actions={actions}
      linked={linked}
      onClose={props.onClose}
    />
  );
}
