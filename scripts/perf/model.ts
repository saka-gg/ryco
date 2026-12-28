export const EXTERNAL_PERF_SCHEMA_VERSION = 2 as const;

export type PerfScenarioProfile = "shell" | "active-source-control";

export interface PerfScenarioConfig {
  readonly profile: PerfScenarioProfile;
  readonly browserCache?: "cold" | "warm";
  /** One measured tab, optionally with its warm primer still subscribed. */
  readonly clients?: 1 | 2;
  readonly iterations: number;
  readonly idleMs: number;
  readonly hiddenIdleMs: number;
  readonly offlineMs: number;
  readonly reconnectTimeoutMs: number;
  readonly readySelector: string;
  readonly targetPath: string | null;
  readonly fixtureHome: string | null;
  readonly sourceControlDiscoveryTimeoutMs: number;
  readonly sourceControlActiveMs: number;
  readonly sourceControlHiddenMs: number;
  readonly sourceControlSettledMs: number;
  readonly sourceControlStatusRows: number;
  /** Directory for one boot `.cpuprofile` per iteration, or null to skip profiling. */
  readonly cpuProfileDir: string | null;
}

export interface PhaseNetworkMetrics {
  readonly requests: number;
  readonly fetchXhrRequests: number;
  readonly failedRequests: number;
  readonly encodedBytes: number;
  readonly cacheHits: number;
  /** Incoming payload, before or after network compression as decoded by Chromium. */
  readonly webSocketFrames: number;
  readonly webSocketBytes: number;
  readonly webSocketSentFrames: number;
  readonly webSocketSentBytes: number;
  /** Classified direct browser RPC requests only. No raw tags or payloads. */
  readonly rpcRequestsBySource?: Readonly<Record<string, number>>;
}

export interface ProcessTreeSummary {
  readonly supported: boolean;
  readonly samples: number;
  readonly peakRssBytes: number | null;
  readonly medianCpuPercent: number | null;
  readonly peakCpuPercent: number | null;
  readonly peakProcessCount: number | null;
  readonly unavailableReason: string | null;
}

export interface BrowserVitals {
  readonly ttfbMs: number | null;
  readonly domContentLoadedMs: number | null;
  readonly fcpMs: number | null;
  readonly lcpMs: number | null;
  readonly cls: number | null;
  readonly usableMs: number | null;
  readonly longTasks: number;
  readonly maxLongTaskMs: number;
  /** Total long-task time from navigation until the vitals are read. */
  readonly longTaskTotalMs: number;
  /** Navigation start to the app's `primary-shell-painted` mark (sidebar on screen). */
  readonly shellPaintedMs: number | null;
  /** Every `ryco:startup:*` measure the app recorded, by name without the prefix. */
  readonly startupMeasures: Readonly<Record<string, number>>;
}

export interface SourceControlScenarioMetrics {
  readonly supported: boolean;
  readonly discoveryRequests: number;
  readonly discoveryCadenceMs: number | null;
  readonly duplicateObserverRequests: number;
  readonly activeRequests: number;
  readonly activeCadenceMs: number | null;
  readonly hiddenRequests: number;
  readonly settledRequests: number;
  readonly statusMotionRows: number;
  readonly statusMotionFrames: number;
  readonly statusMotionP95FrameMs: number | null;
  readonly statusMotionDroppedFrames: number;
  readonly unavailableReason: string | null;
}

/** Main-thread self time of one boot CPU profile (`scripts/perf/cpuProfile.ts`). */
export interface CpuProfileSummary {
  /** Profiled window: navigation start to shortly after `primary-shell-painted`. */
  readonly durationMs: number;
  readonly busyMs: number;
  readonly idleMs: number;
  /** Source files (or chunks without a source map) by self time, largest first. */
  readonly topSelfTime: ReadonlyArray<{ readonly source: string; readonly selfMs: number }>;
}

export interface PerfSample {
  readonly iteration: number;
  readonly serverReadyMs: number | null;
  readonly reconnectMs: number | null;
  readonly foregroundTaskMs: number | null;
  readonly hiddenTaskMs: number | null;
  readonly heapBeforeIdleBytes: number | null;
  readonly heapAfterIdleBytes: number | null;
  readonly vitals: BrowserVitals;
  readonly bootstrapNetwork: PhaseNetworkMetrics;
  readonly foregroundIdleNetwork: PhaseNetworkMetrics;
  readonly hiddenIdleNetwork: PhaseNetworkMetrics;
  readonly reconnectNetwork: PhaseNetworkMetrics;
  readonly processTree: ProcessTreeSummary;
  readonly sourceControl: SourceControlScenarioMetrics;
  readonly cpuProfile: CpuProfileSummary | null;
  /**
   * One full-document style recalc and layout on the app's stylesheet: the
   * `dark` root class toggled over ~4,400 elements cloned from the shell's own
   * class lists. Tracks how stylesheet growth prices root-level changes (theme
   * and appearance switches). Absent from results recorded before it existed.
   */
  readonly themeRecalcMs?: number | null;
  readonly errors: readonly string[];
}

export interface MetricAggregate {
  readonly count: number;
  readonly median: number;
  readonly p95: number;
  readonly maximum: number;
  readonly minimum: number;
}

export type PerfMetricKey =
  | "serverReadyMs"
  | "ttfbMs"
  | "domContentLoadedMs"
  | "fcpMs"
  | "lcpMs"
  | "cls"
  | "usableMs"
  | "longTasks"
  | "maxLongTaskMs"
  | "longTaskTotalMs"
  | "shellPaintedMs"
  | "bootstrapRequests"
  | "bootstrapEncodedBytes"
  | "bootstrapWebSocketBytes"
  | "bootstrapWebSocketSentBytes"
  | "foregroundIdleWebSocketBytes"
  | "foregroundIdleWebSocketSentBytes"
  | "hiddenIdleWebSocketBytes"
  | "hiddenIdleWebSocketSentBytes"
  | "reconnectWebSocketBytes"
  | "reconnectWebSocketSentBytes"
  | "bootstrapCacheHits"
  | "foregroundIdleRequests"
  | "hiddenIdleRequests"
  | "reconnectMs"
  | "foregroundTaskMs"
  | "hiddenTaskMs"
  | "heapAfterIdleBytes"
  | "peakTreeRssBytes"
  | "medianTreeCpuPercent"
  | "peakTreeCpuPercent"
  | "sourceControlDiscoveryRequests"
  | "sourceControlDiscoveryCadenceMs"
  | "sourceControlDuplicateObserverRequests"
  | "sourceControlActiveRequests"
  | "sourceControlActiveCadenceMs"
  | "sourceControlHiddenRequests"
  | "sourceControlSettledRequests"
  | "statusMotionP95FrameMs"
  | "statusMotionDroppedFrames"
  | "themeRecalcMs";

