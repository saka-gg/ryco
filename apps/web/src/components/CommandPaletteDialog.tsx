"use client";

import { pickableProjectGroups } from "@ryco/client-runtime/projectSettings/organization";
import { useAppKeybindings } from "../appKeybindings";

import { usePresentationTier } from "../hooks/usePresentationTier";
import { useSettingsPageTarget } from "../hooks/useSettingsPageTarget";
import { useThreadExportAction } from "../hooks/useThreadExportAction";
import { useGuestShareAction } from "../hooks/useGuestShareAction";
import { usePromptLinkPaletteItems } from "./promptLinks/usePromptLinkPaletteItems";

import { DeviceIcon } from "./DeviceIcon";

import { isElectron } from "../env";
import { useDeviceName } from "../deviceName";
import { useDesktopWorkspaceState } from "../platform/desktopWorkspace";
import { useHostedHubStore } from "../hostedHub/state";

import {
  scopedProjectKey,
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@ryco/client-runtime/scoped";
import {
  AGENT_CONTROL_WS_METHODS,
  ORCHESTRATION_WS_METHODS,
  WS_METHODS,
  type EnvironmentApi,
  type EnvironmentId,
  type FilesystemBrowseResult,
  type SourceControlRepositoryInfo,
  type ThreadId,
} from "@ryco/contracts";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useNavigate } from "@tanstack/react-router";
import { prefetchFilesystemBrowse, useFilesystemBrowse } from "~/rpc/useProject";
import { useServerConfig } from "~/rpc/serverState";
import { useSourceControlRepositorySearch } from "~/rpc/useSourceControl";
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightLeftIcon,
  ArrowUpIcon,
  BarChart3Icon,
  CalendarClockIcon,
  CheckIcon,
  CopyIcon,
  GitPullRequestCreateIcon,
  GitPullRequestIcon,
  CircleAlertIcon,
  CircleDotIcon,
  Columns2Icon,
  CornerLeftUpIcon,
  EyeIcon,
  EyeOffIcon,
  FileSearchIcon,
  FolderGit2Icon,
  FolderIcon,
  FolderTreeIcon,
  FoldersIcon,
  FolderInputIcon,
  FolderPlusIcon,
  FolderSymlinkIcon,
  InboxIcon,
  HatGlassesIcon,
  MessageCircleDashedIcon,
  MessageSquareIcon,
  PinIcon,
  PinOffIcon,
  Settings2Icon,
  SettingsIcon,
  SquareCheckBigIcon,
  SquarePenIcon,
  TextSearchIcon,
} from "lucide-react";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { LegendListRef } from "@legendapp/list/react";
import { useShallow } from "zustand/react/shallow";
import { availablePaneSplit, useChatPanesStore } from "../chatPanesStore";
import { useCommandPaletteStore } from "../commandPaletteStore";
import { readEnvironmentApi } from "../environmentApi";
import { useNodeCatalog } from "../environments/nodeCatalog";
import { readPrimaryEnvironmentDescriptor, usePrimaryEnvironmentId } from "../environments/primary";
import {
  useSavedEnvironmentRegistryStore,
  useSavedEnvironmentRuntimeStore,
} from "../environments/runtime";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useLogicalProjectSnapshots } from "../hooks/useLogicalProjectSnapshots";
import { useSettings } from "../hooks/useSettings";
import { readLocalApi } from "../localApi";
import {
  getSourceControlDiscoverySnapshot,
  refreshSourceControlDiscovery,
} from "../lib/sourceControlDiscoveryState";
import {
  type ChatThreadActionContext,
  startNewChatFromContext,
  startNewThreadInProjectFromContext,
  startNewThreadFromContext,
} from "../lib/chatThreadActions";
import { CHAT_PROJECT_LABEL, projectPlaceLabel } from "../composerDraftStore";
import { excludeChatProjects, isChatProject } from "@ryco/shared/projectKind";
import { pullRequestLinkSearchTerms } from "@ryco/shared/worktreePullRequests";
import { createThreadWorktreeResolver } from "@ryco/client-runtime/state/threads";
import {
  appendBrowsePathSegment,
  canNavigateUp,
  ensureBrowseDirectoryPath,
  getBrowseDirectoryPath,
  getBrowseLeafPathSegment,
  getBrowseParentPath,
  hasTrailingPathSeparator,
  isExplicitRelativeProjectPath,
  isFilesystemBrowseQuery,
  isSameFilesystemPath,
  resolveProjectPathForDispatch,
} from "@ryco/shared/projectPaths";
import { notifySurfaceLoadFailure } from "./ui/surfaceLoadFailure";
import { useLazyComponentReady } from "../lib/preloadableLazy";
import { getLatestThreadForProject } from "../lib/threadSort";
import { cn, isMacPlatform } from "../lib/utils";
import { deriveLogicalProjectKeyFromSettings } from "../logicalProject";
import {
  selectProjectsAcrossEnvironments,
  selectSidebarThreadsAcrossEnvironments,
  selectSidebarWorktreesAcrossEnvironments,
  useStore,
} from "../store";
import {
  shownThreadTitle,
  useSharingModeActive,
  useSharingModeStore,
  useThreadsVisibleWhileSharing,
} from "../sharingMode";
import { toggleSharingModeWithNotice } from "../sharingModeNotice";
import { requestCustomSnooze } from "../threadLifecycleCommands";
import { isUnarchivedThreadEntry, type SidebarThreadSummary } from "../types";
import { buildThreadRouteParams } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";
import {
  ADDON_ICON_CLASS,
  buildBrowseGroups,
  buildCommandPaletteRows,
  buildCurrentThreadLifecycleActions,
  buildMessageSearchItems,
  buildProjectActionItems,
  buildRootGroups,
  buildSettingsSearchItems,
  buildThreadActionItems,
  COMMAND_PALETTE_VIRTUALIZE_AFTER_ITEMS,
  findHighlightedCommandPaletteItem,
  type CommandPaletteMessageSearchResult,
  type CommandPaletteActionItem,
  type CommandPaletteSubmenuItem,
  type CommandPaletteView,
  filterBrowseEntries,
  filterCommandPaletteGroups,
  getCommandPaletteInputPlaceholder,
  getCommandPaletteMode,
  ITEM_ICON_CLASS,
  RECENT_THREAD_LIMIT,
} from "./CommandPalette.logic";
import { useAppearancePaletteItems } from "./CommandPaletteAppearance";
import {
  CommandPaletteResults,
  CommandPaletteVirtualizedResults,
  scrollCommandPaletteRowIntoView,
} from "./CommandPaletteResults";
import { WorkspaceSearchDialog } from "./workspaceSearch/WorkspaceSearchDialog";
import { ProjectFavicon } from "./ProjectFavicon";
import {
  buildSettingsSearchIndex,
  describeSettingsSearchEntry,
  filterSettingsSearchEntries,
  readSettingsSearchScope,
  settingsSearchEntryDestination,
} from "./settings/settingsSearchIndex";
import { requestSettingsReveal, settingsSearchRevealTarget } from "./settings/settingsSearchReveal";
import { settingsMessages } from "@ryco/client-runtime/i18n/messages/settings";
import { settingsSearchMessages } from "@ryco/client-runtime/i18n/messages/settingsSearch";
import { useTranslation } from "../i18n";
import {
  ADD_PROJECT_SETUP_REQUIRED_FALLBACK_HINT,
  ADD_PROJECT_SETUP_REQUIRED_LABEL,
  buildAddProjectEnvironmentOptions,
  buildAddProjectRemoteSourceReadiness,
  buildCloneRepositoryInput,
  canPickProjectFolderNatively,
  cloneUrlForRemoteProjectSource,
  getLocalFileManagerName,
  listAddProjectRemoteSources,
  lookupRemoteRepository,
  openOrCreateProjectAtPath,
  remoteProjectSourceIcon,
  remoteProjectSourceProvider,
  remoteRepositoryInputPlaceholder,
  remoteRepositoryItemValue,
  repositorySlugFromNameWithOwner,
  resolveAddProjectBrowsePlatform,
  resolveAddProjectInitialPath,
  resolveRemoteRepositoryInput,
  validateAddProjectPath,
  type AddProjectRemoteSource,
  type AddProjectRemoteSourceReadiness,
} from "./projectNodes/addProjectSources";
import {
  addProjectDialogAvailable,
  openAddProject as openAddProjectDialog,
  openCopyProject,
} from "./projectNodes/projectNodesDialogStore";
import { useCreatePullRequestDialogStore } from "./pullRequests/create/createPullRequestDialogStore";
import { LazyCreatePullRequestDialogHost } from "./pullRequests/create/lazyCreatePullRequestDialogHost";
import {
  buildProjectCheckoutOptions,
  projectCheckoutQualifier,
  type ProjectCheckoutOption,
} from "../projectCheckouts.logic";
import { ThreadRowLeadingStatus, ThreadRowTrailingStatus } from "./ThreadStatusIndicators";
import {
  Command,
  CommandDialogPopup,
  CommandFooter,
  CommandInput,
  CommandPanel,
} from "./ui/command";
import { Button } from "./ui/button";
import { Kbd, KbdGroup } from "./ui/kbd";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { useComposerHandleContext } from "../composerHandleContext";
import { useHostedRpcCapability, type HostedRpcCapability } from "../hostedHub/capabilities";
import { hostedCapabilityCopy, hostedSwitchTargetLabel } from "../hostedHub/switchTarget";
import { openAutomationsDialog } from "./automations/automationsDialogStore";
import { openSessionImportDialog } from "./sessionImport/sessionImportDialogStore";
import { openWhatsNewDialog } from "./whatsNew/whatsNewDialogStore";
import { APP_BASE_NAME, APP_VERSION } from "../branding";
import { openPromoteChatDialog, useCanPromoteChat } from "./chat/promoteChatDialogStore";
import {
  continueElsewhereSourceSupported,
  openContinueElsewhereDialog,
} from "./chat/continueElsewhereDialogStore";
import { readEnvironmentServerConfig } from "../hooks/useChatsAvailability";
import { getPresentationTier } from "../lib/presentationTier";
import { buildProjectsPageLocation } from "../projectsRoute";
import { buildPullRequestsPageLocation } from "../pullRequestsRoute";
import { useSettingsDialogStore } from "../settingsDialogStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { carryWorkspaceSearchToThread } from "../workspaceRouteSearch";
import { resolveThreadPinCommandPresentation, toggleThreadPin } from "../threadPinning";
import { errorMessage } from "~/lib/errorMessage";

const startNewTemporaryChat = (context: ChatThreadActionContext) =>
  import("../temporaryChats").then((chats) => chats.startNewTemporaryChat(context));

const EMPTY_BROWSE_ENTRIES: FilesystemBrowseResult["entries"] = [];
const BROWSE_STALE_TIME_MS = 30_000;
const MESSAGE_SEARCH_MIN_QUERY_LENGTH = 2;
const MESSAGE_SEARCH_LIMIT = 20;

type AddProjectCloneFlow =
  | {
      readonly step: "repository";
      readonly environmentId: EnvironmentId;
      readonly source: AddProjectRemoteSource;
    }
  | {
      readonly step: "confirm";
      readonly environmentId: EnvironmentId;
      readonly source: AddProjectRemoteSource;
      readonly repositoryInput: string;
      readonly repository: SourceControlRepositoryInfo | null;
      readonly remoteUrl: string;
    };

/**
 * Lucide's sparkles, inline: importing the icon here would regroup the shell's
 * icon chunks into one more file.
 */
function WhatsNewGlyph() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={ITEM_ICON_CLASS}
    >
      <path d="M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z" />
      <path d="M20 2v4" />
      <path d="M22 4h-4" />
      <circle cx="4" cy="20" r="2" />
    </svg>
  );
}

function remoteProjectInputPlaceholder(flow: AddProjectCloneFlow | null): string | null {
  if (!flow) return null;
  if (flow.step === "confirm") return null;
  return remoteRepositoryInputPlaceholder(flow.source);
}

/** The description of a palette item whose action the connection cannot run right now. */
function unavailableDescription(
  capability: HostedRpcCapability,
  nodeLabel: string | null,
): { description?: string } {
  const reason = hostedCapabilityCopy(capability, nodeLabel);
  return reason ? { description: reason } : {};
}

