import { isLocalHubAlias } from "../../deviceName.logic";
import { inboxModelName } from "./inboxContextHandoff";
import type { InboxSidebarDraft } from "./inboxDrafts";
import {
  compareWorkGroups,
  groupInboxRows,
  type InboxRowOrigin,
  type InboxWorkGroup,
} from "./inboxWorkGroups";
import type { DraftId } from "../../composerDraftStore";
import { getModelDisplayName } from "@ryco/shared/model";
import {
  deriveThreadActivityStatus,
  deriveUsageLimitStatus,
  isThreadFailed,
  resolveRunningSince,
  sessionFailureDetail,
  type UsageLimitStatus,
} from "@ryco/client-runtime/state/threads";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  followUpQueueBadgeOf,
  type FollowUpQueueBadge,
} from "@ryco/client-runtime/state/message-queue/queueBadge";
import {
  CHAT_PROJECT_LABEL,
  CHAT_WORKSPACE_LABEL,
  projectDisplayLabel,
} from "@ryco/client-runtime/state/composer";
import { isChatProject } from "@ryco/shared/projectKind";
import { threadSnoozeWokeAt } from "@ryco/shared/threadSnooze";
import type { SavedEnvironmentRuntimeState } from "@ryco/client-runtime/connection";
import {
  resolveEnvironmentThreadCapabilities,
  type EnvironmentThreadCapabilities,
  type ReportedThreadCapabilities,
  type ThreadCapabilitySupport,
  type WsConnectionUiState,
} from "@ryco/client-runtime/rpc";
import type { WorkspaceMachineCatalogEntry } from "@ryco/client-runtime/state/workspace";
import { PROVIDER_OPTIONS } from "@ryco/client-runtime/state/session";
import type {
  Project,
  SidebarThreadOrStub,
  SidebarThreadSummary,
  SidebarWorktreeSummary,
} from "@ryco/client-runtime/state/threads";
import {
  buildThreadInbox,
  inboxDraftThreadSummary,
  planDelegatedNesting,
  resolveThreadHideAvailability,
  resolveThreadLifecycleAvailability,
  resolveThreadWorkspacePullRequestLink,
  type DelegatedNestingItem,
  type ThreadArchiveBlocker,
  type ThreadInboxEnvironment,
  type ThreadLifecycleAction,
  type ThreadLifecycleAvailability,
  type ThreadSettleBlocker,
  type ThreadSnoozeBlocker,
} from "@ryco/client-runtime/state/threads";
import {
  visiblePullRequestLinks,
  workspaceDiscoversPullRequests,
  type WorktreePullRequestLink,
} from "@ryco/shared/worktreePullRequests";
import {
  defaultInstanceIdForDriver,
  type DesktopWorkspaceMachineProjection,
  type EnvironmentId,
  type ExecutionEnvironmentDescriptor,
  type ModelSelection,
  type ServerProvider,
  type ServerConfig,
  type ProviderDriverKind,
  type ScopedThreadRef,
  type SidebarAutoSettleAfterDays,
  type ThreadId,
  type ThreadLineage,
  type NodeSessionRole,
} from "@ryco/contracts";

export type InboxSidebarThreadState =
  | "needs-input"
  | "delivery-unknown"
  | "working"
  | "connecting"
  | "limited"
  | "error"
  | "reconnecting"
  | "offline"
  | "idle";

/** What a needs-input thread is waiting on. */
export type InboxSidebarAttention = "approval" | "input" | "plan";

export type InboxSidebarSectionKey =
  | "pinned"
  | "groups"
  | "active"
  | "needs-input"
  | "recent"
  | "settled"
  | "snoozed"
  | "hidden";
export type InboxSidebarStatusFilter = "all" | InboxSidebarSectionKey;

export interface InboxSidebarEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly connectionState: "connected" | "connecting" | "reconnecting" | "offline" | "idle";
  /** Waiting for a free connection slot: shown as "Waiting", not as a reconnect. */
  readonly queued?: boolean | undefined;
  readonly stale: boolean;
  readonly staleDetail?: string;
  /**
   * A saved machine retrying soon after its live connection dropped: until this
   * time its rows show the connection's progress though its data is last known
   * (see `createSavedEnvironmentReconnectGrace`).
   */
  readonly reconnectingUntilMs?: number | undefined;
  readonly role: NodeSessionRole | null;
  readonly trust:
    | "not-required"
    | "unknown"
    | "unverified"
    | "account-trusted"
    | "verified"
    | "identity-conflict";
  readonly deliveryUnknown: boolean;
  /** The environment's own answer; see `resolveEnvironmentThreadCapabilities`. */
  readonly threadSettlementSupported: ThreadCapabilitySupport;
  readonly threadSnoozeSupported?: ThreadCapabilitySupport | undefined;
  /** The Hidden shelf and settling a working thread (`threadTriage`). */
  readonly threadTriageSupported?: ThreadCapabilitySupport | undefined;
  /** The node's own auto-settle rule; undefined lists its threads by this client's rule. */
  readonly autoSettleAfterDays?: SidebarAutoSettleAfterDays | undefined;
  /** A workspace node the app can wake for an explicit action. Never grants write access. */
  readonly canRequestConnection?: boolean;
  readonly mutationReady: boolean;
  readonly shellCurrent: boolean;
}

export interface InboxSidebarPullRequest {
  readonly number: number;
  readonly state: "open" | "closed" | "merged" | null;
  readonly isDraft: boolean;
  readonly title?: string | undefined;
  readonly url?: string | undefined;
}

function inboxPullRequestFromLink(link: WorktreePullRequestLink): InboxSidebarPullRequest {
  return {
    number: link.number,
    state: link.state,
    isDraft: link.isDraft === true,
    ...(link.title ? { title: link.title } : {}),
    ...(link.url ? { url: link.url } : {}),
  };
}

/** A row's pull requests: the thread's own, and the rest of its workspace's. */
function resolveRowPullRequests(
  thread: SidebarThreadSummary,
  worktree: SidebarWorktreeSummary | null | undefined,
): Pick<
  InboxSidebarRow,
  | "pullRequest"
  | "pullRequestLinked"
  | "otherPullRequests"
  | "dismissedPullRequestNumbers"
  | "pullRequestsDiscovered"
> {
  const link = resolveThreadWorkspacePullRequestLink(thread, worktree ?? null);
  if (link === undefined) {
    // A server that predates links: the workspace's one pull request.
    return {
      pullRequest:
        worktree?.prNumber != null
          ? {
              number: worktree.prNumber,
              state: worktree.prState,
              isDraft: worktree.prIsDraft === true,
            }
          : null,
      pullRequestLinked: false,
      otherPullRequests: [],
      dismissedPullRequestNumbers: [],
      pullRequestsDiscovered: false,
    };
  }
  return {
    pullRequest: link ? inboxPullRequestFromLink(link) : null,
    pullRequestLinked: link !== null,
    otherPullRequests: visiblePullRequestLinks(worktree?.pullRequests ?? [])
      .filter((other) => other.number !== link?.number)
      .map(inboxPullRequestFromLink),
    dismissedPullRequestNumbers: (worktree?.pullRequests ?? [])
      .filter((other) => other.dismissedAt)
      .map((other) => other.number),
    pullRequestsDiscovered: workspaceDiscoversPullRequests(worktree),
  };
}

