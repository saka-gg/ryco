import { useAppKeybindings } from "../../appKeybindings";
import { useChatPanesStore } from "../../chatPanesStore";
import { paneContains } from "../../chatPanes.logic";
import type { ClosedViewOwner } from "../../closedViews";
import { ChatPanes, PaneThreadAvailability } from "../chat/ChatPanes";
import type { ScopedThreadRef } from "@ryco/contracts";
import { isSavedEnvironmentSwitchedOff } from "@ryco/client-runtime/connection";
import { useDeviceStateStore } from "@ryco/client-runtime/state/device";
import { useDeviceRuntime } from "../device/useDeviceRuntime";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, type ReactElement } from "react";

import { finalizePromotedDraftThreadByRef } from "../../composerDraftStore";
import {
  useDraftThreadByRef,
  useDraftThreadExistsByRef,
  useEnvironmentHasDraftThreads,
} from "../../composerDraftSelectors";
import { useAppSidebarCollapsed } from "../../hooks/useAppSidebarCollapsed";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { useRightPanelMaximized } from "../../hooks/useRightPanelMaximized";
import { type RightPanelSearchUpdate, useRightPanelTabs } from "../../hooks/useRightPanelTabs";
import { useThreadRightPanelRouteState } from "../../hooks/useThreadRightPanelRouteState";
import { useSettings } from "../../hooks/useSettings";
import {
  releaseThreadDetailPrewarm,
  retainRoutedThreadDesktopScope,
} from "../../lib/threadDetailPrewarm";
import { markStartupPhaseAfterPaint } from "../../perf/startupInstrumentation";
import { usePerfMark } from "../../perf/tabSwitchInstrumentation";
import { useSavedEnvironmentRegistryStore } from "../../environments/runtime";
import { RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY } from "../../rightPanelLayout";
import {
  getRightPanelMode,
  isRightPanelOpen,
  type RightPanelMode,
  type RightPanelRouteSearch,
} from "../../rightPanelRouteSearch";
import { selectEnvironmentState, selectThreadExistsByRef, useStore } from "../../store";
import {
  createEnvironmentFallbackThreadRefSelector,
  createThreadStructureSelectorByRef,
} from "../../storeSelectors";
import { buildThreadRouteParams, resolveThreadRouteRef } from "../../threadRoutes";
import { buildOpenSimulatorSearch } from "../../workspaceRouteSearch";
import { showAgentOpenedDevice } from "../../deviceWorkspace/deviceWorkspaceActions";
import { useWorkspacePanelPreloadScheduling } from "../../workspacePanelPreload";
import ChatView from "../ChatView";
import { threadHasStarted } from "../ChatView.logic";
import { LazyRightPanel, RightPanelInlineSidebar } from "../ChatRightPanel";
import { RightPanelSheet } from "../RightPanelSheet";
import { LazyPhoneWorkSurfaceSheet } from "../shell/phone/lazyPhoneThreadSurfaces";
import { usePhoneThreadSurfaceReady } from "../shell/phone/usePhoneThreadSurfaceReady";
import { useViewShortcuts } from "./useViewShortcuts";
import { SidebarInset } from "~/components/ui/sidebar";
import { cn } from "~/lib/utils";

