import type { HubAppsOverview } from "@ryco/contracts/hub-apps";
import { FolderPlusIcon, MonitorUpIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";

import { cn } from "~/lib/utils";
import { useCommandPaletteStore } from "../../../commandPaletteStore";
import { refreshAccountProfile, useAccountIdentity } from "../../../hostedHub/accountProfile";
import {
  retryHostedHomeDiscovery,
  useHostedWorkspaceState,
} from "../../../hostedHub/hostedConnectionCoordinator";
import { useHubApps } from "../../../hostedHub/hubApps";
import { navigateHub } from "../../../hostedHub/hubRoutes";
import { hostedHubController } from "../../../hostedHub/state";
import type { HostedHubNode } from "../../../hostedHub/types";
import { useHandleNewThread } from "../../../hooks/useHandleNewThread";
import { useRelativeTimeTick } from "../../../hooks/useRelativeTimeTick";
import { useSettings } from "../../../hooks/useSettings";
import { startNewThreadFromContext } from "../../../lib/chatThreadActions";
import {
  selectProjectsAcrossEnvironments,
  selectSidebarThreadsAcrossEnvironments,
  useStore,
} from "../../../store";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import {
  HostedDirectoryDetail,
  HostedDirectoryEmptyState,
  HostedDirectoryNotices,
} from "../directory/HostedDirectoryParts";
import { useHostedDirectory, type HostedDirectory } from "../directory/useHostedDirectory";
import { sortNodes } from "../HostedNodeDisplay.logic";
import { HostedPwaControls } from "../HostedPwaControls";
import { HostedRelayTrustDisclosure } from "../HostedRelayTrustNotice";
import { HomeEntrance, HomeSectionHeading } from "./homeParts";
import { HubHomeApps } from "./HubHomeApps";
import { HubHomeDeviceCard } from "./HubHomeDeviceCard";
import { HubHomeOpenDevice } from "./HubHomeOpenDevice";
import { HubHomeRequests, useDeviceRequests } from "./HubHomeRequests";
import { HubHomeThreadList } from "./HubHomeThreadList";
import {
  activityOf,
  deviceActivityByEnvironment,
  homeGreeting,
  homeStateLine,
  homeThreadRows,
} from "./hubHome.logic";
import { takeHomeEntrance, useHubHomeStore } from "./hubHomeStore";

/** Apps change in other tabs and on other devices; home is no place to watch them closely. */
const HOME_APPS_POLL_MS = 60_000;
const HOME_THREAD_ROWS = 5;
/** Longer than the last item's delay and duration together (`.hub-enter`). */
const ENTRANCE_MS = 700;

/**
 * The Hub's home: the account's devices, what is worth continuing, and the
 * connected apps.
 *
 * It fills the workspace beside the thread sidebar (`workspace`), or a page of
 * the Hub's own (`hub`) where there is no workspace to open: an account without
 * devices, or a link whose device this account cannot open, which nothing may
 * connect to until the person chooses. Everything it shows is already in the
 * browser's stores; it opens no connection to draw itself.
 */
export function HubHome({ frame }: { readonly frame: "workspace" | "hub" }) {
  const directory = useHostedDirectory();
  const { nodes, status, empty, isOwner } = directory;
  const threads = useStore(useShallow(selectSidebarThreadsAcrossEnvironments));
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  const apps = useHubApps(HOME_APPS_POLL_MS);
  const openNodeId = useHubHomeStore((state) => state.openNodeId);
  const setOpenNodeId = useHubHomeStore((state) => state.setOpenNodeId);
  const nowMs = useRelativeTimeTick(60_000);
  const requests = useDeviceRequests(nodes, apps.overview, nowMs);
  const entering = useHomeEntrance();
  const enroll = () => navigateHub({ kind: "nodes-enroll" });

  const activity = useMemo(() => deviceActivityByEnvironment(threads, nodes), [nodes, threads]);
  const openNode =
    frame === "workspace"
      ? (nodes.find((node) => node.id === openNodeId && node.revokedAt === null) ?? null)
      : null;
  const recentRows = useMemo(
    () =>
      frame === "workspace" && openNode === null
        ? homeThreadRows({ threads, projects, nodes, limit: HOME_THREAD_ROWS, nowMs })
        : [],
    [frame, nodes, nowMs, openNode, projects, threads],
  );

  const open = (node: HostedHubNode) => {
    // Pressing the open device's card closes it; the selection cursor stays.
    if (openNode?.id === node.id) {
      setOpenNodeId(null);
      return;
    }
    setOpenNodeId(node.id);
    void directory.select(node);
  };

  return (
    <div className="@container">
      <HomeHeader
        frame={frame}
        stateLine={
          empty
            ? isOwner
              ? "Add a device to get started"
              : "Nothing to open yet"
            : status === "loading" && nodes.length === 0
              ? null
              : homeStateLine(
                  nodes,
                  activity,
                  requests.reduce((count, entry) => count + entry.pending.length, 0),
                )
        }
        showAddDevice={isOwner && !empty}
        onAddDevice={enroll}
        hasDevices={nodes.length > 0}
      />
      <HostedDirectoryNotices directory={directory} />
      {empty ? (
        <div className="mt-8">
          <HostedDirectoryEmptyState isOwner={isOwner} onEnroll={enroll} />
        </div>
      ) : (
        <DevicesSection
          directory={directory}
          activity={activity}
          overview={apps.overview}
          nowMs={nowMs}
          entering={entering}
          openNodeId={openNode?.id ?? null}
          onOpen={open}
        />
      )}
      {/* Below the devices: one that arrives must not move a card from under the pointer. */}
      <HubHomeRequests requests={requests} />
      {openNode ? (
        <HubHomeOpenDevice
          key={openNode.id}
          node={openNode}
          threads={threads}
          projects={projects}
          nodes={nodes}
          nowMs={nowMs}
          onClose={() => setOpenNodeId(null)}
        />
      ) : frame === "workspace" ? (
        <ContinueSection hasRows={recentRows.length > 0} entering={entering}>
          <HubHomeThreadList rows={recentRows} nowMs={nowMs} />
        </ContinueSection>
      ) : null}
      {empty || apps.overview === null ? null : (
        <HomeEntrance index={7} active={entering}>
          <HubHomeApps overview={apps.overview} nowMs={nowMs} />
        </HomeEntrance>
      )}
      <footer className="mt-12 border-border/50 border-t pt-5">
        <HostedRelayTrustDisclosure />
        <HostedPwaControls />
      </footer>
      <HostedDirectoryDetail directory={{ ...directory, select: async (node) => open(node) }} />
    </div>
  );
}

/** True while the first visit's entrance plays; a list that reorders later never replays it. */
function useHomeEntrance(): boolean {
  const [entering, setEntering] = useState(takeHomeEntrance);
  useEffect(() => {
    if (!entering) return;
    const timer = globalThis.setTimeout(() => setEntering(false), ENTRANCE_MS);
    return () => globalThis.clearTimeout(timer);
  }, [entering]);
  return entering;
}

function HomeHeader({
  frame,
  stateLine,
  hasDevices,
  showAddDevice,
  onAddDevice,
}: {
  readonly frame: "workspace" | "hub";
  readonly stateLine: string | null;
  readonly hasDevices: boolean;
  readonly showAddDevice: boolean;
  readonly onAddDevice: () => void;
}) {
  const identity = useAccountIdentity();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Read once: a greeting that changes under the reader is noise.
  const [greeting] = useState(() => homeGreeting(new Date().getHours()));

  useEffect(() => {
    void refreshAccountProfile();
  }, []);
  useEffect(() => {
    // Returning from a thread lands focus at the document root. The heading,
    // not the devices: moving focus into them drops a screen reader user past
    // the page's own title. A control that still has focus keeps it.
    if (document.activeElement === null || document.activeElement === document.body) {
      headingRef.current?.focus({ preventScroll: true });
    }
  }, []);

  return (
    <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="truncate font-semibold text-2xl tracking-tight outline-none"
        >
          {greeting}, {identity.handle.replace(/^@/u, "")}
        </h1>
        {stateLine === null ? (
          <Skeleton className="mt-2.5 h-4 w-48 rounded" />
        ) : (
          <p className="mt-1.5 text-muted-foreground text-sm">{stateLine}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {showAddDevice ? (
          <Button variant="outline" onClick={onAddDevice}>
            <MonitorUpIcon aria-hidden /> Add device
          </Button>
        ) : null}
        {frame === "workspace" && hasDevices ? <NewThreadButton /> : null}
      </div>
    </header>
  );
}

/**
 * The general "New thread", as the shortcut starts it: in the project last
 * worked in, on the chosen device when there is one. Without a project there is
 * nowhere to start, so it offers to add the first.
 */
function NewThreadButton() {
  const context = useHandleNewThread();
  const defaultThreadEnvMode = useSettings((settings) => settings.defaultThreadEnvMode);
  const openAddProject = useCommandPaletteStore((store) => store.openAddProject);
  if (context.defaultProjectRef === null && !context.chatTarget) {
    return (
      <Button onClick={() => openAddProject()}>
        <FolderPlusIcon aria-hidden /> Add project
      </Button>
    );
  }
  return (
    <Button onClick={() => void startNewThreadFromContext({ ...context, defaultThreadEnvMode })}>
      <PlusIcon aria-hidden /> New thread
    </Button>
  );
}

function DevicesSection({
  directory,
  activity,
  overview,
  nowMs,
  entering,
  openNodeId,
  onOpen,
}: {
  readonly directory: HostedDirectory;
  readonly activity: ReturnType<typeof deviceActivityByEnvironment>;
  readonly overview: HubAppsOverview | null;
  readonly nowMs: number;
  readonly entering: boolean;
  readonly openNodeId: string | null;
  readonly onOpen: (node: HostedHubNode) => void;
}) {
  const { nodes, status, browserStatus } = directory;
  const loading = status === "loading";
  const ordered = sortNodes(nodes);
  // Apps are worth a line on every card once there is one to use them, or the
  // person has begun: a device already on is somebody setting this up.
  const appNodes = new Map(
    overview !== null &&
      (overview.connections.length > 0 || overview.nodes.some((node) => node.status === "on"))
      ? overview.nodes.map((node) => [node.nodeId as string, node] as const)
      : [],
  );

  return (
    <section className="mt-9">
      <HomeSectionHeading
        title={ordered.length === 1 ? "Your device" : "Your devices"}
        actions={
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label="Refresh devices"
                  disabled={loading}
                  onClick={() => void hostedHubController.refreshDirectory()}
                />
              }
            >
              <RefreshCwIcon
                aria-hidden
                className={cn(loading && "animate-spin motion-reduce:animate-none")}
              />
            </TooltipTrigger>
            {/* The honest counterweight to a live dot that can be 20 seconds
                stale, longer while the tab is in the background. */}
            <TooltipPopup side="left">Presence refreshes about every 20 seconds.</TooltipPopup>
          </Tooltip>
        }
      />
      <ul
        role="list"
        aria-busy={loading}
        className={cn(
          "grid gap-3 @lg:grid-cols-2",
          // Two or four cards fill two columns; any other number reads better in three.
          ordered.length !== 1 &&
            ordered.length !== 2 &&
            ordered.length !== 4 &&
            "@3xl:grid-cols-3",
        )}
      >
        {ordered.map((node, index) => (
          <HubHomeDeviceCard
            key={`${node.id}:${node.environmentId}`}
            node={node}
            appNode={appNodes.get(node.id) ?? null}
            activity={activityOf(activity, node.environmentId)}
            directoryStatus={status}
            browserStatus={browserStatus}
            nowMs={nowMs}
            entranceIndex={entering ? index : null}
            open={openNodeId === node.id}
            onOpen={() => onOpen(node)}
            onOpenDetail={() => directory.openDetail(node.id)}
          />
        ))}
        {loading && nodes.length === 0
          ? // Skeletons only when there is nothing to keep: a refresh over live cards
            // keeps them and reports itself on the control that was pressed.
            [0, 1, 2].map((index) => (
              <li key={index}>
                <Skeleton className="h-32 w-full rounded-2xl" />
              </li>
            ))
          : null}
      </ul>
      {loading && nodes.length === 0 ? (
        <p role="status" aria-live="polite" className="sr-only">
          Loading your devices…
        </p>
      ) : null}
    </section>
  );
}

/** The threads worth continuing, and how far their lists have loaded. Nothing without either. */
function ContinueSection({
  hasRows,
  entering,
  children,
}: {
  readonly hasRows: boolean;
  readonly entering: boolean;
  readonly children: ReactNode;
}) {
  const { homeDiscovery, machines } = useHostedWorkspaceState();
  const loadingLabel =
    homeDiscovery.environmentId === null
      ? null
      : (machines.find((entry) => entry.environmentId === homeDiscovery.environmentId)?.label ??
        "your device");
  const failed = homeDiscovery.failedEnvironmentIds.length > 0;
  if (!hasRows && loadingLabel === null && !failed) return null;
  return (
    <HomeEntrance index={4} active={entering} className="mt-10">
      <section>
        <HomeSectionHeading
          title="Continue"
          detail={
            loadingLabel === null ? null : (
              <span role="status">Loading threads from {loadingLabel}…</span>
            )
          }
        />
        {hasRows || loadingLabel === null ? (
          children
        ) : (
          // As tall as a full list, so what follows stays put when it arrives.
          <Skeleton className="h-51 w-full rounded-2xl" />
        )}
        {failed ? (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-muted-foreground text-sm">
            <p>
              Some devices could not load their thread lists. Your other threads remain available.
            </p>
            <Button size="xs" variant="outline" onClick={retryHostedHomeDiscovery}>
              Retry loading threads
            </Button>
          </div>
        ) : null}
      </section>
    </HomeEntrance>
  );
}