export interface InboxSidebarRow {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /**
   * Set on a new thread not sent yet (its composer holds content): the row opens
   * the draft and offers only discarding it. Absent on server threads.
   */
  readonly draftId?: DraftId | undefined;
  readonly title: string;
  readonly pinned: boolean;
  readonly gitCwd: string | null;
  readonly sourceControlEnabled: boolean;
  readonly mutationEnabled: boolean;
  /** The pull request the thread answers to (the one that settles it). */
  readonly pullRequest: InboxSidebarPullRequest | null;
  /**
   * `pullRequest` is one of the workspace's stored links, so live git status
   * may only enrich it; otherwise (older servers) the branch's live one wins.
   */
  readonly pullRequestLinked: boolean;
  /** The workspace's other visible pull requests, for the hover card. */
  readonly otherPullRequests: ReadonlyArray<InboxSidebarPullRequest>;
  /** Pull requests the user unlinked: live git status must not bring them back. */
  readonly dismissedPullRequestNumbers: ReadonlyArray<number>;
  /**
   * The server discovers the workspace's pull requests, so a finished one git
   * status reports but the workspace does not carry is stale.
   */
  readonly pullRequestsDiscovered: boolean;
  readonly machineLabel: string;
  readonly projectLabel: string;
  readonly project: Project | null;
  /** The thread is a "No project" chat (its project is a chat folder). */
  readonly isChat: boolean;
  readonly isWorktree: boolean;
  readonly workspaceLabel: string;
  readonly contextLabel: string;
  readonly state: InboxSidebarThreadState;
  readonly statusLabel: string;
  /**
   * The state the row is filed and ordered by: `state` without its machine's
   * connection progress (connecting, waiting for a slot, reconnecting). A row
   * keeps its section and place while its machine connects, so a press that
   * starts that connection never moves the row it pressed.
   */
  readonly placementState: InboxSidebarThreadState;
  /** Set only while `state` is "needs-input". */
  readonly attention: InboxSidebarAttention | null;
  /** Provider error text, set only while `state` is "error". */
  readonly errorDetail: string | null;
  /** The usage limit's phase and reset, set only while `state` is "limited". */
  readonly usageLimit?: Pick<UsageLimitStatus, "phase" | "resetAt"> | null;
  /** Start of the running turn, set only while `state` is "working". */
  readonly runningSince: string | null;
  /** Completion of the latest turn; compared against the last visit for unseen work. */
  readonly latestTurnCompletedAt: string | null;
  /** The machine is implicit when every thread lives on the primary environment. */
  readonly showMachine: boolean;
  /** The inbox's threads live on more than one machine, so a machine can narrow it. */
  readonly spansMachines: boolean;
  /** Project icons fall back to a folder, so the name is shown once projects differ. */
  readonly showProject: boolean;
  readonly updatedAt: string;
  readonly providerDriver: ProviderDriverKind | null;
  readonly providerLabel: string | null;
  readonly modelLabel: string | null;
  readonly modelSelection: ModelSelection | null;
  readonly branchLabel: string | null;
  readonly changeRequestLabel: string | null;
  readonly changeRequestStateLabel: string | null;
  readonly trustLabel: "Not verified" | "Encrypted · Account trusted" | "Identity conflict" | null;
  readonly roleLabel: "Viewer" | null;
  /**
   * The node's follow-up queue for this thread, as the project sidebar marks it: "2 queued", or
   * "2 held" when nothing goes out without the person. Null while it holds none.
   */
  readonly followUpQueue: FollowUpQueueBadge | null;
  readonly settled: boolean;
  /** Settled while it works: the node settles it when the work ends. */
  readonly filed: boolean;
  /** Settle would file the working thread now ("Settle when done"). */
  readonly settleWhenDone: boolean;
  /** On the Hidden shelf: it needs nothing from the person now. */
  readonly hidden: boolean;
  /** The person hid it: its toggle shows it in the Inbox again, else it hides it. */
  readonly hiddenByUser: boolean;
  /** Whether Hide (or Show in Inbox) can run now; false on a node without the Hidden shelf. */
  readonly hideActionEnabled: boolean;
  readonly snoozedUntil: string | null;
  /**
   * When an awake, unsettled thread woke from its snooze by the timer; the row
   * shows "Woke" until the user visits it after that.
   */
  readonly wokeAt: string | null;
  readonly canSnooze: boolean;
  readonly canUnsnooze: boolean;
  /** A single Settle press may request a live connection. Bulk actions remain live-only. */
  readonly connectForSettlement?: boolean;
  readonly settlementActionEnabled: boolean;
  readonly settlementDisabledReason: string | null;
  readonly effectiveSettlementTimestamp: string | null;
  /** Server-owned provenance; null on root threads. */
  readonly lineage: ThreadLineage | null;
  /** The thread's tags; empty when it has none. */
  readonly tags: ReadonlyArray<string>;
  /** Its node deletes it by a rule of its own. */
  readonly temporary: boolean;
  /** Who started the thread and who it talks to; set where the inbox shows work groups. */
  readonly origin?: InboxRowOrigin | undefined;
  /** Set on a work group's first thread: the row heads the group in `delegatedChildren`. */
  readonly workGroup?: InboxWorkGroup | undefined;
  /**
   * Delegated descendants folded under this host row, or the other threads of its work group;
   * empty unless it is a host.
   */
  readonly delegatedChildren: ReadonlyArray<InboxSidebarRow>;
  /** `state` is a folded delegated child's (working or needs input), not this thread's own. */
  readonly delegatedState: boolean;
}

/**
 * Whether "send and go to the next thread" may open the row: a thread the node has (not a draft)
 * that is not at rest (settled, snoozed or on the Hidden shelf).
 */
export function isNextThreadInboxRow(
  row: Pick<InboxSidebarRow, "draftId" | "settled" | "snoozedUntil" | "hidden">,
): boolean {
  return row.draftId === undefined && !row.settled && row.snoozedUntil === null && !row.hidden;
}

export interface InboxSidebarSection {
  readonly key: InboxSidebarSectionKey;
  readonly title:
    | "Pinned"
    | "Work groups"
    | "Active now"
    | "Needs input"
    | "Recent"
    | "Settled"
    | "Snoozed"
    | "Hidden";
  readonly rows: ReadonlyArray<InboxSidebarRow>;
}

export interface InboxSidebarFilters {
  readonly query: string;
  readonly environmentId: EnvironmentId | null;
  /** Scoped keys of the projects to keep; absent or null keeps every project. */
  readonly projectKeys?: ReadonlyArray<string> | null;
  /** A tag every row's thread carries; absent or null keeps every thread. */
  readonly tag?: string | null;
  readonly status: InboxSidebarStatusFilter;
}

export interface BuildInboxSidebarInput {
  readonly projects: ReadonlyArray<Project>;
  readonly worktrees: ReadonlyArray<SidebarWorktreeSummary>;
  /** Archived threads may be stubs: they only feed lineage walks and counts. */
  readonly threads: ReadonlyArray<SidebarThreadOrStub>;
  readonly environments: ReadonlyArray<InboxSidebarEnvironment>;
  readonly filters: InboxSidebarFilters;
  readonly deliveryUnknownThreadKeys?: ReadonlySet<string>;
  readonly localQueuedThreadKeys?: ReadonlySet<string>;
  readonly activeThreadKey?: string | null;
  /** This client's rule, for environments whose node states none. */
  readonly autoSettleAfterDays?: SidebarAutoSettleAfterDays;
  readonly pinnedThreadKeys?: ReadonlySet<string>;
  /** The environment rows are implicitly about; other machines are labelled. */
  readonly primaryEnvironmentId?: EnvironmentId | null;
  /** Fold delegated children under their host (default true; off on the phone tier). */
  readonly nestDelegated?: boolean;
  /**
   * List threads that work together as work groups, across machines, instead of folding
   * delegated children (default false). Rows that need input then lead "Active now": the
   * "Needs you" cards above the list replace their section.
   */
  readonly workGroups?: boolean;
  /** New threads not sent yet whose composer holds content. */
  readonly drafts?: ReadonlyArray<InboxSidebarDraft>;
  readonly nowMs?: number;
}

export interface InboxSidebarModel {
  readonly sections: ReadonlyArray<InboxSidebarSection>;
  /** Counts from the ordinary status-filter layout, when work groups change the visible layout. */
  readonly statusFilterCounts?: Readonly<Partial<Record<InboxSidebarSectionKey, number>>>;
  /** When time alone changes the model: a settlement rule, or a reconnect grace ending. */
  readonly nextSettlementEvaluationAtMs: number | null;
}