export type ComparisonMetricKey =
  | PerfMetricKey
  | "buildDurationMs"
  | "buildPeakRssBytes"
  | "bundleRawBytes"
  | "bundleGzipBytes"
  | "bundleBrotliBytes";

export interface BuildMeasurement {
  readonly durationMs: number;
  readonly peakRssBytes: number | null;
  readonly exitCode: number;
}

export interface BundleMeasurement {
  readonly files: number;
  readonly rawBytes: number;
  readonly gzipBytes: number;
  readonly brotliBytes: number;
}

/**
 * A module that must not be statically reachable from a closure, matched
 * against repository-relative sourcemap sources (`apps/web/src/…`,
 * `packages/…`, and `node_modules/<package>/…` for installed packages).
 */
export interface ForbiddenBundleSource {
  readonly pattern: RegExp;
  readonly reason: string;
}

/**
 * One static-import closure of the standard web build and what it may carry.
 * `chunk` is the hashed chunk's name prefix (`RootAppShell` for
 * `RootAppShell-<hash>.js`); `main` is the boot entry. `beyondBoot` measures
 * only the files the boot closure does not already load, which is what opening
 * that surface costs once the app is running.
 */
export interface BundleClosureBudget {
  readonly name: string;
  readonly chunk: string;
  readonly beyondBoot: boolean;
  readonly maxGzipBytes: number | null;
  /**
   * Most JS files the closure may load: each is a request, and the standard
   * server speaks HTTP/1.1, so a phase's files queue on six connections.
   */
  readonly maxFiles?: number;
  /**
   * Measure only what loads beyond this chunk's static closure too (and
   * boot's, with `beyondBoot`): the cost of a dynamic import made from a
   * surface that is already open, such as the device panel's 3D view.
   */
  readonly beyondChunk?: string;
  /**
   * Measure these chunks' static closures together with this one's: what a
   * first screen loads when it needs several chunks at once, such as boot, the
   * app shell and the thread route before the first thread is visible.
   */
  readonly withChunks?: readonly string[];
  readonly forbiddenSources: readonly ForbiddenBundleSource[];
}

/** Text one emitted chunk must not contain (matched against the built code). */
export interface ForbiddenChunkContent {
  readonly pattern: RegExp;
  readonly reason: string;
}

/**
 * A rule for one emitted chunk and its static imports rather than a closure
 * budget: chunks that no closure reaches statically (workers) still cost every
 * user who starts them. `chunk` is the hashed chunk's name prefix, as for
 * closures, and must match exactly one emitted chunk.
 */
export interface BundleChunkRule {
  readonly name: string;
  readonly chunk: string;
  readonly maxRawBytes: number | null;
  readonly forbiddenContent: readonly ForbiddenChunkContent[];
}

export interface BundleBudgetPolicy {
  readonly bootChunk: string;
  readonly closures: readonly BundleClosureBudget[];
  readonly chunks?: readonly BundleChunkRule[];
}

const KIB = 1024;

/**
 * The hosted-hub runtime, its Hub API client, and the relay E2EE stack. The
 * standard build resolves every hosted seam to an inert sibling
 * (`apps/web/src/clientModeSeams.ts`); a hit here means a new static edge
 * bypassed a seam.
 */