export function CommandPaletteDialog() {
  // A workspace search (quick open or find in files) takes the command list's
  // place while the store names one.
  const showsCommands = useCommandPaletteStore(
    (store) => store.open && store.workspaceSearchMode === null,
  );
  const setOpen = useCommandPaletteStore((store) => store.setOpen);
  const createPullRequestRequested = useCreatePullRequestDialogStore(
    (store) => store.request !== null,
  );
  // "New pull request…" opens its dialog after the palette closes, so the host
  // lives beside the palette. A failed chunk drops the request and offers a
  // Retry that repeats it.
  const createPullRequestHostReady = useLazyComponentReady(
    LazyCreatePullRequestDialogHost,
    createPullRequestRequested,
    {
      onLoadError: (error) => {
        const request = useCreatePullRequestDialogStore.getState().request;
        useCreatePullRequestDialogStore.setState({ open: false, request: null });
        notifySurfaceLoadFailure("pull request dialog", error, () => {
          if (request) useCreatePullRequestDialogStore.getState().openFor(request);
        });
      },
    },
  );

  useEffect(() => {
    return () => {
      setOpen(false);
    };
  }, [setOpen]);

  return (
    <>
      {showsCommands ? <OpenCommandPaletteDialog /> : <WorkspaceSearchDialog />}
      {createPullRequestRequested && createPullRequestHostReady ? (
        <LazyCreatePullRequestDialogHost />
      ) : null}
    </>
  );
}