function capabilityFields(
  capabilities: EnvironmentThreadCapabilities,
): Pick<
  InboxSidebarEnvironment,
  | "threadSettlementSupported"
  | "threadSnoozeSupported"
  | "threadTriageSupported"
  | "autoSettleAfterDays"
> {
  return {
    threadSettlementSupported: capabilities.threadSettlement,
    threadSnoozeSupported: capabilities.threadSnooze,
    threadTriageSupported: capabilities.threadTriage,
    ...(capabilities.autoSettleAfterDays === undefined
      ? {}
      : { autoSettleAfterDays: capabilities.autoSettleAfterDays }),
  };
}

/**
 * The connection state a workspace machine row shows: offline from directory
 * presence, waiting while queued for a free connection slot.
 */
function workspaceMachineConnectionState(input: {
  readonly online: boolean;
  readonly connectionState:
    | WorkspaceMachineCatalogEntry["connectionState"]
    | DesktopWorkspaceMachineProjection["connectionState"];
  readonly queued: boolean;
}): InboxSidebarEnvironment["connectionState"] {
  if (!input.online) return "offline";
  if (input.connectionState === "connected") return "connected";
  if (input.queued) return "reconnecting";
  return input.connectionState === "connecting" ? "connecting" : "idle";
}

/** The inbox's view of a Hub node in a hosted session. */
function buildHostedInboxSidebarEnvironment(input: {
  readonly machine: WorkspaceMachineCatalogEntry;
  readonly queued: boolean;
  readonly capabilities: EnvironmentThreadCapabilities;
}): InboxSidebarEnvironment {
  const { machine, queued } = input;
  const stale = !machine.presence.online || machine.cacheDisposition !== "available";
  return {
    environmentId: machine.environmentId,
    label: machine.label,
    connectionState: workspaceMachineConnectionState({
      online: machine.presence.online,
      connectionState: machine.connectionState,
      queued,
    }),
    ...(queued ? { queued: true } : {}),
    stale,
    ...(stale ? { staleDetail: "Offline · last known" } : {}),
    role: machine.effectiveRole,
    trust: machine.nativeTrust,
    deliveryUnknown: machine.deliveryUnknown,
    ...capabilityFields(input.capabilities),
    canRequestConnection: machine.canConnect && machine.canMutate,
    mutationReady: machine.canMutate && machine.connectionState === "connected" && !stale,
    shellCurrent: !stale,
  };
}

/** The inbox's view of a remote machine of the Desktop workspace. */
function buildDesktopWorkspaceInboxSidebarEnvironment(input: {
  readonly machine: DesktopWorkspaceMachineProjection;
  readonly queued: boolean;
  readonly shellReady: boolean;
  readonly hydratedFromCache: boolean;
  readonly capabilities: EnvironmentThreadCapabilities;
}): InboxSidebarEnvironment {
  const { machine, queued } = input;
  const stale = !machine.online || input.hydratedFromCache;
  const shellCurrent = !stale && input.shellReady;
  return {
    environmentId: machine.environmentId,
    label: machine.label,
    connectionState: workspaceMachineConnectionState({
      online: machine.online,
      connectionState: machine.connectionState,
      queued,
    }),
    ...(queued ? { queued: true } : {}),
    stale,
    ...(stale ? { staleDetail: "Offline · last known" } : {}),
    role: null,
    trust: machine.nativeTrust,
    deliveryUnknown: false,
    ...capabilityFields(input.capabilities),
    canRequestConnection: machine.canConnect && machine.canMutate,
    mutationReady: machine.canMutate && machine.connectionState === "connected" && shellCurrent,
    shellCurrent,
  };
}

export function buildPrimaryInboxSidebarEnvironment(input: {
  readonly label: string;
  readonly environmentId: EnvironmentId;
  readonly connectionState: WsConnectionUiState;
  readonly hydratedFromCache: boolean;
  readonly capabilities: EnvironmentThreadCapabilities;
}): InboxSidebarEnvironment {
  const connectionState =
    input.connectionState === "error" ? "reconnecting" : input.connectionState;
  const stale = input.hydratedFromCache || connectionState === "offline";
  return {
    environmentId: input.environmentId,
    label: input.label,
    connectionState,
    stale,
    ...(stale ? { staleDetail: "Offline · last known" } : {}),
    role: "owner",
    trust: "not-required",
    deliveryUnknown: false,
    ...capabilityFields(input.capabilities),
    mutationReady: connectionState === "connected" && !stale,
    shellCurrent: !stale,
  };
}

/** The inbox's view of a directly paired environment the app saved. */
export function buildSavedInboxSidebarEnvironment(input: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly runtime: SavedEnvironmentRuntimeState | null | undefined;
  readonly hydratedFromCache: boolean;
  readonly capabilities: EnvironmentThreadCapabilities;
  /** The end of its reconnect grace, if it is in one. */
  readonly reconnectingUntilMs?: number | undefined;
}): InboxSidebarEnvironment {
  const runtime = input.runtime;
  // A rejected pairing is not an outage: no reconnect will fix it, so the row
  // says what will, instead of "reconnecting" forever.
  const requiresAuth = runtime?.authState === "requires-auth";
  const connectionState = requiresAuth
    ? "disconnected"
    : (runtime?.connectionState ?? "disconnected");
  const stale = input.hydratedFromCache || connectionState !== "connected";
  return {
    environmentId: input.environmentId,
    label: input.label,
    connectionState:
      connectionState === "connected"
        ? "connected"
        : connectionState === "connecting"
          ? "connecting"
          : connectionState === "error"
            ? "reconnecting"
            : "offline",
    stale,
    ...(requiresAuth
      ? { staleDetail: "Needs re-pair" }
      : stale
        ? { staleDetail: "Offline · last known" }
        : {}),
    // Cached data was never live in this session: it has no connection to resume.
    reconnectingUntilMs: input.hydratedFromCache ? undefined : input.reconnectingUntilMs,
    role: runtime?.role ?? null,
    trust: "unknown",
    deliveryUnknown: false,
    ...capabilityFields(input.capabilities),
    // A saved direct pairing's client role has viewer access. Hub-linked
    // connections use the workspace machine's effective role above.
    mutationReady: connectionState === "connected" && runtime?.role === "owner" && !stale,
    shellCurrent: !stale,
  };
}

export interface InboxSidebarEnvironmentSources {
  /** Every environment the inbox has projects, threads or a saved record for. */
  readonly knownEnvironmentIds: Iterable<EnvironmentId>;
  readonly primary: {
    readonly environmentId: EnvironmentId | null;
    readonly label: string;
    readonly connectionState: WsConnectionUiState;
    readonly descriptor: Pick<ExecutionEnvironmentDescriptor, "capabilities"> | null;
    /** The shown server config; it labels the primary environment's models. */
    readonly serverConfig: Pick<ServerConfig, "providers"> | null;
  };
  /** The hosted session's machines; null without a hosted session. */
  readonly hosted: {
    readonly machines: ReadonlyArray<WorkspaceMachineCatalogEntry>;
    readonly queuedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  } | null;
  /** The Desktop workspace's remote machines; null when it is signed out. */
  readonly desktopWorkspace: {
    readonly machines: ReadonlyArray<DesktopWorkspaceMachineProjection>;
    readonly liveEnvironmentIds: ReadonlySet<EnvironmentId>;
    readonly queuedEnvironmentIds: ReadonlyArray<EnvironmentId>;
    readonly localEnvironmentId: EnvironmentId | null;
  } | null;
  readonly savedEnvironmentRegistry: Readonly<
    Record<string, { readonly label: string } | undefined>
  >;
  readonly savedEnvironmentRuntimeById: Readonly<
    Record<string, SavedEnvironmentRuntimeState | undefined>
  >;
  /** Saved machines in their reconnect grace; see `createSavedEnvironmentReconnectGrace`. */
  readonly savedEnvironmentReconnectingUntilMs?: ReadonlyMap<string, number>;
  readonly cacheHydratedEnvironmentIds: ReadonlySet<string>;
  /** What each node reported to this client; see `getReportedThreadCapabilitiesSnapshot`. */
  readonly reportedThreadCapabilities: ReadonlyMap<EnvironmentId, ReportedThreadCapabilities>;
  /** The rules shell snapshots carried; see `getShellSettlementRulesSnapshot`. */
  readonly shellSettlementRules: ReadonlyMap<EnvironmentId, SidebarAutoSettleAfterDays>;
}