const HOSTED_RUNTIME_SOURCES: readonly ForbiddenBundleSource[] = [
  { pattern: /^node_modules\/@noble\//u, reason: "relay E2EE crypto (@noble)" },
  { pattern: /^node_modules\/cborg\//u, reason: "relay CBOR codec (cborg)" },
  { pattern: /^packages\/shared\/src\/relay(?:E2ee|Codec)/u, reason: "relay wire / E2EE protocol" },
  {
    pattern: /^packages\/client-runtime\/src\/relay\/(?!(?:reconnectPolicy|base64url)\.ts$)/u,
    reason: "relay engine (only reconnectPolicy and base64url are light)",
  },
  {
    pattern:
      /^packages\/client-runtime\/src\/authorization\/(?!(?:nodeMutationLease|capabilities|deliveryNotice|hostedStores|hubApiError|types)\.ts$)/u,
    reason: "hosted authorization runtime (import a light subpath instead of the barrel)",
  },
  {
    pattern:
      /^apps\/web\/src\/(?:hostedHub\/(?:state|transport|runtime|readCache|hostedConnectionCoordinator|nodeRouteOrchestrator|relaySocket|hubSession|e2ee\w*)|components\/hostedHub\/HostedConnectionControls|components\/NoActiveThreadHostedStatus|pwa\/lifecycle)\.tsx?$/u,
    reason: "hosted-only module (standard builds use its *.standard sibling)",
  },
];

/** The markdown renderer: comment threads and chat messages load it on demand. */
const MARKDOWN_SOURCES: readonly ForbiddenBundleSource[] = [
  { pattern: /^node_modules\/react-markdown\//u, reason: "markdown renderer" },
  { pattern: /^node_modules\/micromark/u, reason: "markdown parser" },
  { pattern: /^node_modules\/parse5\//u, reason: "HTML parser (rehype-raw)" },
];

/** The diff renderer and its syntax highlighter. */
const DIFF_RENDERER_SOURCES: readonly ForbiddenBundleSource[] = [
  { pattern: /^node_modules\/@pierre\/diffs\//u, reason: "diff renderer" },
  { pattern: /^node_modules\/(?:shiki|@shikijs\/)/u, reason: "syntax highlighter" },
  { pattern: /^node_modules\/@pierre\/highlights\//u, reason: "syntax highlighter" },
];

/**
 * Chat surfaces that load on demand (`chatViewLazySurfaces`,
 * `lazyWorktreeDialogs`, `lazyPhoneThreadSurfaces`). A static edge from the
 * thread route graph puts one back on every thread open; the closure's gzip
 * budget alone would not notice the smaller ones.
 */
const CHAT_DEFERRED_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern:
      /^apps\/web\/src\/components\/(?:chat\/ChatOverviewPanel|PlanSidebar|GitActionsControl|overview\/crown\/CrownOverview|overview\/overview(?:Layouts|Sections))\.tsx$/u,
    reason: "overview panel (crown, plan sidebar, git actions)",
  },
  {
    pattern:
      /^apps\/web\/src\/components\/(?:SideChatPanel|chat\/ContextHandoffInspectionPanel|chat\/ComputerBetaPreview|chat\/ExpandedImageDialog|PullRequestThreadDialog|agent-control\/AgentControlApprovals)\.tsx$/u,
    reason: "on-demand chat surface",
  },
  {
    pattern:
      /^apps\/web\/src\/components\/(?:worktrees\/(?:NewWorktreeDialog|LinkedWorktreeItemDialog)|projectExplorer\/WorkItemDetail)\.tsx$/u,
    reason: "worktree dialog or work item detail",
  },
  {
    pattern:
      /^apps\/web\/src\/components\/(?:shell\/phone\/(?:PhoneThreadAppBar|PhoneThreadDock|PhoneWorkSurface)|chat\/(?:PhoneSessionPolicySheet|PhoneModelSheet|MessageActionsSheet)|mobile\/MobileSelectSheet)\.tsx$/u,
    reason: "frozen phone-tier thread surface",
  },
  { pattern: /^node_modules\/parse5\//u, reason: "HTML parser (rehype-raw)" },
];

/**
 * The Automations dialog and its schedule vocabulary and math. The shell's
 * Automations badge counts queue proposals, and the missed-runs notice loads
 * its words with the first notice; a static edge to these puts them back on
 * every launch.
 */
const AUTOMATION_SCHEDULE_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern: /^packages\/shared\/src\/automationSchedule\.ts$/u,
    reason: "automation schedule math (@ryco/shared/automationSchedule)",
  },
  {
    pattern: /^packages\/client-runtime\/src\/state\/agentControl\/automationSchedules\.ts$/u,
    reason: "Automations dialog schedule rows",
  },
  {
    pattern: /^apps\/web\/src\/components\/automations\/dialog\//u,
    reason: "Automations dialog",
  },
  {
    pattern: /^packages\/client-runtime\/src\/state\/automations\//u,
    reason: "Automations dialog model or the missed-runs notice's words",
  },
];

/** Schemas only the server speaks (`@ryco/contracts/agent-control-mcp`). */
const SERVER_ONLY_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern: /^packages\/contracts\/src\/agentControlMcp\.ts$/u,
    reason: "server-only Agent Control MCP schemas",
  },
];

/**
 * A workspace's pull requests popover (its list, the stack, the link picker) mounts on its first
 * open (`WorkspacePullRequestsPopoverOnDemand`) in the sidebar, the chat header, the workspace
 * panel and the crown: about 20 KiB gzip that the shell and the chat route no longer load.
 */
const PULL_REQUESTS_POPOVER_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern: /^apps\/web\/src\/components\/worktrees\/WorkspacePullRequestsPopover\.tsx$/u,
    reason: "workspace pull requests popover (mounts on its first open)",
  },
];

/**
 * The relay's wire schemas. The standard build never decodes a relay frame: a reconnect's
 * retry ceiling and an upload's message cap are plain numbers
 * (`@ryco/contracts/relay-constants`) and node proofs name a node with `RelayNodeId`
 * from its own module. Importing one of them from `@ryco/contracts/relay` put every relay schema
 * on the first paint (about 2 KiB gzip; schema constructors are not tree-shaken).
 */
const RELAY_WIRE_SCHEMA_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern: /^packages\/contracts\/src\/relay\.ts$/u,
    reason: "relay wire schemas (import numbers from @ryco/contracts/relay-constants)",
  },
];

/** The pairing form: `/pair` loads it as its route body, so a paired launch never does. */
const PAIRING_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern:
      /^apps\/web\/src\/components\/(?:auth\/PairingRouteSurface|routeViews\/PairRouteView)\.tsx$/u,
    reason: "pairing form (the /pair route body)",
  },
];

/**
 * The quote citation parser. The follow-up queue's ordering logic runs at boot; its chip
 * summary, which reads quote chips as their passage, loads with the shell
 * (`@ryco/client-runtime/state/message-queue` `summary.ts`).
 */
const QUOTE_CITATION_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern: /^packages\/shared\/src\/quoteCitations\.ts$/u,
    reason: "quote citation parser (the queued message summary loads with the shell)",
  },
];

/**
 * The desktop's account prompt on the empty thread view, with the relaunch confirmation it
 * may open. Only the desktop app shows it, after its bridge confirms native sign-in, so
 * `NoActiveThreadState` loads it on demand; boot then carries no alert dialog at all.
 */
const DESKTOP_ACCOUNT_PROMPT_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern:
      /^apps\/web\/src\/components\/(?:DesktopAccountConnect|settings\/useDesktopRelaunchGuard)\.tsx$/u,
    reason: "desktop account prompt (the empty thread view loads it on demand)",
  },
  {
    pattern:
      /^(?:apps\/web\/src\/components\/ui\/alert-dialog\.tsx|node_modules\/@base-ui\/react\/alert-dialog\/)/u,
    reason: "alert dialog (opens on a click; boot shows none)",
  },
];

/**
 * The cross-node project copy RPCs (with the Agent Control reports and node directory only
 * copy uses), their method names, the schemas only they use and their client. The RPC
 * client builds them on its socket with the first copy call; boot keeps only the fields an
 * Agent Control copy plan names (`projectCopyPrimitives.ts`).
 */
const PROJECT_COPY_RPC_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern: /^packages\/contracts\/src\/(?:projectCopy(?:Rpc)?|agentControlProjectCopy)\.ts$/u,
    reason: "project copy RPC schemas (the first copy loads them)",
  },
  {
    pattern: /^packages\/contracts\/src\/projectCopyMethods\.ts$/u,
    reason: "project copy RPC method names (only the copy RPC client names them)",
  },
  {
    pattern: /^packages\/client-runtime\/src\/rpc\/projectCopyRpcClient\.ts$/u,
    reason: "project copy RPC client (the first copy loads it)",
  },
];

/**
 * The RPC domains the first screen never calls (`domainRpcGroups.ts`): their RPC
 * definitions and the schemas only they use. The RPC client builds each group's
 * client on its socket with the domain's first call; boot and the shell keep only
 * their method names and constants (`agentControlConstants.ts`).
 */