export function ChatThreadRouteView({
  threadRef,
  search,
}: {
  threadRef: ScopedThreadRef | null;
  search: RightPanelRouteSearch;
}) {
  usePerfMark("ChatThreadRouteView");
  const navigate = useNavigate();
  const presentationTier = usePresentationTier();
  const phoneWorkSurfaceReady = usePhoneThreadSurfaceReady(
    LazyPhoneWorkSurfaceSheet,
    presentationTier === "phone",
  );
  const currentThreadKey = threadRef ? `${threadRef.environmentId}:${threadRef.threadId}` : null;
  const routeEnvironmentId = threadRef?.environmentId ?? null;
  const routeThreadId = threadRef?.threadId ?? null;
  const replaceThreadRightPanelSearch = useCallback(
    (nextSearch: RightPanelRouteSearch) => {
      if (!threadRef) {
        return;
      }
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
        replace: true,
        search: nextSearch,
      });
    },
    [navigate, threadRef],
  );
  const threadSearch = useThreadRightPanelRouteState({
    threadKey: currentThreadKey,
    search,
    replaceSearch: replaceThreadRightPanelSearch,
  });
  const bootstrapComplete = useStore(
    (store) => selectEnvironmentState(store, threadRef?.environmentId ?? null).bootstrapComplete,
  );
  // Reads only whether the thread exists and has started, so streamed text
  // does not re-render the route.
  const serverThread = useStore(
    useMemo(() => createThreadStructureSelectorByRef(threadRef), [threadRef]),
  );
  const threadExists = useStore((store) => selectThreadExistsByRef(store, threadRef));
  const environmentHasServerThreads = useStore(
    (store) => selectEnvironmentState(store, threadRef?.environmentId ?? null).threadIds.length > 0,
  );
  const draftThreadExists = useDraftThreadExistsByRef(threadRef);
  const draftThread = useDraftThreadByRef(threadRef);
  const environmentHasDraftThreads = useEnvironmentHasDraftThreads(threadRef?.environmentId);
  const paneRoot = useChatPanesStore((s) => s.root);
  const routeInPanes =
    presentationTier !== "phone" && !!threadRef && !!paneRoot && paneContains(paneRoot, threadRef);
  const routeThreadExists = threadExists || draftThreadExists;
  const sidebarThreadSortOrder = useSettings((settings) => settings.sidebarThreadSortOrder);
  // The fallback is only needed once the route's thread is gone. While it
  // exists the selector reads no environment: otherwise it re-sorts every
  // thread on each commit that replaces the shell records (every streamed delta).
  const fallbackEnvironmentId =
    routeInPanes || routeThreadExists ? null : (threadRef?.environmentId ?? null);
  const fallbackThreadRef = useStore(
    useMemo(
      () =>
        createEnvironmentFallbackThreadRefSelector(fallbackEnvironmentId, sidebarThreadSortOrder),
      [fallbackEnvironmentId, sidebarThreadSortOrder],
    ),
  );
  const serverThreadStarted = threadHasStarted(serverThread);
  const environmentHasAnyThreads = environmentHasServerThreads || environmentHasDraftThreads;
  // A hosted node switch deliberately demotes the environment to last-known
  // state while the next relay channel boots. Keep a cached server thread
  // mounted during that interval: its session/liveness were already stripped
  // by the demotion boundary, and hosted RPC capability keeps mutations
  // disabled until the fresh channel is ready. Hiding it behind
  // `bootstrapComplete` produced a blank ~3s route on every cross-node switch
  // even when the full thread was still available in memory.
  const canRenderRouteThread =
    routeInPanes ||
    (routeThreadExists && (draftThreadExists || bootstrapComplete || serverThread !== undefined));
  const rightPanelMode: RightPanelMode | null = getRightPanelMode(threadSearch);
  const rightPanelOpen = isRightPanelOpen(threadSearch);
  const activeAgentKey =
    threadSearch.workspaceTab === "agent" && threadSearch.workspaceAgentKey
      ? threadSearch.workspaceAgentKey
      : null;
  const activeRenderKey =
    threadSearch.workspaceTab === "render" ? (threadSearch.workspaceRender ?? null) : null;
  const shouldUseDiffSheet = useMediaQuery(RIGHT_PANEL_INLINE_LAYOUT_MEDIA_QUERY);
  // The agent can ask this thread to open the simulator pane at any time.
  useDeviceRuntime(routeEnvironmentId);
  const pendingDeviceOpenRequest = useDeviceStateStore((state) =>
    currentThreadKey ? state.pendingOpenByThreadKey[currentThreadKey] : undefined,
  );
  const consumeDeviceOpenRequest = useDeviceStateStore((state) => state.consumeOpenRequest);
  const deviceAutoShowFloating = useSettings((settings) => settings.deviceAutoShowFloating);
  const appSidebarCollapsed = useAppSidebarCollapsed();
  // Maximizing only means anything for the inline split — the sheet and the
  // phone work surface already cover the viewport.
  const { maximized: rightPanelMaximized, toggleMaximized: toggleRightPanelMaximized } =
    useRightPanelMaximized({
      threadKey: currentThreadKey,
      open: rightPanelOpen,
      canMaximize: !shouldUseDiffSheet && presentationTier !== "phone",
    });
  // Cached Desktop rows intentionally are not bootstrap-complete. Acquire the
  // route's node before the ChatView guard below so opening a last-known thread
  // can establish its live shell snapshot without a node picker or retry.
  useEffect(() => {
    if (!routeEnvironmentId || !routeThreadId) return;
    return retainRoutedThreadDesktopScope(routeEnvironmentId, routeThreadId);
  }, [routeEnvironmentId, routeThreadId]);
  // The route loader retained this thread's detail subscription when the
  // navigation started. Once the thread renders, ChatView — a descendant, so
  // its mount effect ran first in this commit — holds its own retain, and the
  // navigation bridge can go.
  useEffect(() => {
    if (!canRenderRouteThread || !routeEnvironmentId || !routeThreadId) return;
    releaseThreadDetailPrewarm(routeEnvironmentId, routeThreadId);
  }, [canRenderRouteThread, routeEnvironmentId, routeThreadId]);
  // The shell's speculative chunk preloads wait for this on a thread boot, so
  // they never share the link with the thread's own chunk and detail stream.
  useEffect(() => {
    if (canRenderRouteThread) markStartupPhaseAfterPaint("first-thread-painted");
  }, [canRenderRouteThread]);
  useEffect(() => {
    if (!threadRef || !pendingDeviceOpenRequest || presentationTier === "phone") return;
    consumeDeviceOpenRequest(threadRef.environmentId, threadRef.threadId);
    const shown = showAgentOpenedDevice({
      thread: { environmentId: threadRef.environmentId, threadId: threadRef.threadId },
      udid: pendingDeviceOpenRequest.udid,
      floating: deviceAutoShowFloating,
      devicePanelVisible: rightPanelOpen && rightPanelMode === "simulator",
    });
    if (shown !== "tab") return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
      search: (previous) => buildOpenSimulatorSearch(previous),
    });
  }, [
    consumeDeviceOpenRequest,
    deviceAutoShowFloating,
    navigate,
    pendingDeviceOpenRequest,
    presentationTier,
    rightPanelMode,
    rightPanelOpen,
    threadRef,
  ]);
  const navigateThreadSearch = useCallback(
    (update: RightPanelSearchUpdate) => {
      if (!threadRef) {
        return;
      }
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
        search: update,
      });
    },
    [navigate, threadRef],
  );
  // Only while the thread and its panel are on screen, and not on the frozen
  // phone tier: otherwise no view shortcuts, and no closed tabs remembered.
  const closedViewOwner = useMemo<ClosedViewOwner | null>(
    () =>
      threadRef && canRenderRouteThread && presentationTier !== "phone"
        ? { kind: "thread", ref: threadRef }
        : null,
    [canRenderRouteThread, presentationTier, threadRef],
  );
  const keybindings = useAppKeybindings();
  const {
    openedPanelModes,
    openedAgentKeys,
    openedRenderKey,
    lastOpenedRightPanelMode,
    markRightPanelOpened,
    openRightPanel,
    closeRightPanel,
    toggleRightPanel,
    closePanelTab,
    closeActiveView,
    isPanelTargetOpen,
    openPanelTarget,
    shouldRenderRightPanelContent,
    shouldRenderPhoneRightPanelContent,
  } = useRightPanelTabs({
    scopeKey: currentThreadKey,
    rightPanelMode,
    rightPanelOpen,
    activeAgentKey,
    activeRenderKey,
    defaultLastMode: "review",
    navigateSearch: navigateThreadSearch,
    closedViewOwner,
  });
  useViewShortcuts({
    owner: closedViewOwner,
    keybindings,
    closeActiveView,
    isPanelTargetOpen,
    openPanelTarget,
  });

  useEffect(() => {
    if (!threadRef || !bootstrapComplete) {
      return;
    }

    if (
      !routeInPanes &&
      !routeThreadExists &&
      environmentHasAnyThreads &&
      !globalThis.window?.desktopBridge?.threadWindow
    ) {
      if (fallbackThreadRef) {
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(fallbackThreadRef),
          replace: true,
        });
      } else {
        void navigate({ to: "/", replace: true });
      }
    }
  }, [
    bootstrapComplete,
    environmentHasAnyThreads,
    fallbackThreadRef,
    navigate,
    routeThreadExists,
    routeInPanes,
    threadRef,
  ]);

  // A machine switched off keeps no threads here, so its thread's page would
  // stay blank waiting for a sync that never comes. A draft on it stays: its
  // banner offers Switch on.
  const routeEnvironmentSwitchedOff = useSavedEnvironmentRegistryStore((state) =>
    routeEnvironmentId ? isSavedEnvironmentSwitchedOff(state.byId[routeEnvironmentId]) : false,
  );
  useEffect(() => {
    if (
      !routeEnvironmentSwitchedOff ||
      routeInPanes ||
      draftThreadExists ||
      globalThis.window?.desktopBridge?.threadWindow
    )
      return;
    void navigate({ to: "/", replace: true });
  }, [draftThreadExists, navigate, routeEnvironmentSwitchedOff, routeInPanes]);

  useEffect(() => {
    if (!threadRef || !serverThreadStarted || !draftThread?.promotedTo) {
      return;
    }
    finalizePromotedDraftThreadByRef(threadRef);
  }, [draftThread?.promotedTo, serverThreadStarted, threadRef]);

  const mountedRightPanelMode: RightPanelMode | null = rightPanelOpen
    ? rightPanelMode
    : lastOpenedRightPanelMode;
  useWorkspacePanelPreloadScheduling({
    open: rightPanelOpen,
    panelMode: mountedRightPanelMode,
    enabled: presentationTier !== "phone" && threadRef !== null && canRenderRouteThread,
  });

  if (!threadRef || !canRenderRouteThread) {
    if (globalThis.window?.desktopBridge?.threadWindow) {
      return (
        <SidebarInset className="items-center justify-center gap-3 p-6 text-center">
          <p role="status" className="text-sm text-muted-foreground">
            {bootstrapComplete
              ? "This thread is no longer available."
              : routeEnvironmentSwitchedOff
                ? "This machine is switched off."
                : "Waiting for this thread’s machine…"}
          </p>
          <button
            type="button"
            className="text-sm underline underline-offset-4"
            onClick={() => window.location.reload()}
          >
            Reconnect
          </button>
        </SidebarInset>
      );
    }
    return null;
  }

  // Phone tier: the same URL-driven panel state renders as a full-screen
  // pushed surface over the thread instead of an inline panel or right sheet.
  // Links stay interchangeable with desktop; closing clears the same params.
  if (presentationTier === "phone") {
    return (
      <>
        <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground md:h-dvh">
          <ChatPanes threadRef={threadRef} enabled={false}>
            {() => (
              <PaneThreadAvailability threadRef={threadRef}>
                <ChatView
                  environmentId={threadRef.environmentId}
                  threadId={threadRef.threadId}
                  onDiffPanelOpen={() => markRightPanelOpened("review")}
                  onPreviewPanelOpen={() => markRightPanelOpened("files")}
                  onTerminalPanelOpen={() => markRightPanelOpened("terminal")}
                  onAgentPanelOpen={() => markRightPanelOpened("agent")}
                  workspacePanelOpen={rightPanelOpen}
                  onToggleWorkspacePanel={toggleRightPanel}
                  routeKind="server"
                />
              </PaneThreadAvailability>
            )}
          </ChatPanes>
        </SidebarInset>
        {phoneWorkSurfaceReady ? (
          <LazyPhoneWorkSurfaceSheet
            label="Workspace"
            open={rightPanelOpen}
            onClose={closeRightPanel}
          >
            {shouldRenderPhoneRightPanelContent ? (
              <LazyRightPanel
                mode="phone"
                panelMode={mountedRightPanelMode}
                openedPanelModes={openedPanelModes}
                openedAgentKeys={openedAgentKeys}
                openedRenderKey={openedRenderKey}
                onClosePanelTab={closePanelTab}
              />
            ) : null}
          </LazyPhoneWorkSurfaceSheet>
        ) : null}
      </>
    );
  }

  if (!shouldUseDiffSheet) {
    return (
      <>
        {/* Maximized: the chat column keeps its subtree mounted (drafts,
            scroll position, streaming turns) but gives up all of its width
            and goes inert so nothing behind the panel stays focusable. */}
        <SidebarInset
          className={cn(
            "h-svh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground md:h-dvh",
            rightPanelMaximized && "w-0 flex-none",
          )}
          inert={rightPanelMaximized ? true : undefined}
        >
          <ChatPanes threadRef={threadRef}>
            {(paneRef, focused) => (
              <PaneThreadAvailability threadRef={paneRef}>
                <ChatView
                  environmentId={paneRef.environmentId}
                  threadId={paneRef.threadId}
                  onDiffPanelOpen={() => markRightPanelOpened("review")}
                  onPreviewPanelOpen={() => markRightPanelOpened("files")}
                  onTerminalPanelOpen={() => markRightPanelOpened("terminal")}
                  onAgentPanelOpen={() => markRightPanelOpened("agent")}
                  workspacePanelOpen={focused && rightPanelOpen}
                  onToggleWorkspacePanel={() => {
                    if (focused) toggleRightPanel();
                  }}
                  routeKind="server"
                  reserveTitleBarControlInset={focused}
                />
              </PaneThreadAvailability>
            )}
          </ChatPanes>
        </SidebarInset>
        <RightPanelInlineSidebar
          open={rightPanelOpen}
          panelMode={mountedRightPanelMode}
          openedPanelModes={openedPanelModes}
          openedAgentKeys={openedAgentKeys}
          openedRenderKey={openedRenderKey}
          onClosePanelTab={closePanelTab}
          onClose={closeRightPanel}
          onOpen={openRightPanel}
          renderContent={shouldRenderRightPanelContent}
          maximized={rightPanelMaximized}
          onToggleMaximized={toggleRightPanelMaximized}
          reserveChromeInset={rightPanelMaximized && appSidebarCollapsed}
        />
      </>
    );
  }

  return (
    <>
      <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground md:h-dvh">
        <ChatPanes threadRef={threadRef}>
          {(paneRef, focused) => (
            <PaneThreadAvailability threadRef={paneRef}>
              <ChatView
                environmentId={paneRef.environmentId}
                threadId={paneRef.threadId}
                onDiffPanelOpen={() => markRightPanelOpened("review")}
                onPreviewPanelOpen={() => markRightPanelOpened("files")}
                onTerminalPanelOpen={() => markRightPanelOpened("terminal")}
                onAgentPanelOpen={() => markRightPanelOpened("agent")}
                workspacePanelOpen={focused && rightPanelOpen}
                onToggleWorkspacePanel={() => {
                  if (focused) toggleRightPanel();
                }}
                routeKind="server"
                reserveTitleBarControlInset={focused}
              />
            </PaneThreadAvailability>
          )}
        </ChatPanes>
      </SidebarInset>
      <RightPanelSheet open={rightPanelOpen} onClose={closeRightPanel}>
        {shouldRenderRightPanelContent ? (
          <LazyRightPanel
            mode="sheet"
            panelMode={mountedRightPanelMode}
            openedPanelModes={openedPanelModes}
            openedAgentKeys={openedAgentKeys}
            openedRenderKey={openedRenderKey}
            onClosePanelTab={closePanelTab}
          />
        ) : null}
      </RightPanelSheet>
    </>
  );
}

const threadRouteApi = getRouteApi("/_chat/$environmentId/$threadId");

/**
 * The `/$environmentId/$threadId` route body. The route file loads this module
 * with `lazyRouteComponent`, so the router awaits the chunk before it commits
 * the match and the view renders without a Suspense fallback.
 */
export function ChatThreadRoute(): ReactElement {
  const threadRef = threadRouteApi.useParams({
    select: (params) => resolveThreadRouteRef(params),
  });
  const search = threadRouteApi.useSearch();
  return <ChatThreadRouteView threadRef={threadRef} search={search} />;
}