function OpenCommandPaletteDialog() {
  // hosted-capability: routed node
  const dispatchCapability = useHostedRpcCapability(ORCHESTRATION_WS_METHODS.dispatchCommand, null);
  // hosted-capability: routed node
  const addProjectCapability = useHostedRpcCapability(WS_METHODS.projectsAdd, null);
  // hosted-capability: routed node
  const statisticsCapability = useHostedRpcCapability(WS_METHODS.serverGetStatistics, null);
  // hosted-capability: routed node
  const sessionImportCapability = useHostedRpcCapability(WS_METHODS.sessionImportRun, null);
  // hosted-capability: routed node
  const pullRequestsCapability = useHostedRpcCapability(
    WS_METHODS.sourceControlListChangeRequests,
    null,
  );
  // hosted-capability: routed node
  const projectsCapability = useHostedRpcCapability(WS_METHODS.projectsList, null);
  // hosted-capability: routed node
  const automationsCapability = useHostedRpcCapability(
    AGENT_CONTROL_WS_METHODS.automationCentre,
    null,
  );
  // hosted-capability: routed node
  const createPullRequestCapability = useHostedRpcCapability(
    WS_METHODS.sourceControlCreateChangeRequest,
    null,
  );
  const routedNodeLabel = useHostedHubStore((state) => hostedSwitchTargetLabel(state));
  const openCreatePullRequest = useCreatePullRequestDialogStore((store) => store.openFor);
  const navigate = useNavigate();
  const setOpen = useCommandPaletteStore((store) => store.setOpen);
  const openIntent = useCommandPaletteStore((store) => store.openIntent);
  const clearOpenIntent = useCommandPaletteStore((store) => store.clearOpenIntent);
  // Read once per open. Only the desktop sidebar registers the reader, so the
  // frozen phone tier gets no lifecycle actions.
  const [currentThreadLifecycle] = useState(
    () => useCommandPaletteStore.getState().readCurrentThreadLifecycle?.() ?? null,
  );
  const tasksAvailable = useCommandPaletteStore((store) => store.tasksAvailable);
  const openWorkspaceSearch = useCommandPaletteStore((store) => store.openWorkspaceSearch);
  const composerHandleRef = useComposerHandleContext();
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const isActionsOnly = deferredQuery.startsWith(">");
  const [highlightedItemValue, setHighlightedItemValue] = useState<string | null>(null);
  const resultListRef = useRef<LegendListRef | null>(null);
  const settings = useSettings();
  const pinnedThreadKeys = useUiStateStore((state) => state.pinnedThreadKeys);
  const primaryServerConfig = useServerConfig();
  const {
    activeContextIsChat,
    activeContextOffline,
    activeDraftThread,
    activeThread,
    chatTarget,
    defaultProjectRef,
    handleNewChat,
    handleNewThread,
  } = useHandleNewThread();
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  // Project lists never offer chats; "No project" entries stand in for them. Archived
  // projects leave them too, and pinned ones lead.
  const pickerProjects = useMemo(
    () => pickableProjectGroups(excludeChatProjects(projects), (project) => [project]),
    [projects],
  );
  // Archived threads may be stubs: they still name message-search results
  // (title, project), while thread actions list only unarchived threads.
  // Sharing mode leaves threads with a private tag out of every list and search result.
  const allThreads = useStore(useShallow(selectSidebarThreadsAcrossEnvironments));
  const threads = useThreadsVisibleWhileSharing(allThreads);
  const hiddenThreadIds = useMemo(() => {
    if (threads === allThreads) return null;
    const keyOf = (thread: { readonly environmentId: EnvironmentId; readonly id: ThreadId }) =>
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const shown = new Set(threads.map(keyOf));
    return new Set(allThreads.map(keyOf).filter((key) => !shown.has(key)));
  }, [allThreads, threads]);
  const unarchivedThreads = useMemo(() => threads.filter(isUnarchivedThreadEntry), [threads]);
  const worktrees = useStore(useShallow(selectSidebarWorktreesAcrossEnvironments));
  // A thread is found by its workspace's pull requests too (`#123`, `owner/repo#123`, the URL),
  // as one search field so a workspace with many pull requests does not sink their rank.
  const threadPullRequestSearchTerms = useMemo(() => {
    const worktreeOf = createThreadWorktreeResolver(worktrees);
    return (thread: SidebarThreadSummary): ReadonlyArray<string> => {
      const pullRequests = worktreeOf(thread)?.pullRequests;
      return pullRequests && pullRequests.length > 0
        ? [pullRequestLinkSearchTerms(pullRequests).join(" ")]
        : [];
    };
  }, [worktrees]);
  const keybindings = useAppKeybindings();
  const [viewStack, setViewStack] = useState<CommandPaletteView[]>([]);
  const currentView = viewStack.at(-1) ?? null;
  const isRootView = currentView === null;
  const [browseGeneration, setBrowseGeneration] = useState(0);
  const [addProjectEnvironmentId, setAddProjectEnvironmentId] = useState<EnvironmentId | null>(
    null,
  );
  const [isPickingProjectFolder, setIsPickingProjectFolder] = useState(false);
  const [addProjectCloneFlow, setAddProjectCloneFlow] = useState<AddProjectCloneFlow | null>(null);
  const [isRemoteProjectLookingUp, setIsRemoteProjectLookingUp] = useState(false);
  const [isRemoteProjectCloning, setIsRemoteProjectCloning] = useState(false);
  const [messageSearchResults, setMessageSearchResults] = useState<
    CommandPaletteMessageSearchResult[]
  >([]);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primaryEnvironmentLabel = useDeviceName();
  const deviceCatalog = useDesktopWorkspaceState();
  const hostedNodes = useHostedHubStore((state) => state.nodes);
  const savedEnvironmentRegistry = useSavedEnvironmentRegistryStore((state) => state.byId);
  const savedEnvironmentRuntimeById = useSavedEnvironmentRuntimeStore((state) => state.byId);
  const nodeCount = useNodeCatalog().length;

  const addProjectEnvironmentOptions = useMemo(
    () =>
      buildAddProjectEnvironmentOptions({
        primaryEnvironmentId,
        primaryEnvironmentLabel,
        savedEnvironments: savedEnvironmentRegistry,
        savedEnvironmentRuntimeById,
        localHubEnvironmentId: deviceCatalog.localEnvironmentId,
        machines: isElectron ? deviceCatalog.machines : hostedNodes,
      }),
    [
      primaryEnvironmentId,
      primaryEnvironmentLabel,
      deviceCatalog,
      hostedNodes,
      savedEnvironmentRegistry,
      savedEnvironmentRuntimeById,
    ],
  );
  const defaultAddProjectEnvironmentId = addProjectEnvironmentOptions[0]?.environmentId ?? null;
  const browseEnvironmentId = addProjectEnvironmentId ?? defaultAddProjectEnvironmentId;
  const browseEnvironmentPlatform = useMemo(
    () =>
      resolveAddProjectBrowsePlatform({
        environmentId: browseEnvironmentId,
        primaryEnvironmentId,
        readPrimaryPlatformOs: () => readPrimaryEnvironmentDescriptor()?.platform.os ?? null,
        savedEnvironmentRuntimeById,
      }),
    [browseEnvironmentId, primaryEnvironmentId, savedEnvironmentRuntimeById],
  );
  const isRemoteProjectCloneFlow = addProjectCloneFlow !== null;
  const isRemoteProjectRepositoryStep = addProjectCloneFlow?.step === "repository";
  const remoteRepositoryProvider =
    isRemoteProjectRepositoryStep && addProjectCloneFlow
      ? remoteProjectSourceProvider(addProjectCloneFlow.source)
      : null;
  const remoteRepositoryQuery = isRemoteProjectRepositoryStep ? deferredQuery.trim() : "";
  const remoteRepositorySearchQuery = useSourceControlRepositorySearch({
    environmentId:
      addProjectCloneFlow?.step === "repository" ? addProjectCloneFlow.environmentId : null,
    provider: remoteRepositoryProvider,
    query: remoteRepositoryQuery,
    limit: 25,
    enabled:
      addProjectCloneFlow?.step === "repository" &&
      addProjectCloneFlow.source !== "url" &&
      remoteRepositoryProvider === "bitbucket",
  });
  const isBrowsing =
    !isRemoteProjectRepositoryStep && isFilesystemBrowseQuery(query, browseEnvironmentPlatform);
  const paletteMode = getCommandPaletteMode({ currentView, isBrowsing });
  const canSearchMessages =
    isRootView && !isActionsOnly && !isBrowsing && !isRemoteProjectCloneFlow;
  const messageSearchQuery = canSearchMessages ? deferredQuery.trim() : "";
  const [debouncedMessageSearchQuery] = useDebouncedValue(messageSearchQuery, { wait: 200 });
  const messageSearchEnvironmentIds = useMemo(() => {
    const seenEnvironmentIds = new Set<EnvironmentId>();
    const environmentIds: EnvironmentId[] = [];
    for (const thread of threads) {
      if (seenEnvironmentIds.has(thread.environmentId)) continue;
      seenEnvironmentIds.add(thread.environmentId);
      environmentIds.push(thread.environmentId);
    }
    for (const project of projects) {
      if (seenEnvironmentIds.has(project.environmentId)) continue;
      seenEnvironmentIds.add(project.environmentId);
      environmentIds.push(project.environmentId);
    }
    return environmentIds;
  }, [projects, threads]);

  useEffect(() => {
    const searchQuery = debouncedMessageSearchQuery.trim();
    if (
      !canSearchMessages ||
      searchQuery.length < MESSAGE_SEARCH_MIN_QUERY_LENGTH ||
      messageSearchEnvironmentIds.length === 0
    ) {
      setMessageSearchResults([]);
      return;
    }

    let cancelled = false;
    const searches = messageSearchEnvironmentIds.map(async (environmentId) => {
      const api = readEnvironmentApi(environmentId);
      if (!api) {
        return [];
      }

      try {
        const results = await api.orchestration.searchThreadMessages({
          query: searchQuery,
          limit: MESSAGE_SEARCH_LIMIT,
        });
        return results.map((result) =>
          Object.assign({ environmentId, matchedQuery: searchQuery }, result),
        );
      } catch {
        return [];
      }
    });

    void Promise.all(searches).then((resultsByEnvironment) => {
      if (cancelled) {
        return;
      }
      setMessageSearchResults(
        resultsByEnvironment
          .flat()
          .toSorted((left, right) => right.timestamp.localeCompare(left.timestamp))
          .slice(0, MESSAGE_SEARCH_LIMIT),
      );
    });

    return () => {
      cancelled = true;
    };
  }, [canSearchMessages, debouncedMessageSearchQuery, messageSearchEnvironmentIds]);
  const getAddProjectInitialQueryForEnvironment = useCallback(
    (environmentId: EnvironmentId | null): string =>
      resolveAddProjectInitialPath({
        environmentId,
        primaryEnvironmentId,
        primaryServerConfig,
        primarySettings: settings,
        savedEnvironmentRuntimeById,
      }),
    [primaryEnvironmentId, primaryServerConfig, savedEnvironmentRuntimeById, settings],
  );

  // Machines can share thread and project IDs, so every lookup goes by the scoped key.
  const projectByKey = useMemo(
    () =>
      new Map(
        projects.map((project) => [
          scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
          project,
        ]),
      ),
    [projects],
  );
  const projectTitleByKey = useMemo(
    () =>
      new Map(
        Array.from(projectByKey, ([key, project]) => [
          key,
          projectPlaceLabel(project, project.name),
        ]),
      ),
    [projectByKey],
  );
  const threadTitleByKey = useMemo(
    () =>
      new Map(
        threads.map((thread) => [
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          thread.title,
        ]),
      ),
    [threads],
  );
  const projectTitleByThreadKey = useMemo(
    () =>
      new Map(
        threads.map((thread) => [
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          projectTitleByKey.get(
            scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
          ) ?? "",
        ]),
      ),
    [projectTitleByKey, threads],
  );
  const routeThreadEnvironmentId = activeThread?.environmentId ?? null;
  const routeThreadId = activeThread?.id ?? null;
  const openMessageSearchResult = useCallback(
    async (result: CommandPaletteMessageSearchResult) => {
      const resultThreadRef = scopeThreadRef(result.environmentId, result.threadId);
      await navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(resultThreadRef),
        // The open panel stays as it is within this thread, and follows to
        // another minus a pin or a page that only mean something here.
        search: (previous: Record<string, unknown>) => ({
          ...carryWorkspaceSearchToThread(previous, {
            from:
              routeThreadEnvironmentId && routeThreadId
                ? scopeThreadRef(routeThreadEnvironmentId, routeThreadId)
                : null,
            to: resultThreadRef,
          }),
          messageId: result.messageId,
        }),
      });
    },
    [navigate, routeThreadEnvironmentId, routeThreadId],
  );
  const messageSearchItems = useMemo(
    () =>
      buildMessageSearchItems({
        searchResults:
          hiddenThreadIds === null
            ? messageSearchResults
            : messageSearchResults.filter(
                (result) =>
                  !hiddenThreadIds.has(
                    scopedThreadKey(scopeThreadRef(result.environmentId, result.threadId)),
                  ),
              ),
        threadTitleByKey,
        projectTitleByThreadKey,
        icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
        runMessage: openMessageSearchResult,
      }),
    [
      hiddenThreadIds,
      messageSearchResults,
      openMessageSearchResult,
      projectTitleByThreadKey,
      threadTitleByKey,
    ],
  );

  const activeThreadKey = activeThread
    ? scopedThreadKey(scopeThreadRef(activeThread.environmentId, activeThread.id))
    : null;
  const activeThreadPinCommand = resolveThreadPinCommandPresentation({
    threadKey: activeThreadKey,
    pinned: activeThreadKey ? pinnedThreadKeys[activeThreadKey] === true : false,
  });
  const currentProjectEnvironmentId =
    activeThread?.environmentId ?? activeDraftThread?.environmentId ?? null;
  const currentProjectId = activeThread?.projectId ?? activeDraftThread?.projectId ?? null;
  const currentProjectKey =
    currentProjectEnvironmentId && currentProjectId
      ? scopedProjectKey(scopeProjectRef(currentProjectEnvironmentId, currentProjectId))
      : null;
  const currentProjectCwd = currentProjectKey
    ? (projectByKey.get(currentProjectKey)?.cwd ?? null)
    : null;
  // Null for a chat: it is no project to open, copy or start another thread in.
  const currentProjectTitle =
    currentProjectKey && !activeContextIsChat
      ? (projectTitleByKey.get(currentProjectKey) ?? null)
      : null;
  const currentProjectCwdForBrowse =
    browseEnvironmentId && currentProjectEnvironmentId === browseEnvironmentId
      ? currentProjectCwd
      : null;
  const relativePathNeedsActiveProject =
    isExplicitRelativeProjectPath(query.trim()) && currentProjectCwdForBrowse === null;
  const browseDirectoryPath = isBrowsing ? getBrowseDirectoryPath(query) : "";
  const browseFilterQuery =
    isBrowsing && !hasTrailingPathSeparator(query) ? getBrowseLeafPathSegment(query) : "";

  const browseQuery = useFilesystemBrowse({
    environmentId: browseEnvironmentId,
    partialPath: browseDirectoryPath,
    cwd: currentProjectCwdForBrowse,
    staleTime: BROWSE_STALE_TIME_MS,
    enabled:
      isBrowsing &&
      browseDirectoryPath.length > 0 &&
      browseEnvironmentId !== null &&
      !relativePathNeedsActiveProject,
  });
  const browseResult = browseQuery.data;
  const isBrowsePending = browseQuery.isPending;
  const browseEntries = browseResult?.entries ?? EMPTY_BROWSE_ENTRIES;
  const isAtWorkspaceAccessRoot =
    browseResult?.workspaceAccessRoot !== undefined &&
    isSameFilesystemPath(browseResult.parentPath, browseResult.workspaceAccessRoot);
  const canBrowseUp =
    isBrowsing &&
    !relativePathNeedsActiveProject &&
    !isAtWorkspaceAccessRoot &&
    canNavigateUp(browseDirectoryPath);
  const { filteredEntries: filteredBrowseEntries, exactEntry: exactBrowseEntry } = useMemo(
    () => filterBrowseEntries({ browseEntries, browseFilterQuery, highlightedItemValue }),
    [browseEntries, browseFilterQuery, highlightedItemValue],
  );

  const prefetchBrowsePath = useCallback(
    (partialPath: string) => {
      prefetchFilesystemBrowse({
        environmentId: browseEnvironmentId,
        partialPath,
        cwd: currentProjectCwdForBrowse,
        staleTime: BROWSE_STALE_TIME_MS,
      });
    },
    [browseEnvironmentId, currentProjectCwdForBrowse],
  );

  // Keep parent navigation warm without probing highlighted child folders,
  // which can trigger repeated OS permission prompts on protected locations.
  useEffect(() => {
    if (!isBrowsing) return;

    if (canBrowseUp) {
      prefetchBrowsePath(getBrowseParentPath(query)!);
    }
  }, [canBrowseUp, isBrowsing, prefetchBrowsePath, query]);

  const openProjectFromSearch = useMemo(
    () => async (project: (typeof projects)[number]) => {
      useUiStateStore
        .getState()
        .setProjectExpanded(deriveLogicalProjectKeyFromSettings(project, settings), true);
      const latestThread = getLatestThreadForProject(
        threads.filter((thread) => thread.environmentId === project.environmentId),
        project.id,
        settings.sidebarThreadSortOrder,
      );
      if (latestThread) {
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(
            scopeThreadRef(latestThread.environmentId, latestThread.id),
          ),
        });
        return;
      }

      await handleNewThread(scopeProjectRef(project.environmentId, project.id), {
        envMode: settings.defaultThreadEnvMode,
      });
    },
    [handleNewThread, navigate, settings, threads],
  );

  const projectSearchItems = useMemo(
    () =>
      buildProjectActionItems({
        projects: pickerProjects,
        valuePrefix: "project",
        icon: (project) => (
          <ProjectFavicon
            environmentId={project.environmentId}
            cwd={project.cwd}
            projectId={project.id}
            customAvatarContentHash={project.customAvatarContentHash ?? null}
            className={ITEM_ICON_CLASS}
          />
        ),
        runProject: openProjectFromSearch,
      }),
    [openProjectFromSearch, pickerProjects],
  );

  // One entry per checkout (a project on one environment), labelled like the
  // pages' checkout switchers (environment only when checkouts share a name).
  // Archived projects stay here, last, so their pages (and Unarchive) remain reachable.
  const { rankedSnapshots: logicalProjects } = useLogicalProjectSnapshots();
  const checkoutOptions = useMemo(
    () => buildProjectCheckoutOptions(logicalProjects),
    [logicalProjects],
  );
  /** One palette row per checkout, as the pages' checkout switchers label it. */
  const buildCheckoutItems = useCallback(
    (
      valuePrefix: string,
      run: (option: ProjectCheckoutOption) => Promise<void>,
    ): CommandPaletteActionItem[] => {
      const options = checkoutOptions;
      return options.map((option) => {
        const environment = projectCheckoutQualifier(option, options);
        const project = projectByKey.get(
          scopedProjectKey(scopeProjectRef(option.environmentId, option.projectId)),
        );
        return {
          kind: "action",
          value: `${valuePrefix}:${option.environmentId}:${option.projectId}`,
          searchTerms: [option.name, option.cwd, ...(environment ? [environment] : [])],
          title: environment ? `${option.name} · ${environment}` : option.name,
          description: option.cwd,
          icon: (
            <ProjectFavicon
              environmentId={option.environmentId}
              cwd={option.cwd}
              projectId={option.projectId}
              customAvatarContentHash={project?.customAvatarContentHash ?? null}
              className={ITEM_ICON_CLASS}
            />
          ),
          run: () => run(option),
        };
      });
    },
    [checkoutOptions, projectByKey],
  );
  const pullRequestRepositoryItems = useMemo(
    () =>
      buildCheckoutItems("pull-requests-in", async (option) => {
        await navigate(
          buildPullRequestsPageLocation({
            environmentId: option.environmentId,
            projectId: option.projectId,
          }),
        );
      }),
    [buildCheckoutItems, navigate],
  );
  const projectCheckoutItems = useMemo(
    () =>
      buildCheckoutItems("project-in", async (option) => {
        await navigate(
          buildProjectsPageLocation({
            environmentId: option.environmentId,
            projectId: option.projectId,
          }),
        );
      }),
    [buildCheckoutItems, navigate],
  );
  // The create dialog opens over whatever is on screen; the new request then
  // opens on the pull requests page.
  const startCreatePullRequest = useCallback(
    (option: ProjectCheckoutOption) => {
      setOpen(false);
      openCreatePullRequest({
        environmentId: option.environmentId,
        projectId: option.projectId,
        cwd: option.cwd,
        repositoryName: option.name,
      });
    },
    [openCreatePullRequest, setOpen],
  );
  const newPullRequestRepositoryItems = useMemo(
    () =>
      buildCheckoutItems("new-pull-request-in", async (option) => {
        startCreatePullRequest(option);
      }),
    [buildCheckoutItems, startCreatePullRequest],
  );

  const threadActionContext = useMemo(
    () => ({
      activeContextIsChat,
      activeContextOffline,
      activeDraftThread,
      activeThread,
      chatTarget,
      defaultProjectRef,
      defaultThreadEnvMode: settings.defaultThreadEnvMode,
      handleNewChat,
      handleNewThread,
    }),
    [
      activeContextIsChat,
      activeContextOffline,
      activeDraftThread,
      activeThread,
      chatTarget,
      defaultProjectRef,
      handleNewChat,
      handleNewThread,
      settings.defaultThreadEnvMode,
    ],
  );
  // The active thread's chat, when it is one: "Turn chat into project…" acts on it.
  const activeChatPromotion = useMemo(() => {
    if (!activeThread) return null;
    const project = projects.find(
      (candidate) =>
        candidate.environmentId === activeThread.environmentId &&
        candidate.id === activeThread.projectId,
    );
    return project && isChatProject(project)
      ? {
          projectRef: scopeProjectRef(project.environmentId, project.id),
          threadRef: scopeThreadRef(activeThread.environmentId, activeThread.id),
          title: activeThread.title,
        }
      : null;
  }, [activeThread, projects]);
  // "Continue on another computer…" for the active thread: offered where its machine can send a
  // move, as in the thread's menu. The dialog says why a thread can't go yet (a running turn…).
  const continueElsewhereThreadRef =
    activeThread &&
    activeChatPromotion === null &&
    continueElsewhereSourceSupported(readEnvironmentServerConfig(activeThread.environmentId))
      ? scopeThreadRef(activeThread.environmentId, activeThread.id)
      : null;
  const activeChatKey = activeChatPromotion && scopedThreadKey(activeChatPromotion.threadRef);
  const activeChatRevealed = useSharingModeStore(
    (state) => activeChatKey !== null && state.revealedThreadKeys.has(activeChatKey),
  );
  const activeChatCovered =
    activeChatKey !== null && !activeChatRevealed && hiddenThreadIds?.has(activeChatKey) === true;
  const canPromoteActiveChat = useCanPromoteChat(
    activeChatPromotion?.projectRef.environmentId ?? null,
  );
  const newChatItem = useMemo<CommandPaletteActionItem | null>(
    () =>
      chatTarget
        ? {
            kind: "action",
            value: "new-thread-in:no-project",
            searchTerms: [CHAT_PROJECT_LABEL, "chat", "without project", "no project", "scratch"],
            title: CHAT_PROJECT_LABEL,
            description: "A chat in its own folder · turn it into a project later",
            icon: <MessageCircleDashedIcon className={ITEM_ICON_CLASS} />,
            run: async () => {
              await startNewChatFromContext(threadActionContext);
            },
          }
        : null,
    [chatTarget, threadActionContext],
  );
  const projectThreadItems = useMemo(
    () => [
      ...(newChatItem ? [newChatItem] : []),
      ...buildProjectActionItems({
        projects: pickerProjects,
        valuePrefix: "new-thread-in",
        icon: (project) => (
          <ProjectFavicon
            environmentId={project.environmentId}
            cwd={project.cwd}
            projectId={project.id}
            customAvatarContentHash={project.customAvatarContentHash ?? null}
            className={ITEM_ICON_CLASS}
          />
        ),
        runProject: async (project) => {
          await startNewThreadInProjectFromContext(
            threadActionContext,
            scopeProjectRef(project.environmentId, project.id),
          );
        },
      }),
    ],
    [newChatItem, pickerProjects, threadActionContext],
  );

  const allThreadItems = useMemo(
    () =>
      buildThreadActionItems({
        threads: unarchivedThreads,
        activeThreadKey,
        projectTitleByKey,
        sortOrder: settings.sidebarThreadSortOrder,
        icon: <MessageSquareIcon className={ITEM_ICON_CLASS} />,
        renderLeadingContent: (thread) => <ThreadRowLeadingStatus thread={thread} />,
        renderTrailingContent: (thread) => <ThreadRowTrailingStatus thread={thread} />,
        extraSearchTerms: threadPullRequestSearchTerms,
        runThread: async (thread) => {
          await navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(scopeThreadRef(thread.environmentId, thread.id)),
          });
        },
      }),
    [
      activeThreadKey,
      navigate,
      projectTitleByKey,
      settings.sidebarThreadSortOrder,
      threadPullRequestSearchTerms,
      unarchivedThreads,
    ],
  );
  const recentThreadItems = allThreadItems.slice(0, RECENT_THREAD_LIMIT);
  // Threads the mounted split can take: same machine, not already open, and a
  // free edge beside the focused pane.
  const paneRoot = useChatPanesStore((state) => state.root);
  const paneAnchor = useChatPanesStore((state) => state.activeRef);
  const splitThreadItems = useMemo(
    () =>
      paneAnchor
        ? buildThreadActionItems({
            threads: unarchivedThreads.filter(
              (thread) =>
                availablePaneSplit(
                  paneRoot,
                  paneAnchor,
                  scopeThreadRef(thread.environmentId, thread.id),
                ) !== null,
            ),
            projectTitleByKey,
            sortOrder: settings.sidebarThreadSortOrder,
            icon: <Columns2Icon className={ITEM_ICON_CLASS} />,
            renderLeadingContent: (thread) => <ThreadRowLeadingStatus thread={thread} />,
            renderTrailingContent: (thread) => <ThreadRowTrailingStatus thread={thread} />,
            runThread: async (thread) => {
              useChatPanesStore.getState().open(scopeThreadRef(thread.environmentId, thread.id));
            },
          })
        : [],
    [paneAnchor, paneRoot, projectTitleByKey, settings.sidebarThreadSortOrder, unarchivedThreads],
  );

  function pushPaletteView(view: CommandPaletteView): void {
    setViewStack((previousViews) => [
      ...previousViews,
      {
        addonIcon: view.addonIcon,
        groups: view.groups,
        ...(view.initialQuery ? { initialQuery: view.initialQuery } : {}),
      },
    ]);
    setHighlightedItemValue(null);
    setQuery(view.initialQuery ?? "");
  }

  function pushView(item: CommandPaletteSubmenuItem): void {
    pushPaletteView({
      addonIcon: item.addonIcon,
      groups: item.groups,
      ...(item.initialQuery ? { initialQuery: item.initialQuery } : {}),
    });
  }

  function popView(): void {
    setAddProjectCloneFlow(null);
    if (viewStack.length <= 1) {
      setAddProjectEnvironmentId(null);
    }
    setViewStack((previousViews) => previousViews.slice(0, -1));
    setHighlightedItemValue(null);
    setQuery("");
  }

  function handleQueryChange(nextQuery: string): void {
    setHighlightedItemValue(null);
    setQuery(nextQuery);
    if (nextQuery === "" && currentView?.initialQuery) {
      popView();
    }
  }

  const startAddProjectBrowse = useCallback(
    (environmentId: EnvironmentId): void => {
      setAddProjectEnvironmentId(environmentId);
      setAddProjectCloneFlow(null);
      pushPaletteView({
        addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
        groups: [],
        initialQuery: getAddProjectInitialQueryForEnvironment(environmentId),
      });
    },
    [getAddProjectInitialQueryForEnvironment],
  );

  const startAddProjectClone = useCallback(
    (environmentId: EnvironmentId, source: AddProjectRemoteSource): void => {
      setAddProjectEnvironmentId(environmentId);
      setAddProjectCloneFlow({ step: "repository", environmentId, source });
      pushPaletteView({
        addonIcon: remoteProjectSourceIcon(source, ADDON_ICON_CLASS),
        groups: [],
        initialQuery: "",
      });
    },
    [],
  );

  const openSettings = useSettingsDialogStore((s) => s.openSettings);
  const settingsPageTarget = useSettingsPageTarget();
  const openSourceControlSettings = useCallback(() => {
    setOpen(false);
    openSettings("source-control");
  }, [openSettings, setOpen]);

  const buildAddProjectSourceGroups = useCallback(
    (
      environmentId: EnvironmentId,
      readinessBySource: AddProjectRemoteSourceReadiness,
    ): CommandPaletteView["groups"] => {
      const sourceItems: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [
        {
          kind: "action",
          value: `action:add-project:${environmentId}:local`,
          searchTerms: ["local", "folder", "directory", "browse"],
          title: "Local folder",
          description: "Browse a folder on disk",
          icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
          keepOpen: true,
          run: async () => {
            startAddProjectBrowse(environmentId);
          },
        },
      ];

      for (const option of listAddProjectRemoteSources(readinessBySource)) {
        const { source, label, title, description } = option;
        const disabledHint = option.hint;

        const titleTrailingContent = option.ready ? undefined : (
          <span className="ml-auto">
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="outline"
                    size="xs"
                    className="h-5 rounded-sm px-1.5 text-[10px] text-warning-foreground"
                    onClick={() => {
                      openSourceControlSettings();
                    }}
                  >
                    {ADD_PROJECT_SETUP_REQUIRED_LABEL}
                  </Button>
                }
              />
              <TooltipPopup align="end" side="left">
                {disabledHint ?? ADD_PROJECT_SETUP_REQUIRED_FALLBACK_HINT}
              </TooltipPopup>
            </Tooltip>
          </span>
        );

        if (!option.ready) {
          sourceItems.push({
            kind: "action",
            value: `action:add-project:${environmentId}:${source}:not-ready`,
            searchTerms: ["clone", "remote", "repository", "repo", "git", label, "setup required"],
            title,
            description,
            disabled: true,
            icon: remoteProjectSourceIcon(source, ITEM_ICON_CLASS),
            ...(titleTrailingContent ? { titleTrailingContent } : {}),
            run: async () => {},
          });
          continue;
        }

        sourceItems.push({
          kind: "action",
          value: `action:add-project:${environmentId}:${source}`,
          searchTerms: ["clone", "remote", "repository", "repo", "git", label],
          title,
          description,
          icon: remoteProjectSourceIcon(source, ITEM_ICON_CLASS),
          ...(titleTrailingContent ? { titleTrailingContent } : {}),
          keepOpen: true,
          run: async () => {
            startAddProjectClone(environmentId, source);
          },
        });
      }

      return [{ value: `sources:${environmentId}`, label: "Sources", items: sourceItems }];
    },
    [openSourceControlSettings, startAddProjectBrowse, startAddProjectClone],
  );

  const startAddProjectSourceSelection = useCallback(
    (environmentId: EnvironmentId): void => {
      setAddProjectEnvironmentId(environmentId);
      setAddProjectCloneFlow(null);
      const target = { environmentId };
      const initialDiscovery = getSourceControlDiscoverySnapshot(target).data;
      pushPaletteView({
        addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
        groups: buildAddProjectSourceGroups(
          environmentId,
          buildAddProjectRemoteSourceReadiness(initialDiscovery),
        ),
      });

      void refreshSourceControlDiscovery(target).then((discovery) => {
        setViewStack((previousViews) => {
          const currentTopView = previousViews.at(-1);
          if (currentTopView?.groups[0]?.value !== `sources:${environmentId}`) {
            return previousViews;
          }
          return [
            ...previousViews.slice(0, -1),
            {
              addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
              groups: buildAddProjectSourceGroups(
                environmentId,
                buildAddProjectRemoteSourceReadiness(discovery),
              ),
            },
          ];
        });
      });
    },
    [buildAddProjectSourceGroups],
  );

  const addProjectEnvironmentItems: CommandPaletteActionItem[] = addProjectEnvironmentOptions.map(
    (option) => ({
      kind: "action",
      value: `action:add-project:environment:${option.environmentId}`,
      searchTerms: [option.label, option.environmentId, option.isPrimary ? "this device" : ""],
      title: option.label,
      description: `Projects on ${option.label}`,
      icon: (
        <DeviceIcon
          environmentId={option.environmentId}
          label={option.label}
          className={ITEM_ICON_CLASS}
        />
      ),
      keepOpen: true,
      run: async () => {
        startAddProjectSourceSelection(option.environmentId);
      },
    }),
  );

  const addProjectEnvironmentGroups = useMemo<CommandPaletteView["groups"]>(
    () => [
      {
        value: "environments",
        label: "Environments",
        items: addProjectEnvironmentItems,
      },
    ],
    [addProjectEnvironmentItems],
  );

  /** False, after saying why, when the routed node does not let this client add projects. */
  const ensureAddProjectAllowed = useCallback(() => {
    if (addProjectCapability.allowed) return true;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Unable to add project",
        description:
          hostedCapabilityCopy(addProjectCapability, routedNodeLabel) ??
          "This action is unavailable.",
      }),
    );
    return false;
  }, [addProjectCapability, routedNodeLabel]);

  const openAddProjectFlow = useCallback(() => {
    if (!ensureAddProjectAllowed()) return;
    if (addProjectEnvironmentOptions.length > 1) {
      pushPaletteView({
        addonIcon: <FolderPlusIcon className={ADDON_ICON_CLASS} />,
        groups: addProjectEnvironmentGroups,
      });
      return;
    }

    const environmentId = defaultAddProjectEnvironmentId;
    if (!environmentId) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Unable to browse projects",
          description: "No environment is available.",
        }),
      );
      return;
    }

    void startAddProjectSourceSelection(environmentId);
  }, [
    addProjectEnvironmentGroups,
    addProjectEnvironmentOptions.length,
    defaultAddProjectEnvironmentId,
    ensureAddProjectAllowed,
    startAddProjectSourceSelection,
  ]);

  useLayoutEffect(() => {
    // An intent with a path is added by the effect after `handleAddProject`.
    if (openIntent?.kind !== "add-project" || openIntent.path !== undefined) {
      return;
    }
    clearOpenIntent();
    openAddProjectFlow();
  }, [clearOpenIntent, openAddProjectFlow, openIntent]);

  useLayoutEffect(() => {
    if (openIntent?.kind !== "search") {
      return;
    }
    clearOpenIntent();
    setHighlightedItemValue(null);
    setQuery(openIntent.query);
  }, [clearOpenIntent, openIntent]);

  const splitThreadView: CommandPaletteView = {
    addonIcon: <Columns2Icon className={ADDON_ICON_CLASS} />,
    groups: [{ value: "split-threads", label: "Open in split view", items: splitThreadItems }],
  };
  useLayoutEffect(() => {
    if (openIntent?.kind !== "split-thread") {
      return;
    }
    clearOpenIntent();
    if (splitThreadItems.length === 0) {
      setOpen(false);
      toastManager.add({
        type: "info",
        title: paneAnchor ? "No thread can join this split" : "Open a thread first",
        description: paneAnchor
          ? "Split view holds up to 4 threads from the same machine."
          : "Split view starts from the thread you are viewing.",
      });
      return;
    }
    pushPaletteView(splitThreadView);
    // Runs once per intent; the view captures the current items.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [openIntent]);

  // Built once per open, like the state it shows: the snooze times count from
  // when the palette opened, in the submenu and the snooze shortcut's view alike.
  const currentThreadActions = useMemo(
    () =>
      currentThreadLifecycle
        ? buildCurrentThreadLifecycleActions({
            lifecycle: currentThreadLifecycle,
            // Checked against the bundle budget: some icons, such as the Inbox
            // menu's ClockIcon, regroup the shell's icon chunks into one more file.
            icons: {
              settle: <CheckIcon className={ITEM_ICON_CLASS} />,
              moveToActive: <InboxIcon className={ITEM_ICON_CLASS} />,
              snooze: <CalendarClockIcon className={ITEM_ICON_CLASS} />,
              snoozeAddon: <CalendarClockIcon className={ADDON_ICON_CLASS} />,
              archive: <ArchiveIcon className={ITEM_ICON_CLASS} />,
              markUnread: <CircleDotIcon className={ITEM_ICON_CLASS} />,
            },
            pickCustomSnooze: requestCustomSnooze,
          })
        : null,
    [currentThreadLifecycle],
  );
  useLayoutEffect(() => {
    if (openIntent?.kind !== "snooze-thread") {
      return;
    }
    clearOpenIntent();
    const reason = currentThreadLifecycle?.disabledReasons.snooze ?? null;
    const snoozeUntil = currentThreadActions?.snoozeUntil ?? null;
    if (snoozeUntil === null || reason !== null) {
      setOpen(false);
      if (reason !== null) toastManager.add(stackedThreadToast({ type: "info", title: reason }));
      return;
    }
    pushPaletteView(snoozeUntil);
    // Runs once per intent; the view captures the times from now.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [openIntent]);

  const activeThreadRef = activeThread
    ? scopeThreadRef(activeThread.environmentId, activeThread.id)
    : null;
  const exportAction = useThreadExportAction(activeThreadRef);
  const guestShareAction = useGuestShareAction(activeThreadRef);
  const appearanceItems = useAppearancePaletteItems();
  const promptLinkItems = usePromptLinkPaletteItems();
  const presentationTier = usePresentationTier();
  const sharingModeActive = useSharingModeActive();
  const settingsT = useTranslation(settingsMessages);
  const settingsSearchT = useTranslation(settingsSearchMessages);
  const settingsSearchEntries = useMemo(
    () => buildSettingsSearchIndex(settingsSearchT),
    [settingsSearchT],
  );
  const actionItems: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> =
    presentationTier === "phone" ? [] : [exportAction, guestShareAction, ...promptLinkItems];

  actionItems.push(
    {
      kind: "action",
      value: "action:show-inbox-sidebar",
      searchTerms: ["sidebar", "inbox", "tasks", "activity"],
      title: "Show Inbox sidebar",
      icon: <InboxIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "sidebar.showInbox",
      run: async () => {
        useThreadSelectionStore.getState().clearSelection();
        useUiStateStore.getState().setSidebarMode("inbox");
        setOpen(false);
      },
    },
    {
      kind: "action",
      value: "action:show-projects-sidebar",
      searchTerms: ["sidebar", "projects", "tree", "folders"],
      title: "Show Projects sidebar",
      icon: <FolderTreeIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "sidebar.showProjects",
      run: async () => {
        useThreadSelectionStore.getState().clearSelection();
        useUiStateStore.getState().setSidebarMode("projects");
        setOpen(false);
      },
    },
  );

  if (presentationTier !== "phone") {
    actionItems.push({
      kind: "action",
      value: "action:quick-open",
      searchTerms: ["go to file", "quick open", "open file", "find file", "files"],
      title: "Go to file",
      icon: <FileSearchIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "workspace.quickOpen",
      keepOpen: true,
      run: async () => {
        openWorkspaceSearch("files");
      },
    });
    actionItems.push({
      kind: "action",
      value: "action:find-in-files",
      searchTerms: ["find in files", "search files", "search contents", "grep", "text"],
      title: "Find in files",
      icon: <TextSearchIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "workspace.findInFiles",
      keepOpen: true,
      run: async () => {
        openWorkspaceSearch("content");
      },
    });
  }

  if (presentationTier !== "phone" && splitThreadItems.length > 0) {
    actionItems.push({
      kind: "submenu",
      value: "action:open-in-split",
      searchTerms: ["split", "side by side", "pane", "open beside", "compare"],
      title: "Open thread in split view...",
      icon: <Columns2Icon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "pane.split",
      ...splitThreadView,
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:toggle-current-thread-pin",
    searchTerms: ["pin", "unpin", "thread", "favorite", "keep at top"],
    title: activeThreadPinCommand.title,
    ...(activeThreadPinCommand.description
      ? { description: activeThreadPinCommand.description }
      : {}),
    disabled: activeThreadPinCommand.disabled,
    icon: activeThreadPinCommand.pinned ? (
      <PinOffIcon className={ITEM_ICON_CLASS} />
    ) : (
      <PinIcon className={ITEM_ICON_CLASS} />
    ),
    shortcutCommand: "thread.pinToggle",
    run: async () => {
      if (!activeThread || !activeThreadKey) return;
      await toggleThreadPin({
        threadKey: activeThreadKey,
        threadTitle: shownThreadTitle(activeThread),
        confirmUnpin: settings.confirmThreadUnpin,
      });
    },
  });
  actionItems.push({
    kind: "action",
    value: "action:toggle-sharing-mode",
    searchTerms: ["sharing mode", "screen sharing", "presentation", "private", "hide", "record"],
    title: sharingModeActive ? "Turn off sharing mode" : "Turn on sharing mode",
    description: "Hide temporary chats and threads with a private tag while you share your screen",
    icon: sharingModeActive ? (
      <EyeIcon className={ITEM_ICON_CLASS} />
    ) : (
      <EyeOffIcon className={ITEM_ICON_CLASS} />
    ),
    shortcutCommand: "sharingMode.toggle",
    run: async () => {
      setOpen(false);
      toggleSharingModeWithNotice();
    },
  });
  if (currentThreadActions) {
    actionItems.push(...currentThreadActions.items);
  }
  if (continueElsewhereThreadRef) {
    actionItems.push({
      kind: "action",
      value: "action:continue-elsewhere",
      searchTerms: [
        "continue on another computer",
        "move",
        "machine",
        "computer",
        "device",
        "handoff",
        "transfer",
      ],
      title: "Continue on another computer…",
      icon: <ArrowRightLeftIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        openContinueElsewhereDialog(continueElsewhereThreadRef);
      },
    });
  }

  if (chatTarget) {
    actionItems.push({
      kind: "action",
      value: "action:new-chat-without-project",
      searchTerms: ["new chat", "no project", "without project", "chat", "scratch", "folder"],
      title: "New chat without a project",
      icon: <MessageCircleDashedIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "chat.newWithoutProject",
      ...unavailableDescription(dispatchCapability, routedNodeLabel),
      disabled: !dispatchCapability.allowed,
      run: async () => {
        await startNewChatFromContext(threadActionContext);
      },
    });
  }

  // Its dialog starts from the chat's title, so a covered chat has to be shown first.
  if (activeChatPromotion && canPromoteActiveChat && !activeChatCovered) {
    actionItems.push({
      kind: "action",
      value: "action:turn-chat-into-project",
      searchTerms: [
        "turn into project",
        "promote",
        "convert",
        "project",
        "git",
        "move chat",
        "chat folder",
      ],
      title: "Turn chat into project…",
      description: "Move its folder somewhere permanent and add Git",
      icon: <FolderGit2Icon className={ITEM_ICON_CLASS} />,
      run: async () => {
        setOpen(false);
        openPromoteChatDialog(activeChatPromotion);
      },
    });
  }

  if (pickerProjects.length > 0 || chatTarget) {
    // A chat holds one thread, so "New thread in <chat>" is never offered.
    if (currentProjectTitle) {
      actionItems.push({
        kind: "action",
        value: "action:new-thread",
        searchTerms: ["new thread", "chat", "create", "draft"],
        title: (
          <>
            New thread in <span className="font-semibold">{currentProjectTitle}</span>
          </>
        ),
        icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
        shortcutCommand: "chat.new",
        ...unavailableDescription(dispatchCapability, routedNodeLabel),
        disabled: !dispatchCapability.allowed,
        run: async () => {
          await startNewThreadFromContext(threadActionContext);
        },
      });
    }

    actionItems.push({
      kind: "action",
      value: "action:new-temporary-chat",
      searchTerms: ["temporary chat", "incognito", "private", "delete itself", "new chat"],
      title: "New temporary chat",
      description: "Deletes itself, by a rule you choose",
      icon: <HatGlassesIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "chat.newTemporary",
      ...unavailableDescription(dispatchCapability, routedNodeLabel),
      disabled: !dispatchCapability.allowed,
      run: async () => {
        await startNewTemporaryChat(threadActionContext);
      },
    });

    actionItems.push({
      kind: "submenu",
      value: "action:new-thread-in",
      searchTerms: ["new thread", "project", "pick", "choose", "select"],
      title: "New thread in...",
      icon: <SquarePenIcon className={ITEM_ICON_CLASS} />,
      addonIcon: <SquarePenIcon className={ADDON_ICON_CLASS} />,
      groups: [{ value: "projects", label: "Projects", items: projectThreadItems }],
      ...unavailableDescription(dispatchCapability, routedNodeLabel),
      disabled: !dispatchCapability.allowed,
    });
  }

  actionItems.push({
    kind: "action",
    value: "action:add-project",
    searchTerms: [
      "add project",
      "folder",
      "directory",
      "browse",
      "clone",
      "remote",
      "repository",
      "repo",
      "git",
      "github",
      "gitlab",
      "forgejo",
      "codeberg",
      "bitbucket",
      "azure",
      "devops",
      "url",
      "environment",
    ],
    title: "Add project",
    ...unavailableDescription(addProjectCapability, routedNodeLabel),
    disabled: !addProjectCapability.allowed,
    icon: <FolderPlusIcon className={ITEM_ICON_CLASS} />,
    keepOpen: true,
    run: async () => {
      // Desktop tiers add projects in the dialog; the frozen phone tier keeps these views.
      if (addProjectDialogAvailable()) {
        setOpen(false);
        openAddProjectDialog();
        return;
      }
      openAddProjectFlow();
    },
  });

  // "Copy <project> to another node…" for the project on screen, as the project selector offers
  // it: a desktop dialog (A26), and only with another node to copy to. Opening it only sets the
  // dialog store; the app shell loads the dialog's code then.
  if (
    presentationTier !== "phone" &&
    nodeCount > 1 &&
    currentProjectEnvironmentId &&
    currentProjectId &&
    currentProjectTitle
  ) {
    actionItems.push({
      kind: "action",
      value: "action:copy-project-to-node",
      searchTerms: [
        "copy project",
        "clone",
        "another node",
        "node",
        "device",
        "machine",
        "move",
        "transfer",
        currentProjectTitle,
      ],
      title: (
        <>
          Copy <span className="font-semibold">{currentProjectTitle}</span> to another node…
        </>
      ),
      icon: <CopyIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        setOpen(false);
        openCopyProject({
          source: scopeProjectRef(currentProjectEnvironmentId, currentProjectId),
          origin: "palette",
        });
      },
    });
  }

  if (getPresentationTier() !== "phone") {
    actionItems.push({
      kind: "action",
      value: "action:import-projects",
      searchTerms: [
        "import",
        "codex",
        "claude",
        "claude code",
        "conversations",
        "history",
        "sessions",
        "projects",
        "migrate",
      ],
      title: "Import from Codex, Claude Code or Pi…",
      ...unavailableDescription(sessionImportCapability, routedNodeLabel),
      disabled: !sessionImportCapability.allowed,
      icon: <FolderInputIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        setOpen(false);
        openSessionImportDialog({ environmentId: settingsPageTarget.environmentId });
      },
    });
    actionItems.push({
      kind: "action",
      value: "action:statistics",
      searchTerms: ["statistics", "usage", "activity", "tokens", "cost", "history"],
      title: "Open statistics",
      ...unavailableDescription(statisticsCapability, routedNodeLabel),
      disabled: !statisticsCapability.allowed,
      icon: <BarChart3Icon className={ITEM_ICON_CLASS} />,
      run: async () => {
        setOpen(false);
        await navigate({ to: "/statistics" });
      },
    });
    if (tasksAvailable) {
      actionItems.push({
        kind: "action",
        value: "action:tasks",
        searchTerms: ["tasks", "to-do", "todo", "task list"],
        title: "Open tasks",
        // Not the sidebar's ListTodoIcon: imported here, it regroups the shell's
        // icon chunks into one more file.
        icon: <SquareCheckBigIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          setOpen(false);
          // The page's path, not buildTasksPageLocation: that module would become
          // a chunk of its own, shared with the sidebar.
          await navigate({ to: "/tasks", search: {} });
        },
      });
      // Issues start and link chats through Tasks, so the page is offered with them.
      actionItems.push({
        kind: "action",
        value: "action:issues",
        searchTerms: [
          "issues",
          "issue tracker",
          "linear",
          "jira",
          "github issues",
          "gitlab issues",
          "bugs",
        ],
        title: "Open issues",
        icon: <CircleDotIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          setOpen(false);
          await navigate({ to: "/issues", search: {} });
        },
      });
    }
    actionItems.push({
      kind: "action",
      value: "action:pull-requests",
      searchTerms: ["pull requests", "prs", "review", "merge", "stack", "checks", "code review"],
      title: "Open pull requests",
      ...unavailableDescription(pullRequestsCapability, routedNodeLabel),
      disabled: !pullRequestsCapability.allowed,
      icon: <GitPullRequestIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "pullRequests.open",
      run: async () => {
        setOpen(false);
        await navigate(buildPullRequestsPageLocation());
      },
    });
    if (pullRequestRepositoryItems.length > 1) {
      actionItems.push({
        kind: "submenu",
        value: "action:pull-requests-in",
        searchTerms: ["pull requests", "prs", "review", "repository", "repo", "project"],
        title: "Open pull requests in...",
        icon: <GitPullRequestIcon className={ITEM_ICON_CLASS} />,
        addonIcon: <GitPullRequestIcon className={ADDON_ICON_CLASS} />,
        groups: [
          { value: "repositories", label: "Repositories", items: pullRequestRepositoryItems },
        ],
        ...unavailableDescription(pullRequestsCapability, routedNodeLabel),
        disabled: !pullRequestsCapability.allowed,
      });
    }
    // One checkout: straight to the dialog. Several: pick the checkout first.
    const onlyPullRequestRepository = checkoutOptions.length === 1 ? checkoutOptions[0] : undefined;
    const newPullRequestCommon = {
      searchTerms: [
        "new pull request",
        "create pull request",
        "open pull request",
        "pr",
        "merge request",
      ],
      title: "New pull request…",
      icon: <GitPullRequestCreateIcon className={ITEM_ICON_CLASS} />,
      ...unavailableDescription(createPullRequestCapability, routedNodeLabel),
      disabled: !createPullRequestCapability.allowed,
    };
    if (onlyPullRequestRepository) {
      actionItems.push({
        kind: "action",
        value: "action:new-pull-request",
        ...newPullRequestCommon,
        run: async () => {
          startCreatePullRequest(onlyPullRequestRepository);
        },
      });
    } else if (newPullRequestRepositoryItems.length > 1) {
      actionItems.push({
        kind: "submenu",
        value: "action:new-pull-request",
        ...newPullRequestCommon,
        addonIcon: <GitPullRequestCreateIcon className={ADDON_ICON_CLASS} />,
        groups: [
          { value: "repositories", label: "Repositories", items: newPullRequestRepositoryItems },
        ],
      });
    }

    // Viewers may look; the page itself makes its controls read-only.
    const projectsDisabled = {
      ...unavailableDescription(projectsCapability, routedNodeLabel),
      disabled: !projectsCapability.allowed,
    };
    actionItems.push({
      kind: "action",
      value: "action:projects",
      searchTerms: [
        "projects",
        "manage projects",
        "project settings",
        "scripts",
        "actions",
        "worktrees",
        "remotes",
        "devices",
      ],
      // "Show Projects sidebar" is the sidebar mode; this is the page.
      title: "Open projects page",
      icon: <FoldersIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "projects.open",
      ...projectsDisabled,
      run: async () => {
        setOpen(false);
        await navigate(buildProjectsPageLocation());
      },
    });
    // A chat has no project page or schedules of its own until it becomes a project.
    if (currentProjectEnvironmentId && currentProjectId && currentProjectTitle) {
      actionItems.push({
        kind: "action",
        value: "action:current-project-settings",
        searchTerms: ["project settings", "configure project", "project", currentProjectTitle],
        title: (
          <>
            Project settings for <span className="font-semibold">{currentProjectTitle}</span>
          </>
        ),
        icon: <Settings2Icon className={ITEM_ICON_CLASS} />,
        ...projectsDisabled,
        run: async () => {
          setOpen(false);
          await navigate(
            buildProjectsPageLocation({
              environmentId: currentProjectEnvironmentId,
              projectId: currentProjectId,
              view: "settings",
            }),
          );
        },
      });
    }
    // The current project's schedules; elsewhere, the project last shown there.
    // A desktop dialog: the frozen web phone tier doesn't get it (nor the
    // sidebar's entry).
    if (presentationTier !== "phone") {
      actionItems.push({
        kind: "action",
        value: "action:automations",
        searchTerms: [
          "automations",
          "schedules",
          "scheduled runs",
          "recurring",
          "cron",
          "approve run",
          ...(currentProjectTitle ? [currentProjectTitle] : []),
        ],
        title: "Automations…",
        ...unavailableDescription(automationsCapability, routedNodeLabel),
        disabled: !automationsCapability.allowed,
        icon: <CalendarClockIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          setOpen(false);
          openAutomationsDialog(
            currentProjectEnvironmentId && currentProjectId && !activeContextIsChat
              ? { environmentId: currentProjectEnvironmentId, projectId: currentProjectId }
              : {},
          );
        },
      });
    }
    if (projectCheckoutItems.length > 1) {
      actionItems.push({
        kind: "submenu",
        value: "action:project-in",
        searchTerms: ["open project", "project overview", "project settings", "projects"],
        title: "Open project…",
        icon: <FoldersIcon className={ITEM_ICON_CLASS} />,
        addonIcon: <FoldersIcon className={ADDON_ICON_CLASS} />,
        groups: [{ value: "projects", label: "Projects", items: projectCheckoutItems }],
        ...projectsDisabled,
      });
    }
  }

  if (presentationTier !== "phone") {
    actionItems.push(...appearanceItems);
  }
  actionItems.push({
    kind: "action",
    value: "action:whats-new",
    searchTerms: ["what's new", "whats new", "changelog", "release notes", "changes", "version"],
    title: "What's new",
    description: `Release notes for ${APP_BASE_NAME} ${APP_VERSION}`,
    icon: <WhatsNewGlyph />,
    run: async () => {
      setOpen(false);
      openWhatsNewDialog();
    },
  });
  actionItems.push({
    kind: "action",
    value: "action:settings",
    searchTerms: ["settings", "preferences", "configuration", "keybindings"],
    title: "Open settings",
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      setOpen(false);
      openSettings();
    },
  });

  const rootGroups = buildRootGroups({ actionItems, recentThreadItems });
  const activeGroups = currentView ? currentView.groups : rootGroups;

  // The rows the settings page would list for this query, for the device it
  // would open. The frozen phone tier keeps its own settings sheet.
  const settingsSearchItems =
    presentationTier === "phone"
      ? []
      : buildSettingsSearchItems({
          entries: filterSettingsSearchEntries(
            deferredQuery,
            readSettingsSearchScope(settingsPageTarget),
            settingsSearchEntries,
          ),
          describeEntry: (entry) =>
            describeSettingsSearchEntry(
              entry,
              entry.storage === "device" ? settingsPageTarget.target?.nodeLabel : null,
              settingsT,
            ),
          icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
          runEntry: (entry) => {
            setOpen(false);
            // Open on the device the results were checked against.
            const destination = settingsSearchEntryDestination(entry, {
              target: settingsPageTarget.environmentId,
              primary: primaryEnvironmentId,
            });
            openSettings(destination.section, destination.environmentId, destination.deviceTab);
            // The device only pins where the results were checked: a section keeps showing
            // every device, as a search on the page does.
            useSettingsDialogStore.getState().setDeviceView("all");
            requestSettingsReveal(settingsSearchRevealTarget(entry));
          },
        });

  const filteredGroups = filterCommandPaletteGroups({
    activeGroups,
    query: deferredQuery,
    isInSubmenu: currentView !== null,
    projectSearchItems: projectSearchItems,
    threadSearchItems: allThreadItems,
    settingsSearchItems,
    messageSearchItems,
  });

  const handleAddProject = useCallback(
    async (
      rawCwd: string,
      target?: {
        readonly environmentId: EnvironmentId;
        /** Read for `environmentId` when absent. */
        readonly api?: EnvironmentApi;
      },
    ) => {
      const environmentId = target?.environmentId ?? browseEnvironmentId;
      if (!environmentId) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to add project",
            description: "Choose an environment and try again.",
          }),
        );
        return;
      }
      const api = target?.api ?? readEnvironmentApi(environmentId);
      if (!api) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to add project",
            description: "The environment is still reconnecting. Try again shortly.",
          }),
        );
        return;
      }

      const validation = validateAddProjectPath(rawCwd, {
        platform: browseEnvironmentPlatform,
        currentProjectCwd: currentProjectCwdForBrowse,
      });
      if (!validation.ok) {
        if (validation.reason) {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: "Failed to add project",
              description: validation.reason,
            }),
          );
        }
        return;
      }

      const outcome = await openOrCreateProjectAtPath({
        api,
        environmentId,
        cwd: validation.path,
        projects,
        threads,
        settings,
        openThread: async (threadRef) => {
          await navigate({
            to: "/$environmentId/$threadId",
            params: buildThreadRouteParams(threadRef),
          });
        },
        handleNewThread,
      });
      if (outcome.kind === "create-failed") {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Failed to add project",
            description: errorMessage(outcome.error, "An error occurred."),
          }),
        );
        return;
      }
      setOpen(false);
    },
    [
      browseEnvironmentId,
      browseEnvironmentPlatform,
      currentProjectCwdForBrowse,
      handleNewThread,
      navigate,
      projects,
      setOpen,
      settings,
      threads,
    ],
  );

  // A folder handed over with its path, as first-run setup does for a dropped
  // one, skips the source list. Declared after `handleAddProject`, which the
  // effect above `handleAddProject` could not reference.
  //
  // Unlike the other intents this one changes the node, so it runs once per
  // intent: StrictMode replays a fresh palette's mount effects with the same
  // intent, which would add the folder twice. Keyed by the intent itself, not
  // its `requestId`, which starts over at 1 once the intent is cleared.
  const addedFolderIntentRef = useRef<typeof openIntent>(null);
  useLayoutEffect(() => {
    if (openIntent?.kind !== "add-project" || openIntent.path === undefined) {
      return;
    }
    if (addedFolderIntentRef.current === openIntent) return;
    addedFolderIntentRef.current = openIntent;
    clearOpenIntent();
    if (!ensureAddProjectAllowed()) return;
    const { path, environmentId } = openIntent;
    void handleAddProject(path, environmentId ? { environmentId } : undefined);
  }, [clearOpenIntent, ensureAddProjectAllowed, handleAddProject, openIntent]);

  const getDefaultCloneParentPath = useCallback(
    (environmentId: EnvironmentId): string =>
      getAddProjectInitialQueryForEnvironment(environmentId),
    [getAddProjectInitialQueryForEnvironment],
  );

  const continueWithRemoteRepository = useCallback(
    (input: {
      readonly flow: Extract<AddProjectCloneFlow, { readonly step: "repository" }>;
      readonly repositoryInput: string;
      readonly repository: SourceControlRepositoryInfo | null;
      readonly remoteUrl: string;
    }): void => {
      const destinationPath = getDefaultCloneParentPath(input.flow.environmentId);
      setAddProjectCloneFlow({
        step: "confirm",
        environmentId: input.flow.environmentId,
        source: input.flow.source,
        repositoryInput: input.repositoryInput,
        repository: input.repository,
        remoteUrl: input.remoteUrl,
      });
      setHighlightedItemValue(null);
      setQuery(destinationPath);
      setBrowseGeneration((generation) => generation + 1);
    },
    [getDefaultCloneParentPath],
  );

  async function submitAddProjectCloneFlow(destinationPathInput?: string): Promise<void> {
    if (!addProjectCloneFlow) {
      return;
    }

    const api = readEnvironmentApi(addProjectCloneFlow.environmentId);
    if (!api) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Unable to clone project",
          description: "Environment API is not available.",
        }),
      );
      return;
    }

    if (addProjectCloneFlow.step === "repository") {
      const rawRepository = query.trim();
      if (rawRepository.length === 0 || isRemoteProjectLookingUp) {
        return;
      }

      const resolution = resolveRemoteRepositoryInput({
        source: addProjectCloneFlow.source,
        rawRepository,
        searchQuery: remoteRepositoryQuery,
        searchedRepositories: remoteRepositorySearchQuery.data?.repositories ?? [],
      });
      if (resolution.kind === "resolved") {
        continueWithRemoteRepository({ flow: addProjectCloneFlow, ...resolution.resolved });
        return;
      }

      setIsRemoteProjectLookingUp(true);
      try {
        const resolved = await lookupRemoteRepository({
          api,
          provider: resolution.provider,
          rawRepository,
        });
        continueWithRemoteRepository({ flow: addProjectCloneFlow, ...resolved });
      } catch (error) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Repository lookup failed",
            description: errorMessage(error, "An error occurred."),
          }),
        );
      } finally {
        setIsRemoteProjectLookingUp(false);
      }
      return;
    }

    const rawDestination = (destinationPathInput ?? query).trim();
    if (rawDestination.length === 0 || isRemoteProjectCloning) {
      return;
    }

    const destination = validateAddProjectPath(rawDestination, {
      platform: browseEnvironmentPlatform,
      currentProjectCwd: currentProjectCwdForBrowse,
    });
    if (!destination.ok) {
      if (destination.reason) {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Clone failed",
            description: destination.reason,
          }),
        );
      }
      return;
    }

    setIsRemoteProjectCloning(true);
    try {
      const result = await api.sourceControl.cloneRepository(
        buildCloneRepositoryInput({
          source: addProjectCloneFlow.source,
          repository: addProjectCloneFlow.repository,
          remoteUrl: addProjectCloneFlow.remoteUrl,
          destinationPath: destination.path,
        }),
      );
      await handleAddProject(result.cwd, {
        environmentId: addProjectCloneFlow.environmentId,
        api,
      });
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Clone failed",
          description: errorMessage(error, "An error occurred."),
        }),
      );
    } finally {
      setIsRemoteProjectCloning(false);
    }
  }

  function browseTo(name: string): void {
    const nextQuery = appendBrowsePathSegment(query, name);
    setHighlightedItemValue(null);
    setQuery(nextQuery);
    setBrowseGeneration((generation) => generation + 1);
  }

  function browseToPath(fullPath: string): void {
    const nextQuery = ensureBrowseDirectoryPath(fullPath);
    setHighlightedItemValue(null);
    setQuery(nextQuery);
    setBrowseGeneration((generation) => generation + 1);
  }

  function browseUp(): void {
    if (!canBrowseUp) {
      return;
    }
    const parentPath = getBrowseParentPath(query);
    if (parentPath === null) {
      return;
    }

    setHighlightedItemValue(null);
    setQuery(parentPath);
    setBrowseGeneration((generation) => generation + 1);
  }

  // Resolve the add-project path from browse data when available. When the
  // query has a trailing separator (e.g. "~/projects/foo/"), parentPath is the
  // directory itself. Otherwise the user typed a partial leaf name, so we need
  // the exact browse entry's fullPath or fall back to the raw query.
  const resolvedAddProjectPath = hasTrailingPathSeparator(query)
    ? (browseResult?.parentPath ?? query.trim())
    : (exactBrowseEntry?.fullPath ?? query.trim());

  const browseGroups: CommandPaletteView["groups"] = [
    ...(browseQuery.error
      ? [
          {
            value: "browse-status",
            label: "Filesystem",
            items: [
              {
                kind: "action" as const,
                value: "browse-status:error",
                searchTerms: ["filesystem", "unavailable", "error"],
                title: "Unable to browse folders",
                description: errorMessage(browseQuery.error, "An error occurred."),
                icon: <CircleAlertIcon className={ITEM_ICON_CLASS} />,
                disabled: true,
                run: async () => {},
              },
            ],
          },
        ]
      : []),
    ...buildBrowseGroups({
      browseEntries: filteredBrowseEntries,
      browseQuery: query,
      canBrowseUp,
      upIcon: <CornerLeftUpIcon className={ITEM_ICON_CLASS} />,
      directoryIcon: <FolderIcon className={ITEM_ICON_CLASS} />,
      symlinkIcon: <FolderSymlinkIcon className={ITEM_ICON_CLASS} />,
      browseUp,
      browseTo,
      browseToPath,
    }),
  ];
  const cloneDestinationBrowseGroups = browseGroups.map((group) =>
    group.value === "directories" ? { ...group, label: "Select where to clone" } : group,
  );

  const remoteProjectContext = useMemo(() => {
    if (addProjectCloneFlow?.step !== "confirm") {
      return null;
    }

    return {
      title: addProjectCloneFlow.repository?.nameWithOwner ?? addProjectCloneFlow.repositoryInput,
      description: addProjectCloneFlow.repository?.url ?? addProjectCloneFlow.remoteUrl,
      icon: remoteProjectSourceIcon(addProjectCloneFlow.source, ITEM_ICON_CLASS),
    };
  }, [addProjectCloneFlow]);

  const remoteRepositoryGroups = useMemo<CommandPaletteView["groups"]>(() => {
    if (
      addProjectCloneFlow?.step !== "repository" ||
      addProjectCloneFlow.source === "url" ||
      remoteRepositoryProvider !== "bitbucket"
    ) {
      return [];
    }

    const repositories = remoteRepositorySearchQuery.data?.repositories ?? [];
    if (repositories.length > 0) {
      return [
        {
          value: `remote-repositories:${addProjectCloneFlow.environmentId}:${remoteRepositoryProvider}`,
          label:
            remoteRepositoryQuery.length > 0 ? "Matching repositories" : "Available repositories",
          items: repositories.map((repository) => ({
            kind: "action" as const,
            value: remoteRepositoryItemValue(repository),
            searchTerms: [
              repository.nameWithOwner,
              repositorySlugFromNameWithOwner(repository.nameWithOwner),
              repository.url,
              repository.sshUrl,
            ],
            title: repository.nameWithOwner,
            description: repository.url,
            icon: remoteProjectSourceIcon(addProjectCloneFlow.source, ITEM_ICON_CLASS),
            keepOpen: true,
            run: async () => {
              continueWithRemoteRepository({
                flow: addProjectCloneFlow,
                repositoryInput: repository.nameWithOwner,
                repository,
                remoteUrl: cloneUrlForRemoteProjectSource(addProjectCloneFlow.source, repository),
              });
            },
          })),
        },
      ];
    }

    if (remoteRepositorySearchQuery.isFetching) {
      return [
        {
          value: `remote-repositories:${addProjectCloneFlow.environmentId}:${remoteRepositoryProvider}:loading`,
          label: "Repositories",
          items: [
            {
              kind: "action",
              value: "remote-repositories:loading",
              searchTerms: ["loading", "repository", "repo"],
              title: "Loading repositories",
              description: "Reading available Bitbucket workspaces",
              icon: remoteProjectSourceIcon(addProjectCloneFlow.source, ITEM_ICON_CLASS),
              disabled: true,
              run: async () => {},
            },
          ],
        },
      ];
    }

    if (remoteRepositorySearchQuery.error !== null) {
      return [
        {
          value: `remote-repositories:${addProjectCloneFlow.environmentId}:${remoteRepositoryProvider}:error`,
          label: "Repositories",
          items: [
            {
              kind: "action",
              value: "remote-repositories:error",
              searchTerms: ["error", "repository", "repo"],
              title: "Unable to load repositories",
              description: errorMessage(remoteRepositorySearchQuery.error, "An error occurred."),
              icon: remoteProjectSourceIcon(addProjectCloneFlow.source, ITEM_ICON_CLASS),
              disabled: true,
              run: async () => {},
            },
          ],
        },
      ];
    }

    return [];
  }, [
    addProjectCloneFlow,
    continueWithRemoteRepository,
    remoteRepositoryProvider,
    remoteRepositoryQuery,
    remoteRepositorySearchQuery.data?.repositories,
    remoteRepositorySearchQuery.error,
    remoteRepositorySearchQuery.isFetching,
  ]);

  const remoteRepositoryEmptyStateMessage =
    addProjectCloneFlow?.step === "repository" && addProjectCloneFlow.source === "bitbucket"
      ? remoteRepositoryQuery.length === 0
        ? "No repositories found. Enter workspace/repository manually."
        : "No matching repositories. Enter workspace/repository manually."
      : null;

  let displayedGroups: CommandPaletteView["groups"] = filteredGroups;
  if (addProjectCloneFlow?.step === "repository") {
    displayedGroups = remoteRepositoryGroups;
  } else if (addProjectCloneFlow?.step === "confirm") {
    displayedGroups = relativePathNeedsActiveProject ? [] : cloneDestinationBrowseGroups;
  } else if (isBrowsing) {
    displayedGroups = relativePathNeedsActiveProject ? [] : browseGroups;
  }
  const resultRows = buildCommandPaletteRows(displayedGroups);
  const virtualizeResults = resultRows.itemValues.length > COMMAND_PALETTE_VIRTUALIZE_AFTER_ITEMS;

  const inputPlaceholder =
    remoteProjectInputPlaceholder(addProjectCloneFlow) ??
    getCommandPaletteInputPlaceholder(paletteMode);
  const isSubmenu = paletteMode === "submenu" || paletteMode === "submenu-browse";
  const hasHighlightedBrowseItem = highlightedItemValue?.startsWith("browse:") ?? false;
  const canSubmitBrowsePath = isBrowsing && !relativePathNeedsActiveProject;
  const willCreateProjectPath =
    canSubmitBrowsePath &&
    !isBrowsePending &&
    query.trim().length > 0 &&
    !hasHighlightedBrowseItem &&
    (hasTrailingPathSeparator(query) ? !browseResult : exactBrowseEntry === null);
  const useMetaForMod = isMacPlatform(navigator.platform);
  const submitModifierLabel = useMetaForMod ? "\u2318" : "Ctrl";
  const isCloneDestinationStep = addProjectCloneFlow?.step === "confirm";
  const submitActionLabel = isCloneDestinationStep
    ? willCreateProjectPath
      ? "Create & Clone"
      : "Clone"
    : willCreateProjectPath
      ? "Create & Add"
      : "Add";
  const addShortcutLabel = hasHighlightedBrowseItem ? `${submitModifierLabel} Enter` : "Enter";
  const remoteProjectButtonLabel = addProjectCloneFlow
    ? addProjectCloneFlow.source === "url"
      ? "Continue"
      : "Lookup"
    : null;
  const isRemoteProjectPending = isRemoteProjectLookingUp || isRemoteProjectCloning;
  const canSubmitRemoteProjectFlow =
    addProjectCloneFlow?.step === "repository" &&
    query.trim().length > 0 &&
    !isRemoteProjectPending;
  const fileManagerName = getLocalFileManagerName(navigator.platform);
  const canOpenProjectFromFileManager =
    isBrowsing &&
    canPickProjectFolderNatively({ environmentId: browseEnvironmentId, primaryEnvironmentId });
  const fileManagerInitialPath = useMemo(() => {
    if (!canOpenProjectFromFileManager) {
      return undefined;
    }

    const trimmedQuery = query.trim();
    if (trimmedQuery.length === 0) {
      return undefined;
    }

    const initialPath = hasTrailingPathSeparator(query)
      ? (browseResult?.parentPath ?? trimmedQuery)
      : browseDirectoryPath || trimmedQuery;

    const resolvedPath = resolveProjectPathForDispatch(initialPath, currentProjectCwdForBrowse);
    return resolvedPath.length > 0 ? resolvedPath : undefined;
  }, [
    browseDirectoryPath,
    browseResult?.parentPath,
    canOpenProjectFromFileManager,
    currentProjectCwdForBrowse,
    query,
  ]);

  function isPrimaryModifierPressed(event: KeyboardEvent<HTMLInputElement>): boolean {
    return useMetaForMod ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (addProjectCloneFlow?.step === "repository" && event.key === "Enter") {
      event.preventDefault();
      const highlightedRepository = remoteRepositorySearchQuery.data?.repositories.find(
        (repository: SourceControlRepositoryInfo) =>
          remoteRepositoryItemValue(repository) === highlightedItemValue,
      );
      if (highlightedRepository) {
        continueWithRemoteRepository({
          flow: addProjectCloneFlow,
          repositoryInput: highlightedRepository.nameWithOwner,
          repository: highlightedRepository,
          remoteUrl: cloneUrlForRemoteProjectSource(
            addProjectCloneFlow.source,
            highlightedRepository,
          ),
        });
        return;
      }
      void submitAddProjectCloneFlow();
      return;
    }

    const shouldSubmitBrowsePath =
      canSubmitBrowsePath &&
      event.key === "Enter" &&
      (!hasHighlightedBrowseItem || isPrimaryModifierPressed(event));

    if (shouldSubmitBrowsePath) {
      event.preventDefault();
      if (isCloneDestinationStep) {
        void submitAddProjectCloneFlow(resolvedAddProjectPath);
      } else {
        void handleAddProject(resolvedAddProjectPath);
      }
      return;
    }

    if (event.key === "Backspace" && query === "" && isSubmenu) {
      event.preventDefault();
      popView();
      return;
    }

    // Base UI clicks the highlighted row on Enter, which does nothing once the
    // virtualized list has unmounted it, so run the tracked highlight directly.
    if (
      virtualizeResults &&
      event.key === "Enter" &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229
    ) {
      const highlightedItem = findHighlightedCommandPaletteItem(
        displayedGroups,
        highlightedItemValue,
      );
      if (highlightedItem) {
        (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
        event.preventDefault();
        event.stopPropagation();
        executeItem(highlightedItem);
      }
    }
  }

  function executeItem(item: CommandPaletteActionItem | CommandPaletteSubmenuItem): void {
    if (item.disabled) {
      return;
    }

    if (item.kind === "submenu") {
      pushView(item);
      return;
    }

    if (!item.keepOpen) {
      setOpen(false);
    }

    void item.run().catch((error: unknown) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Unable to run command",
          description: errorMessage(error, "An unexpected error occurred."),
        }),
      );
    });
  }

  const handleOpenProjectFromFileManager = useCallback(async () => {
    if (!canOpenProjectFromFileManager || isPickingProjectFolder) {
      return;
    }
    const api = readLocalApi();
    if (!api) {
      return;
    }

    setIsPickingProjectFolder(true);
    let pickedPath: string | null = null;
    try {
      pickedPath = await api.dialogs.pickFolder(
        fileManagerInitialPath ? { initialPath: fileManagerInitialPath } : undefined,
      );
    } catch {
      // Ignore picker failures and leave the palette open.
      setIsPickingProjectFolder(false);
      return;
    }
    setIsPickingProjectFolder(false);
    if (!pickedPath) {
      return;
    }
    await handleAddProject(pickedPath);
  }, [
    canOpenProjectFromFileManager,
    fileManagerInitialPath,
    handleAddProject,
    isPickingProjectFolder,
  ]);

  return (
    <CommandDialogPopup
      aria-label="Command palette"
      className="project-glass-surface overflow-hidden p-0"
      data-testid="command-palette"
      surface="glass"
      finalFocus={() => {
        composerHandleRef?.current?.focusAtEnd();
        return false;
      }}
      onBackdropPointerDown={() => {
        setOpen(false);
      }}
    >
      <Command
        key={`${viewStack.length}-${browseGeneration}-${isBrowsing}-${addProjectCloneFlow?.step ?? "none"}`}
        aria-label="Command palette"
        autoHighlight={isBrowsing || isRemoteProjectCloneFlow ? false : "always"}
        mode="none"
        items={resultRows.itemValues}
        virtualized={virtualizeResults}
        onItemHighlighted={(value, eventDetails) => {
          setHighlightedItemValue(typeof value === "string" ? value : null);
          const rowIndex = resultRows.rowIndexByItemIndex[eventDetails.index];
          if (virtualizeResults && eventDetails.reason === "keyboard" && rowIndex !== undefined) {
            scrollCommandPaletteRowIntoView(resultListRef.current, rowIndex);
          }
        }}
        onValueChange={handleQueryChange}
        value={query}
      >
        <div className="relative">
          <CommandInput
            className={
              addProjectCloneFlow?.step === "repository"
                ? "pe-32"
                : isBrowsing
                  ? willCreateProjectPath
                    ? "pe-36"
                    : "pe-16"
                  : undefined
            }
            placeholder={inputPlaceholder}
            wrapperClassName={
              isSubmenu ? "[&_[data-slot=autocomplete-start-addon]]:pointer-events-auto" : undefined
            }
            {...(isSubmenu
              ? {
                  startAddon: (
                    <button
                      type="button"
                      className="flex cursor-pointer items-center"
                      aria-label="Back"
                      onClick={popView}
                    >
                      <ArrowLeftIcon />
                    </button>
                  ),
                }
              : isBrowsing && !isSubmenu
                ? {
                    startAddon: <FolderPlusIcon />,
                  }
                : {})}
            onKeyDown={handleKeyDown}
          />
          {addProjectCloneFlow?.step === "repository" ? (
            <Button
              variant="outline"
              size="xs"
              tabIndex={-1}
              className="absolute inset-e-2.5 top-1/2 gap-1.5 pe-1 ps-2 -translate-y-1/2"
              aria-label={`${remoteProjectButtonLabel ?? "Continue"} (Enter)`}
              disabled={!canSubmitRemoteProjectFlow}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={() => {
                void submitAddProjectCloneFlow();
              }}
              title={`${remoteProjectButtonLabel ?? "Continue"} (Enter)`}
            >
              <span>{isRemoteProjectPending ? "Working" : remoteProjectButtonLabel}</span>
              <KbdGroup className="pointer-events-none -me-0.5 items-center gap-1 pointer-coarse:hidden">
                <Kbd>Enter</Kbd>
              </KbdGroup>
            </Button>
          ) : isBrowsing ? (
            <Button
              variant="outline"
              size="xs"
              tabIndex={-1}
              className={cn(
                "absolute inset-e-2.5 top-1/2 pe-1 ps-2 -translate-y-1/2",
                hasHighlightedBrowseItem ? "gap-1" : "gap-1.5",
              )}
              aria-label={`${submitActionLabel} (${addShortcutLabel})`}
              disabled={
                relativePathNeedsActiveProject || (isCloneDestinationStep && isRemoteProjectPending)
              }
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={() => {
                if (relativePathNeedsActiveProject) {
                  return;
                }
                if (isCloneDestinationStep) {
                  void submitAddProjectCloneFlow(resolvedAddProjectPath);
                } else {
                  void handleAddProject(resolvedAddProjectPath);
                }
              }}
              title={`${submitActionLabel} (${addShortcutLabel})`}
            >
              <span>
                {isCloneDestinationStep && isRemoteProjectPending ? "Cloning" : submitActionLabel}
              </span>
              <KbdGroup className="pointer-events-none -me-0.5 items-center gap-1 pointer-coarse:hidden">
                <Kbd>{hasHighlightedBrowseItem ? `${submitModifierLabel} Enter` : "Enter"}</Kbd>
              </KbdGroup>
            </Button>
          ) : null}
        </div>
        <CommandPanel className="max-h-[min(28rem,70vh)] bg-transparent">
          {remoteProjectContext ? (
            <div className="p-2 pb-0">
              <div className="px-2 py-1.5 font-medium text-muted-foreground text-xs">
                Repository
              </div>
              <div className="flex min-h-8 items-center gap-2 rounded-sm px-2 py-1.5">
                {remoteProjectContext.icon}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-foreground text-sm">
                    {remoteProjectContext.title}
                  </span>
                  <span className="truncate text-muted-foreground/70 text-xs">
                    {remoteProjectContext.description}
                  </span>
                </span>
              </div>
            </div>
          ) : null}
          {virtualizeResults ? (
            <CommandPaletteVirtualizedResults
              rows={resultRows.rows}
              listRef={resultListRef}
              scrollResetKey={deferredQuery}
              highlightedItemValue={highlightedItemValue}
              keybindings={keybindings}
              onExecuteItem={executeItem}
            />
          ) : (
            <CommandPaletteResults
              groups={displayedGroups}
              highlightedItemValue={highlightedItemValue}
              isActionsOnly={isActionsOnly}
              keybindings={keybindings}
              onExecuteItem={executeItem}
              {...(addProjectCloneFlow?.step === "repository"
                ? {
                    emptyStateMessage:
                      addProjectCloneFlow.source === "url"
                        ? "Enter a Git clone URL and press Enter to continue."
                        : (remoteRepositoryEmptyStateMessage ??
                          "Enter a repository path and press Enter to look it up."),
                  }
                : addProjectCloneFlow?.step === "confirm"
                  ? { emptyStateMessage: "Choose a destination path and press Enter to clone." }
                  : relativePathNeedsActiveProject
                    ? { emptyStateMessage: "Relative paths require an active project." }
                    : willCreateProjectPath
                      ? {
                          emptyStateMessage:
                            "Press Enter to create this folder and add it as a project.",
                        }
                      : {})}
            />
          )}
        </CommandPanel>
        <CommandFooter className="gap-3 max-sm:flex-col max-sm:items-start">
          {/* Keyboard-navigation hints; hidden on coarse pointers where every
              action is reachable by tap. */}
          <div className="flex items-center gap-3 pointer-coarse:hidden">
            <KbdGroup className="items-center gap-1.5">
              <Kbd>
                <ArrowUpIcon />
              </Kbd>
              <Kbd>
                <ArrowDownIcon />
              </Kbd>
              <span className={cn("text-muted-foreground/80")}>Navigate</span>
            </KbdGroup>
            {addProjectCloneFlow?.step === "repository" ? (
              <KbdGroup className="items-center gap-1.5">
                <Kbd>Enter</Kbd>
                <span className={cn("text-muted-foreground/80")}>
                  {remoteProjectButtonLabel ?? "Continue"}
                </span>
              </KbdGroup>
            ) : !canSubmitBrowsePath || hasHighlightedBrowseItem ? (
              <KbdGroup className="items-center gap-1.5">
                <Kbd>Enter</Kbd>
                <span className={cn("text-muted-foreground/80")}>Select</span>
              </KbdGroup>
            ) : null}
            {isSubmenu ? (
              <KbdGroup className="items-center gap-1.5">
                <Kbd>Backspace</Kbd>
                <span className={cn("text-muted-foreground/80")}>Back</span>
              </KbdGroup>
            ) : null}
            <KbdGroup className="items-center gap-1.5">
              <Kbd>Esc</Kbd>
              <span className={cn("text-muted-foreground/80")}>Close</span>
            </KbdGroup>
          </div>
          {canOpenProjectFromFileManager ? (
            <Button
              variant="ghost"
              size="xs"
              className="h-auto px-2 text-xs text-muted-foreground/80 hover:bg-transparent hover:text-foreground"
              disabled={isPickingProjectFolder}
              onClick={() => {
                void handleOpenProjectFromFileManager();
              }}
            >
              {`Open in ${fileManagerName}`}
            </Button>
          ) : null}
        </CommandFooter>
      </Command>
    </CommandDialogPopup>
  );
}