const DOMAIN_RPC_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern: /^packages\/contracts\/src\/(?:agentControl|automationCentre|agentControlRpc)\.ts$/u,
    reason: "Agent Control and automation RPCs and schemas (their first call loads them)",
  },
  {
    pattern:
      /^packages\/contracts\/src\/(?:nodeSettingsRpc|acpRegistry|dailyRecap|mcp|opinionatedPlugins|providerSignIn|statistics)\.ts$/u,
    reason:
      "node settings, diagnostics and provider sign-in RPCs and schemas (their first call loads them)",
  },
  {
    pattern: /^packages\/contracts\/src\/(?:workTrackingRpc|atlassian|issueTracker|notes)\.ts$/u,
    reason: "notes, issue tracker and work item RPCs and schemas (their first call loads them)",
  },
  {
    pattern: /^packages\/contracts\/src\/nodeRpc\.ts$/u,
    reason: "the whole node RPC API (servers and tests only)",
  },
];

/**
 * The project-nodes dialogs' store loads with the app shell. The command palette's store
 * (boot) opens the add-project dialog through `addProjectDialogEntry.ts`, which the store
 * hands its opener as it loads.
 */
const PROJECT_NODES_DIALOG_STORE_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern: /^apps\/web\/src\/components\/projectNodes\/projectNodesDialogStore\.ts$/u,
    reason: "project-nodes dialogs' store (loads with the app shell)",
  },
];

/** three.js: only the device panel's 3D view loads it, with its own dynamic import. */
const THREE_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern: /^node_modules\/three\//u,
    reason: "three.js (the device 3D view loads it on demand)",
  },
];

/** The thread routes (server thread and draft) share their chat graph. */
const CHAT_ROUTE_FORBIDDEN_SOURCES: readonly ForbiddenBundleSource[] = [
  ...THREE_SOURCES,
  ...HOSTED_RUNTIME_SOURCES,
  ...DIFF_RENDERER_SOURCES,
  ...CHAT_DEFERRED_SOURCES,
  ...PULL_REQUESTS_POPOVER_SOURCES,
  ...SERVER_ONLY_SOURCES,
  ...RELAY_WIRE_SCHEMA_SOURCES,
  ...PAIRING_SOURCES,
];
/**
 * 709 KiB gzip and 142 files beyond boot on 2026-10-15 (813 KiB on 2026-10-12,
 * 974 KiB before route-level splitting). Tight enough that the overview stack
 * (78 KiB) returning to the static graph fails the budget, not only the rules.
 * 750 KiB on 2026-10-24 with the navigation and long-running-health batches,
 * 757 KiB with the transcript's row height estimates (6 KiB that every thread
 * open and switch uses before its first paint). 761 KiB on 2026-10-29 with the
 * composer's view of the node's follow-up queue, 763 KiB with its moving
 * marks, queue-waiting signal, add outcome and edit state. 765 KiB on
 * 2026-10-30 after the new-worktree dialog left: the route's own chunks
 * shrank, but losing the dialog as an icon importer regrouped the shared
 * lucide chunks, and one now carries 26 icons the route does not use
 * (+2.7 KiB; the grouping is entries-aware, see `CHAT_ROUTE_MAX_FILES`).
 * 2026-10-30 later: 749 KiB and 150 files once the pull requests popover mounted
 * on its first open; 753 KiB and 151 files once the quote citation parser
 * left boot (the route shares it with the shell, so a thread open loads it as
 * before). 752 KiB on 2026-10-31 once the alert dialog left boot (likewise).
 * 766 KiB on 2026-11-06: Computer Use in every chat and MCP approval requests
 * in Codex chats (link questions with an Open link button) brought the route
 * to 765.1 KiB.
 * 768 KiB on 2026-11-06 (765 before; route 763.2 → 766.9 KiB): device tabs in
 * the workspace strip, the per-thread device tab and floating window stores,
 * and the agent auto-show (+2.1 KiB; the device panel, picker, viewer and
 * floating window all load lazily from one chunk), and the shared lucide
 * groups regrouped once more (+1.6 KiB of icons the route does not use).
 * 769 KiB on 2026-11-07 with device tool rows on top (2.1 KiB of labels and argument
 * reading, plus the phone icon regrouping the shared lucide chunks).
 * 771 KiB on 2026-11-06 once both landed together (the two raises add up):
 * the route measured 767.6 KiB with both, and 770.2 KiB with the device setup
 * and Tools drawer, whose panel code still loads lazily with the device chunk.
 * 772 KiB on 2026-11-07 for the simulator program's merge train: Computer Use,
 * device tool rows, device tabs and the 3D toggle together measured 771.1 KiB.
 * 773 KiB on 2026-11-07 for plain-words Computer Use rows in the work log
 * (computerToolPresentation, about 0.3 KiB gzip).
 * 774 KiB on 2026-11-09: main measured 773.0 KiB after the phone parity rounds
 * (moved shared logic, renamed chunk imports); the conversation import move
 * changed no chat-route module, only chunk hashes, and tipped it over.
 * 783 KiB on 2026-11-10 (route 780.8 KiB): the toast UI left boot, so the
 * route's own importers of it (about 9.8 KiB with its Base UI parts) count
 * here; the capsule toasts and the composer dock are in that figure. A first
 * load of boot, shell and a thread is about the same size as before.
 * 788 KiB on 2026-11-13 (route 782.7 → 787.1 KiB): Send while attachments
 * upload (`heldSends`, its reload recovery, the pending message's status line
 * and the composer's send path; +4.4 KiB). The watcher stays out of the shell.
 * 763.7 KiB and 113 files on 2026-11-17 (787.2 KiB before; cap unchanged): the
 * route reads the preview file registry instead of the editor session's module
 * (-3.1 KiB), resolves a thread's pull requests without the overview panel's
 * logic (-2.6 KiB), and loads the new-thread source picker panel (-9.9 KiB) and
 * the context meter's usage popup (-8.0 KiB, its arrow drawn inline so no icon
 * regroups) on their first open. Base UI's Switch, which the route no longer
 * imports, gets its own vendor group so it stays off the shell's first load.
 * 807 KiB on 2026-12-09 (route 769.2 → 806.6 KiB, 134 files): twenty feature branches
 * landing together, most of it dictation and read aloud (about 5 KiB), the composer's
 * per-thread MCP tools menu, MCP app frames, table copy, right-to-left blocks, model
 * switch markers, guest sharing's banner and the arriving-files banner of a moved
 * thread. The guest sharing dialog loads on its first open (-2.3 KiB).
 * 808 KiB on 2026-12-10 for nine feature branches merged together (measured on main
 * 806.8 KiB, merged 807.8 KiB, 136 files; the draft route 785.5 → 785.3 KiB). Measured on
 * their own over main: sharing mode +1.3 KiB, which must hide private threads in the same
 * render that lists them, so its rule and store (0.9 KiB, shared with the shell) cannot wait
 * for a chunk (the curtain, the toggle's notice and the tag editor load on first use); the
 * usage fallback +0.1 KiB; table copy made the route about 0.1 KiB smaller. The others did
 * not move it measurably.
 * 808.5 KiB on 2026-12-12 for linked nodes (807.8 → 808.1 KiB, 137 files): the RPC access
 * policy's entries for the six linked-node methods and their small method-name module, which the
 * client policy needs before any call (it fails closed on unknown methods). The links' schemas,
 * Settings section, link dialog and Hub link contract load on first use.
 */