/**
 * Every environment the inbox lists, sorted by label. Each one's thread
 * capabilities and auto-settle rule are its own node's
 * (`resolveEnvironmentThreadCapabilities`), the same whether or not it is the
 * selected one, so moving the selection never reclassifies another machine's
 * threads.
 */
export function buildInboxSidebarEnvironments(
  input: InboxSidebarEnvironmentSources,
): ReadonlyArray<InboxSidebarEnvironment> {
  const primaryEnvironmentId = input.primary.environmentId;
  const localEnvironmentId = input.desktopWorkspace?.localEnvironmentId ?? null;
  const reported = input.reportedThreadCapabilities;
  const shellSettlementRules = input.shellSettlementRules;
  const knownEnvironmentIds = new Set<EnvironmentId>(input.knownEnvironmentIds);
  const byEnvironmentId = new Map<EnvironmentId, InboxSidebarEnvironment>();

  if (input.hosted !== null) {
    for (const machine of input.hosted.machines) {
      knownEnvironmentIds.add(machine.environmentId);
      byEnvironmentId.set(
        machine.environmentId,
        buildHostedInboxSidebarEnvironment({
          machine,
          queued: input.hosted.queuedEnvironmentIds.includes(machine.environmentId),
          capabilities: resolveEnvironmentThreadCapabilities(machine.environmentId, {
            reported,
            shellSettlementRules,
            directory: machine.capabilities,
          }),
        }),
      );
    }
  } else if (input.desktopWorkspace !== null) {
    for (const machine of input.desktopWorkspace.machines) {
      if (isLocalHubAlias(machine.environmentId, primaryEnvironmentId, localEnvironmentId)) {
        continue;
      }
      knownEnvironmentIds.add(machine.environmentId);
      byEnvironmentId.set(
        machine.environmentId,
        buildDesktopWorkspaceInboxSidebarEnvironment({
          machine,
          shellReady: input.desktopWorkspace.liveEnvironmentIds.has(machine.environmentId),
          queued: input.desktopWorkspace.queuedEnvironmentIds.includes(machine.environmentId),
          hydratedFromCache: input.cacheHydratedEnvironmentIds.has(machine.environmentId),
          capabilities: resolveEnvironmentThreadCapabilities(machine.environmentId, {
            reported,
            shellSettlementRules,
            directory: { threadSettlement: machine.threadSettlementSupported },
          }),
        }),
      );
    }
  }

  for (const environmentId of knownEnvironmentIds) {
    if (isLocalHubAlias(environmentId, primaryEnvironmentId, localEnvironmentId)) continue;
    if (byEnvironmentId.has(environmentId)) continue;
    const hydratedFromCache = input.cacheHydratedEnvironmentIds.has(environmentId);
    if (primaryEnvironmentId !== null && environmentId === primaryEnvironmentId) {
      byEnvironmentId.set(
        environmentId,
        buildPrimaryInboxSidebarEnvironment({
          label: input.primary.label,
          environmentId,
          connectionState: input.primary.connectionState,
          hydratedFromCache,
          capabilities: resolveEnvironmentThreadCapabilities(environmentId, {
            reported,
            shellSettlementRules,
            // A hosted session's primary descriptor is a placeholder built
            // from the directory, not the node's own.
            descriptor: input.hosted === null ? input.primary.descriptor?.capabilities : null,
          }),
        }),
      );
      continue;
    }
    const runtime = input.savedEnvironmentRuntimeById[environmentId];
    const saved = input.savedEnvironmentRegistry[environmentId];
    byEnvironmentId.set(
      environmentId,
      buildSavedInboxSidebarEnvironment({
        environmentId,
        label: runtime?.descriptor?.label ?? saved?.label ?? environmentId,
        runtime,
        hydratedFromCache,
        reconnectingUntilMs: input.savedEnvironmentReconnectingUntilMs?.get(environmentId),
        capabilities: resolveEnvironmentThreadCapabilities(environmentId, {
          reported,
          shellSettlementRules,
          descriptor: runtime?.descriptor?.capabilities,
        }),
      }),
    );
  }
  return [...byEnvironmentId.values()]
    .map((environment) =>
      applyInboxServerConfig(
        environment,
        environment.environmentId === primaryEnvironmentId
          ? input.primary.serverConfig
          : input.savedEnvironmentRuntimeById[environment.environmentId]?.serverConfig,
      ),
    )
    .toSorted((left, right) => left.label.localeCompare(right.label));
}

const ACTIVE_PRIORITY: Readonly<
  Record<Exclude<InboxSidebarThreadState, "idle" | "offline" | "needs-input">, number>
> = {
  "delivery-unknown": 0,
  error: 1,
  limited: 1,
  working: 2,
  connecting: 3,
  reconnecting: 4,
};

function resolveProviderDriver(thread: SidebarThreadSummary): ProviderDriverKind | null {
  const direct = thread.session?.provider ?? thread.providerDriver ?? null;
  if (direct) return direct;
  const instanceId = thread.modelSelection?.instanceId;
  if (!instanceId) return null;
  return (
    PROVIDER_OPTIONS.find((option) => defaultInstanceIdForDriver(option.value) === instanceId)
      ?.value ?? null
  );
}

function resolveThreadState(
  thread: SidebarThreadSummary,
  environment: InboxSidebarEnvironment | undefined,
  deliveryUnknownThreadKeys: ReadonlySet<string>,
  nowMs: number,
): InboxSidebarThreadState {
  if (
    environment?.connectionState === "offline" ||
    (environment?.stale && !(nowMs < (environment.reconnectingUntilMs ?? 0)))
  ) {
    return "offline";
  }
  const activity = deriveThreadActivityStatus(thread);
  if (activity === "approval" || activity === "input" || activity === "plan-ready")
    return "needs-input";
  if (
    environment?.deliveryUnknown ||
    deliveryUnknownThreadKeys.has(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)))
  ) {
    return "delivery-unknown";
  }
  if (activity === "working") {
    return "working";
  }
  if (activity === "connecting" || environment?.connectionState === "connecting") {
    return "connecting";
  }
  // A running resumed turn wins above; a usage limit outranks the error it ended in.
  if (deriveUsageLimitStatus(thread, nowMs) !== null) return "limited";
  // A restart release is an interruption, not a failure: it rests as idle.
  if (isThreadFailed(thread)) return "error";
  if (environment?.connectionState === "reconnecting") return "reconnecting";
  return "idle";
}

/** The machine is connecting, waiting for a connection slot, or reconnecting. */
function isMachineConnecting(
  environment: InboxSidebarEnvironment | undefined,
): environment is InboxSidebarEnvironment {
  return (
    environment?.connectionState === "connecting" || environment?.connectionState === "reconnecting"
  );
}

/** `resolveThreadState` as if the machine's connection were settled (see `placementState`). */
function resolvePlacementState(
  thread: SidebarThreadSummary,
  environment: InboxSidebarEnvironment | undefined,
  deliveryUnknownThreadKeys: ReadonlySet<string>,
  nowMs: number,
): InboxSidebarThreadState {
  // "idle" is an online machine the tab holds no connection for, which no row state reflects.
  const settled = isMachineConnecting(environment)
    ? { ...environment, connectionState: "idle" as const }
    : environment;
  // A reconnect grace changes the label only: between retries the machine reads offline
  // regardless, so letting the grace place rows would bounce them between sections.
  return resolveThreadState(
    thread,
    settled === undefined ? undefined : { ...settled, reconnectingUntilMs: undefined },
    deliveryUnknownThreadKeys,
    nowMs,
  );
}

function resolveAttention(thread: SidebarThreadSummary): InboxSidebarAttention {
  const activity = deriveThreadActivityStatus(thread);
  if (activity === "approval") return "approval";
  if (activity === "plan-ready") return "plan";
  return "input";
}