const CHAT_ROUTE_GZIP_BUDGET = 808.5 * KIB;
/**
 * 156 since removing AI Focus on 2026-10-29: the same 44 KiB of shared lucide
 * icons regrouped by importing entry set into six `icons` chunks instead of
 * five. The grouping is entries-aware and not additive, so removing importers
 * can add a file as easily as adding them.
 */
const CHAT_ROUTE_MAX_FILES = 156;

/**
 * The toast UI (the capsule and its Base UI parts) renders in the shell. Boot
 * modules raise toasts through `ui/toastManager`, which carries only the
 * managers.
 */
const TOAST_UI_SOURCES: readonly ForbiddenBundleSource[] = [
  {
    pattern: /^apps\/web\/src\/components\/ui\/toast(?:\.logic)?\.tsx?$/u,
    reason: "toast UI (boot raises toasts through ui/toastManager)",
  },
];

/** OTLP export loads when client tracing is configured, never at boot. */
const TRACING_EXPORTER_SOURCES: readonly ForbiddenBundleSource[] = [
  { pattern: /^node_modules\/effect\/dist\/observability\/Otlp/u, reason: "OTLP exporter" },
];

/**
 * Budgets of the standard web build (gzip, summed per file). Measured
 * 2026-10-11 after hosted code left the standard boot graph: boot 472 KiB
 * (644 KiB before), RootAppShell beyond boot 367 KiB (538 KiB before),
 * ChatThreadRouteView beyond boot 974 KiB. The thread route's target is
 * 700 KiB; its budget sits just above today's size so it blocks growth until
 * the thread route is split further. Boot 526 KiB on 2026-10-29 (520 before):
 * picked page elements as chat chips, Git actions that outlive a dropped
 * connection and pull request links from chat add about 5 KiB to the first
 * paint path. 527 KiB with the push alert device RPCs, whose schemas the
 * boot RPC client carries. 528 KiB with the follow-up queue's commands and
 * events in the orchestration contracts that boot decodes. 529 KiB with the
 * threads store applying the queue's events. 530 KiB with the push alert
 * device methods on the boot RPC client, which the phone's background alerts
 * call (about 0.1 KiB), after Desktop's linked direct routes took the rest.
 * 522 KiB later on 2026-10-30 (529 before): the pairing form became the
 * `/pair` route's body, boot stopped carrying the relay's wire schemas for two
 * of its numbers, and the queued message summary with its quote citation
 * parser moved to the shell. A paired launch's first load (boot, shell and a
 * thread) shrank by about 3 KiB; the cap stays so the rest is room for the
 * contract fields boot decodes. 526 KiB from 2026-10-30 (530 before): boot
 * measured 522.4 KiB, so the cap leaves about 3.6 KiB of room instead of 7.6.
 * 520.1 KiB on 2026-10-31 (525.3 before): the desktop's account prompt, with
 * its relaunch confirmation and Base UI's alert dialog, loads on demand from
 * the empty thread view. The shell and the thread routes load the alert dialog
 * as before; their first loads shrank by 0.3 to 2.3 KiB. The cap stays, so the
 * room goes to the contract fields boot decodes. 525.6 KiB on 2026-11-04 with
 * cross-node project copy (527.1 before these moves): the project-nodes dialogs'
 * store, the copy's Agent Control reports and node directory (RPCs and schemas)
 * and the copy RPC method names load after boot; boot keeps the copy plans it
 * decodes, the tolerant plan view and the lazy copy client. 527 KiB on
 * 2026-11-06 (526 before; boot 525.9 → 526.1 KiB): the simulator's paste and
 * rotation input RPCs, whose schemas the boot RPC client carries, and their
 * two client methods. The live input protocol itself loads with the pane.
 * 528 KiB on 2026-11-06 (boot 526.3 → 527.3 KiB): the device setup and Tools
 * drawer contract (each platform's availability, the device detail read-back,
 * SSH host settings and Test connection, the new testing actions), whose
 * schemas the boot RPC client and settings decoder carry. The wizard, drawer
 * and host editor load with the device panel and the settings page.
 * 529 KiB on 2026-11-09 (boot 527.97 → 528.1 KiB): webhook-triggered
 * automations, whose `webhook` schedule, owner hook RPC and hook view schemas the
 * boot RPC client carries (about 0.13 KiB). The trigger choice, the webhook
 * panel and its snippets load with the Automations dialog.
 * 525 KiB on 2026-11-10 (boot 530.3 → 521.8 KiB): the toast UI left boot.
 * Five boot modules imported the toast manager from the UI module and carried
 * all of it; they import `ui/toastManager` now, and the capsule renders with
 * the shell.
 * 536 KiB on 2026-12-09 (boot 523.0 → 535.1 KiB): twenty feature branches landing
 * together. Mostly contract fields and RPCs the boot client decodes and the thread
 * and composer state that reads them: project pin and archive, thread tags, the
 * model each message records and the marker for a switch, title regeneration, host
 * resources, per-thread MCP switches, usage-limit fallback, voice settings, secret
 * references, issue trackers, guest sharing, port forwarding, Devin and Pi, and
 * moving a thread to another computer. The interface language adds its runtime,
 * locale rules and formatter (about 1.8 KiB). The `/issues` route's search parser
 * now reads tracker names from `state/issues/labels` and the thread store reads
 * `@ryco/shared/agentToolOverrides`, which kept the Issues and Tasks link rules and
 * MCP resolution out of boot (539.2 → 535.1 KiB).
 * 527 KiB on 2026-12-10 (boot 535.0 → 525.1 KiB): the Agent Control and
 * automation, node settings (diagnostics, MCP, storage, provider sign-in, usage)
 * and work tracking (notes, issues, work items) RPCs load with their first call
 * instead of with the boot RPC client (`domainRpcGroups.ts` in
 * `@ryco/client-runtime`); the shell's idle preload loads them.
 * 527.4 KiB on 2026-12-19 (boot 525.97 KiB): the shared thread history
 * controller ranks speculative reads behind the reader's (one at a time, held
 * while a focused window or a scroll is in flight), coalesces reads of one
 * cursor and keeps a late, shallower page from moving the history frontier
 * back, and the supervisor tracks the focused thread view the phone reports
 * (+1.04 KiB, #1377). Checkpoint summaries add 0.29 KiB (#1371); with the
 * other changes landing beside them boot measures 527.35 KiB.
 * 527.6 KiB on 2026-12-25: the thread store's activity cap picks the newest
 * work and requests by time and keeps every open request, so answered approvals
 * no longer push out an open one or the agent's latest work (527.2 → 527.5 KiB).
 */
export const DEFAULT_BUNDLE_BUDGET_POLICY: BundleBudgetPolicy = {
  bootChunk: "main",
  closures: [
    {
      name: "boot",
      chunk: "main",
      beyondBoot: false,
      maxGzipBytes: 527.6 * KIB,
      forbiddenSources: [
        ...HOSTED_RUNTIME_SOURCES,
        ...MARKDOWN_SOURCES,
        ...DIFF_RENDERER_SOURCES,
        ...TRACING_EXPORTER_SOURCES,
        ...SERVER_ONLY_SOURCES,
        ...RELAY_WIRE_SCHEMA_SOURCES,
        ...PAIRING_SOURCES,
        ...QUOTE_CITATION_SOURCES,
        ...DESKTOP_ACCOUNT_PROMPT_SOURCES,
        ...PROJECT_COPY_RPC_SOURCES,
        ...DOMAIN_RPC_SOURCES,
        ...PROJECT_NODES_DIALOG_STORE_SOURCES,
        ...THREE_SOURCES,
        ...TOAST_UI_SOURCES,
      ],
    },
    {
      name: "RootAppShell",
      chunk: "RootAppShell",
      beyondBoot: true,
      // The boot code-splitting group keeps shell-only @base-ui and lucide
      // modules out of boot, so ~20 KiB gzip sits here instead (405 KiB).
      // 103 files on 2026-10-15. 419 KiB on 2026-10-29; 400 KiB and 106 files
      // on 2026-10-30 once the pull requests popover mounted on its first open,
      // 403 KiB and 107 with the queued message summary's quote citation
      // parser, which boot no longer carries. 403 KiB and 83 files on
      // 2026-10-31 with the alert dialog, which boot no longer carries.
      // 428 KiB on 2026-11-10 (425.7 KiB, 93 files): the toast UI, which boot
      // no longer carries. 429 KiB on 2026-12-05: the shell sat at 428 KiB, and the goal
      // header's unmet-check count and last check for Claude goals passed it by a few bytes.
      // 442 KiB on 2026-12-09 (431.3 → 441.5 KiB, 107 files; main already sat above its
      // 429 KiB): twenty feature branches landing together. Thread tags' sidebar chips, tag
      // filter and rules, project pin and archive, the low memory and disk warning, the
      // translated sidebar chrome and its English catalog, the Issues destination, and the
      // Issues and Tasks link rules that left boot.
      // 443 KiB on 2026-12-10 for nine feature branches merged together (measured on main
      // 441.8 KiB, merged 442.9 KiB, 110 files). Measured on their own over main: sharing mode
      // +1.0 KiB, its rule and store (0.9 KiB, shared with the chat route), which the sidebar and
      // inbox need in the render that lists threads; its notice loads on first use. The usage
      // fallback +0.6 KiB: its decision left boot for a chunk loaded on first use, so boot's
      // exports were renumbered and the shell's minified aliases changed (per-source raw bytes
      // within 36 bytes), plus the 145-byte usage-limit reset formatter both chunks share.
      // Together they measure 442.9 KiB, not the sum: the renumbering overlaps.
      // 443.5 KiB on 2026-12-12 for linked nodes (442.9 → 443.3 KiB, 111 files): the RPC access
      // policy's entries for the six linked-node methods and their method-name module, which the
      // client policy needs before any call (it fails closed on unknown methods). The links'
      // schemas, Settings section, link dialog and Hub link contract load on first use.
      maxGzipBytes: 443.5 * KIB,
      maxFiles: 115,
      forbiddenSources: [
        ...HOSTED_RUNTIME_SOURCES,
        ...MARKDOWN_SOURCES,
        ...DIFF_RENDERER_SOURCES,
        ...SERVER_ONLY_SOURCES,
        ...AUTOMATION_SCHEDULE_SOURCES,
        ...PULL_REQUESTS_POPOVER_SOURCES,
        ...RELAY_WIRE_SCHEMA_SOURCES,
        ...PAIRING_SOURCES,
        ...DOMAIN_RPC_SOURCES,
        ...THREE_SOURCES,
      ],
    },
    {
      name: "ChatThreadRouteView",
      chunk: "ChatThreadRouteView",
      beyondBoot: true,
      maxGzipBytes: CHAT_ROUTE_GZIP_BUDGET,
      maxFiles: CHAT_ROUTE_MAX_FILES,
      forbiddenSources: CHAT_ROUTE_FORBIDDEN_SOURCES,
    },
    {
      name: "DraftChatThreadRouteView",
      chunk: "DraftChatThreadRouteView",
      beyondBoot: true,
      maxGzipBytes: CHAT_ROUTE_GZIP_BUDGET,
      maxFiles: CHAT_ROUTE_MAX_FILES,
      forbiddenSources: CHAT_ROUTE_FORBIDDEN_SOURCES,
    },
    {
      // What loads before the first thread is visible on a launch that opens one:
      // boot, the app shell and the thread route together (their chunks overlap,
      // so the sum of the three budgets overstates it). 1508.5 KiB and 174 files
      // on 2026-12-10 (1518.3 KiB before the domain RPC groups left boot). 1511.5 KiB on
      // 2026-12-12 for linked nodes (1511.1 KiB): the access policy's linked-node entries above.
      name: "first thread visible",
      chunk: "ChatThreadRouteView",
      withChunks: ["main", "RootAppShell"],
      beyondBoot: false,
      maxGzipBytes: 1511.5 * KIB,
      maxFiles: 180,
      forbiddenSources: HOSTED_RUNTIME_SOURCES,
    },
    {
      // Route-level splitting makes the route view the page's chunk entry.
      name: "PullRequestsRouteView",
      chunk: "PullRequestsRouteView",
      beyondBoot: true,
      maxGzipBytes: null,
      forbiddenSources: [...HOSTED_RUNTIME_SOURCES, ...DIFF_RENDERER_SOURCES],
    },
    {
      // Hosted-only settings actions load the Hub API on demand.
      name: "SettingsRouteView",
      chunk: "SettingsRouteView",
      beyondBoot: true,
      maxGzipBytes: null,
      forbiddenSources: HOSTED_RUNTIME_SOURCES,
    },
    {
      // The device panel's 3D view: three.js with the procedural device body,
      // loaded by its own dynamic import once a tab turns 3D on. 146.4 KiB
      // gzip on 2026-11-07 (three 0.187: the WebGL renderer with its shader
      // library, physical materials, extruded shapes and the room
      // environment). Measured beyond the device panel, which it imports the
      // shared chassis numbers from.
      name: "Device 3D view",
      chunk: "deviceViewer3d",
      beyondBoot: true,
      beyondChunk: "SimulatorPanel",
      maxGzipBytes: 150 * KIB,
      maxFiles: 1,
      forbiddenSources: HOSTED_RUNTIME_SOURCES,
    },
    {
      // The device panel itself must not carry three.js statically.
      name: "Device panel",
      chunk: "SimulatorPanel",
      beyondBoot: true,
      maxGzipBytes: null,
      forbiddenSources: [...HOSTED_RUNTIME_SOURCES, ...THREE_SOURCES],
    },
  ],
  chunks: [
    {
      // The `@pierre/diffs` highlight worker (213 KiB on 2026-10-15, 45 KiB
      // with Highlights on 2026-10-30). Built as an ES module it imports its
      // WASM highlighter (`highlights-*.js`, 400 KiB with the module inlined)
      // only where WebAssembly may compile; an IIFE worker inlined it into
      // every worker start, hosted and JS-engine users included.
      name: "diff highlight worker",
      chunk: "worker",
      maxRawBytes: 400 * KIB,
      forbiddenContent: [
        { pattern: /AGFzbQ/u, reason: "an inlined WebAssembly binary (base64 `\\0asm` magic)" },
      ],
    },
  ],
};