function statusLabel(
  state: InboxSidebarThreadState,
  environment: InboxSidebarEnvironment | undefined,
  usageLimit: UsageLimitStatus | null,
): string {
  switch (state) {
    case "limited":
      return usageLimit?.label ?? "Limited";
    case "needs-input":
      return "Needs input";
    case "delivery-unknown":
      return "Check delivery";
    case "working":
      return "Working";
    case "connecting":
      return "Connecting";
    case "error":
      return "Error";
    case "reconnecting":
      return environment?.queued ? "Waiting" : "Reconnecting";
    case "offline":
      return environment?.staleDetail ?? "Offline";
    case "idle":
      return "Idle";
  }
}

/**
 * The status half of an inbox row for one thread, without its environment.
 * Split-pane titles use it so a pane shows the same glyph as the inbox row.
 */
export function resolveInboxThreadStatus(
  thread: SidebarThreadSummary,
): Pick<InboxSidebarRow, "state" | "statusLabel" | "attention"> {
  const nowMs = Date.now();
  const state = resolveThreadState(thread, undefined, new Set(), nowMs);
  return {
    state,
    statusLabel: statusLabel(
      state,
      undefined,
      state === "limited" ? deriveUsageLimitStatus(thread, nowMs) : null,
    ),
    attention: state === "needs-input" ? resolveAttention(thread) : null,
  };
}

/** `resolveThreadState`'s order: a host takes a child's state only over a weaker own state. */
const STATE_PRECEDENCE: Readonly<Record<InboxSidebarThreadState, number>> = {
  offline: 0,
  "needs-input": 1,
  "delivery-unknown": 2,
  working: 3,
  connecting: 4,
  limited: 5,
  error: 6,
  reconnecting: 7,
  idle: 8,
};

/**
 * The section of a row's placement state (`placementState`, never the machine's
 * connection progress). It also ranks delegated nesting: a child more urgent
 * than a snoozed or settled host stays top-level instead of folding out of sight.
 */
function sectionKey(
  state: InboxSidebarThreadState,
): Extract<InboxSidebarSectionKey, "needs-input" | "active" | "recent"> {
  if (state === "needs-input") return "needs-input";
  if (state === "idle" || state === "offline") return "recent";
  return "active";
}

/** Section placement shared by the visible rows and the status-filter counts. */
function rowSectionKey(row: InboxSidebarRow): InboxSidebarSectionKey {
  if (row.hidden) return "hidden";
  if (row.pinned) return "pinned";
  // A group rests in Settled once all its threads are settled.
  if (row.workGroup && [row, ...row.delegatedChildren].some((member) => !member.settled)) {
    return "groups";
  }
  if (row.settled) return "settled";
  if (row.snoozedUntil) return "snoozed";
  return sectionKey(row.placementState);
}

const NO_DELEGATED_CHILDREN: ReadonlyArray<InboxSidebarRow> = [];
const NO_TAGS: ReadonlyArray<string> = [];
const NO_THREAD_KEYS: ReadonlySet<string> = new Set();
const NO_DRAFTS: ReadonlyArray<InboxSidebarDraft> = [];
/** What a draft row's state reads: it waits for the person to send it. */
const INBOX_DRAFT_STATUS_LABEL = "Draft";
const UNKNOWN_PROJECT_LABEL = "Unknown project";
const UNTITLED_THREAD_TITLE = "Untitled task";

/**
 * A host carries what its folded children are doing: it is working while one of
 * them works and needs input while one of them does, unless its own state is
 * stronger. The host then sorts into that section, so folding never hides live
 * work. A child's error stays on the child row, under its own glyph.
 */
function withDelegatedState(host: InboxSidebarRow): InboxSidebarRow {
  const asking = host.delegatedChildren.find((child) => child.state === "needs-input");
  const working = host.delegatedChildren.filter((child) => child.state === "working");
  const inherited = asking ? "needs-input" : working.length > 0 ? "working" : null;
  if (inherited === null || STATE_PRECEDENCE[host.state] <= STATE_PRECEDENCE[inherited]) {
    return host;
  }
  // The earliest running child's clock; background work without one falls back to recency.
  const runningSince =
    working
      .flatMap((child) => (child.runningSince ? [child.runningSince] : []))
      .toSorted((left, right) => Date.parse(left) - Date.parse(right))[0] ?? null;
  return {
    ...host,
    state: inherited,
    statusLabel: statusLabel(inherited, undefined, null),
    placementState: inherited,
    attention: asking?.attention ?? null,
    errorDetail: null,
    usageLimit: null,
    runningSince: inherited === "working" ? runningSince : null,
    delegatedState: true,
  };
}

/**
 * Folds delegated children under their topmost visible host (spec D7/D8),
 * whatever their state; the host takes on their working or needs-input state.
 */
function nestDelegatedRows(
  rows: ReadonlyArray<InboxSidebarRow>,
  threads: ReadonlyArray<SidebarThreadOrStub>,
): InboxSidebarRow[] {
  // All threads, so filtered-out or archived intermediates can still be walked.
  const lineageByKey = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread.lineage,
    ]),
  );
  const items = rows.map((row): DelegatedNestingItem => ({
    key: row.key,
    environmentId: row.environmentId,
    threadId: row.threadId,
    lineage: row.lineage,
    pinned: row.pinned,
    urgency: row.hidden
      ? "hidden"
      : row.snoozedUntil
        ? "snoozed"
        : row.settled
          ? "settled"
          : sectionKey(row.placementState),
  }));
  const plan = planDelegatedNesting(items, { lineageByKey });
  if (plan.hostByChildKey.size === 0) return [...rows];
  const rowByKey = new Map(rows.map((row) => [row.key, row]));
  return rows.flatMap((row) => {
    if (plan.hostByChildKey.has(row.key)) return [];
    const childKeys = plan.childKeysByHostKey.get(row.key);
    if (childKeys === undefined) return [row];
    const delegatedChildren = childKeys
      .flatMap((key) => {
        const child = rowByKey.get(key);
        return child ? [child] : [];
      })
      .toSorted(compareRecent);
    return [withDelegatedState({ ...row, delegatedChildren })];
  });
}

function timestamp(thread: SidebarThreadSummary): string {
  if (thread.latestCompletedTurnAt !== undefined) {
    return thread.latestCompletedTurnAt ?? thread.createdAt;
  }
  // Older servers only expose the latest turn. Never use general update times:
  // they advance for streamed text, tools, user prompts, and metadata changes.
  const turn = thread.latestTurn;
  const running =
    thread.session?.activeTurnId === turn?.turnId ||
    thread.session?.orchestrationStatus === "running" ||
    thread.session?.orchestrationStatus === "starting";
  return turn?.state === "completed" && !running
    ? (turn.completedAt ?? thread.createdAt)
    : thread.createdAt;
}

function compareRecent(left: InboxSidebarRow, right: InboxSidebarRow): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
  const delta = Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
  if (Number.isFinite(delta) && delta !== 0) return delta;
  return left.key.localeCompare(right.key);
}

function compareActive(left: InboxSidebarRow, right: InboxSidebarRow): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
  const leftPriority = ACTIVE_PRIORITY[left.placementState as keyof typeof ACTIVE_PRIORITY] ?? 0;
  const rightPriority = ACTIVE_PRIORITY[right.placementState as keyof typeof ACTIVE_PRIORITY] ?? 0;
  return leftPriority - rightPriority || compareRecent(left, right);
}

function settleBlockerReason(blocker: ThreadSettleBlocker): string {
  switch (blocker) {
    case "client-draft":
      return "Drafts cannot be settled yet.";
    case "unsupported":
      return "Update this machine to use Settle.";
    case "disconnected":
      return "Reconnect this machine to change settlement.";
    case "read-only":
      return "Your role cannot change this thread.";
    case "shell-stale":
      return "Wait for current thread data before changing settlement.";
    case "pending-approval":
      return "Resolve the pending approval first.";
    case "pending-user-input":
      return "Answer the pending request first.";
    case "session-starting":
    case "session-running":
      return "Wait for the running work to finish.";
    case "queued-turn":
    case "local-queue":
      return "Wait for queued work to be delivered.";
    case "delivery-unknown":
      return "Confirm message delivery before settling.";
    case "thread-archived":
    case "thread-deleted":
    case "worktree-archived":
      return "Archived work cannot be settled.";
  }
}