export interface BenchmarkMetadata {
  readonly generatedAt: string;
  readonly platform: NodeJS.Platform;
  readonly architecture: string;
  readonly bunVersion: string;
  readonly nodeVersion: string;
  readonly cpuModel: string;
  readonly cpuCount: number;
  readonly totalMemoryBytes: number;
}

export interface BenchmarkResult {
  readonly schemaVersion: typeof EXTERNAL_PERF_SCHEMA_VERSION;
  readonly label: string;
  readonly revision: string;
  readonly scenario: PerfScenarioConfig;
  readonly metadata: BenchmarkMetadata;
  readonly build: BuildMeasurement | null;
  readonly bundle: BundleMeasurement | null;
  readonly samples: readonly PerfSample[];
  readonly aggregates: Readonly<Partial<Record<PerfMetricKey, MetricAggregate>>>;
  readonly errors: readonly string[];
}

export interface MetricRegressionPolicy {
  readonly relativePercent: number;
  readonly absolute: number;
}

export interface ComparisonPolicy {
  readonly metrics: Readonly<Partial<Record<ComparisonMetricKey, MetricRegressionPolicy>>>;
  readonly idleRequestAllowance: number;
  readonly failOnSampleErrors: boolean;
}

export interface MetricComparison {
  readonly metric: ComparisonMetricKey;
  readonly baseline: number | null;
  readonly candidate: number | null;
  readonly delta: number | null;
  readonly relativePercent: number | null;
  readonly regressed: boolean;
  readonly reason: string | null;
}

export interface BenchmarkComparison {
  readonly schemaVersion: typeof EXTERNAL_PERF_SCHEMA_VERSION;
  readonly baselineLabel: string;
  readonly candidateLabel: string;
  readonly comparisons: readonly MetricComparison[];
  readonly failures: readonly string[];
  readonly passed: boolean;
}

export const EMPTY_NETWORK_METRICS: PhaseNetworkMetrics = {
  requests: 0,
  fetchXhrRequests: 0,
  failedRequests: 0,
  encodedBytes: 0,
  cacheHits: 0,
  webSocketSentFrames: 0,
  webSocketSentBytes: 0,
  webSocketFrames: 0,
  webSocketBytes: 0,
};

export const UNSUPPORTED_SOURCE_CONTROL_METRICS: SourceControlScenarioMetrics = {
  supported: false,
  discoveryRequests: 0,
  discoveryCadenceMs: null,
  duplicateObserverRequests: 0,
  activeRequests: 0,
  activeCadenceMs: null,
  hiddenRequests: 0,
  settledRequests: 0,
  statusMotionRows: 0,
  statusMotionFrames: 0,
  statusMotionP95FrameMs: null,
  statusMotionDroppedFrames: 0,
  unavailableReason: "The shell profile does not run the active source-control scenario.",
};