/** Snoozing shares settling's reasons, except those that name the action. */
function snoozeBlockerReason(blocker: ThreadSnoozeBlocker): string {
  switch (blocker) {
    case "client-draft":
      return "Drafts cannot be snoozed yet.";
    case "unsupported":
      return "Update this machine to use Snooze.";
    case "disconnected":
      return "Reconnect this machine to snooze threads.";
    case "shell-stale":
      return "Wait for current thread data before snoozing.";
    case "delivery-unknown":
      return "Confirm message delivery before snoozing.";
    default:
      return settleBlockerReason(blocker);
  }
}

function archiveBlockerReason(blocker: ThreadArchiveBlocker): string {
  switch (blocker) {
    case "disconnected":
      return "Reconnect this machine to archive threads.";
    case "shell-stale":
      return "Wait for current thread data before archiving.";
    case "read-only":
      return "Your role cannot change this thread.";
    case "no-conversation":
      return "Send a message before archiving.";
    case "turn-running":
      return "Wait for the running work to finish.";
  }
}

/**
 * Why an action cannot run on the thread now, worded alike by the inbox, the
 * command palette and the shortcuts. Null while it can.
 */
export function threadLifecycleDisabledReason(
  availability: ThreadLifecycleAvailability,
  action: ThreadLifecycleAction,
): string | null {
  switch (action) {
    case "settle":
      return availability.settle.blocker && settleBlockerReason(availability.settle.blocker);
    case "snooze":
      return availability.snooze.blocker && snoozeBlockerReason(availability.snooze.blocker);
    case "archive":
      return availability.archive.blocker && archiveBlockerReason(availability.archive.blocker);
    case "markUnread":
      return availability.markUnread.blocker && "Nothing to mark unread yet.";
  }
}

/** A model's short display name from its provider's catalog; null when the catalog lacks it. */
export function modelDisplayName(
  selection: ModelSelection | null | undefined,
  providers: ReadonlyArray<ServerProvider> | null | undefined,
): string | null {
  if (!selection) return null;
  const provider = providers?.find((provider) => provider.instanceId === selection.instanceId);
  const model = provider?.models.find(
    (model) => model.slug === selection.model || model.aliases?.includes(selection.model),
  );
  return model ? inboxModelName(getModelDisplayName(model), provider!.driver) : null;
}

function toThreadInboxEnvironment(environment: InboxSidebarEnvironment): ThreadInboxEnvironment {
  return {
    environmentId: environment.environmentId,
    label: environment.label,
    threadSettlementSupported: environment.threadSettlementSupported,
    threadSnoozeSupported: environment.threadSnoozeSupported,
    threadTriageSupported: environment.threadTriageSupported,
    autoSettleAfterDays: environment.autoSettleAfterDays,
    connected: environment.connectionState === "connected",
    mutationReady: environment.mutationReady,
    shellCurrent: environment.shellCurrent,
  };
}

export interface InboxThreadLifecycle {
  readonly target: ScopedThreadRef;
  readonly title: string;
  readonly availability: ThreadLifecycleAvailability;
}

/**
 * One thread's lifecycle state, decided exactly as its inbox row decides it,
 * for surfaces that act on the open thread. Null for a thread the inbox does
 * not list, such as an archived one.
 */
export function resolveCurrentThreadLifecycle(
  input: Pick<
    BuildInboxSidebarInput,
    | "projects"
    | "worktrees"
    | "environments"
    | "deliveryUnknownThreadKeys"
    | "localQueuedThreadKeys"
    | "pinnedThreadKeys"
    | "autoSettleAfterDays"
  > & {
    readonly thread: SidebarThreadOrStub;
    readonly nowMs: number;
  },
): InboxThreadLifecycle | null {
  const environment = input.environments.find(
    (candidate) => candidate.environmentId === input.thread.environmentId,
  );
  const inbox = buildThreadInbox({
    projects: input.projects,
    worktrees: input.worktrees,
    threads: [input.thread],
    environments: environment ? [toThreadInboxEnvironment(environment)] : [],
    localQueuedThreadKeys: input.localQueuedThreadKeys,
    deliveryUnknownThreadKeys: input.deliveryUnknownThreadKeys,
    pinnedThreadKeys: input.pinnedThreadKeys,
    autoSettleAfterDays: input.autoSettleAfterDays,
    nowMs: input.nowMs,
  });
  const entry = inbox.active[0] ?? inbox.settled[0] ?? inbox.snoozed[0] ?? inbox.hidden[0];
  if (entry === undefined) return null;
  return {
    target: entry.ref,
    title: entry.title || UNTITLED_THREAD_TITLE,
    availability: resolveThreadLifecycleAvailability(entry),
  };
}

export function buildInboxSidebarModel(input: BuildInboxSidebarInput): InboxSidebarModel {
  const nowMs = input.nowMs ?? Date.now();
  const environmentById = new Map(
    input.environments.map((environment) => [environment.environmentId, environment] as const),
  );
  const deliveryUnknownThreadKeys = input.deliveryUnknownThreadKeys ?? new Set<string>();
  const inbox = buildThreadInbox({
    projects: input.projects,
    worktrees: input.worktrees,
    threads: input.threads,
    environments: input.environments.map(toThreadInboxEnvironment),
    localQueuedThreadKeys: input.localQueuedThreadKeys,
    deliveryUnknownThreadKeys,
    pinnedThreadKeys: input.pinnedThreadKeys,
    drafts: input.drafts,
    filters: {
      ...(input.filters.environmentId ? { environmentIds: [input.filters.environmentId] } : {}),
      ...(input.filters.projectKeys ? { projectKeys: input.filters.projectKeys } : {}),
      ...(input.filters.tag ? { tags: [input.filters.tag] } : {}),
      text: input.filters.query,
    },
    currentThreadKey: input.activeThreadKey,
    autoSettleAfterDays: input.autoSettleAfterDays,
    nowMs,
  });

  const drafts = input.drafts ?? NO_DRAFTS;
  const draftByKey = new Map(
    drafts.map((draft) => [
      scopedThreadKey(scopeThreadRef(draft.environmentId, draft.threadId)),
      draft,
    ]),
  );
  const threadEnvironmentIds = new Set(
    [...input.threads, ...drafts].map((thread) => thread.environmentId),
  );
  const singleEnvironment = threadEnvironmentIds.size <= 1;
  const projectNameByKey = new Map(
    input.projects.map((project) => [
      `${project.environmentId}:${project.id}`,
      projectDisplayLabel(project, UNKNOWN_PROJECT_LABEL),
    ]),
  );
  const threadProjectNames = new Set(
    [...input.threads, ...drafts].map((thread) =>
      "isChat" in thread && thread.isChat
        ? CHAT_PROJECT_LABEL
        : (projectNameByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null),
    ),
  );
  const singleProject = threadProjectNames.size <= 1;
  const rows: InboxSidebarRow[] = [];
  // Finished for a work group: settled, or at rest with nothing queued, whatever its machine's
  // connection says.
  const finishedKeys = new Set<string>();
  for (const entry of [...inbox.active, ...inbox.settled, ...inbox.snoozed, ...inbox.hidden]) {
    // A draft has sent nothing: its row reads a summary of the draft, with no session.
    const draft = entry.draft ? (draftByKey.get(entry.key) ?? null) : null;
    const thread = entry.thread ?? (draft ? inboxDraftThreadSummary(draft) : null);
    if (!thread) continue;
    const environment = environmentById.get(thread.environmentId);
    const project = entry.project;
    const worktree = entry.worktree;
    const machineLabel = environment?.label ?? "Unknown machine";
    // A chat draft's project does not exist until its first send.
    const isChat = isChatProject(project) || draft?.isChat === true;
    // A chat's project is its folder, not something to name: chats read "No project".
    const projectLabel =
      draft?.isChat === true
        ? CHAT_PROJECT_LABEL
        : projectDisplayLabel(project, UNKNOWN_PROJECT_LABEL);
    const workspaceLabel = isChat
      ? CHAT_WORKSPACE_LABEL
      : (worktree?.title ?? worktree?.branch ?? thread.branch ?? "Local workspace");
    const contextLabel = `${machineLabel} · ${projectLabel} · ${workspaceLabel}`;
    // A draft lives in this client: its machine's connection says nothing about it.
    const state = draft
      ? "idle"
      : resolveThreadState(thread, environment, deliveryUnknownThreadKeys, nowMs);
    const placementState =
      !draft && isMachineConnecting(environment)
        ? resolvePlacementState(thread, environment, deliveryUnknownThreadKeys, nowMs)
        : state;
    const usageLimit = state === "limited" ? deriveUsageLimitStatus(thread, nowMs) : null;
    const settled = entry.lifecycle.classification === "settled";
    const snoozed = entry.lifecycle.classification === "snoozed";
    const hidden = entry.lifecycle.classification === "hidden";
    const availability = resolveThreadLifecycleAvailability(entry);
    const hideAvailability = resolveThreadHideAvailability(entry);
    const providerDriver = resolveProviderDriver(thread);
    const rowPullRequests = resolveRowPullRequests(thread, worktree);
    const followUpQueue = followUpQueueBadgeOf(thread.followUpQueueSummary);
    // Delivery uncertainty must not disappear behind a group's Finished status.
    if (
      !environment?.deliveryUnknown &&
      !deliveryUnknownThreadKeys.has(entry.key) &&
      (settled ||
        (followUpQueue === null &&
          resolveThreadState(thread, undefined, NO_THREAD_KEYS, nowMs) === "idle"))
    ) {
      finishedKeys.add(entry.key);
    }
    rows.push({
      key: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      environmentId: thread.environmentId,
      threadId: thread.id,
      ...(draft ? { draftId: draft.draftId } : {}),
      title: thread.title || UNTITLED_THREAD_TITLE,
      pinned: entry.pinned,
      // A draft has no pull request or change counts of its own to read yet.
      gitCwd: draft
        ? null
        : (thread.worktreePath ?? worktree?.worktreePath ?? project?.cwd ?? null),
      sourceControlEnabled: Boolean(
        !draft &&
        environment?.connectionState === "connected" &&
        environment.shellCurrent &&
        !environment.stale,
      ),
      // Discarding a draft is local; nothing on its machine can change it yet.
      mutationEnabled: Boolean(
        !draft &&
        environment?.mutationReady &&
        environment.shellCurrent &&
        environment.connectionState === "connected",
      ),
      ...rowPullRequests,
      machineLabel,
      projectLabel,
      project: project ?? null,
      isChat,
      isWorktree: Boolean(worktree?.worktreePath ?? thread.worktreePath),
      workspaceLabel,
      contextLabel,
      state,
      statusLabel: draft ? INBOX_DRAFT_STATUS_LABEL : statusLabel(state, environment, usageLimit),
      placementState,
      attention: state === "needs-input" ? resolveAttention(thread) : null,
      errorDetail: state === "error" ? sessionFailureDetail(thread.session)?.trim() || null : null,
      usageLimit: usageLimit ? { phase: usageLimit.phase, resetAt: usageLimit.resetAt } : null,
      runningSince: state === "working" ? resolveRunningSince(thread) : null,
      latestTurnCompletedAt: thread.latestTurn?.completedAt ?? null,
      showProject: !singleProject,
      showMachine:
        !singleEnvironment &&
        (input.primaryEnvironmentId == null || thread.environmentId !== input.primaryEnvironmentId),
      spansMachines: !singleEnvironment,
      updatedAt: timestamp(thread),
      providerDriver,
      providerLabel:
        PROVIDER_OPTIONS.find((option) => option.value === providerDriver)?.label ??
        providerDriver ??
        null,
      modelLabel: modelDisplayName(thread.modelSelection, environment?.providers),
      modelSelection: thread.modelSelection ?? null,
      branchLabel: thread.branch ?? worktree?.branch ?? null,
      changeRequestLabel:
        rowPullRequests.pullRequest !== null
          ? `#${rowPullRequests.pullRequest.number}`
          : worktree?.issueNumber != null
            ? `#${worktree.issueNumber}`
            : (worktree?.workItemKey ?? null),
      changeRequestStateLabel:
        (rowPullRequests.pullRequest !== null ? rowPullRequests.pullRequest.state : null) ??
        worktree?.issueState ??
        worktree?.workItemStateName ??
        worktree?.workItemState ??
        null,
      trustLabel:
        environment?.trust === "unverified"
          ? "Not verified"
          : environment?.trust === "account-trusted"
            ? "Encrypted · Account trusted"
            : environment?.trust === "identity-conflict"
              ? "Identity conflict"
              : null,
      roleLabel: environment?.role === "viewer" || environment?.role === "client" ? "Viewer" : null,
      followUpQueue,
      settled,
      filed: entry.lifecycle.filed === true,
      settleWhenDone: !settled && entry.lifecycle.settleFiles === true,
      hidden,
      hiddenByUser: hideAvailability.hidden,
      hideActionEnabled: hideAvailability.enabled,
      snoozedUntil: snoozed ? (thread.snoozedUntil ?? null) : null,
      wokeAt: snoozed || settled || hidden ? null : threadSnoozeWokeAt(thread, nowMs),
      // The snooze toggle: Snooze on an awake row, Unsnooze on a snoozed one.
      canSnooze: !snoozed && availability.snooze.enabled,
      canUnsnooze: snoozed && availability.snooze.enabled,
      connectForSettlement: Boolean(
        !draft &&
        environment?.canRequestConnection &&
        !environment.deliveryUnknown &&
        !deliveryUnknownThreadKeys.has(
          scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        ) &&
        environment.threadSettlementSupported !== false &&
        (availability.settle.blocker === "disconnected" ||
          availability.settle.blocker === "shell-stale"),
      ),
      settlementActionEnabled: availability.settle.enabled,
      settlementDisabledReason: threadLifecycleDisabledReason(availability, "settle"),
      effectiveSettlementTimestamp: entry.lifecycle.effectiveSettlementTimestamp,
      lineage: thread.lineage ?? null,
      tags: thread.tags ?? NO_TAGS,
      temporary: thread.temporary !== undefined,
      delegatedChildren: NO_DELEGATED_CHILDREN,
      delegatedState: false,
    });
  }

  // Text search shows every match as its own row. A status filter keeps folding:
  // it shows its section as the unfiltered inbox does, with each host's children.
  const folds = input.nestDelegated !== false && input.filters.query.trim() === "";
  const grouped =
    folds && input.workGroups === true
      ? groupInboxRows({
          rows,
          threads: input.threads,
          environments: input.environments,
          isFinished: (row) => finishedKeys.has(row.key),
        })
      : null;
  // Snoozed and hidden rows are in no group; they still fold among themselves.
  const isQuiet = (row: InboxSidebarRow) => row.hidden || row.snoozedUntil !== null;
  const topLevelRows = grouped
    ? [
        ...grouped.groups,
        ...grouped.rest.filter((row) => !isQuiet(row)),
        ...nestDelegatedRows(grouped.rest.filter(isQuiet), input.threads),
      ]
    : folds
      ? nestDelegatedRows(rows, input.threads)
      : rows;
  // A status filter disables work groups and uses ordinary delegated nesting. Count that
  // same placement from the already-built rows; no second inbox build or sort is needed.
  const statusFilterCounts: Partial<Record<InboxSidebarSectionKey, number>> | undefined = grouped
    ? {}
    : undefined;
  if (statusFilterCounts) {
    for (const row of nestDelegatedRows(rows, input.threads)) {
      const key = rowSectionKey(row);
      statusFilterCounts[key] = (statusFilterCounts[key] ?? 0) + 1;
    }
  }

  const rowsBySection: Record<InboxSidebarSectionKey, InboxSidebarRow[]> = {
    pinned: [],
    groups: [],
    active: [],
    "needs-input": [],
    recent: [],
    snoozed: [],
    settled: [],
    hidden: [],
  };
  for (const row of topLevelRows) rowsBySection[rowSectionKey(row)].push(row);

  const pinned = rowsBySection.pinned.toSorted(compareRecent);
  const groups = rowsBySection.groups.toSorted(compareWorkGroups);
  const asking = rowsBySection["needs-input"].toSorted(compareRecent);
  const needsInput = grouped ? [] : asking;
  const active = [...(grouped ? asking : []), ...rowsBySection.active.toSorted(compareActive)];
  const recent = rowsBySection.recent.toSorted(compareRecent);
  const settled = rowsBySection.settled.toSorted((left, right) =>
    (right.effectiveSettlementTimestamp ?? right.updatedAt).localeCompare(
      left.effectiveSettlementTimestamp ?? left.updatedAt,
    ),
  );

  const sections: InboxSidebarSection[] = [
    ...(pinned.length > 0 ? [{ key: "pinned", title: "Pinned", rows: pinned } as const] : []),
    ...(groups.length > 0 ? [{ key: "groups", title: "Work groups", rows: groups } as const] : []),
    ...(active.length > 0 ? [{ key: "active", title: "Active now", rows: active } as const] : []),
    ...(needsInput.length > 0
      ? [{ key: "needs-input", title: "Needs input", rows: needsInput } as const]
      : []),
    ...(recent.length > 0 ? [{ key: "recent", title: "Recent", rows: recent } as const] : []),
    ...(rowsBySection.snoozed.length > 0
      ? [{ key: "snoozed", title: "Snoozed", rows: rowsBySection.snoozed } as const]
      : []),
    ...(settled.length > 0 ? [{ key: "settled", title: "Settled", rows: settled } as const] : []),
    ...(rowsBySection.hidden.length > 0
      ? [
          {
            key: "hidden",
            title: "Hidden",
            rows: rowsBySection.hidden.toSorted(compareRecent),
          } as const,
        ]
      : []),
  ];

  const status = input.filters.status;
  // A machine's reconnect grace ending turns its rows offline: evaluate again then.
  let nextSettlementEvaluationAtMs = inbox.nextSettlementEvaluationAtMs;
  for (const { reconnectingUntilMs: until } of input.environments) {
    if (
      until !== undefined &&
      until > nowMs &&
      (nextSettlementEvaluationAtMs === null || until < nextSettlementEvaluationAtMs)
    ) {
      nextSettlementEvaluationAtMs = until;
    }
  }
  return {
    sections: status === "all" ? sections : sections.filter((section) => section.key === status),
    ...(statusFilterCounts ? { statusFilterCounts } : {}),
    nextSettlementEvaluationAtMs,
  };
}