export const DEFAULT_COMPARISON_POLICY: ComparisonPolicy = {
  metrics: {
    serverReadyMs: { relativePercent: 15, absolute: 50 },
    ttfbMs: { relativePercent: 15, absolute: 50 },
    domContentLoadedMs: { relativePercent: 15, absolute: 50 },
    fcpMs: { relativePercent: 15, absolute: 50 },
    lcpMs: { relativePercent: 15, absolute: 100 },
    usableMs: { relativePercent: 15, absolute: 100 },
    bootstrapEncodedBytes: { relativePercent: 10, absolute: 10 * 1024 },
    bootstrapWebSocketBytes: { relativePercent: 10, absolute: 10 * 1024 },
    heapAfterIdleBytes: { relativePercent: 10, absolute: 20 * 1024 * 1024 },
    peakTreeRssBytes: { relativePercent: 10, absolute: 20 * 1024 * 1024 },
    reconnectMs: { relativePercent: 20, absolute: 250 },
    maxLongTaskMs: { relativePercent: 20, absolute: 50 },
    longTaskTotalMs: { relativePercent: 20, absolute: 50 },
    shellPaintedMs: { relativePercent: 15, absolute: 100 },
    buildDurationMs: { relativePercent: 15, absolute: 5_000 },
    buildPeakRssBytes: { relativePercent: 10, absolute: 100 * 1024 * 1024 },
    bundleRawBytes: { relativePercent: 5, absolute: 50 * 1024 },
    bundleGzipBytes: { relativePercent: 5, absolute: 20 * 1024 },
    bundleBrotliBytes: { relativePercent: 5, absolute: 20 * 1024 },
    sourceControlDiscoveryCadenceMs: { relativePercent: 20, absolute: 2_000 },
    sourceControlActiveCadenceMs: { relativePercent: 15, absolute: 3_000 },
    statusMotionP95FrameMs: { relativePercent: 20, absolute: 4 },
    statusMotionDroppedFrames: { relativePercent: 50, absolute: 3 },
    themeRecalcMs: { relativePercent: 20, absolute: 10 },
  },
  idleRequestAllowance: 1,
  failOnSampleErrors: true,
};

export const PERF_METRIC_KEYS: readonly PerfMetricKey[] = [
  "serverReadyMs",
  "ttfbMs",
  "domContentLoadedMs",
  "fcpMs",
  "lcpMs",
  "cls",
  "usableMs",
  "longTasks",
  "maxLongTaskMs",
  "longTaskTotalMs",
  "shellPaintedMs",
  "bootstrapRequests",
  "bootstrapEncodedBytes",
  "bootstrapWebSocketBytes",
  "bootstrapWebSocketSentBytes",
  "foregroundIdleWebSocketBytes",
  "foregroundIdleWebSocketSentBytes",
  "hiddenIdleWebSocketBytes",
  "hiddenIdleWebSocketSentBytes",
  "reconnectWebSocketBytes",
  "reconnectWebSocketSentBytes",
  "bootstrapCacheHits",
  "foregroundIdleRequests",
  "hiddenIdleRequests",
  "reconnectMs",
  "foregroundTaskMs",
  "hiddenTaskMs",
  "heapAfterIdleBytes",
  "peakTreeRssBytes",
  "medianTreeCpuPercent",
  "peakTreeCpuPercent",
  "sourceControlDiscoveryRequests",
  "sourceControlDiscoveryCadenceMs",
  "sourceControlDuplicateObserverRequests",
  "sourceControlActiveRequests",
  "sourceControlActiveCadenceMs",
  "sourceControlHiddenRequests",
  "sourceControlSettledRequests",
  "statusMotionP95FrameMs",
  "statusMotionDroppedFrames",
  "themeRecalcMs",
];

export function sampleMetric(sample: PerfSample, metric: PerfMetricKey): number | null {
  switch (metric) {
    case "serverReadyMs":
      return sample.serverReadyMs;
    case "ttfbMs":
    case "domContentLoadedMs":
    case "fcpMs":
    case "lcpMs":
    case "cls":
    case "usableMs":
    case "longTasks":
    case "maxLongTaskMs":
    case "longTaskTotalMs":
    case "shellPaintedMs":
      return sample.vitals[metric];
    case "bootstrapRequests":
      return sample.bootstrapNetwork.requests;
    case "bootstrapEncodedBytes":
      return sample.bootstrapNetwork.encodedBytes;
    case "bootstrapWebSocketSentBytes":
      return sample.bootstrapNetwork.webSocketSentBytes ?? null;
    case "foregroundIdleWebSocketBytes":
      return sample.foregroundIdleNetwork.webSocketBytes ?? null;
    case "foregroundIdleWebSocketSentBytes":
      return sample.foregroundIdleNetwork.webSocketSentBytes ?? null;
    case "hiddenIdleWebSocketBytes":
      return sample.hiddenIdleNetwork.webSocketBytes ?? null;
    case "hiddenIdleWebSocketSentBytes":
      return sample.hiddenIdleNetwork.webSocketSentBytes ?? null;
    case "reconnectWebSocketBytes":
      return sample.reconnectNetwork.webSocketBytes ?? null;
    case "reconnectWebSocketSentBytes":
      return sample.reconnectNetwork.webSocketSentBytes ?? null;
    case "bootstrapCacheHits":
      return sample.bootstrapNetwork.cacheHits ?? null;
    case "bootstrapWebSocketBytes":
      return sample.bootstrapNetwork.webSocketBytes;
    case "foregroundIdleRequests":
      return sample.foregroundIdleNetwork.fetchXhrRequests;
    case "hiddenIdleRequests":
      return sample.hiddenIdleNetwork.fetchXhrRequests;
    case "reconnectMs":
      return sample.reconnectMs;
    case "foregroundTaskMs":
      return sample.foregroundTaskMs;
    case "hiddenTaskMs":
      return sample.hiddenTaskMs;
    case "heapAfterIdleBytes":
      return sample.heapAfterIdleBytes;
    case "peakTreeRssBytes":
      return sample.processTree.peakRssBytes;
    case "medianTreeCpuPercent":
      return sample.processTree.medianCpuPercent;
    case "peakTreeCpuPercent":
      return sample.processTree.peakCpuPercent;
    case "sourceControlDiscoveryRequests":
      return sample.sourceControl.supported ? sample.sourceControl.discoveryRequests : null;
    case "sourceControlDiscoveryCadenceMs":
      return sample.sourceControl.discoveryCadenceMs;
    case "sourceControlDuplicateObserverRequests":
      return sample.sourceControl.supported ? sample.sourceControl.duplicateObserverRequests : null;
    case "sourceControlActiveRequests":
      return sample.sourceControl.supported ? sample.sourceControl.activeRequests : null;
    case "sourceControlActiveCadenceMs":
      return sample.sourceControl.activeCadenceMs;
    case "sourceControlHiddenRequests":
      return sample.sourceControl.supported ? sample.sourceControl.hiddenRequests : null;
    case "sourceControlSettledRequests":
      return sample.sourceControl.supported ? sample.sourceControl.settledRequests : null;
    case "statusMotionP95FrameMs":
      return sample.sourceControl.statusMotionP95FrameMs;
    case "statusMotionDroppedFrames":
      return sample.sourceControl.supported ? sample.sourceControl.statusMotionDroppedFrames : null;
    case "themeRecalcMs":
      return sample.themeRecalcMs ?? null;
  }
}