export function buildInboxSidebarSections(
  input: BuildInboxSidebarInput,
): ReadonlyArray<InboxSidebarSection> {
  return buildInboxSidebarModel(input).sections;
}

/** Row data is shallow JSON; anything nested deeper than this is treated as changed. */
const MAX_SHARED_VALUE_DEPTH = 6;

function isPlainRecord(value: object): value is Readonly<Record<string, unknown>> {
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Equal data, whatever the identity: fresh copies of unchanged pull requests match. */
function sameInboxValue(left: unknown, right: unknown, depth = 0): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (depth >= MAX_SHARED_VALUE_DEPTH) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameInboxValue(item, right[index], depth + 1))
    );
  }
  if (!isPlainRecord(left) || !isPlainRecord(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.hasOwn(right, key) && sameInboxValue(left[key], right[key], depth + 1),
    )
  );
}

function sameElements<T>(left: ReadonlyArray<T>, right: ReadonlyArray<T>): boolean {
  return (
    left === right || (left.length === right.length && left.every((item, i) => item === right[i]))
  );
}

/** Folded children are compared by identity: they are shared before their host. */
function sameInboxRow(previous: InboxSidebarRow, next: InboxSidebarRow): boolean {
  const keys = Object.keys(next) as Array<keyof InboxSidebarRow>;
  return (
    keys.length === Object.keys(previous).length &&
    keys.every((key) =>
      key === "delegatedChildren"
        ? sameElements(previous.delegatedChildren, next.delegatedChildren)
        : Object.hasOwn(previous, key) && sameInboxValue(previous[key], next[key]),
    )
  );
}

export interface InboxSidebarModelSharing {
  /**
   * The model with every row, section and list that did not change since the
   * previous call replaced by its previous object.
   */
  readonly share: (model: InboxSidebarModel) => InboxSidebarModel;
}

/**
 * The builder returns fresh rows on every run, so a memoized row would still
 * re-render for each of them. One instance per mounted inbox keeps unchanged
 * rows identical across runs; rows that left the model are forgotten.
 */
export function createInboxSidebarModelSharing(): InboxSidebarModelSharing {
  let rowsByKey = new Map<string, InboxSidebarRow>();
  let sectionsByKey = new Map<InboxSidebarSectionKey, InboxSidebarSection>();
  let previousModel: InboxSidebarModel | null = null;

  return {
    share(model) {
      const nextRowsByKey = new Map<string, InboxSidebarRow>();
      const shareRow = (row: InboxSidebarRow): InboxSidebarRow => {
        const candidate =
          row.delegatedChildren.length === 0
            ? row
            : { ...row, delegatedChildren: row.delegatedChildren.map(shareRow) };
        const previous = rowsByKey.get(row.key);
        const shared =
          previous !== undefined && sameInboxRow(previous, candidate) ? previous : candidate;
        nextRowsByKey.set(row.key, shared);
        return shared;
      };

      const nextSectionsByKey = new Map<InboxSidebarSectionKey, InboxSidebarSection>();
      const sections = model.sections.map((section) => {
        const rows = section.rows.map(shareRow);
        const previous = sectionsByKey.get(section.key);
        const shared =
          previous !== undefined &&
          previous.title === section.title &&
          sameElements(previous.rows, rows)
            ? previous
            : { ...section, rows };
        nextSectionsByKey.set(section.key, shared);
        return shared;
      });
      const sharedSections =
        previousModel !== null && sameElements(previousModel.sections, sections)
          ? previousModel.sections
          : sections;

      const shared =
        previousModel !== null &&
        previousModel.sections === sharedSections &&
        sameInboxValue(previousModel.statusFilterCounts, model.statusFilterCounts) &&
        previousModel.nextSettlementEvaluationAtMs === model.nextSettlementEvaluationAtMs
          ? previousModel
          : { ...model, sections: sharedSections };
      rowsByKey = nextRowsByKey;
      sectionsByKey = nextSectionsByKey;
      previousModel = shared;
      return shared;
    },
  };
}

/**
 * Whether two provider lists label models identically for the inbox. The inbox
 * reads only each provider's instance id, driver and model catalog (see
 * `modelDisplayName`); status-only provider pushes keep the catalog's identity,
 * so treating them as equal skips rebuilding the whole inbox model.
 */
export function sameInboxProviderCatalogs(
  left: ReadonlyArray<ServerProvider> | null,
  right: ReadonlyArray<ServerProvider> | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null || left.length !== right.length) return false;
  return left.every((provider, index) => {
    const other = right[index]!;
    return (
      provider.instanceId === other.instanceId &&
      provider.driver === other.driver &&
      provider.models === other.models
    );
  });
}

/**
 * The node's provider catalog, for model labels. Thread capabilities are not
 * taken from here: each builder above gets them from
 * `resolveEnvironmentThreadCapabilities`, keyed by the environment itself.
 */
export function applyInboxServerConfig(
  environment: InboxSidebarEnvironment,
  config: Pick<ServerConfig, "providers"> | null | undefined,
): InboxSidebarEnvironment {
  if (!config) return environment;
  return { ...environment, providers: config.providers };
}
