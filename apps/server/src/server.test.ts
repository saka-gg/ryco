import {
  WorkspaceLifecycle,
  type WorkspaceLifecycleShape,
} from "./workspace/WorkspaceLifecycle.ts";
import {
  HTML_RENDER_FRAME_CONTENT_SECURITY_POLICY,
  HTML_RENDER_FRAME_FILE,
  HTML_RENDER_FRAME_PATH,
} from "@ryco/shared/htmlRenderFrame";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { NODE_DEFAULT_RESOLVED_KEYBINDINGS } from "@ryco/shared/keybindings";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import {
  NODE_BROWSER_FRAME_CLOSE,
  NODE_BROWSER_FRAME_WS_PATH,
} from "@ryco/shared/nodeBrowserFrame";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PREVIEW_TUNNEL_REFUSAL_HEADER, PREVIEW_TUNNEL_WS_PATH } from "@ryco/shared/previewTunnel";
import * as NodeHttp from "node:http";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, gzipSync } from "node:zlib";

import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  type DiagnosticsSnapshot,
  EnvironmentId,
  EventId,
  GitCommandError,
  MessageId,
  OpenError,
  type OrchestrationThreadShell,
  TerminalNotRunningError,
  TextGenerationError,
  type OrchestrationCommand,
  type OrchestrationEvent,
  type OrchestrationProjectShell,
  type ServerChatsCapability,
  type ServerSubscribeConfigInput,
  ORCHESTRATION_WS_METHODS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  WorktreeId,
  DEVICE_WS_METHODS,
  WS_METHODS,
  WORKTREE_SETUP_CANCELLED_MESSAGE,
  WsHostedRpcGroup,
  EditorId,
  type GitActionProgressEvent,
  type ServerLifecycleStreamEvent,
} from "@ryco/contracts";
import { isUnknownUnionMember, type UnknownUnionMember } from "@ryco/contracts/base-schemas";
import { assert, it } from "@effect/vitest";
import { assertFailure, assertInclude, assertTrue } from "@effect/vitest/utils";
import {
  Cause,
  Deferred,
  DateTime,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  ManagedRuntime,
  Option,
  Path,
  PubSub,
  Queue,
  Redacted,
  Ref,
  Stream,
} from "effect";
import { ChildProcessSpawner } from "effect/process";
import { FetchHttpClient, HttpBody, HttpClient, HttpRouter, HttpServer } from "effect/http";
import type { NetAddress } from "effect/net";
import { OtlpSerialization, OtlpTracer } from "effect/observability";
import { WsApplicationRpcGroup } from "@ryco/contracts/node-rpc";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";
import { vi } from "vite-plus/test";

const TEST_EPOCH = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");

import type { ServerConfigShape } from "./config.ts";
import { deriveServerPaths, resolveManagedWorktreesRoot, ServerConfig } from "./config.ts";
import {
  ChatAttachmentUploads,
  type ChatAttachmentUploadsShape,
  ChatAttachmentUploadsLive,
  makeChatAttachmentUploads,
} from "./attachmentUpload.ts";
import { Diagnostics, type DiagnosticsShape } from "./diagnostics/Services/Diagnostics.ts";
import { NearbyAdding } from "./nearby/NearbyAdding.ts";
import { makeRoutesLayer } from "./server.ts";
import * as WsTestClient from "./test/WsTestClient.ts";
import { resolveStaticCacheControl } from "./http.ts";
import { resolveAttachmentRelativePath } from "./attachmentPaths.ts";
import { attachmentRelativePath } from "./attachmentStore.ts";
import {
  CheckpointDiffQuery,
  type CheckpointDiffQueryShape,
} from "./checkpointing/Services/CheckpointDiffQuery.ts";
import {
  CheckpointStore,
  type CheckpointStoreShape,
} from "./checkpointing/Services/CheckpointStore.ts";
import { GitManager, type GitManagerShape } from "./git/GitManager.ts";
import { Keybindings, type KeybindingsShape } from "./keybindings.ts";
import { Open, type OpenShape } from "./open.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "./orchestration/Services/OrchestrationEngine.ts";
import {
  ThreadDeletionReactor,
  type ThreadDeletionReactorShape,
} from "./orchestration/Services/ThreadDeletionReactor.ts";
import {
  OrchestrationCommandInvariantError,
  OrchestrationModelSwitchBlockedError,
  OrchestrationListenerCallbackError,
} from "./orchestration/Errors.ts";
import { ChatFolders, type ChatFoldersShape } from "./project/chatFolders.ts";
import {
  type ProjectionProject,
  ProjectionProjectRepository,
  type ProjectionProjectRepositoryShape,
} from "./persistence/Services/ProjectionProjects.ts";
import {
  ProjectionSnapshotQuery,
  scopeShellSnapshot,
  stubArchivedThreads,
  type ProjectionSnapshotQueryShape,
} from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import { StatisticsQuery, type StatisticsQueryShape } from "./statistics/StatisticsQuery.ts";
import { SqlitePersistenceMemory } from "./persistence/Layers/Sqlite.ts";
import { PersistenceSqlError } from "./persistence/Errors.ts";
import {
  GitActionRunner,
  GitActionRunnerLive,
  type GitActionRunnerShape,
} from "./git/GitActionRunner.ts";
import { makeGitActionRunner } from "./git/gitActionRunnerCore.ts";
import {
  ProjectionWorktreeRepository,
  type ProjectionWorktreeRepositoryShape,
} from "./persistence/Services/ProjectionWorktrees.ts";
import {
  ProviderRegistry,
  type ProviderRegistryShape,
} from "./provider/Services/ProviderRegistry.ts";
import { makeManualOnlyProviderMaintenanceCapabilities } from "./provider/providerMaintenance.ts";
import { makeProviderInstallLockLive } from "./provider/Layers/ProviderInstallLock.ts";
import { ServerLifecycleEvents, type ServerLifecycleEventsShape } from "./serverLifecycleEvents.ts";
import { ServerRuntimeStartup, type ServerRuntimeStartupShape } from "./serverRuntimeStartup.ts";
import { ServerSettingsService, type ServerSettingsShape } from "./serverSettings.ts";
import { TerminalManager, type TerminalManagerShape } from "./terminal/Services/Manager.ts";
import {
  BrowserTraceCollector,
  type BrowserTraceCollectorShape,
} from "./observability/Services/BrowserTraceCollector.ts";
import { LocalDiagnosticsMetricsLive } from "./observability/Services/LocalDiagnosticsMetrics.ts";
import { AdvertisedEndpointRegistryLive } from "./remote/AdvertisedEndpointRegistry.ts";
import { ProjectFaviconResolverLive } from "./project/Layers/ProjectFaviconResolver.ts";
import {
  ProjectFaviconResolver,
  ProjectFaviconUnavailable,
  type ProjectFaviconResolverShape,
} from "./project/Services/ProjectFaviconResolver.ts";
import {
  ProjectSetupScriptRunner,
  type ProjectSetupScriptRunnerShape,
} from "./project/Services/ProjectSetupScriptRunner.ts";
import {
  RepositoryIdentityResolver,
  type RepositoryIdentityResolverShape,
} from "./project/Services/RepositoryIdentityResolver.ts";
import {
  ProjectAvatarStore,
  type ProjectAvatarStoreShape,
} from "./project/Services/ProjectAvatarStore.ts";
import { makeDeviceServiceLayer } from "./device/Layers/DeviceService.ts";
import {
  ServerEnvironment,
  type ServerEnvironmentShape,
} from "./environment/Services/ServerEnvironment.ts";
import { WorkspaceContentSearchLive } from "./workspace/Layers/WorkspaceContentSearch.ts";
import { WorkspaceEntriesLive } from "./workspace/Layers/WorkspaceEntries.ts";
import { WorkspaceFileSystemLive } from "./workspace/Layers/WorkspaceFileSystem.ts";
import { WorkspacePathsLive } from "./workspace/Layers/WorkspacePaths.ts";
import { WorkspaceAccessPolicyLayer } from "./workspace/Layers/WorkspaceAccessPolicy.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriver from "./vcs/VcsDriver.ts";
import * as VcsStatusBroadcaster from "./vcs/VcsStatusBroadcaster.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProvisioningService from "./vcs/VcsProvisioningService.ts";
import * as GitWorkflowService from "./git/GitWorkflowService.ts";
import * as SourceControlRepositoryService from "./sourceControl/SourceControlRepositoryService.ts";
import * as SourceControlProviderRegistry from "./sourceControl/SourceControlProviderRegistry.ts";
import { ServerSecretStoreLive } from "./auth/Layers/ServerSecretStore.ts";
import { ServerAuthLive } from "./auth/Layers/ServerAuth.ts";
import {
  AtlassianConnectionService,
  type AtlassianConnectionServiceShape,
} from "./atlassian/AtlassianConnectionService.ts";
import {
  JiraWorkItemService,
  type JiraWorkItemServiceShape,
} from "./atlassian/JiraWorkItemService.ts";
import { TextGeneration, type TextGenerationShape } from "./textGeneration/TextGeneration.ts";
import {
  hubConnectorReadyLayer,
  type HubConnectorServiceShape,
} from "./hubConnector/HubConnectorLive.ts";
import {
  stubE2eeOperator,
  stubLocalIntroductionService,
  stubNativeNodeClaimService,
} from "./hubConnector/testUtils/e2eeOperatorStub.ts";

const NOT_NEARBY = {
  availability: "unavailable",
  findable: false,
  until: null,
  request: null,
} as const;
const defaultProjectId = ProjectId.make("project-default");
const defaultThreadId = ThreadId.make("thread-default");
const defaultDesktopBootstrapToken = "test-desktop-bootstrap-token";
const defaultModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5-codex",
} as const;
const testEnvironmentDescriptor = {
  environmentId: EnvironmentId.make("environment-test"),
  label: "Test environment",
  platform: {
    os: "darwin" as const,
    arch: "arm64" as const,
  },
  serverVersion: "0.0.0-test",
  capabilities: {
    repositoryIdentity: true,
    threadSettlement: true,
  },
};

const makeDefaultDiagnosticsSnapshot = (): DiagnosticsSnapshot => {
  const now = new Date(0).toISOString();
  const resourceSample = {
    sampledAt: now,
    uptimeMs: 0,
    memory: {
      rssBytes: 0,
      heapUsedBytes: 0,
      heapTotalBytes: 0,
      externalBytes: 0,
      arrayBuffersBytes: 0,
    },
    cpu: {
      userMicros: 0,
      systemMicros: 0,
      utilizationPercent: 0,
    },
    eventLoopDelayMs: 0,
  };
  return {
    generatedAt: now,
    serverStartedAt: now,
    uptimeMs: 0,
    limits: {
      traceRecordLimit: 0,
      resourceSampleLimit: 0,
      fileTailBytes: 0,
    },
    observability: {
      logsDirectoryPath: "/tmp/ryco-test/logs",
      serverLogPath: "/tmp/ryco-test/logs/server.log",
      serverTracePath: "/tmp/ryco-test/logs/server-trace.jsonl",
      providerEventLogPath: "/tmp/ryco-test/logs/provider/events.jsonl",
      localTracingEnabled: true,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    resources: {
      current: resourceSample,
      history: [resourceSample],
    },
    liveProcesses: {
      server: {
        pid: process.pid,
        platform: process.platform,
        runtime: "bun",
        version: process.version,
        cwd: process.cwd(),
      },
      terminals: [],
      providers: [],
    },
    tracing: {
      retainedSpanCount: 0,
      recentSpans: [],
      slowestSpans: [],
      topSpanNames: [],
      durationBuckets: [],
      recentEvents: [],
    },
    failures: {
      latest: [],
      common: [],
    },
    client: {
      slowRpcAcks: [],
    },
    performance: {
      local: {
        turnQuiescenceAvgMs: null,
        checkpointDurationP95Ms: null,
        latestThreadSnapshotDurationMs: null,
        threadSnapshotDurationP95Ms: null,
        wsReconnectCount: 0,
        windowSampleCounts: {
          turnQuiescence: 0,
          checkpointDuration: 0,
          threadSnapshotDuration: 0,
        },
        capturedAt: now,
      },
      queues: {
        runtimeDepthTotal: 0,
        runtimeHighWaterMax: 0,
        replayDepthMax: 0,
        liveBufferDepthTotal: 0,
        liveBufferHighWaterMax: 0,
        liveBufferOverflowCount: 0,
        replayLagMax: 0,
        providerLogDroppedRecords: 0,
      },
      traceSink: null,
      snapshotCollectionDurationMs: 0,
    },
    warnings: [],
  };
};

const makeDefaultOrchestrationReadModel = () => {
  const now = new Date().toISOString();
  return {
    snapshotSequence: 0,
    updatedAt: now,
    projects: [
      {
        id: defaultProjectId,
        title: "Default Project",
        workspaceRoot: "/tmp/default-project",
        defaultModelSelection,
        scripts: [],
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      },
    ],
    threads: [
      {
        id: defaultThreadId,
        projectId: defaultProjectId,
        title: "Default Thread",
        modelSelection: defaultModelSelection,
        interactionMode: "default" as const,
        runtimeMode: "full-access" as const,
        branch: null,
        worktreePath: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        latestTurn: null,
        messages: [],
        session: null,
        activities: [],
        proposedPlans: [],
        checkpoints: [],
        deletedAt: null,
      },
    ],
  };
};

const makeDefaultOrchestrationThreadShell = (
  overrides: Partial<OrchestrationThreadShell> = {},
): OrchestrationThreadShell => {
  const now = new Date().toISOString();
  return {
    id: defaultThreadId,
    projectId: defaultProjectId,
    title: "Default Thread",
    modelSelection: defaultModelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    session: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...overrides,
  };
};

const browserOtlpTracingLayer = Layer.mergeAll(
  FetchHttpClient.layer,
  OtlpSerialization.layerJson,
  Layer.succeed(HttpClient.TracerDisabledWhen, () => true),
);

const makeAuthTestLayer = () =>
  ServerAuthLive.pipe(Layer.provide(SqlitePersistenceMemory), Layer.provide(ServerSecretStoreLive));

const makeBrowserOtlpPayload = (spanName: string) =>
  Effect.gen(function* () {
    const collector = yield* Effect.acquireRelease(
      Effect.promise(async () => {
        const NodeHttp = await import("node:http");

        return await new Promise<{
          readonly close: () => Promise<void>;
          readonly firstRequest: Promise<{
            readonly body: string;
            readonly contentType: string | null;
          }>;
          readonly url: string;
        }>((resolve, reject) => {
          let resolveFirstRequest:
            | ((request: { readonly body: string; readonly contentType: string | null }) => void)
            | undefined;
          const firstRequest = new Promise<{
            readonly body: string;
            readonly contentType: string | null;
          }>((resolveRequest) => {
            resolveFirstRequest = resolveRequest;
          });

          const server = NodeHttp.createServer((request, response) => {
            const chunks: Buffer[] = [];
            request.on("data", (chunk) => {
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            });
            request.on("end", () => {
              resolveFirstRequest?.({
                body: Buffer.concat(chunks).toString("utf8"),
                contentType: request.headers["content-type"] ?? null,
              });
              resolveFirstRequest = undefined;
              response.statusCode = 204;
              response.end();
            });
          });

          server.on("error", reject);
          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (!address || typeof address === "string") {
              reject(new Error("Expected TCP collector address"));
              return;
            }

            resolve({
              url: `http://127.0.0.1:${address.port}/v1/traces`,
              firstRequest,
              close: () =>
                new Promise<void>((resolveClose, rejectClose) => {
                  server.close((error) => {
                    if (error) {
                      rejectClose(error);
                      return;
                    }
                    resolveClose();
                  });
                }),
            });
          });
        });
      }),
      ({ close }) => Effect.promise(close),
    );

    const runtime = ManagedRuntime.make(
      OtlpTracer.layer({
        url: collector.url,
        exportInterval: "10 millis",
        resource: {
          serviceName: "ryco-web",
          attributes: {
            "service.runtime": "ryco-web",
            "service.mode": "browser",
            "service.version": "test",
          },
        },
      }).pipe(Layer.provide(browserOtlpTracingLayer)),
    );

    try {
      yield* Effect.promise(() => runtime.runPromise(Effect.void.pipe(Effect.withSpan(spanName))));
    } finally {
      yield* Effect.promise(() => runtime.dispose());
    }

    const request = yield* Effect.promise(() =>
      Promise.race([
        collector.firstRequest,
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error("Timed out waiting for OTLP trace export")), 1_000);
        }),
      ]),
    );

    return JSON.parse(request.body) as OtlpTracer.TraceData;
  });

/** Bootstrap mutation tests use matching projects inside an authorized, scoped fixture root. */
const makeAuthorizedBootstrapFixture = () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const accessRoot = yield* fs
      .makeTempDirectoryScoped({ prefix: "ryco-bootstrap-fixture-" })
      .pipe(Effect.flatMap((root) => fs.realPath(root)));
    const projectCwd = path.join(accessRoot, "project");
    const baseDir = path.join(accessRoot, "state");
    const worktreePath = path.join(accessRoot, "checkout");
    yield* Effect.all(
      [projectCwd, baseDir, worktreePath].map((directory) => fs.makeDirectory(directory)),
    );
    const project = {
      ...makeDefaultOrchestrationReadModel().projects[0]!,
      workspaceRoot: projectCwd,
    };
    const projectionSnapshotQuery = {
      getProjectShellById: (id: ProjectId) =>
        Effect.succeed(id === project.id ? Option.some(project) : Option.none()),
      getActiveProjectByWorkspaceRoot: (cwd: string) =>
        Effect.succeed(cwd === projectCwd ? Option.some(project) : Option.none()),
    } satisfies Partial<ProjectionSnapshotQueryShape>;
    return {
      projectCwd,
      worktreePath,
      config: { baseDir, workspaceAccessRoot: accessRoot },
      projectionSnapshotQuery,
    };
  });

const buildAppUnderTest = (options?: {
  config?: Partial<ServerConfigShape>;
  layers?: {
    keybindings?: Partial<KeybindingsShape>;
    providerRegistry?: Partial<ProviderRegistryShape>;
    serverSettings?: Partial<ServerSettingsShape>;
    open?: Partial<OpenShape>;
    vcsDriver?: Partial<VcsDriver.VcsDriverShape>;
    vcsDriverRegistry?: Partial<VcsDriverRegistry.VcsDriverRegistryShape>;
    gitVcsDriver?: Partial<GitVcsDriver.GitVcsDriverShape>;
    gitManager?: Partial<GitManagerShape>;
    sourceControlRepositoryService?: Partial<SourceControlRepositoryService.SourceControlRepositoryServiceShape>;
    vcsStatusBroadcaster?: Partial<VcsStatusBroadcaster.VcsStatusBroadcasterShape>;
    projectSetupScriptRunner?: Partial<ProjectSetupScriptRunnerShape>;
    projectFaviconResolver?: ProjectFaviconResolverShape;
    projectAvatarRead?: ProjectAvatarStoreShape["read"];
    projectAvatarWrite?: ProjectAvatarStoreShape["write"];
    terminalManager?: Partial<TerminalManagerShape>;
    orchestrationEngine?: Partial<OrchestrationEngineShape>;
    threadDeletionReactor?: Partial<ThreadDeletionReactorShape>;
    projectionSnapshotQuery?: Partial<ProjectionSnapshotQueryShape>;
    statisticsQuery?: Partial<StatisticsQueryShape>;
    projectionWorktreeRepository?: Partial<ProjectionWorktreeRepositoryShape>;
    checkpointDiffQuery?: Partial<CheckpointDiffQueryShape>;
    checkpointStore?: Partial<CheckpointStoreShape>;
    browserTraceCollector?: Partial<BrowserTraceCollectorShape>;
    serverLifecycleEvents?: Partial<ServerLifecycleEventsShape>;
    serverRuntimeStartup?: Partial<ServerRuntimeStartupShape>;
    serverEnvironment?: Partial<ServerEnvironmentShape>;
    repositoryIdentityResolver?: Partial<RepositoryIdentityResolverShape>;
    atlassianConnectionService?: Partial<AtlassianConnectionServiceShape>;
    jiraWorkItemService?: Partial<JiraWorkItemServiceShape>;
    textGeneration?: Partial<TextGenerationShape>;
    diagnostics?: Partial<DiagnosticsShape>;
    hubConnector?: Partial<HubConnectorServiceShape>;
    chatAttachmentUploads?: ChatAttachmentUploadsShape;
    workspaceLifecycle?: Partial<WorkspaceLifecycleShape>;
    /** Absent by default: the node then offers no chats without a project. */
    chatFolders?: ChatFoldersShape;
    /** Absent by default, as in other route tests. */
    projectionProjectRepository?: ProjectionProjectRepositoryShape;
    /** The node's runner by default, shared by every socket of the test server. */
    gitActionRunner?: GitActionRunnerShape;
  };
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const tempBaseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ryco-router-test-" });
    const providerInstallLockDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "ryco-install-lock-test-",
    });
    const baseDir = options?.config?.baseDir ?? tempBaseDir;
    const devUrl = options?.config?.devUrl;
    const derivedPaths = yield* deriveServerPaths(baseDir, devUrl);
    const config: ServerConfigShape = {
      logLevel: "Info",
      traceMinLevel: "Info",
      traceTimingEnabled: true,
      traceBatchWindowMs: 200,
      traceMaxBytes: 10 * 1024 * 1024,
      traceMaxFiles: 10,
      otlpTracesUrl: undefined,
      otlpMetricsUrl: undefined,
      otlpExportIntervalMs: 10_000,
      otlpServiceName: "ryco-server",
      mode: "desktop",
      port: 0,
      host: "127.0.0.1",
      cwd: process.cwd(),
      baseDir,
      ...derivedPaths,
      staticDir: undefined,
      devUrl,
      noBrowser: true,
      startupPresentation: "browser",
      desktopBootstrapToken: defaultDesktopBootstrapToken,
      autoBootstrapProjectFromCwd: false,
      logWebSocketEvents: false,
      tailscaleServeEnabled: false,
      tailscaleServePort: 443,
      ...options?.config,
    };
    const layerConfig = Layer.succeed(ServerConfig, config);
    const defaultVcsDriver: VcsDriver.VcsDriverShape = {
      capabilities: {
        kind: "git",
        supportsWorktrees: true,
        supportsBookmarks: false,
        supportsAtomicSnapshot: false,
        supportsPushDefaultRemote: true,
        ignoreClassifier: "native",
      },
      execute: () =>
        Effect.succeed({
          exitCode: ChildProcessSpawner.ExitCode(0),
          stdout: "",
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
        }),
      detectRepository: () => Effect.succeed(null),
      isInsideWorkTree: () => Effect.succeed(false),
      listWorkspaceFiles: () =>
        Effect.succeed({
          paths: [],
          truncated: false,
          freshness: {
            source: "live-local",
            observedAt: TEST_EPOCH,
            expiresAt: Option.none(),
          },
        }),
      listRemotes: () =>
        Effect.succeed({
          remotes: [],
          freshness: {
            source: "live-local",
            observedAt: TEST_EPOCH,
            expiresAt: Option.none(),
          },
        }),
      filterIgnoredPaths: (_cwd, relativePaths) => Effect.succeed(relativePaths),
      initRepository: () => Effect.void,
      ...options?.layers?.vcsDriver,
    };
    const vcsDriverRegistryLayer = Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
      get: () => Effect.succeed(defaultVcsDriver),
      detect: (input) =>
        defaultVcsDriver.detectRepository(input.cwd).pipe(
          Effect.flatMap((repository) =>
            repository
              ? Effect.succeed(repository)
              : defaultVcsDriver.isInsideWorkTree(input.cwd).pipe(
                  Effect.map((isInsideWorkTree) =>
                    isInsideWorkTree
                      ? {
                          kind: "git" as const,
                          rootPath: input.cwd,
                          metadataPath: null,
                          freshness: {
                            source: "live-local" as const,
                            observedAt: TEST_EPOCH,
                            expiresAt: Option.none(),
                          },
                        }
                      : null,
                  ),
                ),
          ),
          Effect.map((repository) =>
            repository
              ? ({
                  kind: repository.kind,
                  repository,
                  driver: defaultVcsDriver,
                } satisfies VcsDriverRegistry.VcsDriverHandle)
              : null,
          ),
        ),
      resolve: (input) =>
        Effect.succeed({
          kind:
            input.requestedKind === "auto" || !input.requestedKind ? "git" : input.requestedKind,
          repository: {
            kind:
              input.requestedKind === "auto" || !input.requestedKind ? "git" : input.requestedKind,
            rootPath: input.cwd,
            metadataPath: null,
            freshness: {
              source: "live-local",
              observedAt: TEST_EPOCH,
              expiresAt: Option.none(),
            },
          },
          driver: defaultVcsDriver,
        }),
      ...options?.layers?.vcsDriverRegistry,
    });
    const gitVcsDriverLayer = Layer.mock(GitVcsDriver.GitVcsDriver)({
      ...options?.layers?.gitVcsDriver,
    });
    const gitManagerLayer = Layer.mock(GitManager)({
      ...options?.layers?.gitManager,
    });
    const workspaceEntriesLayer = WorkspaceEntriesLive.pipe(
      Layer.provide(WorkspacePathsLive),
      Layer.provide(WorkspaceAccessPolicyLayer(config.workspaceAccessRoot)),
      Layer.provideMerge(vcsDriverRegistryLayer),
    );
    const workspaceAndProjectServicesLayer = Layer.mergeAll(
      WorkspaceAccessPolicyLayer(config.workspaceAccessRoot),
      WorkspacePathsLive,
      workspaceEntriesLayer,
      WorkspaceContentSearchLive.pipe(
        Layer.provide(WorkspacePathsLive),
        Layer.provide(workspaceEntriesLayer),
      ),
      WorkspaceFileSystemLive.pipe(
        Layer.provide(WorkspacePathsLive),
        Layer.provide(workspaceEntriesLayer),
      ),
      options?.layers?.projectFaviconResolver
        ? Layer.succeed(ProjectFaviconResolver, options.layers.projectFaviconResolver)
        : ProjectFaviconResolverLive,
    );
    const gitWorkflowLayer = GitWorkflowService.layer.pipe(
      Layer.provideMerge(vcsDriverRegistryLayer),
      Layer.provideMerge(gitVcsDriverLayer),
      Layer.provideMerge(gitManagerLayer),
    );
    const vcsProvisioningLayer = VcsProvisioningService.layer.pipe(
      Layer.provide(vcsDriverRegistryLayer),
    );
    const vcsStatusBroadcasterLayer = options?.layers?.vcsStatusBroadcaster
      ? Layer.mock(VcsStatusBroadcaster.VcsStatusBroadcaster)({
          ...options.layers.vcsStatusBroadcaster,
        })
      : VcsStatusBroadcaster.layer.pipe(Layer.provide(gitWorkflowLayer));

    const servedRoutesLayer = HttpRouter.serve(makeRoutesLayer, {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(NearbyAdding, {
            start: Effect.void,
            read: Effect.succeed(NOT_NEARBY),
            act: () => Effect.succeed(NOT_NEARBY),
          }),
          hubConnectorReadyLayer({
            connectorEnabled: false,
            status: () => ({
              state: "disabled",
              transitionedAt: TEST_EPOCH.toString(),
              activeChannels: 0,
              queuedBytes: 0,
            }),
            pause: async () => {
              throw new Error("unused");
            },
            resume: async () => undefined,
            enroll: async () => {
              throw new Error("not implemented in test");
            },
            identitySummary: async () => ({ enrolled: "none" as const }),
            leave: async () => ({
              state: "disabled" as const,
              transitionedAt: "1970-01-01T00:00:00.000Z",
              activeChannels: 0,
              queuedBytes: 0,
            }),
            readEnrollment: async () => null,
            cancelEnrollment: async () => {
              throw new Error("not implemented in test");
            },
            stop: async () => undefined,
            localIntroduction: stubLocalIntroductionService(),
            nativeNodeClaim: stubNativeNodeClaimService(),
            proveDirectRouteIdentity: async () => undefined,
            e2ee: stubE2eeOperator(),
            ...options?.layers?.hubConnector,
          }),
          Layer.mock(Keybindings)({
            loadConfigState: Effect.succeed({
              keybindings: [],
              issues: [],
            }),
            streamChanges: Stream.empty,
            ...options?.layers?.keybindings,
          }),
          // Never the host's shared lock folder.
          makeProviderInstallLockLive(providerInstallLockDir),
        ),
      ),
      Layer.provide(
        Layer.mock(ProviderRegistry)({
          getProviders: Effect.succeed([]),
          revalidateStale: Effect.succeed([]),
          refresh: () => Effect.succeed([]),
          refreshInstance: () => Effect.succeed([]),
          getProviderMaintenanceCapabilitiesForInstance: (_instanceId, provider) =>
            Effect.succeed(
              makeManualOnlyProviderMaintenanceCapabilities({ provider, packageName: null }),
            ),
          setProviderMaintenanceActionState: () => Effect.succeed([]),
          streamChanges: Stream.empty,
          ...options?.layers?.providerRegistry,
        }),
      ),
      Layer.provide(
        Layer.mock(ServerSettingsService)({
          start: Effect.void,
          ready: Effect.void,
          getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
          updateSettings: () => Effect.succeed(DEFAULT_SERVER_SETTINGS),
          streamChanges: Stream.empty,
          ...options?.layers?.serverSettings,
        }),
      ),
      Layer.provide(
        Layer.mock(Open)({
          ...options?.layers?.open,
        }),
      ),
      Layer.provide(gitManagerLayer),
      Layer.provide(gitVcsDriverLayer),
      Layer.provide(gitWorkflowLayer),
      Layer.provide(vcsProvisioningLayer),
      Layer.provide(
        Layer.mock(SourceControlRepositoryService.SourceControlRepositoryService)({
          ...options?.layers?.sourceControlRepositoryService,
        }),
      ),
      Layer.provide(
        Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
          get: () => Effect.die("not implemented in test"),
          detectProviderFromRemoteUrl: () => null,
          resolveHandle: () => Effect.die("not implemented in test"),
          resolve: () => Effect.die("not implemented in test"),
          discover: Effect.die("not implemented in test"),
        }),
      ),
      Layer.provide(
        Layer.mock(AtlassianConnectionService)({
          listConnections: Effect.succeed([]),
          startOAuth: () => Effect.die("not implemented in test"),
          saveManualBitbucketToken: () => Effect.die("not implemented in test"),
          saveManualJiraToken: () => Effect.die("not implemented in test"),
          disconnect: () => Effect.void,
          refresh: () => Effect.die("not implemented in test"),
          listResources: () => Effect.succeed([]),
          getProjectLink: () => Effect.succeed(null),
          saveProjectLink: () => Effect.die("not implemented in test"),
          ...options?.layers?.atlassianConnectionService,
        }),
      ),
      Layer.provide(
        Layer.mock(JiraWorkItemService)({
          listProjects: () => Effect.succeed([]),
          list: () => Effect.succeed([]),
          search: () => Effect.succeed([]),
          get: () => Effect.die("not implemented in test"),
          addComment: () => Effect.die("not implemented in test"),
          editComment: () => Effect.die("not implemented in test"),
          update: () => Effect.die("not implemented in test"),
          listTransitions: () => Effect.succeed([]),
          transition: () => Effect.die("not implemented in test"),
          ...options?.layers?.jiraWorkItemService,
        }),
      ),
      Layer.provide(
        Layer.mock(TextGeneration)({
          generateCommitMessage: () => Effect.die("not implemented in test"),
          generatePrContent: () => Effect.die("not implemented in test"),
          generateBranchName: () => Effect.die("not implemented in test"),
          generateThreadTitle: () => Effect.die("not implemented in test"),
          generateIssueContent: () => Effect.die("not implemented in test"),
          ...options?.layers?.textGeneration,
        }),
      ),
      Layer.provideMerge(vcsStatusBroadcasterLayer),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProjectSetupScriptRunner)({
            runForThread: () => Effect.succeed({ status: "no-script" as const }),
            ...options?.layers?.projectSetupScriptRunner,
          }),
          Layer.mock(CheckpointStore)({
            noteFreshCheckout: () => Effect.void,
            ...options?.layers?.checkpointStore,
          }),
        ),
      ),
      Layer.provide(
        Layer.mock(TerminalManager)({
          listDiagnostics: Effect.succeed([]),
          // Local server subscriptions follow the thread's terminals for activity.
          subscribe: () => Effect.succeed(() => undefined),
          ...options?.layers?.terminalManager,
        }),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(OrchestrationEngineService)({
            bootSequence: 0,
            readEvents: () => Stream.empty,
            readEventsPage: (fromSequenceExclusive) =>
              Effect.succeed({
                events: [],
                nextSequence: fromSequenceExclusive,
                hasMore: false,
              }),
            dispatch: () => Effect.succeed({ sequence: 0 }),
            streamDomainEvents: Stream.empty,
            subscribeDomainEvents: Effect.gen(function* () {
              const pubsub = yield* PubSub.unbounded<OrchestrationEvent>();
              return Stream.fromSubscription(yield* PubSub.subscribe(pubsub));
            }),
            ...options?.layers?.orchestrationEngine,
          }),
          Layer.mock(ThreadDeletionReactor)({
            start: () => Effect.void,
            drainThrough: () => Effect.void,
            ...options?.layers?.threadDeletionReactor,
          }),
        ),
      ),
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProjectionSnapshotQuery)({
            getCommandReadModel: () => Effect.succeed(makeDefaultOrchestrationReadModel()),
            getSnapshot: () => Effect.succeed(makeDefaultOrchestrationReadModel()),
            getShellSnapshot: () =>
              Effect.succeed({
                snapshotSequence: 0,
                projects: [],
                threads: [],
                updatedAt: new Date(0).toISOString(),
              }),
            getSnapshotSequence: () => Effect.succeed({ snapshotSequence: 0 }),
            getProjectShellById: () => Effect.succeed(Option.none()),
            getThreadShellById: () => Effect.succeed(Option.none()),
            getThreadDetailById: () => Effect.succeed(Option.none()),
            searchThreadMessages: () => Effect.succeed([]),
            getCounts: () => Effect.succeed({ projectCount: 0, threadCount: 0 }),
            getActiveProjectByWorkspaceRoot: () => Effect.succeed(Option.none()),
            getFirstActiveThreadIdByProjectId: () => Effect.succeed(Option.none()),
            getThreadCheckpointContext: () => Effect.succeed(Option.none()),
            // No shared thread list: shared row reads go to the (overridable) row read, and a
            // shell resume uses the event log.
            getSharedThreadShell: (threadId) =>
              (
                options?.layers?.projectionSnapshotQuery?.getThreadShellById ??
                (() => Effect.succeed(Option.none()))
              )(threadId),
            getShellChangesSince: () => Effect.succeed(Option.none()),
            ...options?.layers?.projectionSnapshotQuery,
          }),
          Layer.mock(StatisticsQuery)({
            getStatistics: () =>
              Effect.succeed({
                generatedAt: new Date(0).toISOString(),
                projects: [],
                models: [],
                dailyBuckets: [],
                worktrees: { created: 0, archived: 0, active: 0, openPrs: 0 },
                totals: {
                  inputTokens: 0,
                  outputTokens: 0,
                  cachedInputTokens: 0,
                  reasoningTokens: 0,
                  totalTokens: 0,
                  turns: 0,
                  activeMs: 0,
                  toolUses: 0,
                  filesChanged: 0,
                  additions: 0,
                  deletions: 0,
                  commits: 0,
                  pushes: 0,
                  threads: 0,
                  projects: 0,
                },
                tokenAttribution: "per-turn-delta",
                recentPullRequests: [],
              }),
            ...options?.layers?.statisticsQuery,
          }),
        ),
      ),
      Layer.provide(
        Layer.mock(ProjectionWorktreeRepository)({
          upsert: () => Effect.void,
          getById: () => Effect.succeed(Option.none()),
          listByProjectId: () => Effect.succeed([]),
          findByOrigin: () => Effect.succeed(null),
          findByWorkItem: () => Effect.succeed(null),
          findActiveByLinkedNumber: () => Effect.succeed([]),
          markArchived: () => Effect.void,
          markRestored: () => Effect.void,
          deleteById: () => Effect.void,
          setManualPosition: () => Effect.void,
          ...options?.layers?.projectionWorktreeRepository,
        }),
      ),
      Layer.provide(
        Layer.mock(CheckpointDiffQuery)({
          getTurnDiff: () =>
            Effect.succeed({
              threadId: defaultThreadId,
              fromTurnCount: 0,
              toTurnCount: 0,
              diff: "",
            }),
          getFullThreadDiff: () =>
            Effect.succeed({
              threadId: defaultThreadId,
              fromTurnCount: 0,
              toTurnCount: 0,
              diff: "",
            }),
          ...options?.layers?.checkpointDiffQuery,
        }),
      ),
    );

    const appLayer = servedRoutesLayer.pipe(
      Layer.provide(
        Layer.mock(BrowserTraceCollector)({
          record: () => Effect.void,
          ...options?.layers?.browserTraceCollector,
        }),
      ),
      Layer.provide(
        Layer.mock(ServerLifecycleEvents)({
          publish: (event) => Effect.succeed({ ...(event as any), sequence: 1 }),
          snapshot: Effect.succeed({ sequence: 0, events: [] }),
          stream: Stream.empty,
          ...options?.layers?.serverLifecycleEvents,
        }),
      ),
      Layer.provide(
        Layer.mock(ServerRuntimeStartup)({
          awaitCommandReady: Effect.void,
          markHttpServing: Effect.void,
          enqueueCommand: (effect) => effect,
          ...options?.layers?.serverRuntimeStartup,
        }),
      ),
      Layer.provide(
        Layer.mock(ServerEnvironment)({
          getEnvironmentId: Effect.succeed(testEnvironmentDescriptor.environmentId),
          getDescriptor: Effect.succeed(testEnvironmentDescriptor),
          ...options?.layers?.serverEnvironment,
        }),
      ),
      Layer.provide(
        Layer.mock(RepositoryIdentityResolver)({
          resolve: () => Effect.succeed(null),
          ...options?.layers?.repositoryIdentityResolver,
        }),
      ),
      Layer.provide(
        Layer.mock(Diagnostics)({
          recordTraceRecords: () => undefined,
          getSnapshot: () => Effect.succeed(makeDefaultDiagnosticsSnapshot()),
          ...options?.layers?.diagnostics,
        }),
      ),
      Layer.provide(
        Layer.succeed(ProjectAvatarStore, {
          write:
            options?.layers?.projectAvatarWrite ??
            (() => Effect.die("ProjectAvatarStore.write not implemented in test")),
          read: options?.layers?.projectAvatarRead ?? (() => Effect.succeed(null)),
          remove: () => Effect.void,
        }),
      ),
      options?.layers?.chatAttachmentUploads
        ? Layer.provide(Layer.succeed(ChatAttachmentUploads, options.layers.chatAttachmentUploads))
        : Layer.provideMerge(ChatAttachmentUploadsLive),
      options?.layers?.chatFolders
        ? Layer.provide(Layer.succeed(ChatFolders, options.layers.chatFolders))
        : Layer.provide(Layer.empty),
      options?.layers?.projectionProjectRepository
        ? Layer.provide(
            Layer.succeed(ProjectionProjectRepository, options.layers.projectionProjectRepository),
          )
        : Layer.provide(Layer.empty),
      Layer.provideMerge(
        Layer.mock(WorkspaceLifecycle)({ ...options?.layers?.workspaceLifecycle }),
      ),
      // Above the auth layer, so the runner sees session revocations.
      Layer.provide(
        options?.layers?.gitActionRunner
          ? Layer.succeed(GitActionRunner, options.layers.gitActionRunner)
          : GitActionRunnerLive,
      ),
      Layer.provideMerge(makeAuthTestLayer()),
      Layer.provideMerge(LocalDiagnosticsMetricsLive),
      Layer.provideMerge(AdvertisedEndpointRegistryLive),
      // Keep generic server tests off real SDKs and persistent boot ownership.
      Layer.provide(makeDeviceServiceLayer({ platform: "freebsd" })),
      Layer.provide(workspaceAndProjectServicesLayer),
      Layer.provideMerge(FetchHttpClient.layer),
      Layer.provide(layerConfig),
    );

    yield* Layer.build(appLayer);
    return config;
  });

const parseSessionCookieFromWsUrl = (
  wsUrl: string,
): { readonly cookie: string | null; readonly origin: string | null; readonly url: string } => {
  const next = new URL(wsUrl);
  const hashParams = new URLSearchParams(next.hash.startsWith("#") ? next.hash.slice(1) : "");
  const cookie = hashParams.get("cookie");
  const origin = hashParams.get("origin");
  next.hash = "";
  return {
    cookie,
    origin,
    url: next.toString(),
  };
};

const wsRpcProtocolLayer = (wsUrl: string) => {
  const { cookie, origin, url } = parseSessionCookieFromWsUrl(wsUrl);
  const webSocketConstructorLayer = Layer.succeed(
    Socket.WebSocketConstructor,
    (socketUrl, options) =>
      new NodeSocket.NodeWS.WebSocket(
        socketUrl,
        typeof options === "string" || Array.isArray(options) ? options : undefined,
        cookie || origin
          ? {
              headers: {
                ...(cookie ? { cookie } : {}),
                ...(origin ? { origin } : {}),
              },
            }
          : undefined,
      ) as unknown as globalThis.WebSocket,
  );

  return RpcClient.layerProtocolSocket().pipe(
    Layer.provide(Socket.layerWebSocket(url).pipe(Layer.provide(webSocketConstructorLayer))),
    Layer.provide(RpcSerialization.layerJson),
  );
};

// The whole API the node serves: the core group and every domain group.
const makeWsRpcClient = RpcClient.make(WsApplicationRpcGroup);
type WsRpcClient =
  typeof makeWsRpcClient extends Effect.Effect<infer Client, any, any> ? Client : never;

const withWsRpcClient = <A, E, R>(
  wsUrl: string,
  f: (client: WsRpcClient) => Effect.Effect<A, E, R>,
) => makeWsRpcClient.pipe(Effect.flatMap(f), Effect.provide(wsRpcProtocolLayer(wsUrl)));

/** What the server under test sends: its own contract knows every member (see `WsTestClient`). */
const knownMember = <A>(value: A): Exclude<A, UnknownUnionMember> => {
  if (isUnknownUnionMember(value)) {
    throw new Error(
      `The server sent ${value.tag} "${value.value}", which its contract does not know`,
    );
  }
  return value as Exclude<A, UnknownUnionMember>;
};

const makeWsMainRpcClient = RpcClient.make(WsHostedRpcGroup);

const withWsMainRpcClient = <A, E, R>(
  wsUrl: string,
  f: (
    client: typeof makeWsMainRpcClient extends Effect.Effect<infer Client, any, any>
      ? Client
      : never,
  ) => Effect.Effect<A, E, R>,
) => makeWsMainRpcClient.pipe(Effect.flatMap(f), Effect.provide(wsRpcProtocolLayer(wsUrl)));

const appendSessionCookieToWsUrl = (url: string, sessionCookieHeader: string) => {
  const isAbsoluteUrl = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(url);
  const next = new URL(url, "http://localhost");
  next.hash = `cookie=${encodeURIComponent(sessionCookieHeader)}`;
  return isAbsoluteUrl ? next.toString() : `${next.pathname}${next.search}${next.hash}`;
};

const appendOriginToWsUrl = (url: string, origin: string) => {
  const isAbsoluteUrl = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(url);
  const next = new URL(url, "http://localhost");
  const hashParams = new URLSearchParams(next.hash.startsWith("#") ? next.hash.slice(1) : "");
  hashParams.set("origin", origin);
  next.hash = hashParams.toString();
  return isAbsoluteUrl ? next.toString() : `${next.pathname}${next.search}${next.hash}`;
};

const getHttpServerUrl = (pathname = "") =>
  Effect.gen(function* () {
    const server = yield* HttpServer.HttpServer;
    const address = server.address as NetAddress.InetAddress;
    return `http://127.0.0.1:${address.port}${pathname}`;
  });

const readAuthFixtureJson = (response: Response, requestUrl: string) =>
  Effect.gen(function* () {
    const request = new URL(requestUrl);
    const received = new URL(response.url);
    const contentType = response.headers.get("content-type") ?? "";
    assert.include(
      contentType,
      "application/json",
      `Auth fixture POST ${request.origin}${request.pathname} received ${response.status} ${contentType} from ${received.origin}${received.pathname}; redirected=${response.redirected}`,
    );
    return yield* Effect.promise(() => response.json());
  });

const bootstrapBrowserSession = (
  credential = defaultDesktopBootstrapToken,
  options?: {
    readonly headers?: Record<string, string>;
  },
) =>
  Effect.gen(function* () {
    const bootstrapUrl = yield* getHttpServerUrl("/api/auth/bootstrap");
    const response = yield* Effect.promise(() =>
      fetch(bootstrapUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...options?.headers,
        },
        body: JSON.stringify({
          credential,
        }),
      }),
    );
    const body = (yield* readAuthFixtureJson(response, bootstrapUrl)) as {
      readonly authenticated: boolean;
      readonly sessionMethod: string;
      readonly expiresAt: string;
    };
    return {
      response,
      body,
      cookie: response.headers.get("set-cookie"),
    };
  });

const bootstrapBearerSession = (credential = defaultDesktopBootstrapToken) =>
  Effect.gen(function* () {
    const bootstrapUrl = yield* getHttpServerUrl("/api/auth/bootstrap/bearer");
    const response = yield* Effect.promise(() =>
      fetch(bootstrapUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          credential,
        }),
      }),
    );
    const body = (yield* readAuthFixtureJson(response, bootstrapUrl)) as {
      readonly authenticated: boolean;
      readonly sessionMethod: string;
      readonly expiresAt: string;
      readonly sessionToken?: string;
      readonly error?: string;
    };
    return {
      response,
      body,
    };
  });

const getAuthenticatedSessionCookieHeader = (credential = defaultDesktopBootstrapToken) =>
  Effect.gen(function* () {
    const { response, cookie } = yield* bootstrapBrowserSession(credential);
    if (!response.ok) {
      return yield* Effect.fail(
        new Error(`Expected bootstrap session response to succeed, got ${response.status}`),
      );
    }

    if (!cookie) {
      return yield* Effect.fail(new Error("Expected bootstrap session response to set a cookie."));
    }

    return cookie.split(";")[0] ?? cookie;
  });

const getAuthenticatedBearerSessionToken = (credential = defaultDesktopBootstrapToken) =>
  Effect.gen(function* () {
    const { response, body } = yield* bootstrapBearerSession(credential);
    if (!response.ok) {
      return yield* Effect.fail(
        new Error(`Expected bearer bootstrap response to succeed, got ${response.status}`),
      );
    }

    if (!body.sessionToken) {
      return yield* Effect.fail(
        new Error("Expected bearer bootstrap response to include a session token."),
      );
    }

    return body.sessionToken;
  });

const getAuthenticatedWebSocketToken = (credential = defaultDesktopBootstrapToken) =>
  getAuthenticatedSessionCookieHeader(credential).pipe(Effect.flatMap(getWebSocketTokenForCookie));

/** A websocket token of an existing browser session: several sockets of one client. */
const getWebSocketTokenForCookie = (cookie: string) =>
  Effect.gen(function* () {
    const wsTokenUrl = yield* getHttpServerUrl("/api/auth/ws-token");
    const response = yield* Effect.promise(() =>
      fetch(wsTokenUrl, {
        method: "POST",
        headers: {
          cookie,
        },
      }),
    );
    if (!response.ok) {
      return yield* Effect.fail(
        new Error(`Expected websocket token response to succeed, got ${response.status}`),
      );
    }
    const body = (yield* readAuthFixtureJson(response, wsTokenUrl)) as {
      readonly token?: string;
    };
    if (!body.token) {
      return yield* Effect.fail(new Error("Expected websocket token response to include a token."));
    }
    return body.token;
  });

const extractSessionTokenFromSetCookie = (cookieHeader: string): string => {
  const [nameValue] = cookieHeader.split(";", 1);
  const token = nameValue?.split("=", 2)[1];
  if (!token) {
    throw new Error("Expected session cookie header to contain a token value.");
  }
  return token;
};

const splitHeaderTokens = (value: string | null) =>
  (value ?? "")
    .split(",")
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
    .toSorted();

/** The `/ws` URL of a socket authenticated as the browser session `cookie`. */
const getWsServerUrlForCookie = (cookie: string) =>
  Effect.gen(function* () {
    const next = new URL(yield* getWsServerUrl("/ws", { authenticated: false }));
    next.searchParams.set("wsToken", yield* getWebSocketTokenForCookie(cookie));
    return next.toString();
  });

const getWsServerUrl = (
  pathname = "",
  options?: { authenticated?: boolean; credential?: string },
) =>
  Effect.gen(function* () {
    const server = yield* HttpServer.HttpServer;
    const address = server.address as NetAddress.InetAddress;
    const baseUrl = `ws://127.0.0.1:${address.port}${pathname}`;
    if (options?.authenticated === false) {
      return baseUrl;
    }
    const next = new URL(baseUrl);
    next.searchParams.set("wsToken", yield* getAuthenticatedWebSocketToken(options?.credential));
    return next.toString();
  });

it.layer(NodeServices.layer)("server router seam", (it) => {
  it.effect("loads draft preferences without interrupting diagnostics or shell subscriptions", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        layers: {
          projectionSnapshotQuery: {
            getProjectShellById: () =>
              Effect.succeed(Option.some(makeDefaultOrchestrationReadModel().projects[0]!)),
          },
        },
      });
      const wsUrl = yield* getWsServerUrl("/ws");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          Effect.gen(function* () {
            const shell = yield* client[ORCHESTRATION_WS_METHODS.subscribeShell]({}).pipe(
              Stream.take(1),
              Stream.runCollect,
              Effect.forkScoped,
            );
            const preferences = yield* client[WS_METHODS.serverGetProjectPreferences]({});
            assert.isDefined(preferences.initialModelSelection);
            const projectPreferences = yield* client[WS_METHODS.serverGetProjectPreferences]({
              projectId: defaultProjectId,
            });
            assert.equal(projectPreferences.initialModelSelection.source, "legacy-project");
            const diagnostics = yield* client[WS_METHODS.serverGetDiagnosticsSnapshot]({});
            assert.isDefined(diagnostics);
            assert.lengthOf(yield* Fiber.join(shell), 1);
          }),
        ),
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
  it.effect("asks browsers for no spans when nothing consumes them", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();
      const wsUrl = yield* getWsServerUrl("/ws");
      const config = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) => client[WS_METHODS.serverGetConfig]({})),
      );
      assert.equal(config.observability.otlpTracesEnabled, false);
      assert.equal(config.observability.browserTracesEnabled, false);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
  it.effect("serves device control RPCs on the main socket", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();
      const wsUrl = yield* getWsServerUrl("/ws");
      const failure = yield* Effect.scoped(
        withWsMainRpcClient(wsUrl, (client) =>
          Effect.gen(function* () {
            // Application and device RPCs share one connection.
            yield* client[WS_METHODS.serverGetProjectPreferences]({});
            return yield* Effect.flip(client[DEVICE_WS_METHODS.read]({ type: "list", input: {} }));
          }),
        ),
      );
      // The test host is an unsupported platform: the device handler answered
      // with its own typed error rather than "Unknown request tag".
      assert.equal(failure._tag, "DeviceRpcError");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
  it.effect("classifies static cache-control headers", () =>
    Effect.sync(() => {
      assert.equal(resolveStaticCacheControl("index.html"), "no-cache");
      assert.equal(
        resolveStaticCacheControl("assets/index-CkG8a2ff.js"),
        "public, max-age=31536000, immutable",
      );
      assert.equal(resolveStaticCacheControl("favicon.svg"), "no-cache");
    }),
  );

  it.effect("serves static index content for GET / when staticDir is configured", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const staticDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-router-static-",
      });
      const indexPath = path.join(staticDir, "index.html");
      yield* fileSystem.writeFileString(indexPath, "<html>router-static-ok</html>");

      yield* buildAppUnderTest({ config: { staticDir } });

      const response = yield* HttpClient.get("/");
      assert.equal(response.status, 200);
      assert.equal(response.headers["cache-control"], "no-cache");
      assert.include(yield* response.text, "router-static-ok");
      const etag = response.headers.etag;
      assert.isDefined(etag);
      const cached = yield* HttpClient.get("/", { headers: { "if-none-match": etag! } });
      assert.equal(cached.status, 304);
      assert.equal(cached.headers.etag, etag);
      assert.equal(yield* cached.text, "");
      yield* fileSystem.writeFileString(indexPath, "<html>updated router content</html>");
      const updated = yield* HttpClient.get("/", { headers: { "if-none-match": etag! } });
      assert.equal(updated.status, 200);
      assert.notEqual(updated.headers.etag, etag);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves the HTML render frame document with its own sandboxing policy", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const staticDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-router-static-frame-",
      });
      yield* fileSystem.writeFileString(path.join(staticDir, "index.html"), "<html></html>");
      yield* fileSystem.writeFileString(
        path.join(staticDir, HTML_RENDER_FRAME_FILE),
        "<!doctype html><script>frame()</script>",
      );

      yield* buildAppUnderTest({ config: { staticDir } });

      const frame = yield* HttpClient.get(HTML_RENDER_FRAME_PATH);
      assert.equal(frame.status, 200);
      assert.equal(
        frame.headers["content-security-policy"],
        HTML_RENDER_FRAME_CONTENT_SECURITY_POLICY,
      );
      assert.equal(yield* frame.text, "<!doctype html><script>frame()</script>");
      // The app itself keeps no such policy.
      const index = yield* HttpClient.get("/");
      assert.isUndefined(index.headers["content-security-policy"]);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves hashed static assets with immutable cache headers", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const staticDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-router-static-",
      });
      const assetsDir = path.join(staticDir, "assets");
      yield* fileSystem.makeDirectory(assetsDir);
      yield* fileSystem.writeFileString(path.join(staticDir, "index.html"), "<html></html>");
      yield* fileSystem.writeFileString(path.join(assetsDir, "index-CkG8a2ff.js"), "ok");

      yield* buildAppUnderTest({ config: { staticDir } });

      const response = yield* HttpClient.get("/assets/index-CkG8a2ff.js");
      assert.equal(response.status, 200);
      assert.equal(response.headers["cache-control"], "public, max-age=31536000, immutable");
      assert.equal(yield* response.text, "ok");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves precompressed static siblings by Accept-Encoding", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const staticDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-router-static-precompressed-",
      });
      const assetsDir = path.join(staticDir, "assets");
      yield* fileSystem.makeDirectory(assetsDir);
      const source = "export const shell = 'precompressed';\n".repeat(64);
      const assetPath = path.join(assetsDir, "main-CkG8a2ff.js");
      yield* fileSystem.writeFileString(path.join(staticDir, "index.html"), "<html></html>");
      yield* fileSystem.writeFileString(assetPath, source);
      yield* fileSystem.writeFile(`${assetPath}.br`, brotliCompressSync(source));
      yield* fileSystem.writeFile(`${assetPath}.gz`, gzipSync(source));

      // Desktop backends serve their loopback renderer identity bytes.
      yield* buildAppUnderTest({ config: { staticDir, mode: "web" } });
      const url = yield* getHttpServerUrl("/assets/main-CkG8a2ff.js");
      // node:http never decodes, so the test sees exactly what was sent.
      const request = (headers: Record<string, string>) =>
        Effect.promise(
          () =>
            new Promise<{
              readonly status: number;
              readonly headers: NodeHttp.IncomingHttpHeaders;
              readonly body: Buffer;
            }>((resolve, reject) => {
              NodeHttp.get(url, { headers, agent: false }, (response) => {
                const chunks: Array<Buffer> = [];
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () =>
                  resolve({
                    status: response.statusCode ?? 0,
                    headers: response.headers,
                    body: Buffer.concat(chunks),
                  }),
                );
              }).on("error", reject);
            }),
        );

      const brotli = yield* request({ "accept-encoding": "gzip, deflate, br" });
      assert.equal(brotli.status, 200);
      assert.equal(brotli.headers["content-encoding"], "br");
      assert.equal(brotli.headers.vary, "Accept-Encoding");
      assert.equal(brotli.headers["content-type"], "text/javascript; charset=utf-8");
      assert.equal(brotli.headers["cache-control"], "public, max-age=31536000, immutable");
      assert.deepEqual(brotli.body, brotliCompressSync(source));
      assert.match(brotli.headers.etag ?? "", /-br"$/);

      const gzip = yield* request({ "accept-encoding": "gzip" });
      assert.equal(gzip.headers["content-encoding"], "gzip");
      assert.deepEqual(gzip.body, gzipSync(source));
      assert.notEqual(gzip.headers.etag, brotli.headers.etag);

      const identity = yield* request({});
      assert.isUndefined(identity.headers["content-encoding"]);
      assert.equal(identity.headers.vary, "Accept-Encoding");
      assert.equal(identity.body.toString("utf8"), source);

      const revalidated = yield* request({
        "accept-encoding": "br",
        "if-none-match": brotli.headers.etag!,
      });
      assert.equal(revalidated.status, 304);
      assert.isUndefined(revalidated.headers["content-encoding"]);
      assert.equal(revalidated.headers.etag, brotli.headers.etag);

      // A stale identity validator does not revalidate the encoded variant.
      const mismatched = yield* request({
        "accept-encoding": "br",
        "if-none-match": identity.headers.etag!,
      });
      assert.equal(mismatched.status, 200);
      assert.equal(mismatched.headers["content-encoding"], "br");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves gzip-only build siblings to clients that also accept brotli", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const staticDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-router-static-gzip-only-",
      });
      const assetsDir = path.join(staticDir, "assets");
      yield* fileSystem.makeDirectory(assetsDir);
      yield* fileSystem.writeFileString(path.join(staticDir, "index.html"), "<html></html>");
      // The web build writes only `.gz` siblings by default, for scripts and
      // for pdf.js fonts and character maps alike.
      const script = "export const shell = 'gzip-only';\n".repeat(64);
      const font = Buffer.alloc(4096, 7);
      const scriptPath = path.join(assetsDir, "main-Gz1pOnly.js");
      const fontPath = path.join(assetsDir, "LiberationSans-Regular-cbskN6YR.ttf");
      yield* fileSystem.writeFileString(scriptPath, script);
      yield* fileSystem.writeFile(`${scriptPath}.gz`, gzipSync(script));
      yield* fileSystem.writeFile(fontPath, font);
      yield* fileSystem.writeFile(`${fontPath}.gz`, gzipSync(font));

      yield* buildAppUnderTest({ config: { staticDir, mode: "web" } });
      const request = (pathname: string, headers: Record<string, string>) =>
        Effect.gen(function* () {
          const url = yield* getHttpServerUrl(pathname);
          return yield* Effect.promise(
            () =>
              new Promise<{
                readonly status: number;
                readonly headers: NodeHttp.IncomingHttpHeaders;
                readonly body: Buffer;
              }>((resolve, reject) => {
                NodeHttp.get(url, { headers, agent: false }, (response) => {
                  const chunks: Array<Buffer> = [];
                  response.on("data", (chunk: Buffer) => chunks.push(chunk));
                  response.on("end", () =>
                    resolve({
                      status: response.statusCode ?? 0,
                      headers: response.headers,
                      body: Buffer.concat(chunks),
                    }),
                  );
                }).on("error", reject);
              }),
          );
        });

      const browser = { "accept-encoding": "gzip, deflate, br, zstd" };
      const scriptResponse = yield* request("/assets/main-Gz1pOnly.js", browser);
      assert.equal(scriptResponse.status, 200);
      assert.equal(scriptResponse.headers["content-encoding"], "gzip");
      assert.equal(scriptResponse.headers.vary, "Accept-Encoding");
      assert.equal(scriptResponse.headers["content-type"], "text/javascript; charset=utf-8");
      assert.match(scriptResponse.headers.etag ?? "", /-gzip"$/);
      assert.deepEqual(scriptResponse.body, gzipSync(script));

      const fontResponse = yield* request("/assets/LiberationSans-Regular-cbskN6YR.ttf", browser);
      assert.equal(fontResponse.status, 200);
      assert.equal(fontResponse.headers["content-encoding"], "gzip");
      assert.equal(fontResponse.headers.vary, "Accept-Encoding");
      assert.deepEqual(fontResponse.body, gzipSync(font));

      const brotliOnly = yield* request("/assets/main-Gz1pOnly.js", { "accept-encoding": "br" });
      assert.isUndefined(brotliOnly.headers["content-encoding"]);
      assert.equal(brotliOnly.headers.vary, "Accept-Encoding");
      assert.equal(brotliOnly.body.toString("utf8"), script);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves the desktop's loopback renderer uncompressed", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const staticDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-router-static-desktop-",
      });
      const indexPath = path.join(staticDir, "index.html");
      yield* fileSystem.writeFileString(indexPath, "<html>desktop</html>");
      yield* fileSystem.writeFile(`${indexPath}.br`, brotliCompressSync("<html>desktop</html>"));

      yield* buildAppUnderTest({ config: { staticDir, mode: "desktop" } });

      const response = yield* HttpClient.get("/", { headers: { "accept-encoding": "br" } });
      assert.equal(response.status, 200);
      assert.isUndefined(response.headers["content-encoding"]);
      assert.equal(yield* response.text, "<html>desktop</html>");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("falls back to identity when no compressed sibling exists", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const staticDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-router-static-identity-",
      });
      yield* fileSystem.writeFileString(path.join(staticDir, "index.html"), "<html>shell</html>");

      yield* buildAppUnderTest({ config: { staticDir, mode: "web" } });

      const response = yield* HttpClient.get("/", { headers: { "accept-encoding": "br, gzip" } });
      assert.equal(response.status, 200);
      assert.isUndefined(response.headers["content-encoding"]);
      assert.equal(yield* response.text, "<html>shell</html>");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("redirects to dev URL when configured", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        config: { devUrl: new URL("http://127.0.0.1:5173") },
      });

      const url = yield* getHttpServerUrl("/foo/bar?token=test-token");
      const response = yield* Effect.promise(() => fetch(url, { redirect: "manual" }));

      assert.equal(response.status, 302);
      assert.equal(
        response.headers.get("location"),
        "http://127.0.0.1:5173/foo/bar?token=test-token",
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves project favicon requests before the dev URL redirect", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const projectDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-router-project-favicon-",
      });
      yield* fileSystem.writeFileString(
        path.join(projectDir, "favicon.svg"),
        "<svg>router-project-favicon</svg>",
      );

      yield* buildAppUnderTest({
        config: { devUrl: new URL("http://127.0.0.1:5173") },
      });

      const cookie = yield* getAuthenticatedSessionCookieHeader();
      const response = yield* HttpClient.get(
        `/api/project-favicon?cwd=${encodeURIComponent(projectDir)}`,
        { headers: { cookie } },
      );

      assert.equal(response.status, 200);
      assert.equal(response.headers["cache-control"], "private, max-age=3600");
      assert.equal(response.headers["x-content-type-options"], "nosniff");
      assert.include(response.headers["content-security-policy"] ?? "", "sandbox");
      assert.equal(yield* response.text, "<svg>router-project-favicon</svg>");
      const etag = response.headers["etag"];
      assert.isString(etag);
      const revalidated = yield* HttpClient.get(
        `/api/project-favicon?cwd=${encodeURIComponent(projectDir)}`,
        { headers: { cookie, "if-none-match": etag! } },
      );
      assert.equal(revalidated.status, 304);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves the fallback project favicon when no icon exists", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const projectDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-router-project-favicon-fallback-",
      });

      yield* buildAppUnderTest({
        config: { devUrl: new URL("http://127.0.0.1:5173") },
      });

      const response = yield* HttpClient.get(
        `/api/project-favicon?cwd=${encodeURIComponent(projectDir)}`,
        {
          headers: {
            cookie: yield* getAuthenticatedSessionCookieHeader(),
          },
        },
      );

      assert.equal(response.status, 200);
      assert.equal(response.headers["cache-control"], "private, max-age=3600");
      assert.equal(response.headers["x-content-type-options"], "nosniff");
      assert.include(response.headers["content-security-policy"] ?? "", "sandbox");
      assert.include(yield* response.text, 'data-fallback="project-favicon"');
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves an uncacheable fallback when the project favicon read did not finish", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        config: { devUrl: new URL("http://127.0.0.1:5173") },
        layers: {
          projectFaviconResolver: {
            readIcon: (cwd) => Effect.fail(new ProjectFaviconUnavailable({ cwd })),
          },
        },
      });

      const response = yield* HttpClient.get(
        `/api/project-favicon?cwd=${encodeURIComponent("/stalled/project")}`,
        {
          headers: {
            cookie: yield* getAuthenticatedSessionCookieHeader(),
          },
        },
      );

      assert.equal(response.status, 200);
      assert.equal(response.headers["cache-control"], "no-store");
      assert.include(yield* response.text, 'data-fallback="project-favicon"');
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves the public environment descriptor without requiring auth", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const url = yield* getHttpServerUrl("/.well-known/ryco/environment");
      const response = yield* Effect.promise(() => fetch(url));
      const body = (yield* Effect.promise(() =>
        response.json(),
      )) as typeof testEnvironmentDescriptor;

      assert.equal(response.status, 200);
      assert.deepEqual(body, testEnvironmentDescriptor);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("reports unauthenticated session state without requiring auth", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const url = yield* getHttpServerUrl("/api/auth/session");
      const response = yield* Effect.promise(() => fetch(url));
      const body = (yield* Effect.promise(() => response.json())) as {
        readonly authenticated: boolean;
        readonly auth: {
          readonly policy: string;
          readonly bootstrapMethods: ReadonlyArray<string>;
          readonly sessionMethods: ReadonlyArray<string>;
          readonly sessionCookieName: string;
        };
      };

      assert.equal(response.status, 200);
      assert.equal(body.authenticated, false);
      assert.equal(body.auth.policy, "desktop-managed-local");
      assert.deepEqual(body.auth.bootstrapMethods, ["desktop-bootstrap"]);
      assert.deepEqual(body.auth.sessionMethods, [
        "browser-session-cookie",
        "bearer-session-token",
      ]);
      assert.isTrue(body.auth.sessionCookieName.startsWith("ryco_session_"));
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("bootstraps a browser session and authenticates the session endpoint via cookie", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const {
        response: bootstrapResponse,
        body: bootstrapBody,
        cookie: setCookie,
      } = yield* bootstrapBrowserSession();

      assert.equal(bootstrapResponse.status, 200);
      assert.equal(bootstrapBody.authenticated, true);
      assert.equal(bootstrapBody.sessionMethod, "browser-session-cookie");
      assert.isUndefined((bootstrapBody as { readonly sessionToken?: string }).sessionToken);
      assert.isDefined(setCookie);

      const sessionUrl = yield* getHttpServerUrl("/api/auth/session");
      const sessionResponse = yield* Effect.promise(() =>
        fetch(sessionUrl, {
          headers: {
            cookie: setCookie?.split(";")[0] ?? "",
          },
        }),
      );
      const sessionBody = (yield* Effect.promise(() => sessionResponse.json())) as {
        readonly authenticated: boolean;
        readonly sessionMethod?: string;
      };

      assert.equal(sessionResponse.status, 200);
      assert.equal(sessionBody.authenticated, true);
      assert.equal(sessionBody.sessionMethod, "browser-session-cookie");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "bootstraps a bearer session and authenticates the session endpoint via authorization header",
    () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest();

        const { response: bootstrapResponse, body: bootstrapBody } =
          yield* bootstrapBearerSession();

        assert.equal(bootstrapResponse.status, 200);
        assert.equal(bootstrapBody.authenticated, true);
        assert.equal(bootstrapBody.sessionMethod, "bearer-session-token");
        assert.equal(typeof bootstrapBody.sessionToken, "string");
        assert.isTrue((bootstrapBody.sessionToken?.length ?? 0) > 0);

        const sessionUrl = yield* getHttpServerUrl("/api/auth/session");
        const sessionResponse = yield* Effect.promise(() =>
          fetch(sessionUrl, {
            headers: {
              authorization: `Bearer ${bootstrapBody.sessionToken ?? ""}`,
            },
          }),
        );
        const sessionBody = (yield* Effect.promise(() => sessionResponse.json())) as {
          readonly authenticated: boolean;
          readonly sessionMethod?: string;
        };

        assert.equal(sessionResponse.status, 200);
        assert.equal(sessionBody.authenticated, true);
        assert.equal(sessionBody.sessionMethod, "bearer-session-token");
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("keeps Hub status and enrollment controls on the authenticated local listener", () =>
    Effect.gen(function* () {
      let enrollCalls = 0;
      let cancelCalls = 0;
      const status = {
        state: "awaiting_approval" as const,
        transitionedAt: "1970-01-01T00:00:00.000Z",
        activeChannels: 0,
        queuedBytes: 0,
      };
      yield* buildAppUnderTest({
        layers: {
          hubConnector: {
            status: () => status,
            enroll: async () => {
              enrollCalls += 1;
              return {
                status,
                deviceCode: "ABCD-EFGH",
                fingerprint: `SHA256:${"A".repeat(43)}`,
                label: "Test Node",
                platformOs: "darwin" as const,
                platformArch: "arm64" as const,
                clientVersion: "0.0.0",
                algorithm: "ed25519" as const,
                expiresAt: "1970-01-01T00:10:00.000Z",
                pollIntervalMs: 5_000,
              };
            },
            identitySummary: async () => ({ enrolled: "none" as const }),
            leave: async () => ({
              state: "disabled" as const,
              transitionedAt: "1970-01-01T00:00:00.000Z",
              activeChannels: 0,
              queuedBytes: 0,
            }),
            readEnrollment: async () => null,
            cancelEnrollment: async () => {
              cancelCalls += 1;
              return { ...status, state: "enrolling" as const };
            },
          },
        },
      });

      const statusUrl = yield* getHttpServerUrl("/api/hub/status");
      const enrollmentUrl = yield* getHttpServerUrl("/api/hub/enrollment");
      const cancellationUrl = yield* getHttpServerUrl("/api/hub/enrollment/cancel");
      const unauthorized = yield* Effect.promise(() => fetch(statusUrl));
      assert.equal(unauthorized.status, 401);

      const bearerToken = yield* getAuthenticatedBearerSessionToken();
      const authorization = `Bearer ${bearerToken}`;
      const statusResponse = yield* Effect.promise(() =>
        fetch(statusUrl, {
          headers: { authorization },
        }),
      );
      assert.equal(statusResponse.status, 200);
      assert.deepEqual(yield* Effect.promise(() => statusResponse.json()), status);

      const enrollmentResponse = yield* Effect.promise(() =>
        fetch(enrollmentUrl, {
          method: "POST",
          headers: { authorization },
        }),
      );
      const enrollmentBody = (yield* Effect.promise(() => enrollmentResponse.json())) as {
        readonly deviceCode?: string;
        readonly fingerprint?: string;
      };
      assert.equal(enrollmentResponse.status, 201);
      assert.equal(enrollmentBody.deviceCode, "ABCD-EFGH");
      assert.equal(enrollmentBody.fingerprint, `SHA256:${"A".repeat(43)}`);
      assert.notProperty(enrollmentBody, "publicKey");
      assert.notProperty(enrollmentBody, "pollingSecret");
      assert.equal(enrollCalls, 1);

      const cancelResponse = yield* Effect.promise(() =>
        fetch(cancellationUrl, {
          method: "POST",
          headers: { authorization },
        }),
      );
      assert.equal(cancelResponse.status, 200);
      assert.equal(cancelCalls, 1);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("issues short-lived websocket tokens for authenticated bearer sessions", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const bearerToken = yield* getAuthenticatedBearerSessionToken();
      const wsTokenUrl = yield* getHttpServerUrl("/api/auth/ws-token");
      const wsTokenResponse = yield* Effect.promise(() =>
        fetch(wsTokenUrl, {
          method: "POST",
          headers: {
            authorization: `Bearer ${bearerToken}`,
          },
        }),
      );
      const wsTokenBody = (yield* Effect.promise(() => wsTokenResponse.json())) as {
        readonly token: string;
        readonly expiresAt: string;
      };

      assert.equal(wsTokenResponse.status, 200);
      assert.equal(typeof wsTokenBody.token, "string");
      assert.isTrue(wsTokenBody.token.length > 0);
      assert.equal(typeof wsTokenBody.expiresAt, "string");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves bearer rotation only to a request carrying its bearer", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const bearerToken = yield* getAuthenticatedBearerSessionToken();
      const rotateUrl = yield* getHttpServerUrl("/api/auth/bearer/rotate");
      const rotate = (headers: Record<string, string>) =>
        Effect.promise(async () => {
          const response = await fetch(rotateUrl, { method: "POST", headers });
          return {
            response,
            body: (await response.json()) as { readonly error?: string },
          };
        });

      // A pairing made a moment ago has nothing to renew yet; the route answers
      // cross-origin callers like the other remote auth routes.
      const fresh = yield* rotate({
        origin: "http://192.168.86.35:3773",
        authorization: `Bearer ${bearerToken}`,
      });
      assert.equal(fresh.response.status, 409);
      assert.equal(fresh.response.headers.get("access-control-allow-origin"), "*");
      assert.equal(fresh.body.error, "This session was renewed recently.");

      const anonymous = yield* rotate({ origin: "http://192.168.86.35:3773" });
      assert.equal(anonymous.response.status, 401);
      assert.equal(anonymous.body.error, "A bearer session is required.");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "responds to remote auth websocket-token preflight requests with authorization CORS headers",
    () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest();

        const wsTokenUrl = yield* getHttpServerUrl("/api/auth/ws-token");
        const response = yield* Effect.promise(() =>
          fetch(wsTokenUrl, {
            method: "OPTIONS",
            headers: {
              origin: "http://192.168.86.35:3773",
              "access-control-request-method": "POST",
              "access-control-request-headers": "authorization",
            },
          }),
        );

        assert.equal(response.status, 204);
        assert.equal(response.headers.get("access-control-allow-origin"), "*");
        assert.deepEqual(splitHeaderTokens(response.headers.get("access-control-allow-methods")), [
          "GET",
          "OPTIONS",
          "POST",
        ]);
        assert.deepEqual(splitHeaderTokens(response.headers.get("access-control-allow-headers")), [
          "authorization",
          "b3",
          "content-type",
          "traceparent",
        ]);
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("includes CORS headers on remote websocket-token auth failures", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const wsTokenUrl = yield* getHttpServerUrl("/api/auth/ws-token");
      const response = yield* Effect.promise(() =>
        fetch(wsTokenUrl, {
          method: "POST",
          headers: {
            origin: "http://192.168.86.35:3773",
          },
        }),
      );
      const body = (yield* Effect.promise(() => response.json())) as {
        readonly error?: string;
      };

      assert.equal(response.status, 401);
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
      assert.equal(body.error, "Authentication required.");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("issues authenticated one-time pairing credentials for additional clients", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const response = yield* HttpClient.post("/api/auth/pairing-token", {
        headers: {
          cookie: yield* getAuthenticatedSessionCookieHeader(),
        },
      });
      const body = (yield* response.json) as {
        readonly credential: string;
        readonly expiresAt: string;
      };

      assert.equal(response.status, 200);
      assert.equal(typeof body.credential, "string");
      assert.isTrue(body.credential.length > 0);
      assert.equal(typeof body.expiresAt, "string");

      const bootstrapResult = yield* bootstrapBrowserSession(body.credential);
      assert.equal(bootstrapResult.response.status, 200);

      const reusedResult = yield* bootstrapBrowserSession(body.credential);
      assert.equal(reusedResult.response.status, 401);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("rejects unauthenticated pairing credential requests", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const response = yield* HttpClient.post("/api/auth/pairing-token");
      assert.equal(response.status, 401);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("lists and revokes pairing links for owner sessions", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        config: {
          host: "0.0.0.0",
        },
      });

      const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
      const createdResponse = yield* HttpClient.post("/api/auth/pairing-token", {
        headers: {
          cookie: ownerCookie,
        },
      });
      const createdBody = (yield* createdResponse.json) as {
        readonly id: string;
        readonly credential: string;
      };

      const listResponse = yield* HttpClient.get("/api/auth/pairing-links", {
        headers: {
          cookie: ownerCookie,
        },
      });
      const listedLinks = (yield* listResponse.json) as ReadonlyArray<{
        readonly id: string;
        readonly credential: string;
      }>;

      const revokeUrl = yield* getHttpServerUrl("/api/auth/pairing-links/revoke");
      const revokeResponse = yield* Effect.promise(() =>
        fetch(revokeUrl, {
          method: "POST",
          headers: {
            cookie: ownerCookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({ id: createdBody.id }),
        }),
      );
      const revokedBootstrap = yield* bootstrapBrowserSession(createdBody.credential);

      assert.equal(createdResponse.status, 200);
      assert.equal(listResponse.status, 200);
      assert.isTrue(listedLinks.some((entry) => entry.id === createdBody.id));
      assert.equal(revokeResponse.status, 200);
      assert.equal(revokedBootstrap.response.status, 401);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("rejects pairing credential requests from non-owner paired sessions", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        config: {
          host: "0.0.0.0",
        },
      });

      const ownerResponse = yield* HttpClient.post("/api/auth/pairing-token", {
        headers: {
          cookie: yield* getAuthenticatedSessionCookieHeader(),
        },
      });
      const ownerBody = (yield* ownerResponse.json) as {
        readonly credential: string;
      };
      assert.equal(ownerResponse.status, 200);

      const pairedSessionCookie = yield* getAuthenticatedSessionCookieHeader(ownerBody.credential);
      const pairedResponse = yield* HttpClient.post("/api/auth/pairing-token", {
        headers: {
          cookie: pairedSessionCookie,
        },
      });
      const pairedBody = (yield* pairedResponse.json) as {
        readonly error: string;
      };

      assert.equal(pairedResponse.status, 403);
      assert.equal(pairedBody.error, "Only owner sessions can create pairing credentials.");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("lists paired clients and revokes other sessions while keeping the owner", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        config: {
          host: "0.0.0.0",
        },
      });

      const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
      const pairingTokenUrl = yield* getHttpServerUrl("/api/auth/pairing-token");
      const ownerPairingResponse = yield* Effect.promise(() =>
        fetch(pairingTokenUrl, {
          method: "POST",
          headers: {
            cookie: ownerCookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            label: "Julius iPhone",
          }),
        }),
      );
      const ownerPairingBody = (yield* Effect.promise(() => ownerPairingResponse.json())) as {
        readonly credential: string;
        readonly label?: string;
      };
      assert.equal(ownerPairingResponse.status, 200);
      const pairedSessionBootstrap = yield* bootstrapBrowserSession(ownerPairingBody.credential, {
        headers: {
          "user-agent":
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
        },
      });
      const pairedSessionCookie = pairedSessionBootstrap.cookie?.split(";")[0];
      assert.isDefined(pairedSessionCookie);

      const pairedSessionCookieHeader = pairedSessionCookie ?? "";
      const listClientsUrl = yield* getHttpServerUrl("/api/auth/clients");
      const listBeforeResponse = yield* Effect.promise(() =>
        fetch(listClientsUrl, {
          headers: {
            cookie: ownerCookie,
          },
        }),
      );
      const clientsBefore = (yield* Effect.promise(() =>
        listBeforeResponse.json(),
      )) as ReadonlyArray<{
        readonly sessionId: string;
        readonly current: boolean;
        readonly client: {
          readonly label?: string;
          readonly deviceType: string;
          readonly ipAddress?: string;
          readonly os?: string;
          readonly browser?: string;
        };
      }>;
      const pairedClientBefore = clientsBefore.find((entry) => !entry.current);
      const pairedSessionId = clientsBefore.find((entry) => !entry.current)?.sessionId;

      const revokeOthersResponse = yield* HttpClient.post("/api/auth/clients/revoke-others", {
        headers: {
          cookie: ownerCookie,
        },
      });
      const revokeOthersBody = (yield* revokeOthersResponse.json) as {
        readonly revokedCount: number;
      };

      const listAfterResponse = yield* HttpClient.get("/api/auth/clients", {
        headers: {
          cookie: ownerCookie,
        },
      });
      const clientsAfter = (yield* listAfterResponse.json) as ReadonlyArray<{
        readonly sessionId: string;
        readonly current: boolean;
      }>;

      const pairedClientPairingResponse = yield* HttpClient.post("/api/auth/pairing-token", {
        headers: {
          cookie: pairedSessionCookieHeader,
        },
      });
      const pairedClientPairingBody = (yield* pairedClientPairingResponse.json) as {
        readonly error: string;
      };

      assert.equal(listBeforeResponse.status, 200);
      assert.equal(ownerPairingBody.label, "Julius iPhone");
      assert.lengthOf(clientsBefore, 2);
      assert.isDefined(pairedSessionId);
      assert.isDefined(pairedClientBefore);
      assert.deepInclude(pairedClientBefore?.client, {
        label: "Julius iPhone",
        deviceType: "mobile",
        os: "iOS",
        browser: "Safari",
        ipAddress: "127.0.0.1",
      });
      assert.equal(revokeOthersResponse.status, 200);
      assert.equal(revokeOthersBody.revokedCount, 1);
      assert.equal(listAfterResponse.status, 200);
      assert.lengthOf(clientsAfter, 1);
      assert.equal(clientsAfter[0]?.current, true);
      assert.equal(pairedClientPairingResponse.status, 401);
      assert.equal(pairedClientPairingBody.error, "Unauthorized request.");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("lets only operator sessions watch node browser tabs", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({ config: { host: "0.0.0.0" } });
      const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
      const pairingResponse = yield* HttpClient.post("/api/auth/pairing-token", {
        headers: { cookie: ownerCookie },
      });
      const pairingBody = (yield* pairingResponse.json) as { readonly credential: string };
      const pairedCookie = yield* getAuthenticatedSessionCookieHeader(pairingBody.credential);
      const frameUrl = (socketUrl: string) => {
        const url = new URL(socketUrl);
        url.pathname = NODE_BROWSER_FRAME_WS_PATH;
        url.searchParams.set("tab", "no-such-tab");
        return url.toString();
      };
      const closeCode = (url: string) =>
        Effect.promise(
          () =>
            new Promise<number>((resolve) => {
              const socket = new NodeSocket.NodeWS.WebSocket(url);
              socket.once("close", (code) => resolve(code));
              socket.once("error", () => undefined);
            }),
        );
      // A paired client is a viewer: the socket opens, then closes with the role refusal.
      assert.equal(
        yield* closeCode(frameUrl(yield* getWsServerUrlForCookie(pairedCookie))),
        NODE_BROWSER_FRAME_CLOSE.forbidden,
      );
      // The owner passes the role check; this app runs no node browser.
      assert.equal(
        yield* closeCode(frameUrl(yield* getWsServerUrlForCookie(ownerCookie))),
        NODE_BROWSER_FRAME_CLOSE.unavailable,
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  {
    // Preview tunnel. A dev server on the node's loopback: plain HTTP, and an upgrade that echoes.
    const startDevServer = Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<NodeHttp.Server>((resolve) => {
            const server = NodeHttp.createServer((request, response) => {
              response.writeHead(200, { "content-type": "text/plain" });
              response.end(`dev page for ${request.headers.host ?? "?"}`);
            });
            server.on("upgrade", (_request, socket) => {
              // Upgraded sockets are half-open by default: end ours when the tunnel ends its side.
              socket.on("end", () => socket.end());
              socket.write(
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
              );
              socket.on("data", (chunk) => socket.write(chunk));
            });
            server.listen(0, "127.0.0.1", () => resolve(server));
          }),
      ),
      (server) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              server.close(() => resolve());
              server.closeAllConnections();
            }),
        ),
    );
    const devServerPort = (server: NodeHttp.Server) => (server.address() as AddressInfo).port;

    type TunnelOpen =
      | { readonly kind: "open"; readonly socket: InstanceType<typeof NodeSocket.NodeWS.WebSocket> }
      | { readonly kind: "refused"; readonly status: number; readonly refusal: string | null };

    const openTunnel = (url: string) =>
      Effect.promise(
        () =>
          new Promise<TunnelOpen>((resolve) => {
            const socket = new NodeSocket.NodeWS.WebSocket(url);
            socket.binaryType = "nodebuffer";
            socket.once("open", () => resolve({ kind: "open", socket }));
            socket.once("unexpected-response", (_request, response) => {
              const refusal = response.headers[PREVIEW_TUNNEL_REFUSAL_HEADER];
              resolve({
                kind: "refused",
                status: response.statusCode ?? 0,
                refusal: typeof refusal === "string" ? refusal : null,
              });
              response.resume();
            });
            socket.once("error", () => undefined);
          }),
      );

    /** Sends `request` through the tunnel and reads until `until` shows up in what comes back. */
    const exchange = (
      socket: InstanceType<typeof NodeSocket.NodeWS.WebSocket>,
      request: string,
      until: string,
    ) =>
      Effect.promise(
        () =>
          new Promise<string>((resolve, reject) => {
            let received = "";
            const onMessage = (data: Buffer) => {
              received += data.toString("utf8");
              if (received.includes(until)) {
                socket.off("message", onMessage);
                resolve(received);
              }
            };
            socket.on("message", onMessage);
            socket.once("close", () => reject(new Error(`closed after: ${received}`)));
            socket.send(Buffer.from(request, "utf8"));
          }),
      );

    const tunnelUrl = (cookie: string, params: Record<string, string>) =>
      Effect.gen(function* () {
        const url = new URL(yield* getWsServerUrlForCookie(cookie));
        url.pathname = PREVIEW_TUNNEL_WS_PATH;
        for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
        return url.toString();
      });

    it.effect("carries HTTP and upgraded connections to a loopback port", () =>
      Effect.gen(function* () {
        const devServer = yield* startDevServer;
        yield* buildAppUnderTest({ config: { host: "0.0.0.0" } });
        const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
        const port = String(devServerPort(devServer));

        const page = yield* openTunnel(yield* tunnelUrl(ownerCookie, { port }));
        assert.equal(page.kind, "open");
        if (page.kind !== "open") return;
        const response = yield* exchange(
          page.socket,
          `GET / HTTP/1.1\r\nHost: localhost:${port}\r\nConnection: close\r\n\r\n`,
          "dev page for",
        );
        assert.include(response, "HTTP/1.1 200 OK");
        // The Host header is the one the page sent, untouched.
        assert.include(response, `dev page for localhost:${port}`);
        page.socket.close();

        const hmr = yield* openTunnel(yield* tunnelUrl(ownerCookie, { port }));
        assert.equal(hmr.kind, "open");
        if (hmr.kind !== "open") return;
        const upgraded = yield* exchange(
          hmr.socket,
          `GET /hmr HTTP/1.1\r\nHost: localhost:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`,
          "\r\n\r\n",
        );
        assert.include(upgraded, "101 Switching Protocols");
        assert.equal(
          yield* exchange(hmr.socket, "ping-from-page", "ping-from-page"),
          "ping-from-page",
        );
        hmr.socket.close();
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
    );

    it.effect("refuses viewers, hosts, the node's own port and closed ports", () =>
      Effect.gen(function* () {
        const devServer = yield* startDevServer;
        yield* buildAppUnderTest({ config: { host: "0.0.0.0" } });
        const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
        const pairingResponse = yield* HttpClient.post("/api/auth/pairing-token", {
          headers: { cookie: ownerCookie },
        });
        const pairingBody = (yield* pairingResponse.json) as { readonly credential: string };
        const viewerCookie = yield* getAuthenticatedSessionCookieHeader(pairingBody.credential);
        const port = String(devServerPort(devServer));
        const ownPort = new URL(yield* getWsServerUrl("", { authenticated: false })).port;

        assert.deepEqual(yield* openTunnel(yield* tunnelUrl(viewerCookie, { port })), {
          kind: "refused",
          status: 403,
          refusal: "forbidden",
        });
        // The node picks the address; a client that names one is refused, never obeyed.
        assert.deepEqual(
          yield* openTunnel(yield* tunnelUrl(ownerCookie, { port, host: "example.com" })),
          { kind: "refused", status: 400, refusal: "invalid-request" },
        );
        assert.deepEqual(yield* openTunnel(yield* tunnelUrl(ownerCookie, { port: "0" })), {
          kind: "refused",
          status: 400,
          refusal: "invalid-request",
        });
        assert.deepEqual(yield* openTunnel(yield* tunnelUrl(ownerCookie, { port: ownPort })), {
          kind: "refused",
          status: 403,
          refusal: "forbidden-port",
        });
        // Without a token the upgrade is not authenticated at all.
        const anonymous = new URL(yield* tunnelUrl(ownerCookie, { port }));
        anonymous.searchParams.delete("wsToken");
        const anonymousOpen = yield* openTunnel(anonymous.toString());
        assert.equal(anonymousOpen.kind, "refused");
        if (anonymousOpen.kind === "refused") assert.equal(anonymousOpen.status, 401);

        // A port nothing listens on: the dev server stopped.
        yield* Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              devServer.closeAllConnections();
              devServer.close(() => resolve());
            }),
        );
        assert.deepEqual(yield* openTunnel(yield* tunnelUrl(ownerCookie, { port })), {
          kind: "refused",
          status: 502,
          refusal: "not-listening",
        });
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
    );

    it.effect("refuses while off, and closes open tunnels when turned off", () =>
      Effect.gen(function* () {
        const devServer = yield* startDevServer;
        const current = yield* Ref.make(DEFAULT_SERVER_SETTINGS);
        const changes = yield* PubSub.unbounded<typeof DEFAULT_SERVER_SETTINGS>();
        yield* buildAppUnderTest({
          config: { host: "0.0.0.0" },
          layers: {
            serverSettings: {
              getSettings: Ref.get(current),
              streamChanges: Stream.fromPubSub(changes),
            },
          },
        });
        const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
        const port = String(devServerPort(devServer));

        const open = yield* openTunnel(yield* tunnelUrl(ownerCookie, { port }));
        assert.equal(open.kind, "open");
        if (open.kind !== "open") return;
        const closed = new Promise<void>((resolve) => open.socket.once("close", () => resolve()));
        const off = { ...DEFAULT_SERVER_SETTINGS, previewPortForwarding: false };
        yield* Ref.set(current, off);
        yield* PubSub.publish(changes, off);
        yield* Effect.promise(() => closed);

        assert.deepEqual(yield* openTunnel(yield* tunnelUrl(ownerCookie, { port })), {
          kind: "refused",
          status: 403,
          refusal: "disabled",
        });
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
    );
  }

  it.effect("revokes an individual paired client session", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        config: {
          host: "0.0.0.0",
        },
      });

      const ownerCookie = yield* getAuthenticatedSessionCookieHeader();
      const pairingResponse = yield* HttpClient.post("/api/auth/pairing-token", {
        headers: {
          cookie: ownerCookie,
        },
      });
      const pairingBody = (yield* pairingResponse.json) as {
        readonly credential: string;
      };
      const pairedSessionCookie = yield* getAuthenticatedSessionCookieHeader(
        pairingBody.credential,
      );

      const clientsResponse = yield* HttpClient.get("/api/auth/clients", {
        headers: {
          cookie: ownerCookie,
        },
      });
      const clients = (yield* clientsResponse.json) as ReadonlyArray<{
        readonly sessionId: string;
        readonly current: boolean;
      }>;
      const pairedSessionId = clients.find((entry) => !entry.current)?.sessionId;
      assert.isDefined(pairedSessionId);

      // The paired client is connected; revoking it closes that socket too.
      const pairedSocketUrl = yield* getWsServerUrlForCookie(pairedSessionCookie);
      const pairedSocket = new NodeSocket.NodeWS.WebSocket(pairedSocketUrl);
      const pairedSocketClosed = new Promise<void>((resolve) => {
        pairedSocket.once("close", () => resolve());
      });
      yield* Effect.promise(
        () =>
          new Promise<void>((resolve, reject) => {
            pairedSocket.once("open", () => resolve());
            pairedSocket.once("error", reject);
          }),
      );

      const revokeUrl = yield* getHttpServerUrl("/api/auth/clients/revoke");
      const revokeResponse = yield* Effect.promise(() =>
        fetch(revokeUrl, {
          method: "POST",
          headers: {
            cookie: ownerCookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({ sessionId: pairedSessionId }),
        }),
      );
      const pairedClientPairingResponse = yield* HttpClient.post("/api/auth/pairing-token", {
        headers: {
          cookie: pairedSessionCookie,
        },
      });

      assert.equal(revokeResponse.status, 200);
      assert.equal(pairedClientPairingResponse.status, 401);
      const closedInTime = yield* Effect.promise(() =>
        Promise.race([
          pairedSocketClosed.then(() => true),
          new Promise<false>((resolve) => setTimeout(() => resolve(false), 10_000)),
        ]),
      );
      pairedSocket.terminate();
      assert.isTrue(closedInTime, "The revoked client's socket stayed open.");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("rejects reusing the same bootstrap credential after it has been exchanged", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const first = yield* bootstrapBrowserSession();
      const second = yield* bootstrapBrowserSession();

      assert.equal(first.response.status, 200);
      assert.equal(second.response.status, 401);
      assert.equal(
        (second.body as { readonly error?: string }).error,
        "Invalid bootstrap credential.",
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "does not accept session tokens via query parameters on authenticated HTTP routes",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const projectDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "ryco-router-project-favicon-query-token-",
        });

        yield* buildAppUnderTest();

        const { cookie } = yield* bootstrapBrowserSession();
        assert.isDefined(cookie);
        const sessionToken = extractSessionTokenFromSetCookie(cookie ?? "");

        const response = yield* HttpClient.get(
          `/api/project-favicon?cwd=${encodeURIComponent(projectDir)}&token=${encodeURIComponent(sessionToken)}`,
        );

        assert.equal(response.status, 401);
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("rejects websocket rpc handshake with only a bootstrapped browser session cookie", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const { response: bootstrapResponse, cookie } = yield* bootstrapBrowserSession();

      assert.equal(bootstrapResponse.status, 200);
      assert.isDefined(cookie);

      const wsUrl = appendSessionCookieToWsUrl(
        yield* getWsServerUrl("/ws", { authenticated: false }),
        cookie?.split(";")[0] ?? "",
      );
      const error = yield* Effect.flip(
        Effect.scoped(withWsRpcClient(wsUrl, (client) => client[WS_METHODS.serverGetConfig]({}))),
      );

      assert.equal(error._tag, "RpcClientError");
      assertInclude(String(error), "SocketOpenError");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "rejects websocket rpc handshake when a session token is only provided via query string",
    () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest();

        const { cookie } = yield* bootstrapBrowserSession();
        assert.isDefined(cookie);
        const sessionToken = extractSessionTokenFromSetCookie(cookie ?? "");
        const wsUrl = `${yield* getWsServerUrl("/ws", { authenticated: false })}?token=${encodeURIComponent(sessionToken)}`;

        const error = yield* Effect.flip(
          Effect.scoped(withWsRpcClient(wsUrl, (client) => client[WS_METHODS.serverGetConfig]({}))),
        );

        assert.equal(error._tag, "RpcClientError");
        assertInclude(String(error), "SocketOpenError");
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "accepts websocket rpc handshake with a dedicated websocket token in the query string",
    () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest();

        const bearerToken = yield* getAuthenticatedBearerSessionToken();
        const wsTokenUrl = yield* getHttpServerUrl("/api/auth/ws-token");
        const wsTokenResponse = yield* Effect.promise(() =>
          fetch(wsTokenUrl, {
            method: "POST",
            headers: {
              authorization: `Bearer ${bearerToken}`,
            },
          }),
        );
        const wsTokenBody = (yield* Effect.promise(() => wsTokenResponse.json())) as {
          readonly token: string;
        };
        const wsUrl = `${yield* getWsServerUrl("/ws", { authenticated: false })}?wsToken=${encodeURIComponent(wsTokenBody.token)}`;

        const response = yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) => client[WS_METHODS.serverGetConfig]({})),
        );

        assert.equal(response.environment.environmentId, testEnvironmentDescriptor.environmentId);
        assert.equal(response.auth.policy, "desktop-managed-local");
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("rejects websocket rpc handshake from unexpected browser origins", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const wsUrl = appendOriginToWsUrl(yield* getWsServerUrl("/ws"), "https://evil.example");
      const error = yield* Effect.flip(
        Effect.scoped(withWsRpcClient(wsUrl, (client) => client[WS_METHODS.serverGetConfig]({}))),
      );

      assert.equal(error._tag, "RpcClientError");
      assertInclude(String(error), "SocketOpenError");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("accepts a bearer session's websocket from the app's page on another computer", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const bearerToken = yield* getAuthenticatedBearerSessionToken();
      const wsTokenUrl = yield* getHttpServerUrl("/api/auth/ws-token");
      const { token } = yield* Effect.promise(
        async () =>
          (await (
            await fetch(wsTokenUrl, {
              method: "POST",
              headers: { authorization: `Bearer ${bearerToken}` },
            })
          ).json()) as { readonly token: string },
      );
      const wsUrl = new URL(yield* getWsServerUrl("/ws", { authenticated: false }));
      wsUrl.searchParams.set("wsToken", token);
      const response = yield* Effect.scoped(
        withWsRpcClient(appendOriginToWsUrl(wsUrl.toString(), "http://127.0.0.1:51234"), (client) =>
          client[WS_METHODS.serverGetConfig]({}),
        ),
      );

      assert.equal(response.environment.environmentId, testEnvironmentDescriptor.environmentId);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("rejects websocket rpc handshake from same host origins on a different port", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const wsUrl = appendOriginToWsUrl(yield* getWsServerUrl("/ws"), "http://127.0.0.1");
      const error = yield* Effect.flip(
        Effect.scoped(withWsRpcClient(wsUrl, (client) => client[WS_METHODS.serverGetConfig]({}))),
      );

      assert.equal(error._tag, "RpcClientError");
      assertInclude(String(error), "SocketOpenError");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("accepts websocket rpc handshake from the same browser origin", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const origin = yield* getHttpServerUrl("");
      const wsUrl = appendOriginToWsUrl(yield* getWsServerUrl("/ws"), origin);
      const response = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) => client[WS_METHODS.serverGetConfig]({})),
      );

      assert.equal(response.environment.environmentId, testEnvironmentDescriptor.environmentId);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves attachment files from state dir", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const attachmentId = "thread-11111111-1111-4111-8111-111111111111";

      const config = yield* buildAppUnderTest();
      const attachmentPath = resolveAttachmentRelativePath({
        attachmentsDir: config.attachmentsDir,
        relativePath: `${attachmentId}.bin`,
      });
      assert.isNotNull(attachmentPath, "Attachment path should be resolvable");

      yield* fileSystem.makeDirectory(path.dirname(attachmentPath), { recursive: true });
      yield* fileSystem.writeFileString(attachmentPath, "attachment-ok");

      const response = yield* HttpClient.get(`/attachments/${attachmentId}`, {
        headers: {
          cookie: yield* getAuthenticatedSessionCookieHeader(),
        },
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers["cache-control"], "private, max-age=31536000, immutable");
      assert.equal(response.headers["x-content-type-options"], "nosniff");
      assert.equal(response.headers["content-type"], "application/octet-stream");
      assert.include(response.headers["content-disposition"] ?? "", "attachment");
      assert.equal(yield* response.text, "attachment-ok");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves attachment files for URL-encoded paths", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      const config = yield* buildAppUnderTest();
      const attachmentPath = resolveAttachmentRelativePath({
        attachmentsDir: config.attachmentsDir,
        relativePath: "thread%20folder/message%20folder/file%20name.png",
      });
      assert.isNotNull(attachmentPath, "Attachment path should be resolvable");

      yield* fileSystem.makeDirectory(path.dirname(attachmentPath), { recursive: true });
      yield* fileSystem.writeFileString(attachmentPath, "attachment-encoded-ok");

      const response = yield* HttpClient.get(
        "/attachments/thread%20folder/message%20folder/file%20name.png",
        {
          headers: {
            cookie: yield* getAuthenticatedSessionCookieHeader(),
          },
        },
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers["cache-control"], "private, max-age=31536000, immutable");
      assert.equal(response.headers["x-content-type-options"], "nosniff");
      assert.equal(yield* response.text, "attachment-encoded-ok");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("answers an attachment's validator with 304 and serves image previews", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const attachmentId = "thread-22222222-2222-4222-8222-222222222222";
      const config = yield* buildAppUnderTest();
      const attachmentPath = resolveAttachmentRelativePath({
        attachmentsDir: config.attachmentsDir,
        relativePath: `${attachmentId}.png`,
      });
      assert.isNotNull(attachmentPath);
      yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
      const png = yield* Effect.promise(async () =>
        (await import("sharp"))
          .default({
            create: {
              width: 1800,
              height: 1200,
              channels: 3,
              background: "#000",
              noise: { type: "gaussian", mean: 128, sigma: 40 },
            },
          })
          .png()
          .toBuffer(),
      );
      yield* fileSystem.writeFile(attachmentPath, png);
      const cookie = yield* getAuthenticatedSessionCookieHeader();

      const original = yield* HttpClient.get(`/attachments/${attachmentId}`, {
        headers: { cookie },
      });
      assert.equal(original.status, 200);
      assert.equal(original.headers["content-type"], "image/png");
      const etag = original.headers["etag"];
      assert.isString(etag);
      assert.equal((yield* original.arrayBuffer).byteLength, png.length);

      const revalidated = yield* HttpClient.get(`/attachments/${attachmentId}`, {
        headers: { cookie, "if-none-match": etag! },
      });
      assert.equal(revalidated.status, 304);
      assert.equal(revalidated.headers["cache-control"], "private, max-age=31536000, immutable");
      assert.equal((yield* revalidated.arrayBuffer).byteLength, 0);

      const preview = yield* HttpClient.get(`/attachments/${attachmentId}?preview=512`, {
        headers: { cookie },
      });
      assert.equal(preview.status, 200);
      assert.equal(preview.headers["content-type"], "image/webp");
      assert.equal(preview.headers["cache-control"], "private, max-age=31536000, immutable");
      const previewEtag = preview.headers["etag"];
      assert.isString(previewEtag);
      assert.notEqual(previewEtag, etag);
      const previewBytes = (yield* preview.arrayBuffer).byteLength;
      assert.isBelow(previewBytes, png.length / 10);
      const previewRevalidated = yield* HttpClient.get(`/attachments/${attachmentId}?preview=512`, {
        headers: { cookie, "if-none-match": previewEtag! },
      });
      assert.equal(previewRevalidated.status, 304);

      // A download is always the original; an unknown size is ignored.
      for (const query of ["?preview=512&download=shot.png", "?preview=999"]) {
        const response = yield* HttpClient.get(`/attachments/${attachmentId}${query}`, {
          headers: { cookie },
        });
        assert.equal((yield* response.arrayBuffer).byteLength, png.length);
      }
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("caches a project avatar named by its hash for good and answers 304", () =>
    Effect.gen(function* () {
      const projectId = "project-avatar-cache";
      yield* buildAppUnderTest({
        layers: {
          projectAvatarRead: () =>
            Effect.succeed({ bytes: Buffer.from("png-bytes"), contentHash: "abc123" }),
        },
      });
      const cookie = yield* getAuthenticatedSessionCookieHeader();
      const versioned = yield* HttpClient.get(
        `/api/project-avatar?projectId=${projectId}&v=abc123`,
        { headers: { cookie } },
      );
      assert.equal(versioned.status, 200);
      assert.equal(versioned.headers["cache-control"], "private, max-age=31536000, immutable");
      assert.equal(versioned.headers["etag"], '"abc123"');
      const stale = yield* HttpClient.get(`/api/project-avatar?projectId=${projectId}&v=old`, {
        headers: { cookie },
      });
      assert.equal(stale.headers["cache-control"], "private, max-age=0, must-revalidate");
      const revalidated = yield* HttpClient.get(`/api/project-avatar?projectId=${projectId}`, {
        headers: { cookie, "if-none-match": '"abc123"' },
      });
      assert.equal(revalidated.status, 304);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "lets only sessions allowed to set a project's avatar upload one, for a real project, within its size",
    () =>
      Effect.gen(function* () {
        const project = makeDefaultOrchestrationReadModel().projects[0]!;
        const writes: string[] = [];
        yield* buildAppUnderTest({
          config: { host: "0.0.0.0" },
          layers: {
            projectAvatarWrite: (input) =>
              Effect.sync(() => {
                writes.push(input.projectId);
                return { contentHash: "abc123" };
              }),
            projectionSnapshotQuery: {
              getProjectShellById: (id) =>
                Effect.succeed(id === project.id ? Option.some(project) : Option.none()),
            },
          },
        });
        const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const avatarForm = () => {
          const form = new FormData();
          form.append("avatar", new Blob([png], { type: "image/png" }), "avatar.png");
          return HttpBody.formData(form);
        };
        const ownerCookie = yield* getAuthenticatedSessionCookieHeader();

        // A paired client is a viewer: it may not dispatch `project.avatar.set`, so not upload.
        const pairing = yield* HttpClient.post("/api/auth/pairing-token", {
          headers: { cookie: ownerCookie },
        });
        const { credential } = (yield* pairing.json) as { readonly credential: string };
        const clientCookie = yield* getAuthenticatedSessionCookieHeader(credential);
        const refused = yield* HttpClient.post(
          `/api/project-avatar/upload?projectId=${project.id}`,
          {
            headers: { cookie: clientCookie },
            body: avatarForm(),
          },
        );
        assert.equal(refused.status, 403);

        const unknown = yield* HttpClient.post(
          "/api/project-avatar/upload?projectId=no-such-project",
          {
            headers: { cookie: ownerCookie },
            body: avatarForm(),
          },
        );
        assert.equal(unknown.status, 404);

        // Chunked, so no content-length to refuse up front: the parser's own limits stop it. The
        // file itself is small; three megabytes of another field ride along with it.
        const boundary = "ryco-avatar-boundary";
        const encoder = new TextEncoder();
        const oversized = Stream.make(
          encoder.encode(
            `--${boundary}\r\nContent-Disposition: form-data; name="avatar"; filename="a.png"\r\n` +
              "Content-Type: image/png\r\n\r\n",
          ),
          png,
          encoder.encode(
            `\r\n--${boundary}\r\nContent-Disposition: form-data; name="padding"\r\n\r\n`,
          ),
          ...Array.from({ length: 48 }, () => new Uint8Array(64 * 1024).fill(0x61)),
          encoder.encode(`\r\n--${boundary}--\r\n`),
        );
        const tooLarge = yield* HttpClient.post(
          `/api/project-avatar/upload?projectId=${project.id}`,
          {
            headers: { cookie: ownerCookie },
            body: HttpBody.stream(oversized, `multipart/form-data; boundary=${boundary}`),
          },
        );
        assert.equal(tooLarge.status, 413);
        assert.deepEqual(writes, []);

        const accepted = yield* HttpClient.post(
          `/api/project-avatar/upload?projectId=${project.id}`,
          {
            headers: { cookie: ownerCookie },
            body: avatarForm(),
          },
        );
        assert.equal(accepted.status, 200);
        assert.deepEqual(writes, [project.id]);
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  const makeUploadTestContext = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "ryco-upload-test-" });
    const derivedPaths = yield* deriveServerPaths(baseDir, undefined).pipe(
      Effect.provide(NodeServices.layer),
    );
    yield* fileSystem.makeDirectory(derivedPaths.attachmentsDir, { recursive: true });
    yield* fileSystem.makeDirectory(derivedPaths.taskFilesDir, { recursive: true });
    const uploads = yield* makeChatAttachmentUploads({
      attachmentsDir: derivedPaths.attachmentsDir,
      taskFilesDir: derivedPaths.taskFilesDir,
    }).pipe(Effect.provide(NodeServices.layer));
    const config = yield* buildAppUnderTest({
      config: { baseDir },
      layers: { chatAttachmentUploads: uploads },
    });
    return { config, uploads };
  });

  const postAttachmentUpload = (input: {
    readonly uploadToken: string;
    readonly cookie: string;
    readonly body?: HttpBody.HttpBody;
  }) =>
    HttpClient.post(`/attachments/upload?token=${encodeURIComponent(input.uploadToken)}`, {
      headers: {
        cookie: input.cookie,
        "content-type": "application/octet-stream",
      },
      ...(input.body ? { body: input.body } : {}),
    });

  it.effect("streams a chat file upload to disk and serves it back", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { config, uploads } = yield* makeUploadTestContext;
      const created = yield* uploads.create({
        threadId: ThreadId.make("upload-thread"),
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 3,
      });
      const cookie = yield* getAuthenticatedSessionCookieHeader();

      const response = yield* postAttachmentUpload({
        uploadToken: created.uploadToken,
        cookie,
        body: HttpBody.uint8Array(new TextEncoder().encode("abc")),
      });
      assert.equal(response.status, 200);
      const payload = (yield* response.json) as {
        readonly attachmentTokenRef: string;
        readonly id: string;
        readonly name: string;
        readonly mimeType: string;
        readonly sizeBytes: number;
      };
      assert.equal(payload.attachmentTokenRef, created.uploadToken);
      assert.equal(payload.name, "notes.txt");
      assert.equal(payload.mimeType, "text/plain");
      assert.equal(payload.sizeBytes, 3);
      assert.isTrue(payload.id.endsWith("-txt"));

      const finalPath = `${config.attachmentsDir}/${payload.id}`;
      assert.equal(yield* fileSystem.readFileString(finalPath), "abc");
      assert.deepEqual(yield* fileSystem.readDirectory(config.attachmentsDir), [payload.id]);
      assert.equal(
        attachmentRelativePath({
          type: "file",
          id: payload.id,
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 3,
        }),
        payload.id,
      );

      const getResponse = yield* HttpClient.get(`/attachments/${payload.id}`, {
        headers: { cookie },
      });
      assert.equal(getResponse.status, 200);
      assert.equal(getResponse.headers["content-type"], "application/octet-stream");
      assert.include(getResponse.headers["content-disposition"] ?? "", "attachment");
      assert.equal(yield* getResponse.text, "abc");

      const reuseResponse = yield* postAttachmentUpload({
        uploadToken: created.uploadToken,
        cookie,
        body: HttpBody.uint8Array(new TextEncoder().encode("abc")),
      });
      assert.equal(reuseResponse.status, 409);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("streams a task file upload into the task-file store, out of chat attachments", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { config, uploads } = yield* makeUploadTestContext;
      const created = yield* uploads.createForTask({
        taskId: "task-1",
        name: "spec.pdf",
        mimeType: "application/pdf",
        sizeBytes: 3,
      });
      const cookie = yield* getAuthenticatedSessionCookieHeader();
      const response = yield* postAttachmentUpload({
        uploadToken: created.uploadToken,
        cookie,
        body: HttpBody.uint8Array(new TextEncoder().encode("pdf")),
      });
      assert.equal(response.status, 200);
      const payload = (yield* response.json) as { readonly id: string };
      assert.isTrue(payload.id.startsWith("task-task-1-"));
      assert.deepEqual(yield* fileSystem.readDirectory(config.taskFilesDir), [payload.id]);
      assert.equal(yield* fileSystem.readFileString(`${config.taskFilesDir}/${payload.id}`), "pdf");
      assert.deepEqual(yield* fileSystem.readDirectory(config.attachmentsDir), []);
      // Task files are owner-only; the chat attachment route never serves them.
      const getResponse = yield* HttpClient.get(`/attachments/${payload.id}`, {
        headers: { cookie },
      });
      assert.equal(getResponse.status, 404);
      const claimed = yield* uploads.claimForTask({
        uploadToken: created.uploadToken,
        taskId: "task-1",
        name: "spec.pdf",
        mimeType: "application/pdf",
        sizeBytes: 3,
      });
      assert.equal(claimed.attachmentId, payload.id);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves streamed videos with their media type and seekable byte ranges", () =>
    Effect.gen(function* () {
      const { uploads } = yield* makeUploadTestContext;
      const created = yield* uploads.create({
        threadId: ThreadId.make("upload-thread"),
        name: "clip.mp4",
        mimeType: "video/mp4",
        sizeBytes: 10,
      });
      const cookie = yield* getAuthenticatedSessionCookieHeader();
      const response = yield* postAttachmentUpload({
        uploadToken: created.uploadToken,
        cookie,
        body: HttpBody.uint8Array(new TextEncoder().encode("0123456789")),
      });
      assert.equal(response.status, 200);
      const payload = (yield* response.json) as { id: string };
      const url = `/attachments/${payload.id}`;
      const full = yield* HttpClient.get(url, { headers: { cookie } });
      assert.equal(full.status, 200);
      assert.equal(full.headers["content-type"], "video/mp4");
      assert.equal(full.headers["content-disposition"], undefined);
      assert.equal(full.headers["accept-ranges"], "bytes");
      assert.equal(yield* full.text, "0123456789");
      for (const [range, contentRange, body] of [
        ["bytes=0-1", "bytes 0-1/10", "01"],
        ["bytes=7-", "bytes 7-9/10", "789"],
        ["bytes=-3", "bytes 7-9/10", "789"],
        ["bytes=8-100", "bytes 8-9/10", "89"],
      ]) {
        const partial = yield* HttpClient.get(url, { headers: { cookie, range: range! } });
        assert.equal(partial.status, 206);
        assert.equal(partial.headers["content-range"], contentRange);
        assert.equal(partial.headers["content-type"], "video/mp4");
        assert.equal(yield* partial.text, body);
      }
      for (const range of ["bytes=10-", "bytes=-0", "bytes=5-3"]) {
        const invalid = yield* HttpClient.get(url, { headers: { cookie, range } });
        assert.equal(invalid.status, 416);
        assert.equal(invalid.headers["content-range"], "bytes */10");
      }
      const conditional = yield* HttpClient.get(url, {
        headers: { cookie, range: "bytes=0-1", "if-range": '"old-version"' },
      });
      assert.equal(conditional.status, 200);
      assert.equal(yield* conditional.text, "0123456789");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("serves audio attachments with native playback MIME and seekable byte ranges", () =>
    Effect.gen(function* () {
      const { uploads } = yield* makeUploadTestContext;
      const created = yield* uploads.create({
        threadId: ThreadId.make("upload-thread"),
        name: "voice.mp3",
        mimeType: "audio/mpeg",
        sizeBytes: 10,
      });
      const cookie = yield* getAuthenticatedSessionCookieHeader();
      const response = yield* postAttachmentUpload({
        uploadToken: created.uploadToken,
        cookie,
        body: HttpBody.uint8Array(new TextEncoder().encode("0123456789")),
      });
      assert.equal(response.status, 200);
      const payload = (yield* response.json) as { id: string };
      const url = `/attachments/${payload.id}`;
      const full = yield* HttpClient.get(url, { headers: { cookie } });
      assert.equal(full.status, 200);
      assert.equal(full.headers["content-type"], "audio/mpeg");
      assert.equal(full.headers["content-disposition"], undefined);
      assert.equal(full.headers["accept-ranges"], "bytes");
      assert.equal(yield* full.text, "0123456789");
      const download = yield* HttpClient.get(`${url}?download=Narration.mp3`, {
        headers: { cookie },
      });
      assert.equal(download.headers["content-disposition"], 'attachment; filename="Narration.mp3"');
      assert.equal(
        (yield* HttpClient.get(`${url}?download=..%2Fsecret`, { headers: { cookie } })).status,
        400,
      );
      for (const [range, contentRange, body] of [
        ["bytes=0-1", "bytes 0-1/10", "01"],
        ["bytes=7-", "bytes 7-9/10", "789"],
        ["bytes=-3", "bytes 7-9/10", "789"],
        ["bytes=8-100", "bytes 8-9/10", "89"],
      ]) {
        const partial = yield* HttpClient.get(url, { headers: { cookie, range: range! } });
        assert.equal(partial.status, 206);
        assert.equal(partial.headers["content-range"], contentRange);
        assert.equal(partial.headers["content-type"], "audio/mpeg");
        assert.equal(yield* partial.text, body);
      }
      for (const range of ["bytes=10-", "bytes=-0", "bytes=5-3"]) {
        const invalid = yield* HttpClient.get(url, { headers: { cookie, range } });
        assert.equal(invalid.status, 416);
        assert.equal(invalid.headers["content-range"], "bytes */10");
      }
      const conditional = yield* HttpClient.get(url, {
        headers: { cookie, range: "bytes=0-1", "if-range": '"old-version"' },
      });
      assert.equal(conditional.status, 200);
      assert.equal(yield* conditional.text, "0123456789");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("reports probed media dimensions on upload and attachment GET", () =>
    Effect.gen(function* () {
      const { uploads } = yield* makeUploadTestContext;
      const pngBytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
        "base64",
      );
      const created = yield* uploads.create({
        threadId: ThreadId.make("upload-thread"),
        name: "tiny.png",
        mimeType: "image/png",
        sizeBytes: pngBytes.byteLength,
      });
      const cookie = yield* getAuthenticatedSessionCookieHeader();

      const response = yield* postAttachmentUpload({
        uploadToken: created.uploadToken,
        cookie,
        body: HttpBody.uint8Array(new Uint8Array(pngBytes)),
      });
      assert.equal(response.status, 200);
      const payload = (yield* response.json) as {
        readonly id: string;
        readonly width?: number;
        readonly height?: number;
      };
      assert.equal(payload.width, 1);
      assert.equal(payload.height, 1);

      const getResponse = yield* HttpClient.get(`/attachments/${payload.id}`, {
        headers: { cookie },
      });
      assert.equal(getResponse.status, 200);
      assert.equal(getResponse.headers["x-attachment-width"], "1");
      assert.equal(getResponse.headers["x-attachment-height"], "1");
      assert.equal(getResponse.headers["x-attachment-width"], String(payload.width));
      assert.equal(getResponse.headers["x-attachment-height"], String(payload.height));

      const textUpload = yield* uploads.create({
        threadId: ThreadId.make("upload-thread"),
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 3,
      });
      const textResponse = yield* postAttachmentUpload({
        uploadToken: textUpload.uploadToken,
        cookie,
        body: HttpBody.uint8Array(new TextEncoder().encode("abc")),
      });
      assert.equal(textResponse.status, 200);
      const textPayload = (yield* textResponse.json) as {
        readonly id: string;
        readonly width?: number;
        readonly height?: number;
      };
      assert.isUndefined(textPayload.width);
      assert.isUndefined(textPayload.height);

      const textGetResponse = yield* HttpClient.get(`/attachments/${textPayload.id}`, {
        headers: { cookie },
      });
      assert.equal(textGetResponse.status, 200);
      assert.isUndefined(textGetResponse.headers["x-attachment-width"]);
      assert.isUndefined(textGetResponse.headers["x-attachment-height"]);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("rejects oversized uploads and removes the staging file", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { config, uploads } = yield* makeUploadTestContext;
      const created = yield* uploads.create({
        threadId: ThreadId.make("upload-thread"),
        name: "big.pdf",
        mimeType: "application/pdf",
        sizeBytes: 3,
      });
      const cookie = yield* getAuthenticatedSessionCookieHeader();

      const response = yield* postAttachmentUpload({
        uploadToken: created.uploadToken,
        cookie,
        body: HttpBody.uint8Array(new TextEncoder().encode("0123456789")),
      });
      assert.equal(response.status, 413);
      assert.deepEqual(yield* fileSystem.readDirectory(config.attachmentsDir), []);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("rejects unknown upload tokens without staging a file", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { config, uploads } = yield* makeUploadTestContext;
      yield* uploads.create({
        threadId: ThreadId.make("upload-thread"),
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 3,
      });
      const cookie = yield* getAuthenticatedSessionCookieHeader();

      const response = yield* postAttachmentUpload({
        uploadToken: "definitely-not-a-real-token",
        cookie,
        body: HttpBody.uint8Array(new TextEncoder().encode("abc")),
      });
      assert.equal(response.status, 400);
      assert.deepEqual(yield* fileSystem.readDirectory(config.attachmentsDir), []);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("requires authentication for attachment uploads", () =>
    Effect.gen(function* () {
      const { uploads } = yield* makeUploadTestContext;
      const created = yield* uploads.create({
        threadId: ThreadId.make("upload-thread"),
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 3,
      });
      const response = yield* postAttachmentUpload({
        uploadToken: created.uploadToken,
        cookie: "session=invalid",
        body: HttpBody.uint8Array(new TextEncoder().encode("abc")),
      });
      assert.equal(response.status, 401);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("cleans up staging files when the upload stream is interrupted", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { config, uploads } = yield* makeUploadTestContext;
      const created = yield* uploads.create({
        threadId: ThreadId.make("upload-thread"),
        name: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 30,
      });
      const cookie = yield* getAuthenticatedSessionCookieHeader();
      const url = yield* getHttpServerUrl(
        `/attachments/upload?token=${encodeURIComponent(created.uploadToken)}`,
      );

      const partFileCount = fileSystem
        .readDirectory(config.attachmentsDir)
        .pipe(Effect.map((entries) => entries.filter((entry) => entry.endsWith(".part")).length));
      const waitForPartFiles = (count: number) =>
        Effect.gen(function* () {
          let current = yield* partFileCount;
          for (let attempt = 0; attempt < 100 && current !== count; attempt += 1) {
            yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 20)));
            current = yield* partFileCount;
          }
          assert.equal(current, count);
        });

      // node:http, not fetch: fetch fails a request whose body stream errors
      // before sending it, so the server would never see the upload start.
      const upload = NodeHttp.request(url, {
        method: "POST",
        agent: false,
        headers: { cookie, "content-type": "application/octet-stream", "content-length": "30" },
      });
      upload.on("error", () => {});
      upload.write("partial-bytes");
      // The staging file exists once the server is streaming the body; then the
      // client drops the connection mid-upload.
      yield* waitForPartFiles(1).pipe(Effect.ensuring(Effect.sync(() => upload.destroy())));

      yield* waitForPartFiles(0);
      assert.deepEqual(yield* fileSystem.readDirectory(config.attachmentsDir), []);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("proxies browser OTLP trace exports through the server", () =>
    Effect.gen(function* () {
      const upstreamRequests: Array<{
        readonly body: string;
        readonly contentType: string | null;
      }> = [];
      const localTraceRecords: Array<unknown> = [];
      const payload = {
        resourceSpans: [
          {
            resource: {
              attributes: [
                {
                  key: "service.name",
                  value: { stringValue: "ryco-web" },
                },
              ],
            },
            scopeSpans: [
              {
                scope: {
                  name: "effect",
                  version: "4.0.0-beta.43",
                },
                spans: [
                  {
                    traceId: "11111111111111111111111111111111",
                    spanId: "2222222222222222",
                    parentSpanId: "3333333333333333",
                    name: "RpcClient.server.getSettings",
                    kind: 3,
                    startTimeUnixNano: "1000000",
                    endTimeUnixNano: "2000000",
                    attributes: [
                      {
                        key: "rpc.method",
                        value: { stringValue: "server.getSettings" },
                      },
                    ],
                    events: [
                      {
                        name: "http.request",
                        timeUnixNano: "1500000",
                        attributes: [
                          {
                            key: "http.status_code",
                            value: { intValue: "200" },
                          },
                        ],
                      },
                    ],
                    links: [],
                    status: {
                      code: "STATUS_CODE_OK",
                    },
                    flags: 1,
                  },
                ],
              },
            ],
          },
        ],
      };

      const collector = yield* Effect.acquireRelease(
        Effect.promise(async () => {
          const NodeHttp = await import("node:http");

          return await new Promise<{
            readonly close: () => Promise<void>;
            readonly url: string;
          }>((resolve, reject) => {
            const server = NodeHttp.createServer((request, response) => {
              const chunks: Buffer[] = [];
              request.on("data", (chunk) => {
                chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
              });
              request.on("end", () => {
                upstreamRequests.push({
                  body: Buffer.concat(chunks).toString("utf8"),
                  contentType: request.headers["content-type"] ?? null,
                });
                response.statusCode = 204;
                response.end();
              });
            });

            server.on("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              if (!address || typeof address === "string") {
                reject(new Error("Expected TCP collector address"));
                return;
              }

              resolve({
                url: `http://127.0.0.1:${address.port}/v1/traces`,
                close: () =>
                  new Promise<void>((resolveClose, rejectClose) => {
                    server.close((error) => {
                      if (error) {
                        rejectClose(error);
                        return;
                      }
                      resolveClose();
                    });
                  }),
              });
            });
          });
        }),
        ({ close }) => Effect.promise(close),
      );

      yield* buildAppUnderTest({
        // The browser posts from the dev renderer's origin through its proxy.
        config: {
          otlpTracesUrl: collector.url,
          devUrl: new URL("http://localhost:5733"),
        },
        layers: {
          browserTraceCollector: {
            record: (records) =>
              Effect.sync(() => {
                localTraceRecords.push(...records);
              }),
          },
        },
      });

      const response = yield* HttpClient.post("/api/observability/v1/traces", {
        headers: {
          cookie: yield* getAuthenticatedSessionCookieHeader(),
          "content-type": "application/json",
          origin: "http://localhost:5733",
        },
        body: HttpBody.text(JSON.stringify(payload), "application/json"),
      });

      assert.equal(response.status, 204);
      assert.equal(response.headers["access-control-allow-origin"], "*");
      assert.deepEqual(localTraceRecords, [
        {
          type: "otlp-span",
          name: "RpcClient.server.getSettings",
          traceId: "11111111111111111111111111111111",
          spanId: "2222222222222222",
          parentSpanId: "3333333333333333",
          sampled: true,
          kind: "client",
          startTimeUnixNano: "1000000",
          endTimeUnixNano: "2000000",
          durationMs: 1,
          attributes: {
            "rpc.method": "server.getSettings",
          },
          resourceAttributes: {
            "service.name": "ryco-web",
          },
          scope: {
            name: "effect",
            version: "4.0.0-beta.43",
            attributes: {},
          },
          events: [
            {
              name: "http.request",
              timeUnixNano: "1500000",
              attributes: {
                "http.status_code": "200",
              },
            },
          ],
          links: [],
          status: {
            code: "STATUS_CODE_OK",
          },
        },
      ]);
      assert.deepEqual(upstreamRequests, [
        {
          body: JSON.stringify(payload),
          contentType: "application/json",
        },
      ]);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  /** Answers every request with `status`, or with what `status` picks from its headers. */
  const makeRecordingCollector = (
    status: number | ((headers: NodeHttp.IncomingHttpHeaders) => number),
  ) =>
    Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<{
            readonly url: string;
            readonly requests: Array<{
              readonly headers: NodeHttp.IncomingHttpHeaders;
              readonly body: Buffer;
            }>;
            readonly close: () => Promise<void>;
          }>((resolve, reject) => {
            const requests: Array<{
              readonly headers: NodeHttp.IncomingHttpHeaders;
              readonly body: Buffer;
            }> = [];
            const server = NodeHttp.createServer((request, response) => {
              const chunks: Buffer[] = [];
              request.on("data", (chunk: Buffer) => chunks.push(chunk));
              request.on("end", () => {
                requests.push({ headers: request.headers, body: Buffer.concat(chunks) });
                response.statusCode = typeof status === "number" ? status : status(request.headers);
                response.end();
              });
            });
            server.on("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              if (!address || typeof address === "string") {
                reject(new Error("Expected TCP collector address"));
                return;
              }
              resolve({
                url: `http://127.0.0.1:${address.port}/v1/traces?api_key=query-secret`,
                requests,
                close: () => new Promise<void>((done) => server.close(() => done())),
              });
            });
          }),
      ),
      ({ close }) => Effect.promise(close),
    );

  /** A collector that takes only protobuf, as some OTLP/HTTP backends do. */
  const protobufOnly = (headers: NodeHttp.IncomingHttpHeaders) =>
    headers["content-type"] === "application/x-protobuf" ? 204 : 415;

  const otelTracesExport = {
    protocol: "http/protobuf",
    headers: Redacted.make({ "x-honeycomb-team": "header-secret" }),
    endpointVariable: "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  } as const;

  const postBrowserTraces = (payload: unknown) =>
    Effect.gen(function* () {
      return yield* HttpClient.post("/api/observability/v1/traces", {
        headers: {
          cookie: yield* getAuthenticatedSessionCookieHeader(),
          "content-type": "application/json",
        },
        body: HttpBody.text(JSON.stringify(payload), "application/json"),
      });
    });

  it.effect("forwards browser OTLP exports as protobuf with the OTEL trace headers", () =>
    Effect.gen(function* () {
      const collector = yield* makeRecordingCollector(protobufOnly);
      const payload = yield* makeBrowserOtlpPayload("client.headers");
      yield* buildAppUnderTest({
        config: { otlpTracesUrl: collector.url, otlpExports: { traces: otelTracesExport } },
        layers: { browserTraceCollector: { record: () => Effect.void } },
      });

      const response = yield* postBrowserTraces(payload);

      assert.equal(response.status, 204);
      assert.equal(collector.requests.length, 1);
      const forwarded = collector.requests[0]!;
      assert.equal(forwarded.headers["x-honeycomb-team"], "header-secret");
      // The endpoint was configured for `http/protobuf`, so the browser's JSON is re-encoded.
      assert.equal(forwarded.headers["content-type"], "application/x-protobuf");
      const expected = yield* Effect.map(
        Effect.service(OtlpSerialization.OtlpSerialization),
        (serialization) => serialization.traces(payload),
      ).pipe(Effect.provide(OtlpSerialization.layerProtobuf));
      assert.deepEqual(new Uint8Array(forwarded.body), (expected as HttpBody.Uint8Array).body);
      assert.include(forwarded.body.toString("latin1"), "client.headers");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("forwards browser OTLP exports as JSON to an http/json OTEL endpoint", () =>
    Effect.gen(function* () {
      const collector = yield* makeRecordingCollector(204);
      const payload = yield* makeBrowserOtlpPayload("client.json");
      yield* buildAppUnderTest({
        config: {
          otlpTracesUrl: collector.url,
          otlpExports: { traces: { ...otelTracesExport, protocol: "http/json" } },
        },
        layers: { browserTraceCollector: { record: () => Effect.void } },
      });

      const response = yield* postBrowserTraces(payload);

      assert.equal(response.status, 204);
      assert.equal(collector.requests.length, 1);
      const forwarded = collector.requests[0]!;
      assert.equal(forwarded.headers["x-honeycomb-team"], "header-secret");
      assert.equal(forwarded.headers["content-type"], "application/json");
      assert.deepEqual(JSON.parse(forwarded.body.toString("utf8")), payload);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses a browser OTLP export that cannot be encoded as protobuf", () =>
    Effect.gen(function* () {
      const collector = yield* makeRecordingCollector(protobufOnly);
      const payload = yield* makeBrowserOtlpPayload("client.malformed");
      const span = payload.resourceSpans[0]?.scopeSpans[0]?.spans[0];
      assert.isDefined(span);
      yield* buildAppUnderTest({
        config: { otlpTracesUrl: collector.url, otlpExports: { traces: otelTracesExport } },
        layers: { browserTraceCollector: { record: () => Effect.void } },
      });

      const response = yield* postBrowserTraces({
        resourceSpans: [
          {
            ...payload.resourceSpans[0],
            scopeSpans: [
              {
                ...payload.resourceSpans[0]?.scopeSpans[0],
                spans: [{ ...span, startTimeUnixNano: "soon" }],
              },
            ],
          },
        ],
      });

      assert.equal(response.status, 400);
      assert.equal(collector.requests.length, 0);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("logs a failed browser OTLP export without its headers or query values", () => {
    const logged: Array<string> = [];
    const captureLogs = Logger.layer([
      Logger.make((options) => {
        logged.push(JSON.stringify(options.message));
      }),
    ]);
    return Effect.gen(function* () {
      const collector = yield* makeRecordingCollector(500);
      const payload = yield* makeBrowserOtlpPayload("client.failure");
      yield* buildAppUnderTest({
        config: { otlpTracesUrl: collector.url, otlpExports: { traces: otelTracesExport } },
        layers: { browserTraceCollector: { record: () => Effect.void } },
      });

      const response = yield* HttpClient.post("/api/observability/v1/traces", {
        headers: {
          cookie: yield* getAuthenticatedSessionCookieHeader(),
          "content-type": "application/json",
        },
        body: HttpBody.text(JSON.stringify(payload), "application/json"),
      });

      assert.equal(response.status, 502);
      const failure = logged.find((line) => line.includes("Failed to export browser OTLP traces"));
      assert.isDefined(failure);
      assert.include(failure, "StatusCodeError");
      assert.include(failure, "500");
      assert.notInclude(logged.join("\n"), "header-secret");
      assert.notInclude(logged.join("\n"), "query-secret");
    }).pipe(Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, captureLogs)));
  });

  it.effect("responds to browser OTLP trace preflight requests with CORS headers", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const url = yield* getHttpServerUrl("/api/observability/v1/traces");
      const response = yield* Effect.promise(() =>
        fetch(url, {
          method: "OPTIONS",
          headers: {
            origin: "http://localhost:5733",
            "access-control-request-method": "POST",
            "access-control-request-headers": "content-type",
          },
        }),
      );

      assert.equal(response.status, 204);
      assert.equal(response.headers.get("access-control-allow-origin"), "*");
      assert.deepEqual(splitHeaderTokens(response.headers.get("access-control-allow-methods")), [
        "GET",
        "OPTIONS",
        "POST",
      ]);
      assert.deepEqual(splitHeaderTokens(response.headers.get("access-control-allow-headers")), [
        "authorization",
        "b3",
        "content-type",
        "traceparent",
      ]);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "stores browser OTLP trace exports locally when no upstream collector is configured",
    () =>
      Effect.gen(function* () {
        const localTraceRecords: Array<unknown> = [];
        const payload = yield* makeBrowserOtlpPayload("client.test");
        const resourceSpan = payload.resourceSpans[0];
        const scopeSpan = resourceSpan?.scopeSpans[0];
        const span = scopeSpan?.spans[0];

        assert.notEqual(resourceSpan, undefined);
        assert.notEqual(scopeSpan, undefined);
        assert.notEqual(span, undefined);
        if (!resourceSpan || !scopeSpan || !span) {
          return;
        }

        yield* buildAppUnderTest({
          layers: {
            browserTraceCollector: {
              record: (records) =>
                Effect.sync(() => {
                  localTraceRecords.push(...records);
                }),
            },
          },
        });

        const response = yield* HttpClient.post("/api/observability/v1/traces", {
          headers: {
            cookie: yield* getAuthenticatedSessionCookieHeader(),
            "content-type": "application/json",
          },
          body: HttpBody.text(JSON.stringify(payload), "application/json"),
        });

        assert.equal(response.status, 204);
        assert.equal(localTraceRecords.length, 1);
        const record = localTraceRecords[0] as {
          readonly type: string;
          readonly name: string;
          readonly traceId: string;
          readonly spanId: string;
          readonly kind: string;
          readonly attributes: Readonly<Record<string, unknown>>;
          readonly events: ReadonlyArray<unknown>;
          readonly links: ReadonlyArray<unknown>;
          readonly scope: {
            readonly name?: string;
            readonly attributes: Readonly<Record<string, unknown>>;
          };
          readonly resourceAttributes: Readonly<Record<string, unknown>>;
          readonly status?: {
            readonly code?: string;
          };
        };

        assert.equal(record.type, "otlp-span");
        assert.equal(record.name, span.name);
        assert.equal(record.traceId, span.traceId);
        assert.equal(record.spanId, span.spanId);
        assert.equal(record.kind, "internal");
        assert.deepEqual(record.attributes, {});
        assert.deepEqual(record.events, []);
        assert.deepEqual(record.links, []);
        assert.equal(record.scope.name, scopeSpan.scope.name);
        assert.deepEqual(record.scope.attributes, {});
        assert.equal(record.resourceAttributes["service.name"], "ryco-web");
        assert.equal(record.status?.code, String(span.status.code));
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("returns 404 for missing attachment id lookups", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const response = yield* HttpClient.get(
        "/attachments/missing-11111111-1111-4111-8111-111111111111",
        {
          headers: {
            cookie: yield* getAuthenticatedSessionCookieHeader(),
          },
        },
      );
      assert.equal(response.status, 404);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("rejects legacy websocket keybinding mutations", () =>
    Effect.gen(function* () {
      let writes = 0;
      yield* buildAppUnderTest({
        layers: {
          keybindings: {
            upsertKeybindingRule: () =>
              Effect.sync(() => {
                writes++;
                return [];
              }),
            replaceCustomKeybindings: () =>
              Effect.sync(() => {
                writes++;
                return [];
              }),
          },
        },
      });
      const wsUrl = yield* getWsServerUrl("/ws");
      const upsert = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.serverUpsertKeybinding]({ command: "terminal.toggle", key: "ctrl+k" }),
        ),
      ).pipe(Effect.exit);
      const replace = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.keybindingsReplaceCustom]({ rules: [] }),
        ),
      ).pipe(Effect.exit);
      assert.equal(upsert._tag, "Failure");
      assert.equal(replace._tag, "Failure");
      assert.equal(writes, 0);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("rejects websocket rpc handshake when session authentication is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceDir = yield* fs.makeTempDirectoryScoped({ prefix: "ryco-ws-auth-required-" });
      yield* fs.writeFileString(
        path.join(workspaceDir, "needle-file.ts"),
        "export const needle = 1;",
      );

      yield* buildAppUnderTest();

      const wsUrl = yield* getWsServerUrl("/ws", { authenticated: false });
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.projectsSearchEntries]({
            cwd: workspaceDir,
            query: "needle",
            limit: 10,
          }),
        ).pipe(Effect.result),
      );

      assertTrue(result._tag === "Failure");
      const failureMessage = String(result.failure);
      assertTrue(
        failureMessage.includes("SocketOpenError") || failureMessage.includes("SocketCloseError"),
      );
      assertTrue(
        failureMessage.includes("Unauthorized") ||
          failureMessage.includes("An error occurred during Open"),
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("rejects owner-only websocket RPC calls from paired client sessions", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspaceDir = yield* fs.makeTempDirectoryScoped({
        prefix: "ryco-ws-client-role-",
      });
      yield* buildAppUnderTest();

      const createResponse = yield* HttpClient.post("/api/auth/pairing-token", {
        headers: {
          cookie: yield* getAuthenticatedSessionCookieHeader(),
        },
      });
      const created = (yield* createResponse.json) as {
        readonly credential: string;
      };
      const wsUrl = yield* getWsServerUrl("/ws", { credential: created.credential });
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.projectsSearchEntries]({
            cwd: workspaceDir,
            query: "needle",
            limit: 10,
          }),
        ).pipe(Effect.result),
      );

      assertTrue(result._tag === "Failure");
      assertInclude(String(result.failure), "Only owner sessions can call projects.searchEntries.");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("rejects paired client sessions dispatching orchestration commands", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspaceDir = yield* fs.makeTempDirectoryScoped({
        prefix: "ryco-ws-paired-dispatch-",
      });
      yield* buildAppUnderTest();

      const createResponse = yield* HttpClient.post("/api/auth/pairing-token", {
        headers: {
          cookie: yield* getAuthenticatedSessionCookieHeader(),
        },
      });
      const created = (yield* createResponse.json) as {
        readonly credential: string;
      };
      const wsUrl = yield* getWsServerUrl("/ws", { credential: created.credential });
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
            type: "project.create",
            commandId: CommandId.make("cmd-paired-project-create"),
            projectId: ProjectId.make("project-paired-client"),
            title: "Paired Client Project",
            workspaceRoot: workspaceDir,
            createdAt: new Date().toISOString(),
          }),
        ),
      ).pipe(Effect.result);

      assertTrue(result._tag === "Failure");
      assertInclude(
        String(result.failure),
        "Only owner sessions can call orchestration.dispatchCommand.",
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc subscribeServerConfig streams snapshot then update", () =>
    Effect.gen(function* () {
      const providers = [
        {
          instanceId: ProviderInstanceId.make("codex"),
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: "1.0.0",
          status: "ready" as const,
          auth: { status: "authenticated" as const },
          checkedAt: "2026-04-11T00:00:00.000Z",
          models: [],
          slashCommands: [],
          skills: [],
        },
      ] as const;
      const changeEvent = {
        keybindings: [],
        issues: [],
      } as const;
      const revalidateCalls = yield* Ref.make(0);

      yield* buildAppUnderTest({
        config: {
          otlpTracesUrl: "http://localhost:4318/v1/traces",
          otlpMetricsUrl: "http://localhost:4318/v1/metrics?api_key=metrics-secret",
        },
        layers: {
          keybindings: {
            loadConfigState: Effect.succeed({
              keybindings: [],
              issues: [],
            }),
            streamChanges: Stream.succeed(changeEvent),
          },
          providerRegistry: {
            getProviders: Effect.succeed(providers),
            revalidateStale: Ref.update(revalidateCalls, (count) => count + 1).pipe(
              Effect.as(providers),
            ),
            refresh: () => Effect.die("config subscriptions must not force provider refreshes"),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const events = yield* Effect.scoped(
        Effect.gen(function* () {
          const ws = yield* WsTestClient.connect(wsUrl);
          const sequence = yield* ws.trackPushSequence(WS_METHODS.subscribeServerConfig);
          return yield* sequence.waitForCount(2);
        }),
      );

      const [first, second] = events;
      assert.equal(first?.type, "snapshot");
      if (first?.type === "snapshot") {
        assert.equal(first.version, 1);
        assert.deepEqual(first.config.keybindings, []);
        assert.deepEqual(first.config.issues, []);
        assert.deepEqual(first.config.providers, providers);
        assert.equal(first.config.observability.logsDirectoryPath.endsWith("/logs"), true);
        assert.equal(first.config.observability.localTracingEnabled, true);
        assert.equal(first.config.observability.otlpTracesUrl, "http://localhost:4318/v1/traces");
        assert.equal(first.config.observability.otlpTracesEnabled, true);
        // An OTLP collector consumes browser spans, so browsers are asked for them.
        assert.equal(first.config.observability.browserTracesEnabled, true);
        // Clients learn where metrics go, never the token in the endpoint.
        assert.equal(
          first.config.observability.otlpMetricsUrl,
          "http://localhost:4318/v1/metrics?api_key=__ryco_redacted__",
        );
        assert.notInclude(JSON.stringify(first.config), "metrics-secret");
        assert.equal(first.config.observability.otlpMetricsEnabled, true);
        assert.deepEqual(first.config.settings, DEFAULT_SERVER_SETTINGS);
      }
      assert.deepEqual(second, {
        version: 1,
        type: "keybindingsUpdated",
        payload: { keybindings: [], issues: [] },
      });
      for (let attempt = 0; attempt < 50 && (yield* Ref.get(revalidateCalls)) === 0; attempt += 1) {
        yield* Effect.yieldNow;
      }
      assert.equal(yield* Ref.get(revalidateCalls), 1);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "routes websocket rpc subscribeServerConfig probes stale providers after the snapshot",
    () =>
      Effect.gen(function* () {
        const configLoadStarted = yield* Deferred.make<void>();
        const releaseConfigLoad = yield* Deferred.make<void>();
        const revalidated = yield* Deferred.make<void>();
        const revalidateCalls = yield* Ref.make(0);

        yield* buildAppUnderTest({
          layers: {
            keybindings: {
              loadConfigState: Deferred.succeed(configLoadStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseConfigLoad)),
                Effect.as({ keybindings: [], issues: [] }),
              ),
              streamChanges: Stream.empty,
            },
            providerRegistry: {
              getProviders: Effect.succeed([]),
              revalidateStale: Ref.update(revalidateCalls, (count) => count + 1).pipe(
                Effect.andThen(Deferred.succeed(revalidated, undefined)),
                Effect.as([]),
              ),
            },
          },
        });

        const wsUrl = yield* getWsServerUrl("/ws");
        yield* Effect.scoped(
          Effect.gen(function* () {
            const ws = yield* WsTestClient.connect(wsUrl);
            const sequence = yield* ws.trackPushSequence(WS_METHODS.subscribeServerConfig);
            yield* Deferred.await(configLoadStarted);
            // The config the client waits for is still loading: no probe yet.
            for (let attempt = 0; attempt < 20; attempt += 1) {
              yield* Effect.yieldNow;
            }
            assert.equal(yield* Ref.get(revalidateCalls), 0);
            yield* Deferred.succeed(releaseConfigLoad, undefined);
            const [snapshot] = yield* sequence.waitForCount(1);
            assert.equal(snapshot?.type, "snapshot");
            yield* Deferred.await(revalidated).pipe(Effect.timeout("2 seconds"));
          }),
        );
        assert.equal(yield* Ref.get(revalidateCalls), 1);
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc subscribeServerConfig emits provider status updates", () =>
    Effect.gen(function* () {
      const nextProviders = [
        {
          instanceId: ProviderInstanceId.make("codex"),
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: "1.0.0",
          status: "ready" as const,
          auth: { status: "authenticated" as const },
          checkedAt: "2026-04-11T00:00:00.000Z",
          models: [],
          slashCommands: [],
          skills: [],
        },
      ] as const;

      yield* buildAppUnderTest({
        layers: {
          keybindings: {
            loadConfigState: Effect.succeed({
              keybindings: [],
              issues: [],
            }),
            streamChanges: Stream.empty,
          },
          providerRegistry: {
            getProviders: Effect.succeed([]),
            streamChanges: Stream.succeed(nextProviders),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const events = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.subscribeServerConfig]({}).pipe(
            Stream.map(knownMember),
            Stream.take(2),
            Stream.runCollect,
          ),
        ),
      );

      const [first, second] = Array.from(events);
      assert.equal(first?.type, "snapshot");
      if (first?.type === "snapshot") {
        assert.deepEqual(first.config.providers, []);
      }
      assert.deepEqual(second, {
        version: 1,
        type: "providerStatuses",
        payload: { providers: nextProviders },
      });
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "routes websocket rpc subscribeServerConfig sends only changed providers to a delta client",
    () =>
      Effect.gen(function* () {
        const model = {
          slug: "gpt-5",
          name: "GPT-5",
          isCustom: false,
          capabilities: null,
        } as const;
        const provider = (instanceId: string, status: "ready" | "error") => ({
          instanceId: ProviderInstanceId.make(instanceId),
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: "1.0.0",
          status,
          auth: { status: "authenticated" as const },
          checkedAt: "2026-04-11T00:00:00.000Z",
          models: [model],
          slashCommands: [],
          skills: [],
        });
        const initial = [provider("codex", "ready"), provider("codex-work", "ready")];
        // The second list changes one instance's status only; its catalogs are equal.
        const changed = [provider("codex", "ready"), provider("codex-work", "error")];

        yield* buildAppUnderTest({
          layers: {
            keybindings: {
              loadConfigState: Effect.succeed({ keybindings: [], issues: [] }),
              streamChanges: Stream.empty,
            },
            providerRegistry: {
              getProviders: Effect.succeed(initial),
              streamChanges: Stream.succeed(changed),
            },
          },
        });

        const wsUrl = yield* getWsServerUrl("/ws");
        const events = yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[WS_METHODS.subscribeServerConfig]({ providerStatuses: "delta" }).pipe(
              Stream.map(knownMember),
              Stream.take(2),
              Stream.runCollect,
            ),
          ),
        );

        const [first, second] = Array.from(events);
        assert.equal(first?.type, "snapshot");
        assert.equal(second?.type, "providerStatusesDelta");
        if (second?.type !== "providerStatusesDelta") return;
        assert.deepEqual(second.payload.instanceIds.map(String), ["codex", "codex-work"]);
        assert.equal(second.payload.providers.length, 1);
        const update = second.payload.providers[0]!;
        assert.equal(update.instanceId, "codex-work");
        assert.equal(update.status, "error");
        assert.isFalse("models" in update);
        assert.isFalse("skills" in update);
        assert.isFalse("slashCommands" in update);
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "routes websocket rpc subscribeServerConfig leaves out catalogs the client already holds",
    () =>
      Effect.gen(function* () {
        const provider = (instanceId: string, slug: string) => ({
          instanceId: ProviderInstanceId.make(instanceId),
          driver: ProviderDriverKind.make("codex"),
          enabled: true,
          installed: true,
          version: "1.0.0",
          status: "ready" as const,
          auth: { status: "authenticated" as const },
          checkedAt: "2026-04-11T00:00:00.000Z",
          models: [{ slug, name: slug, isCustom: false, capabilities: null }],
          slashCommands: [],
          skills: [],
        });
        const codex = provider("codex", "gpt-5");
        const claude = provider("claude", "opus");
        yield* buildAppUnderTest({
          layers: {
            keybindings: {
              loadConfigState: Effect.succeed({ keybindings: [], issues: [] }),
              streamChanges: Stream.empty,
            },
            providerRegistry: {
              getProviders: Effect.succeed([codex, claude]),
              streamChanges: Stream.empty,
            },
          },
        });

        const wsUrl = yield* getWsServerUrl("/ws");
        const subscribe = (input: ServerSubscribeConfigInput) =>
          Effect.scoped(
            withWsRpcClient(wsUrl, (client) =>
              client[WS_METHODS.subscribeServerConfig](input).pipe(
                Stream.map(knownMember),
                Stream.take(1),
                Stream.runCollect,
                Effect.map((events) => Array.from(events)[0]),
              ),
            ),
          );
        const first = yield* subscribe({ knownProviderCatalogs: [] });
        assert.equal(first?.type, "snapshot");
        if (first?.type !== "snapshot") return;
        const codexDigest = first.providerCatalogs?.digests[codex.instanceId];
        assert.isString(codexDigest);
        assert.deepEqual(first.providerCatalogs?.omitted, []);

        const second = yield* subscribe({ knownProviderCatalogs: [codexDigest!] });
        if (second?.type !== "snapshot") return assert.fail("expected a snapshot");
        assert.deepEqual(second.providerCatalogs?.omitted.map(String), ["codex"]);
        assert.deepEqual(second.config.providers[0]?.models, []);
        assert.deepEqual(second.config.providers[1]?.models, claude.models);

        // A client that names nothing gets the snapshot older clients get.
        const legacy = yield* subscribe({});
        if (legacy?.type !== "snapshot") return assert.fail("expected a snapshot");
        assert.isFalse("providerCatalogs" in legacy);
        assert.deepEqual(legacy.config.providers[0]?.models, codex.models);
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "routes websocket rpc subscribeServerConfig leaves out config sections the client holds",
    () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest({
          layers: {
            keybindings: {
              loadConfigState: Effect.succeed({
                keybindings: NODE_DEFAULT_RESOLVED_KEYBINDINGS,
                issues: [],
              }),
              streamChanges: Stream.empty,
            },
            providerRegistry: { getProviders: Effect.succeed([]), streamChanges: Stream.empty },
          },
        });
        const wsUrl = yield* getWsServerUrl("/ws");
        const subscribe = (input: ServerSubscribeConfigInput) =>
          Effect.scoped(
            withWsRpcClient(wsUrl, (client) =>
              client[WS_METHODS.subscribeServerConfig](input).pipe(
                Stream.map(knownMember),
                Stream.take(1),
                Stream.runCollect,
                Effect.map((events) => Array.from(events)[0]),
              ),
            ),
          );
        const first = yield* subscribe({ knownConfigSections: [] });
        if (first?.type !== "snapshot") return assert.fail("expected a snapshot");
        const digests = first.configSections?.digests;
        assert.deepEqual(first.configSections?.omitted, []);
        assert.isAbove(first.config.keybindings.length, 0);

        const second = yield* subscribe({
          knownConfigSections: [digests!.settings, digests!.keybindings],
        });
        if (second?.type !== "snapshot") return assert.fail("expected a snapshot");
        assert.deepEqual(second.configSections?.omitted, ["settings", "keybindings"]);
        assert.deepEqual(second.config.keybindings, []);

        // A client that names nothing gets the snapshot older clients get.
        const legacy = yield* subscribe({});
        if (legacy?.type !== "snapshot") return assert.fail("expected a snapshot");
        assert.isFalse("configSections" in legacy);
        assert.deepEqual(legacy.config.keybindings, first.config.keybindings);
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc subscribeServerConfig re-snapshots chats changes", () =>
    Effect.gen(function* () {
      const available = { available: true, root: "/chats" } as const;
      const insideRepository = {
        available: false,
        root: "/repo/chats",
        unavailableReason: "inside-git-repository",
      } as const;
      const current = yield* Ref.make<ServerChatsCapability>(available);
      yield* buildAppUnderTest({
        layers: {
          keybindings: {
            loadConfigState: Effect.succeed({ keybindings: [], issues: [] }),
            streamChanges: Stream.empty,
          },
          providerRegistry: { getProviders: Effect.succeed([]), streamChanges: Stream.empty },
          chatFolders: {
            capability: Ref.get(current),
            // Starts with the capability the snapshot already carried; only the change is sent.
            changes: Stream.make(available, insideRepository).pipe(
              Stream.tap((capability) => Ref.set(current, capability)),
            ),
            allocateChatFolder: () => Effect.die("unused"),
            ensureChatFolder: () => Effect.die("unused"),
            removeEmptyChatFolder: () => Effect.succeed(false),
            isInsideChatsRoot: () => Effect.succeed(false),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const events = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.subscribeServerConfig]({}).pipe(
            Stream.map(knownMember),
            Stream.take(2),
            Stream.runCollect,
          ),
        ),
      );
      const [first, second] = Array.from(events);
      assert.equal(first?.type, "snapshot");
      assert.equal(second?.type, "snapshot");
      if (first?.type === "snapshot" && second?.type === "snapshot") {
        assert.deepEqual(first.config.chats, available);
        assert.deepEqual(second.config.chats, insideRepository);
      }
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "routes websocket rpc subscribeServerLifecycle replays snapshot and streams updates",
    () =>
      Effect.gen(function* () {
        const lifecycleEvents = [
          {
            version: 1 as const,
            sequence: 1,
            type: "welcome" as const,
            payload: {
              environment: testEnvironmentDescriptor,
              cwd: "/tmp/project",
              projectName: "project",
            },
          },
        ] as const;
        const liveEvents = Stream.make({
          version: 1 as const,
          sequence: 2,
          type: "ready" as const,
          payload: { at: new Date().toISOString(), environment: testEnvironmentDescriptor },
        });

        yield* buildAppUnderTest({
          layers: {
            serverLifecycleEvents: {
              snapshot: Effect.succeed({
                sequence: 1,
                events: lifecycleEvents,
              }),
              stream: liveEvents,
            },
          },
        });

        const wsUrl = yield* getWsServerUrl("/ws");
        const { welcome, ready } = yield* Effect.scoped(
          Effect.gen(function* () {
            const ws = yield* WsTestClient.connect(wsUrl);
            const welcome = yield* ws.awaitWelcome();
            const ready = yield* ws.awaitPush(
              WS_METHODS.subscribeServerLifecycle,
              (event) => event.type === "ready",
            );
            return { welcome, ready };
          }),
        );

        assert.equal(welcome.type, "welcome");
        assert.equal(welcome.sequence, 1);
        assert.equal(ready.type, "ready");
        assert.equal(ready.sequence, 2);
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect.each(["crash", "throw"])(
    "fails only the websocket rpc request whose handler does: %s",
    (how) =>
      Effect.gen(function* () {
        const live = yield* Queue.unbounded<ServerLifecycleStreamEvent>();
        const answer = yield* Deferred.make<void>();
        const waiting = yield* Deferred.make<void>();
        const lifecycleEvent = (sequence: number) => ({
          version: 1 as const,
          sequence,
          type: "ready" as const,
          payload: { at: "2026-12-27T00:00:00.000Z", environment: testEnvironmentDescriptor },
        });
        yield* buildAppUnderTest({
          layers: {
            serverLifecycleEvents: {
              snapshot: Effect.succeed({ sequence: 1, events: [lifecycleEvent(1)] }),
              stream: Stream.fromQueue(live),
            },
            terminalManager: {
              clear: ({ terminalId }) => {
                const crash = new Error("the clear handler crashed");
                // Before it returns its effect, which the RpcServer runs outside the request.
                if (terminalId === "throw") throw crash;
                if (terminalId === "crash") return Effect.die(crash);
                return Deferred.succeed(waiting, undefined).pipe(
                  Effect.andThen(Deferred.await(answer)),
                );
              },
            },
          },
        });
        const clear = (client: WsRpcClient, terminalId: string) =>
          client[WS_METHODS.terminalClear]({ threadId: "thread-1", terminalId });

        const wsUrl = yield* getWsServerUrl("/ws");
        const { crashed, inFlight, sequences } = yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            Effect.gen(function* () {
              const subscribed = yield* Deferred.make<void>();
              const stream = yield* client[WS_METHODS.subscribeServerLifecycle]({}).pipe(
                Stream.tap(() => Deferred.succeed(subscribed, undefined)),
                Stream.take(2),
                Stream.runCollect,
                Effect.forkScoped,
              );
              yield* Deferred.await(subscribed);
              const request = yield* clear(client, "slow").pipe(Effect.exit, Effect.forkScoped);
              yield* Deferred.await(waiting);

              const crashed = yield* Effect.exit(clear(client, how));
              yield* Queue.offer(live, lifecycleEvent(2));
              yield* Deferred.succeed(answer, undefined);
              return {
                crashed,
                inFlight: yield* Fiber.join(request),
                sequences: Array.from(yield* Fiber.join(stream), (event) => event.sequence),
              };
            }),
          ),
        );

        assertTrue(Exit.isFailure(crashed));
        assert.include(Cause.pretty(crashed.cause), "the clear handler crashed");
        assertTrue(Exit.isSuccess(inFlight));
        assert.deepEqual(sequences, [1, 2]);
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc projects.searchEntries", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceDir = yield* fs.makeTempDirectoryScoped({ prefix: "ryco-ws-project-search-" });
      yield* fs.writeFileString(
        path.join(workspaceDir, "needle-file.ts"),
        "export const needle = 1;",
      );

      yield* buildAppUnderTest();

      const wsUrl = yield* getWsServerUrl("/ws");
      const response = yield* Effect.scoped(
        Effect.gen(function* () {
          const ws = yield* WsTestClient.connect(wsUrl);
          return yield* ws.rpc(WS_METHODS.projectsSearchEntries, {
            cwd: workspaceDir,
            query: "needle",
            limit: 10,
          });
        }),
      );

      assert.isAtLeast(response.entries.length, 1);
      assert.isTrue(response.entries.some((entry) => entry.path === "needle-file.ts"));
      assert.equal(response.truncated, false);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc projects.searchEntries excludes gitignored files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceDir = yield* fs.makeTempDirectoryScoped({
        prefix: "ryco-ws-project-search-gitignored-",
      });
      yield* fs.writeFileString(path.join(workspaceDir, ".gitignore"), ".venv/\n");
      yield* fs.makeDirectory(path.join(workspaceDir, ".venv", "lib"), { recursive: true });
      yield* fs.writeFileString(
        path.join(workspaceDir, ".venv", "lib", "ignored-search-target.ts"),
        "export const ignored = true;",
      );
      yield* fs.makeDirectory(path.join(workspaceDir, "src"), { recursive: true });
      yield* fs.writeFileString(
        path.join(workspaceDir, "src", "tracked.ts"),
        "export const ok = 1;",
      );

      yield* buildAppUnderTest({
        layers: {
          vcsDriver: {
            isInsideWorkTree: () => Effect.succeed(true),
            listWorkspaceFiles: () =>
              Effect.succeed({
                paths: ["src/tracked.ts"],
                truncated: false,
                freshness: {
                  source: "live-local",
                  observedAt: TEST_EPOCH,
                  expiresAt: Option.none(),
                },
              }),
            filterIgnoredPaths: (_cwd, relativePaths) =>
              Effect.succeed(
                relativePaths.filter((relativePath) => !relativePath.startsWith(".venv/")),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const response = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.projectsSearchEntries]({
            cwd: workspaceDir,
            query: "ignored-search-target",
            limit: 10,
          }),
        ),
      );

      assert.equal(response.entries.length, 0);
      assert.equal(response.truncated, false);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc projects.searchEntries errors", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest();

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.projectsSearchEntries]({
            cwd: "/definitely/not/a/real/workspace/path",
            query: "needle",
            limit: 10,
          }),
        ).pipe(Effect.result),
      );

      assertTrue(result._tag === "Failure");
      assertTrue(result.failure._tag === "ProjectSearchEntriesError");
      assertInclude(
        result.failure.message,
        "Workspace root does not exist: /definitely/not/a/real/workspace/path",
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc projects.searchContent", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceDir = yield* fs.makeTempDirectoryScoped({
        prefix: "ryco-ws-project-content-search-",
      });
      yield* fs.writeFileString(
        path.join(workspaceDir, "needle-file.ts"),
        "const a = 1;\nexport const needle = a;\n",
      );

      yield* buildAppUnderTest();

      const wsUrl = yield* getWsServerUrl("/ws");
      const response = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.projectsSearchContent]({
            cwd: workspaceDir,
            query: "needle",
            limit: 10,
          }),
        ),
      );
      assert.deepEqual(response, {
        matches: [
          {
            path: "needle-file.ts",
            lineNumber: 2,
            preview: "export const needle = a;",
            ranges: [{ start: 13, end: 19 }],
          },
        ],
      });

      const stale = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.projectsSearchContent]({
            cwd: workspaceDir,
            query: "needle",
            limit: 10,
            cursor: "not-issued-here",
          }),
        ).pipe(Effect.result),
      );
      assertTrue(stale._tag === "Failure");
      assertTrue(stale.failure._tag === "ProjectSearchContentError");
      assert.equal(stale.failure.reason, "cursor");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc projects.writeFile", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceDir = yield* fs.makeTempDirectoryScoped({ prefix: "ryco-ws-project-write-" });

      yield* buildAppUnderTest();

      const wsUrl = yield* getWsServerUrl("/ws");
      const response = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.projectsWriteFile]({
            cwd: workspaceDir,
            relativePath: "nested/created.txt",
            contents: "written-by-rpc",
          }),
        ),
      );

      assert.equal(response.relativePath, "nested/created.txt");
      assert.match(response.version, /^sha256:[a-f0-9]{64}$/);
      const persisted = yield* fs.readFileString(path.join(workspaceDir, "nested", "created.txt"));
      assert.equal(persisted, "written-by-rpc");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes guarded project write conflicts with a typed reason", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceDir = yield* fs.makeTempDirectoryScoped({ prefix: "ryco-ws-project-edit-" });
      const filePath = path.join(workspaceDir, "src", "app.ts");
      yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
      yield* fs.writeFileString(filePath, "export const value = 1;\n");

      yield* buildAppUnderTest();

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          Effect.gen(function* () {
            const opened = yield* client[WS_METHODS.projectsReadFile]({
              cwd: workspaceDir,
              relativePath: "src/app.ts",
            });
            yield* fs.writeFileString(filePath, "export const value = 2;\n");
            return yield* client[WS_METHODS.projectsWriteFile]({
              cwd: workspaceDir,
              relativePath: "src/app.ts",
              contents: "export const value = 3;\n",
              expectedVersion: opened.version,
              encoding: opened.encoding,
              lineEnding: opened.lineEnding,
            }).pipe(Effect.result);
          }),
        ),
      );

      assertTrue(result._tag === "Failure");
      assertTrue(result.failure._tag === "ProjectWriteFileError");
      assert.equal(result.failure.reason, "conflict");
      assert.equal(yield* fs.readFileString(filePath), "export const value = 2;\n");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("creates a missing workspace root during websocket project.create dispatch", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parentDir = yield* fs.makeTempDirectoryScoped({ prefix: "ryco-ws-project-create-" });
      const missingWorkspaceRoot = path.join(parentDir, "nested", "new-project");

      yield* buildAppUnderTest();

      const wsUrl = yield* getWsServerUrl("/ws");
      const response = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
            type: "project.create",
            commandId: CommandId.make("cmd-project-create-missing-root"),
            projectId: ProjectId.make("project-create-missing-root"),
            title: "New Project",
            workspaceRoot: missingWorkspaceRoot,
            createWorkspaceRootIfMissing: true,
            defaultModelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5-codex",
            },
            createdAt: new Date().toISOString(),
          }),
        ),
      );
      const stat = yield* fs.stat(missingWorkspaceRoot);

      assert.isAtLeast(response.sequence, 0);
      assert.equal(stat.type, "Directory");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc projects.writeFile errors", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspaceDir = yield* fs.makeTempDirectoryScoped({ prefix: "ryco-ws-project-write-" });

      yield* buildAppUnderTest();

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.projectsWriteFile]({
            cwd: workspaceDir,
            relativePath: "../escape.txt",
            contents: "nope",
          }),
        ).pipe(Effect.result),
      );

      assertTrue(result._tag === "Failure");
      assertTrue(result.failure._tag === "ProjectWriteFileError");
      assert.equal(result.failure.reason, "failed");
      assert.equal(
        result.failure.message,
        "Workspace file path must stay within the project root.",
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc workspace read errors with one wording", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspaceDir = yield* fs.makeTempDirectoryScoped({ prefix: "ryco-ws-project-read-" });

      yield* buildAppUnderTest();

      const wsUrl = yield* getWsServerUrl("/ws");
      const failures = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) => {
          const input = { cwd: workspaceDir, relativePath: "../escape.pdf" };
          return Effect.all([
            client[WS_METHODS.projectsReadFile](input).pipe(Effect.flip),
            client[WS_METHODS.projectsReadFileBinary](input).pipe(Effect.flip),
            client[WS_METHODS.projectsReadFileChunk]({ ...input, offset: 0 }).pipe(Effect.flip),
          ]);
        }),
      );

      assert.deepEqual(
        failures.map((failure) => [failure._tag, failure.message]),
        [
          ["ProjectReadFileError", "Workspace file path must stay within the project root."],
          ["ProjectReadFileBinaryError", "Workspace file path must stay within the project root."],
          ["ProjectReadFileChunkError", "Workspace file path must stay within the project root."],
        ],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc projects.subscribeFileChanges", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspaceDir = yield* fs.makeTempDirectoryScoped({ prefix: "ryco-ws-project-watch-" });
      yield* fs.writeFileString(`${workspaceDir}/app.ts`, "const answer = 42;\n");

      yield* buildAppUnderTest();

      const wsUrl = yield* getWsServerUrl("/ws");
      const [events, outside] = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          Effect.all([
            client[WS_METHODS.projectsSubscribeFileChanges]({
              cwd: workspaceDir,
              relativePath: "app.ts",
            }).pipe(Stream.take(1), Stream.runCollect),
            client[WS_METHODS.projectsSubscribeFileChanges]({
              cwd: workspaceDir,
              relativePath: "../escape.ts",
            }).pipe(Stream.runDrain, Effect.flip),
          ]),
        ),
      );

      // The version a read of these bytes returns, and never the content.
      const read = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.projectsReadFile]({ cwd: workspaceDir, relativePath: "app.ts" }),
        ),
      );
      assert.deepEqual(Array.from(events), [{ type: "current", version: read.version }]);
      assertTrue(outside._tag === "ProjectWatchFileError");
      assert.equal(outside.reason, "outside-root");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc threads.subscribeLocalServers and threads.stopLocalServer", () =>
    Effect.gen(function* () {
      // Windows refuses both (`threadLocalServers` is false there).
      if (process.platform === "win32") return;
      yield* buildAppUnderTest();

      const wsUrl = yield* getWsServerUrl("/ws");
      const threadId = ThreadId.make(`thread-route-servers-${process.pid}`);
      const [lists, stopped] = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          Effect.all([
            client[WS_METHODS.threadsSubscribeLocalServers]({ threadId }).pipe(
              Stream.take(1),
              Stream.runCollect,
            ),
            client[WS_METHODS.threadsStopLocalServer]({
              threadId,
              pid: 2_147_483_000,
              startTimeMs: 1,
              port: 65_000,
            }).pipe(Effect.flip),
          ]),
        ),
      );

      // Nothing on this machine carries the thread's marker.
      assert.deepEqual(
        Array.from(lists).map((list) => [list.threadId, list.servers]),
        [[threadId, []]],
      );
      assertTrue(stopped._tag === "ThreadStopLocalServerError");
      assert.equal(stopped.reason, "not-found");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc shell.openInEditor", () =>
    Effect.gen(function* () {
      let openedInput: { cwd: string; editor: EditorId } | null = null;
      yield* buildAppUnderTest({
        layers: {
          open: {
            openInEditor: (input) =>
              Effect.sync(() => {
                openedInput = input;
              }),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.shellOpenInEditor]({
            cwd: "/tmp/project",
            editor: "cursor",
          }),
        ),
      );

      assert.deepEqual(openedInput, { cwd: "/tmp/project", editor: "cursor" });
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc shell.openInEditor errors", () =>
    Effect.gen(function* () {
      const openError = new OpenError({ message: "Editor command not found: cursor" });
      yield* buildAppUnderTest({
        layers: {
          open: {
            openInEditor: () => Effect.fail(openError),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.shellOpenInEditor]({
            cwd: "/tmp/project",
            editor: "cursor",
          }),
        ).pipe(Effect.result),
      );

      assertFailure(result, openError);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc git methods", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        layers: {
          gitManager: {
            invalidateLocalStatus: () => Effect.void,
            invalidateRemoteStatus: () => Effect.void,
            invalidateStatus: () => Effect.void,
            localStatus: () =>
              Effect.succeed({
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: true,
                refName: "main",
                hasWorkingTreeChanges: false,
                workingTree: { files: [], insertions: 0, deletions: 0 },
              }),
            remoteStatus: () =>
              Effect.succeed({
                hasUpstream: true,
                aheadCount: 0,
                behindCount: 0,
                pr: null,
              }),
            status: () =>
              Effect.succeed({
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: true,
                refName: "main",
                hasWorkingTreeChanges: false,
                workingTree: { files: [], insertions: 0, deletions: 0 },
                hasUpstream: true,
                aheadCount: 0,
                behindCount: 0,
                pr: null,
              }),
            runStackedAction: (input, options) =>
              Effect.gen(function* () {
                const result = {
                  action: "commit" as const,
                  branch: { status: "skipped_not_requested" as const },
                  commit: {
                    status: "created" as const,
                    commitSha: "abc123",
                    subject: "feat: demo",
                  },
                  push: { status: "skipped_not_requested" as const },
                  pr: { status: "skipped_not_requested" as const },
                  toast: {
                    title: "Committed abc123",
                    description: "feat: demo",
                    cta: {
                      kind: "run_action" as const,
                      label: "Push",
                      action: {
                        kind: "push" as const,
                      },
                    },
                  },
                };

                yield* (
                  options?.progressReporter?.publish({
                    actionId: options.actionId ?? input.actionId,
                    cwd: input.cwd,
                    action: input.action,
                    kind: "phase_started",
                    phase: "commit",
                    label: "Committing...",
                  }) ?? Effect.void
                );

                yield* (
                  options?.progressReporter?.publish({
                    actionId: options.actionId ?? input.actionId,
                    cwd: input.cwd,
                    action: input.action,
                    kind: "action_finished",
                    result,
                  }) ?? Effect.void
                );

                return result;
              }),
            resolvePullRequest: () =>
              Effect.succeed({
                pullRequest: {
                  number: 1,
                  title: "Demo PR",
                  url: "https://example.com/pr/1",
                  baseBranch: "main",
                  headBranch: "feature/demo",
                  state: "open",
                },
              }),
            preparePullRequestThread: () =>
              Effect.succeed({
                pullRequest: {
                  number: 1,
                  title: "Demo PR",
                  url: "https://example.com/pr/1",
                  baseBranch: "main",
                  headBranch: "feature/demo",
                  state: "open",
                },
                branch: "feature/demo",
                worktreePath: null,
              }),
          },
          gitVcsDriver: {
            pullCurrentBranch: () =>
              Effect.succeed({
                status: "pulled",
                refName: "main",
                upstreamRef: "origin/main",
              }),
            listRefs: () =>
              Effect.succeed({
                refs: [
                  {
                    name: "main",
                    current: true,
                    isDefault: true,
                    worktreePath: null,
                  },
                ],
                isRepo: true,
                hasPrimaryRemote: true,
                nextCursor: null,
                totalCount: 1,
              }),
            createWorktree: () =>
              Effect.succeed({
                worktree: { path: "/tmp/wt", refName: "feature/demo" },
              }),
            removeWorktree: () => Effect.void,
            createRef: (input) => Effect.succeed({ refName: input.refName }),
            switchRef: (input) => Effect.succeed({ refName: input.refName }),
          },
          vcsDriver: {
            isInsideWorkTree: () => Effect.succeed(true),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");

      const pull = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) => client[WS_METHODS.vcsPull]({ cwd: "/tmp/repo" })),
      );
      assert.equal(pull.status, "pulled");

      const refreshedStatus = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.vcsRefreshStatus]({ cwd: "/tmp/repo" }),
        ),
      );
      assert.equal(refreshedStatus.isRepo, true);

      const stackedEvents = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitRunStackedAction]({
            actionId: "action-1",
            cwd: "/tmp/repo",
            action: "commit",
          }).pipe(
            Stream.runCollect,
            Effect.map((events) => Array.from(events)),
          ),
        ),
      );
      const lastStackedEvent = stackedEvents.at(-1);
      assert.equal(lastStackedEvent?.kind, "action_finished");
      if (lastStackedEvent?.kind === "action_finished") {
        assert.equal(lastStackedEvent.result.action, "commit");
      }

      const resolvedPr = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitResolvePullRequest]({
            cwd: "/tmp/repo",
            reference: "1",
          }),
        ),
      );
      assert.equal(resolvedPr.pullRequest.number, 1);

      const prepared = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitPreparePullRequestThread]({
            cwd: "/tmp/repo",
            reference: "1",
            mode: "local",
          }),
        ),
      );
      assert.equal(prepared.branch, "feature/demo");

      const refs = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) => client[WS_METHODS.vcsListRefs]({ cwd: "/tmp/repo" })),
      );
      assert.equal(refs.refs[0]?.name, "main");

      const worktree = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.vcsCreateWorktree]({
            cwd: "/tmp/repo",
            refName: "main",
            path: null,
          }),
        ),
      );
      assert.equal(worktree.worktree.refName, "feature/demo");

      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.vcsRemoveWorktree]({
            cwd: "/tmp/repo",
            path: "/tmp/wt",
          }),
        ),
      );

      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.vcsCreateRef]({
            cwd: "/tmp/repo",
            refName: "feature/new",
          }),
        ),
      );

      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.vcsSwitchRef]({
            cwd: "/tmp/repo",
            refName: "main",
          }),
        ),
      );

      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.vcsInit]({
            cwd: "/tmp/repo",
          }),
        ),
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  for (const rootScope of ["managed", "environment", "project"] as const) {
    it.effect(
      `creates project worktrees with a fresh Ryco branch using the ${rootScope} root`,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const roots = yield* fs.realPath(
            yield* fs.makeTempDirectoryScoped({ prefix: "rpc-worktree-roots-" }),
          );
          const settings = {
            ...DEFAULT_SERVER_SETTINGS,
            defaultAgentTokenMode: "aggressive" as const,
            worktreeRoot: rootScope === "managed" ? "" : `${roots}/environment`,
            projectWorktreeRoots:
              rootScope === "project" ? { [defaultProjectId]: `${roots}/project` } : {},
          };
          const dispatchedCommands: Array<OrchestrationCommand> = [];
          const createWorktree = vi.fn(
            (input: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) =>
              Effect.succeed({
                worktree: {
                  refName: input.newRefName ?? input.refName,
                  path: "/tmp/project-branch-worktree",
                },
              }),
          );

          const config = yield* buildAppUnderTest({
            layers: {
              serverSettings: { getSettings: Effect.succeed(settings) },
              gitVcsDriver: {
                createWorktree,
              },
              vcsStatusBroadcaster: {
                refreshStatus: () =>
                  Effect.succeed({
                    isRepo: true,
                    hasPrimaryRemote: true,
                    isDefaultRef: false,
                    refName: "ryco/12345678",
                    hasWorkingTreeChanges: false,
                    workingTree: { files: [], insertions: 0, deletions: 0 },
                    hasUpstream: false,
                    aheadCount: 0,
                    behindCount: 0,
                    aheadOfDefaultCount: 0,
                    pr: null,
                  }),
              },
              orchestrationEngine: {
                dispatch: (command) =>
                  Effect.sync(() => {
                    dispatchedCommands.push(command);
                    return { sequence: dispatchedCommands.length };
                  }),
              },
              projectionSnapshotQuery: {
                getProjectShellById: () =>
                  Effect.succeed(
                    Option.some({
                      id: defaultProjectId,
                      title: "Default Project",
                      workspaceRoot: "/tmp/project",
                      projectMetadataDir: ".ryco",
                      repositoryIdentity: null,
                      defaultModelSelection,
                      customSystemPrompt: null,
                      customAvatarContentHash: null,
                      preferredRemoteName: null,
                      scripts: [],
                      createdAt: "2026-05-10T00:00:00.000Z",
                      updatedAt: "2026-05-10T00:00:00.000Z",
                    }),
                  ),
              },
            },
          });

          const wsUrl = yield* getWsServerUrl("/ws");
          yield* Effect.scoped(
            withWsRpcClient(wsUrl, (client) =>
              client[WS_METHODS.gitCreateWorktreeForProject]({
                projectId: defaultProjectId,
                intent: { kind: "branch", branchName: "main" },
              }),
            ),
          );

          const createdWorktreeInput = createWorktree.mock.calls[0]?.[0];
          assert.equal(createdWorktreeInput?.cwd, "/tmp/project");
          assert.equal(createdWorktreeInput?.projectId, defaultProjectId);
          assert.strictEqual(createdWorktreeInput?.settingsSnapshot, settings);
          assert.equal(createdWorktreeInput?.refName, "main");
          assert.match(createdWorktreeInput?.newRefName ?? "", /^ryco\/[0-9a-f]{8}$/);
          const expectedRoot =
            rootScope === "managed"
              ? (yield* Path.Path).join(yield* fs.realPath(config.baseDir), "worktrees")
              : `${roots}/${rootScope}`;
          assert.match(
            createdWorktreeInput?.path ?? "",
            new RegExp(
              `^${expectedRoot.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[a-f0-9]{4}_default-project/[a-f0-9]{4}_main$`,
            ),
          );

          const worktreeCreate = dispatchedCommands.find(
            (command): command is Extract<OrchestrationCommand, { type: "worktree.create" }> =>
              command.type === "worktree.create",
          );
          assert.equal(worktreeCreate?.origin, "branch");
          assert.equal(worktreeCreate?.branch, createdWorktreeInput?.newRefName);
          assert.deepInclude(
            dispatchedCommands.find((command) => command.type === "thread.create"),
            { tokenMode: "aggressive" },
          );
        }).pipe(Effect.provide(NodeHttpServer.layerTest)),
    );
  }

  it.effect("creates app-managed worktrees beneath a restricted workspace root", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceAccessRoot = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "ryco-server-restricted-worktrees-",
      });
      const canonicalWorkspaceAccessRoot = yield* fileSystem.realPath(workspaceAccessRoot);
      const projectRoot = path.join(canonicalWorkspaceAccessRoot, "project");
      yield* fileSystem.makeDirectory(projectRoot);
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const createWorktree = vi.fn(
        (input: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) => {
          if (input.path === null) {
            return Effect.die("Expected an explicit worktree path");
          }
          return fileSystem.makeDirectory(input.path, { recursive: true }).pipe(
            Effect.orDie,
            Effect.as({
              worktree: {
                refName: input.newRefName ?? input.refName,
                path: input.path,
              },
            }),
          );
        },
      );

      const config = yield* buildAppUnderTest({
        config: {
          cwd: canonicalWorkspaceAccessRoot,
          workspaceAccessRoot: canonicalWorkspaceAccessRoot,
        },
        layers: {
          gitVcsDriver: {
            createWorktree,
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                return { sequence: dispatchedCommands.length };
              }),
          },
          projectionSnapshotQuery: {
            getProjectShellById: () =>
              Effect.succeed(
                Option.some({
                  id: defaultProjectId,
                  title: "Restricted project",
                  workspaceRoot: projectRoot,
                  projectMetadataDir: ".ryco",
                  repositoryIdentity: null,
                  defaultModelSelection,
                  customSystemPrompt: null,
                  customAvatarContentHash: null,
                  preferredRemoteName: null,
                  scripts: [],
                  createdAt: "2026-05-10T00:00:00.000Z",
                  updatedAt: "2026-05-10T00:00:00.000Z",
                }),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitCreateWorktreeForProject]({
            projectId: defaultProjectId,
            intent: { kind: "branch", branchName: "main" },
          }),
        ),
      );

      const createdPath = createWorktree.mock.calls[0]?.[0].path;
      assert.isString(createdPath);
      assert.isTrue(createdPath!.startsWith(`${resolveManagedWorktreesRoot(config)}${path.sep}`));
      const worktreeCreate = dispatchedCommands.find(
        (command): command is Extract<OrchestrationCommand, { type: "worktree.create" }> =>
          command.type === "worktree.create",
      );
      assert.equal(worktreeCreate?.worktreePath, createdPath);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("creates project worktrees from pull requests using PR preparation", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const root = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped({
        prefix: "pr-configured-roots-",
      });
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const createWorktree = vi.fn(
        (_input: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) =>
          Effect.succeed({
            worktree: {
              refName: "unexpected",
              path: "/tmp/unexpected",
            },
          }),
      );
      const preparePullRequestThread = vi.fn(
        (_input: Parameters<GitManagerShape["preparePullRequestThread"]>[0]) =>
          Effect.succeed({
            pullRequest: {
              number: 42,
              title: "Fix worktree creation",
              url: "https://example.com/pull/42",
              baseBranch: "main",
              headBranch: "feature/worktree-pr",
              state: "open" as const,
            },
            branch: "feature/worktree-pr",
            worktreePath: "/tmp/project-pr-worktree",
          }),
      );
      const refreshStatus = vi.fn((_: string) =>
        Effect.succeed({
          isRepo: true,
          hasPrimaryRemote: true,
          isDefaultRef: false,
          refName: "feature/worktree-pr",
          hasWorkingTreeChanges: false,
          workingTree: { files: [], insertions: 0, deletions: 0 },
          hasUpstream: true,
          aheadCount: 0,
          behindCount: 0,
          aheadOfDefaultCount: 0,
          pr: null,
        }),
      );

      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        worktreeRoot: `${root}/environment`,
        projectWorktreeRoots: { [defaultProjectId]: `${root}/project` },
      };
      yield* buildAppUnderTest({
        layers: {
          serverSettings: {
            getSettings: Effect.succeed(settings),
          },
          gitManager: {
            preparePullRequestThread,
          },
          gitVcsDriver: {
            createWorktree,
            listWorktreePaths: () => Effect.succeed([]),
            listLocalBranchNames: () => Effect.succeed([]),
          },
          vcsDriver: {
            isInsideWorkTree: () => Effect.succeed(true),
          },
          vcsStatusBroadcaster: {
            refreshStatus,
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                return { sequence: dispatchedCommands.length };
              }),
          },
          projectionSnapshotQuery: {
            getProjectShellById: () =>
              Effect.succeed(
                Option.some({
                  id: defaultProjectId,
                  title: "Default Project",
                  workspaceRoot: "/tmp/project",
                  projectMetadataDir: ".ryco",
                  repositoryIdentity: null,
                  defaultModelSelection,
                  customSystemPrompt: null,
                  customAvatarContentHash: null,
                  preferredRemoteName: null,
                  scripts: [],
                  createdAt: "2026-05-10T00:00:00.000Z",
                  updatedAt: "2026-05-10T00:00:00.000Z",
                }),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitCreateWorktreeForProject]({
            projectId: defaultProjectId,
            intent: { kind: "pr", number: 42 },
          }),
        ),
      );

      assert.equal(createWorktree.mock.calls.length, 0);
      assert.deepEqual(preparePullRequestThread.mock.calls[0]?.[0], {
        settingsSnapshot: settings,
        cwd: "/tmp/project",
        reference: "42",
        mode: "worktree",
        projectId: defaultProjectId,
        worktreeLocation: undefined,
        worktreesDir: preparePullRequestThread.mock.calls[0]?.[0].worktreesDir,
      });
      assert.match(
        path.basename(preparePullRequestThread.mock.calls[0]![0].worktreesDir!),
        /^[a-f0-9]{4}_default-project$/,
      );
      assert.equal(
        path.dirname(preparePullRequestThread.mock.calls[0]![0].worktreesDir!),
        path.join(root, "project"),
      );

      const worktreeCreate = dispatchedCommands.find(
        (command): command is Extract<OrchestrationCommand, { type: "worktree.create" }> =>
          command.type === "worktree.create",
      );
      const threadCreate = dispatchedCommands.find(
        (command): command is Extract<OrchestrationCommand, { type: "thread.create" }> =>
          command.type === "thread.create",
      );
      assert.equal(worktreeCreate?.origin, "pr");
      assert.equal(worktreeCreate?.branch, "feature/worktree-pr");
      assert.equal(worktreeCreate?.worktreePath, "/tmp/project-pr-worktree");
      assert.equal(threadCreate?.worktreePath, "/tmp/project-pr-worktree");
      assert.equal(refreshStatus.mock.calls[0]?.[0], "/tmp/project-pr-worktree");
      assert.equal(worktreeCreate?.prNumber, 42);
      assert.equal(worktreeCreate?.prTitle, "Fix worktree creation");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("creates project worktrees from issues with a generated issue branch", () =>
    Effect.gen(function* () {
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const generateBranchName = vi.fn<TextGenerationShape["generateBranchName"]>((_input) =>
        Effect.succeed({ branch: "fix/generated-issue-branch" }),
      );
      const createWorktree = vi.fn(
        (input: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) =>
          Effect.succeed({
            worktree: {
              refName: input.newRefName ?? input.refName,
              path: "/tmp/project-issue-worktree",
            },
          }),
      );

      yield* buildAppUnderTest({
        layers: {
          gitVcsDriver: {
            createWorktree,
          },
          vcsStatusBroadcaster: {
            refreshStatus: () =>
              Effect.succeed({
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: false,
                refName: "issue/42-abc123",
                hasWorkingTreeChanges: false,
                workingTree: { files: [], insertions: 0, deletions: 0 },
                hasUpstream: false,
                aheadCount: 0,
                behindCount: 0,
                aheadOfDefaultCount: 0,
                pr: null,
              }),
          },
          textGeneration: {
            generateBranchName,
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                return { sequence: dispatchedCommands.length };
              }),
          },
          projectionSnapshotQuery: {
            getProjectShellById: () =>
              Effect.succeed(
                Option.some({
                  id: defaultProjectId,
                  title: "Default Project",
                  workspaceRoot: "/tmp/project",
                  projectMetadataDir: ".ryco",
                  repositoryIdentity: null,
                  defaultModelSelection,
                  customSystemPrompt: null,
                  customAvatarContentHash: null,
                  preferredRemoteName: null,
                  scripts: [],
                  createdAt: "2026-05-10T00:00:00.000Z",
                  updatedAt: "2026-05-10T00:00:00.000Z",
                }),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitCreateWorktreeForProject]({
            projectId: defaultProjectId,
            intent: {
              kind: "issue",
              number: 42,
              title: "Fix broken reconnects",
              body: "Sessions should recover after restart.",
            },
          }),
        ),
      );

      const createdWorktreeInput = createWorktree.mock.calls[0]?.[0];
      assert.equal(createdWorktreeInput?.refName, "HEAD");
      assert.equal(createdWorktreeInput?.newRefName, "fix/generated-issue-branch");
      const branchGenerationInput = generateBranchName.mock.calls[0]?.[0];
      assert.equal(branchGenerationInput?.cwd, "/tmp/project");
      assert.deepEqual(
        branchGenerationInput?.modelSelection,
        DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
      );
      assert.match(branchGenerationInput?.message ?? "", /Fix broken reconnects/);
      assert.match(branchGenerationInput?.message ?? "", /Sessions should recover after restart/);

      const worktreeCreate = dispatchedCommands.find(
        (command): command is Extract<OrchestrationCommand, { type: "worktree.create" }> =>
          command.type === "worktree.create",
      );
      assert.equal(worktreeCreate?.origin, "issue");
      assert.equal(worktreeCreate?.branch, createdWorktreeInput?.newRefName);
      assert.equal(worktreeCreate?.issueNumber, 42);
      assert.equal(worktreeCreate?.issueTitle, "Fix broken reconnects");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("creates project worktrees from Jira work items", () =>
    Effect.gen(function* () {
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const generateBranchName = vi.fn<TextGenerationShape["generateBranchName"]>((_input) =>
        Effect.succeed({ branch: "super-toll" }),
      );
      const createWorktree = vi.fn(
        (input: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) =>
          Effect.succeed({
            worktree: {
              refName: input.newRefName ?? input.refName,
              path: "/tmp/project-jira-worktree",
            },
          }),
      );

      yield* buildAppUnderTest({
        layers: {
          gitVcsDriver: {
            createWorktree,
          },
          vcsStatusBroadcaster: {
            refreshStatus: () =>
              Effect.succeed({
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: false,
                refName: "KAN-4-super-toll",
                hasWorkingTreeChanges: false,
                workingTree: { files: [], insertions: 0, deletions: 0 },
                hasUpstream: false,
                aheadCount: 0,
                behindCount: 0,
                aheadOfDefaultCount: 0,
                pr: null,
              }),
          },
          textGeneration: {
            generateBranchName,
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                return { sequence: dispatchedCommands.length };
              }),
          },
          projectionSnapshotQuery: {
            getProjectShellById: () =>
              Effect.succeed(
                Option.some({
                  id: defaultProjectId,
                  title: "Default Project",
                  workspaceRoot: "/tmp/project",
                  projectMetadataDir: ".ryco",
                  repositoryIdentity: null,
                  defaultModelSelection,
                  customSystemPrompt: null,
                  customAvatarContentHash: null,
                  preferredRemoteName: null,
                  scripts: [],
                  createdAt: "2026-05-10T00:00:00.000Z",
                  updatedAt: "2026-05-10T00:00:00.000Z",
                }),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitCreateWorktreeForProject]({
            projectId: defaultProjectId,
            intent: {
              kind: "workItem",
              provider: "jira",
              key: "KAN-4",
              title: "SUPER TOLL",
              state: "open",
              stateName: "Next to come",
              url: "https://ryco-app.atlassian.net/browse/KAN-4",
            },
          }),
        ),
      );

      const createdWorktreeInput = createWorktree.mock.calls[0]?.[0];
      assert.equal(createdWorktreeInput?.refName, "HEAD");
      assert.equal(createdWorktreeInput?.newRefName, "KAN-4-super-toll");
      const branchGenerationInput = generateBranchName.mock.calls[0]?.[0];
      assert.match(branchGenerationInput?.message ?? "", /KAN-4/);
      assert.match(branchGenerationInput?.message ?? "", /SUPER TOLL/);

      const worktreeCreate = dispatchedCommands.find(
        (command): command is Extract<OrchestrationCommand, { type: "worktree.create" }> =>
          command.type === "worktree.create",
      );
      assert.equal(worktreeCreate?.origin, "issue");
      assert.equal(worktreeCreate?.issueNumber, null);
      assert.equal(worktreeCreate?.workItemProvider, "jira");
      assert.equal(worktreeCreate?.workItemKey, "KAN-4");
      assert.equal(worktreeCreate?.workItemTitle, "SUPER TOLL");
      assert.equal(worktreeCreate?.workItemState, "open");
      assert.equal(worktreeCreate?.workItemStateName, "Next to come");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("creates Jira work item worktrees from an existing branch", () =>
    Effect.gen(function* () {
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const generateBranchName = vi.fn<TextGenerationShape["generateBranchName"]>((_input) =>
        Effect.succeed({ branch: "should-not-be-used" }),
      );
      const createWorktree = vi.fn(
        (input: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) =>
          Effect.succeed({
            worktree: {
              refName: input.newRefName ?? input.refName,
              path: "/tmp/project-jira-existing-branch-worktree",
            },
          }),
      );

      yield* buildAppUnderTest({
        layers: {
          gitVcsDriver: {
            createWorktree,
          },
          vcsStatusBroadcaster: {
            refreshStatus: () =>
              Effect.succeed({
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: false,
                refName: "feature/KAN-4-existing",
                hasWorkingTreeChanges: false,
                workingTree: { files: [], insertions: 0, deletions: 0 },
                hasUpstream: false,
                aheadCount: 0,
                behindCount: 0,
                aheadOfDefaultCount: 0,
                pr: null,
              }),
          },
          textGeneration: {
            generateBranchName,
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                return { sequence: dispatchedCommands.length };
              }),
          },
          projectionSnapshotQuery: {
            getProjectShellById: () =>
              Effect.succeed(
                Option.some({
                  id: defaultProjectId,
                  title: "Default Project",
                  workspaceRoot: "/tmp/project",
                  projectMetadataDir: ".ryco",
                  repositoryIdentity: null,
                  defaultModelSelection,
                  customSystemPrompt: null,
                  customAvatarContentHash: null,
                  preferredRemoteName: null,
                  scripts: [],
                  createdAt: "2026-05-10T00:00:00.000Z",
                  updatedAt: "2026-05-10T00:00:00.000Z",
                }),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitCreateWorktreeForProject]({
            projectId: defaultProjectId,
            intent: {
              kind: "workItem",
              provider: "jira",
              key: "KAN-4",
              title: "SUPER TOLL",
              state: "open",
              stateName: "Next to come",
              url: "https://ryco-app.atlassian.net/browse/KAN-4",
              branchSource: "existing",
              branchName: "feature/KAN-4-existing",
            },
          }),
        ),
      );

      const createdWorktreeInput = createWorktree.mock.calls[0]?.[0];
      assert.equal(createdWorktreeInput?.refName, "feature/KAN-4-existing");
      assert.equal(createdWorktreeInput?.newRefName, undefined);
      assert.equal(generateBranchName.mock.calls.length, 0);

      const worktreeCreate = dispatchedCommands.find(
        (command): command is Extract<OrchestrationCommand, { type: "worktree.create" }> =>
          command.type === "worktree.create",
      );
      assert.equal(worktreeCreate?.branch, "feature/KAN-4-existing");
      assert.equal(worktreeCreate?.workItemProvider, "jira");
      assert.equal(worktreeCreate?.workItemKey, "KAN-4");
      assert.equal(worktreeCreate?.workItemTitle, "SUPER TOLL");
      assert.equal(worktreeCreate?.workItemState, "open");
      assert.equal(worktreeCreate?.workItemStateName, "Next to come");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("makes a source worktree's thread under the client's id, and finds it on a retry", () =>
    Effect.gen(function* () {
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const clientThreadId = ThreadId.make("thread-client-chosen");
      let made: OrchestrationThreadShell | null = null;
      const createWorktree = vi.fn(
        (input: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) =>
          Effect.succeed({
            worktree: {
              refName: input.newRefName ?? input.refName,
              path: "/tmp/project-client-thread-worktree",
            },
          }),
      );

      yield* buildAppUnderTest({
        layers: {
          gitVcsDriver: { createWorktree },
          vcsStatusBroadcaster: {
            refreshStatus: () =>
              Effect.succeed({
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: false,
                refName: "feature/KAN-5",
                hasWorkingTreeChanges: false,
                workingTree: { files: [], insertions: 0, deletions: 0 },
                hasUpstream: false,
                aheadCount: 0,
                behindCount: 0,
                aheadOfDefaultCount: 0,
                pr: null,
              }),
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                if (command.type === "thread.attach-to-worktree") {
                  made = makeDefaultOrchestrationThreadShell({
                    id: command.threadId,
                    worktreeId: command.worktreeId,
                  });
                }
                return { sequence: dispatchedCommands.length };
              }),
          },
          projectionSnapshotQuery: {
            getThreadShellById: () => Effect.succeed(Option.fromNullishOr(made)),
            getProjectShellById: () =>
              Effect.succeed(
                Option.some({
                  id: defaultProjectId,
                  title: "Default Project",
                  workspaceRoot: "/tmp/project",
                  projectMetadataDir: ".ryco",
                  repositoryIdentity: null,
                  defaultModelSelection,
                  customSystemPrompt: null,
                  customAvatarContentHash: null,
                  preferredRemoteName: null,
                  scripts: [],
                  createdAt: "2026-05-10T00:00:00.000Z",
                  updatedAt: "2026-05-10T00:00:00.000Z",
                }),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const create = () =>
        Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[WS_METHODS.gitCreateWorktreeForProject]({
              projectId: defaultProjectId,
              threadId: clientThreadId,
              intent: {
                kind: "workItem",
                provider: "jira",
                key: "KAN-5",
                title: "Retry me",
                state: "open",
                stateName: "To do",
                url: "https://ryco-app.atlassian.net/browse/KAN-5",
                branchSource: "existing",
                branchName: "feature/KAN-5",
              },
            }),
          ),
        );

      const first = yield* create();
      assert.equal(first.sessionId, clientThreadId);
      const threadCreate = dispatchedCommands.find((command) => command.type === "thread.create");
      assert.equal(
        threadCreate?.type === "thread.create" ? threadCreate.threadId : null,
        clientThreadId,
      );
      const dispatchedBeforeRetry = dispatchedCommands.length;

      // The reply was lost and the client asks again: nothing new is made.
      const retry = yield* create();
      assert.deepEqual(retry, { worktreeId: first.worktreeId, sessionId: clientThreadId });
      assert.equal(createWorktree.mock.calls.length, 1);
      assert.equal(dispatchedCommands.length, dispatchedBeforeRetry);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("uses branchName and baseBranch overrides when provided on issue intent", () =>
    Effect.gen(function* () {
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const createWorktree = vi.fn(
        (input: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) =>
          Effect.succeed({
            worktree: {
              refName: input.newRefName ?? input.refName,
              path: "/tmp/project-issue-worktree-override",
            },
          }),
      );

      yield* buildAppUnderTest({
        layers: {
          gitVcsDriver: {
            createWorktree,
          },
          vcsStatusBroadcaster: {
            refreshStatus: () =>
              Effect.succeed({
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: false,
                refName: "custom/branch",
                hasWorkingTreeChanges: false,
                workingTree: { files: [], insertions: 0, deletions: 0 },
                hasUpstream: false,
                aheadCount: 0,
                behindCount: 0,
                aheadOfDefaultCount: 0,
                pr: null,
              }),
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                return { sequence: dispatchedCommands.length };
              }),
          },
          projectionSnapshotQuery: {
            getProjectShellById: () =>
              Effect.succeed(
                Option.some({
                  id: defaultProjectId,
                  title: "Default Project",
                  workspaceRoot: "/tmp/project",
                  projectMetadataDir: ".ryco",
                  repositoryIdentity: null,
                  defaultModelSelection,
                  customSystemPrompt: null,
                  customAvatarContentHash: null,
                  preferredRemoteName: null,
                  scripts: [],
                  createdAt: "2026-05-10T00:00:00.000Z",
                  updatedAt: "2026-05-10T00:00:00.000Z",
                }),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitCreateWorktreeForProject]({
            projectId: defaultProjectId,
            intent: {
              kind: "issue",
              number: 42,
              branchName: "custom/branch",
              baseBranch: "release/next",
            },
          }),
        ),
      );

      const createdWorktreeInput = createWorktree.mock.calls[0]?.[0];
      assert.equal(createdWorktreeInput?.refName, "release/next");
      assert.equal(createdWorktreeInput?.newRefName, "custom/branch");

      const worktreeCreate = dispatchedCommands.find(
        (command): command is Extract<OrchestrationCommand, { type: "worktree.create" }> =>
          command.type === "worktree.create",
      );
      assert.equal(worktreeCreate?.origin, "issue");
      assert.equal(worktreeCreate?.branch, "custom/branch");
      assert.equal(worktreeCreate?.issueNumber, 42);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("falls back to deterministic issue branch when issue branch generation fails", () =>
    Effect.gen(function* () {
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const generateBranchName = vi.fn<TextGenerationShape["generateBranchName"]>(() =>
        Effect.fail(
          new TextGenerationError({
            operation: "generateBranchName",
            detail: "generation unavailable",
          }),
        ),
      );
      const createWorktree = vi.fn(
        (input: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) =>
          Effect.succeed({
            worktree: {
              refName: input.newRefName ?? input.refName,
              path: "/tmp/project-issue-worktree-fallback",
            },
          }),
      );

      yield* buildAppUnderTest({
        layers: {
          gitVcsDriver: {
            createWorktree,
          },
          vcsStatusBroadcaster: {
            refreshStatus: () =>
              Effect.succeed({
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: false,
                refName: "issue/42-abc123",
                hasWorkingTreeChanges: false,
                workingTree: { files: [], insertions: 0, deletions: 0 },
                hasUpstream: false,
                aheadCount: 0,
                behindCount: 0,
                aheadOfDefaultCount: 0,
                pr: null,
              }),
          },
          textGeneration: {
            generateBranchName,
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                return { sequence: dispatchedCommands.length };
              }),
          },
          projectionSnapshotQuery: {
            getProjectShellById: () =>
              Effect.succeed(
                Option.some({
                  id: defaultProjectId,
                  title: "Default Project",
                  workspaceRoot: "/tmp/project",
                  projectMetadataDir: ".ryco",
                  repositoryIdentity: null,
                  defaultModelSelection,
                  customSystemPrompt: null,
                  customAvatarContentHash: null,
                  preferredRemoteName: null,
                  scripts: [],
                  createdAt: "2026-05-10T00:00:00.000Z",
                  updatedAt: "2026-05-10T00:00:00.000Z",
                }),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitCreateWorktreeForProject]({
            projectId: defaultProjectId,
            intent: { kind: "issue", number: 42 },
          }),
        ),
      );

      const createdWorktreeInput = createWorktree.mock.calls[0]?.[0];
      assert.equal(createdWorktreeInput?.refName, "HEAD");
      assert.equal(createdWorktreeInput?.newRefName, "issue/42-73475c");
      assert.notEqual(createdWorktreeInput?.newRefName, "custom/branch");
      assert.equal(generateBranchName.mock.calls.length, 1);

      const worktreeCreate = dispatchedCommands.find(
        (command): command is Extract<OrchestrationCommand, { type: "worktree.create" }> =>
          command.type === "worktree.create",
      );
      assert.equal(worktreeCreate?.origin, "issue");
      assert.equal(worktreeCreate?.branch, "issue/42-73475c");
      assert.equal(worktreeCreate?.issueNumber, 42);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("cleans up branch worktrees when orchestration dispatch fails", () =>
    Effect.gen(function* () {
      const removeWorktree = vi.fn(
        (_input: Parameters<GitVcsDriver.GitVcsDriverShape["removeWorktree"]>[0]) => Effect.void,
      );
      const deleteBranch = vi.fn(
        (_input: Parameters<GitVcsDriver.GitVcsDriverShape["deleteBranch"]>[0]) => Effect.void,
      );

      yield* buildAppUnderTest({
        layers: {
          gitVcsDriver: {
            createWorktree: (input) =>
              Effect.succeed({
                worktree: {
                  refName: input.newRefName ?? input.refName,
                  path: "/tmp/project-branch-cleanup-worktree",
                },
              }),
            removeWorktree,
            deleteBranch,
          },
          orchestrationEngine: {
            dispatch: (command) =>
              command.type === "thread.create"
                ? Effect.fail(
                    new OrchestrationListenerCallbackError({
                      listener: "domain-event",
                      detail: "thread create failed",
                    }),
                  )
                : Effect.succeed({ sequence: 1 }),
          },
          projectionSnapshotQuery: {
            getProjectShellById: () =>
              Effect.succeed(
                Option.some({
                  id: defaultProjectId,
                  title: "Default Project",
                  workspaceRoot: "/tmp/project",
                  projectMetadataDir: ".ryco",
                  repositoryIdentity: null,
                  defaultModelSelection,
                  customSystemPrompt: null,
                  customAvatarContentHash: null,
                  preferredRemoteName: null,
                  scripts: [],
                  createdAt: "2026-05-10T00:00:00.000Z",
                  updatedAt: "2026-05-10T00:00:00.000Z",
                }),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitCreateWorktreeForProject]({
            projectId: defaultProjectId,
            intent: { kind: "branch", branchName: "main" },
          }),
        ).pipe(Effect.result),
      );

      assert.equal(result._tag, "Failure");
      assert.deepEqual(removeWorktree.mock.calls[0]?.[0], {
        cwd: "/tmp/project",
        path: "/tmp/project-branch-cleanup-worktree",
        force: true,
      });
      assert.equal(deleteBranch.mock.calls[0]?.[0]?.cwd, "/tmp/project");
      assert.match(deleteBranch.mock.calls[0]?.[0]?.refName ?? "", /^ryco\/[0-9a-f]{8}$/);
      assert.equal(deleteBranch.mock.calls[0]?.[0]?.force, true);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("cleans up owned prepared PR worktrees when orchestration dispatch fails", () =>
    Effect.gen(function* () {
      const removeWorktree = vi.fn(
        (_input: Parameters<GitVcsDriver.GitVcsDriverShape["removeWorktree"]>[0]) => Effect.void,
      );
      const deleteBranch = vi.fn(
        (_input: Parameters<GitVcsDriver.GitVcsDriverShape["deleteBranch"]>[0]) => Effect.void,
      );

      yield* buildAppUnderTest({
        layers: {
          gitManager: {
            preparePullRequestThread: () =>
              Effect.succeed({
                pullRequest: {
                  number: 42,
                  title: "Fix worktree creation",
                  url: "https://example.com/pull/42",
                  baseBranch: "main",
                  headBranch: "feature/worktree-pr",
                  state: "open" as const,
                },
                branch: "feature/worktree-pr",
                worktreePath: "/tmp/project-pr-cleanup-worktree",
              }),
          },
          gitVcsDriver: {
            listWorktreePaths: () => Effect.succeed([]),
            listLocalBranchNames: () => Effect.succeed([]),
            removeWorktree,
            deleteBranch,
          },
          vcsDriver: {
            isInsideWorkTree: () => Effect.succeed(true),
          },
          orchestrationEngine: {
            dispatch: (command) =>
              command.type === "thread.create"
                ? Effect.fail(
                    new OrchestrationListenerCallbackError({
                      listener: "domain-event",
                      detail: "thread create failed",
                    }),
                  )
                : Effect.succeed({ sequence: 1 }),
          },
          projectionSnapshotQuery: {
            getProjectShellById: () =>
              Effect.succeed(
                Option.some({
                  id: defaultProjectId,
                  title: "Default Project",
                  workspaceRoot: "/tmp/project",
                  projectMetadataDir: ".ryco",
                  repositoryIdentity: null,
                  defaultModelSelection,
                  customSystemPrompt: null,
                  customAvatarContentHash: null,
                  preferredRemoteName: null,
                  scripts: [],
                  createdAt: "2026-05-10T00:00:00.000Z",
                  updatedAt: "2026-05-10T00:00:00.000Z",
                }),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitCreateWorktreeForProject]({
            projectId: defaultProjectId,
            intent: { kind: "pr", number: 42 },
          }),
        ).pipe(Effect.result),
      );

      assert.equal(result._tag, "Failure");
      assert.deepEqual(removeWorktree.mock.calls[0]?.[0], {
        cwd: "/tmp/project",
        path: "/tmp/project-pr-cleanup-worktree",
        force: true,
      });
      assert.deepEqual(deleteBranch.mock.calls[0]?.[0], {
        cwd: "/tmp/project",
        refName: "feature/worktree-pr",
        force: true,
      });
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("keeps reused prepared PR worktrees when orchestration dispatch fails", () =>
    Effect.gen(function* () {
      const removeWorktree = vi.fn(
        (_input: Parameters<GitVcsDriver.GitVcsDriverShape["removeWorktree"]>[0]) => Effect.void,
      );
      const deleteBranch = vi.fn(
        (_input: Parameters<GitVcsDriver.GitVcsDriverShape["deleteBranch"]>[0]) => Effect.void,
      );

      yield* buildAppUnderTest({
        layers: {
          gitManager: {
            preparePullRequestThread: () =>
              Effect.succeed({
                pullRequest: {
                  number: 42,
                  title: "Fix worktree creation",
                  url: "https://example.com/pull/42",
                  baseBranch: "main",
                  headBranch: "feature/worktree-pr",
                  state: "open" as const,
                },
                branch: "feature/worktree-pr",
                worktreePath: "/tmp/project-pr-reused-worktree",
              }),
          },
          gitVcsDriver: {
            listWorktreePaths: () => Effect.succeed(["/tmp/project-pr-reused-worktree"]),
            listLocalBranchNames: () => Effect.succeed(["feature/worktree-pr"]),
            removeWorktree,
            deleteBranch,
          },
          vcsDriver: {
            isInsideWorkTree: () => Effect.succeed(true),
          },
          orchestrationEngine: {
            dispatch: (command) =>
              command.type === "thread.create"
                ? Effect.fail(
                    new OrchestrationListenerCallbackError({
                      listener: "domain-event",
                      detail: "thread create failed",
                    }),
                  )
                : Effect.succeed({ sequence: 1 }),
          },
          projectionSnapshotQuery: {
            getProjectShellById: () =>
              Effect.succeed(
                Option.some({
                  id: defaultProjectId,
                  title: "Default Project",
                  workspaceRoot: "/tmp/project",
                  projectMetadataDir: ".ryco",
                  repositoryIdentity: null,
                  defaultModelSelection,
                  customSystemPrompt: null,
                  customAvatarContentHash: null,
                  preferredRemoteName: null,
                  scripts: [],
                  createdAt: "2026-05-10T00:00:00.000Z",
                  updatedAt: "2026-05-10T00:00:00.000Z",
                }),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitCreateWorktreeForProject]({
            projectId: defaultProjectId,
            intent: { kind: "pr", number: 42 },
          }),
        ).pipe(Effect.result),
      );

      assert.equal(result._tag, "Failure");
      assert.equal(removeWorktree.mock.calls.length, 0);
      assert.equal(deleteBranch.mock.calls.length, 0);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes legacy worktree deletion through the lifecycle service", () =>
    Effect.gen(function* () {
      const worktreeId = WorktreeId.make("worktree-stale-delete");
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const requests: Array<Parameters<WorkspaceLifecycleShape["applyCurrent"]>[0]> = [];
      let removeWorktreeCalls = 0;

      yield* buildAppUnderTest({
        layers: {
          gitVcsDriver: {
            removeWorktree: () =>
              Effect.sync(() => {
                removeWorktreeCalls += 1;
              }),
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                return { sequence: dispatchedCommands.length };
              }),
          },
          workspaceLifecycle: {
            applyCurrent: (request) =>
              Effect.sync(() => {
                requests.push(request);
                return { outcome: "completed" as const, message: "done", steps: [] };
              }),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitDeleteWorktree]({ worktreeId, deleteBranch: false }),
        ),
      );
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitDeleteWorktree]({ worktreeId, deleteBranch: false, force: true }),
        ),
      );

      // The old path force-removed files and cascaded thread deletion; now the shared
      // service decides, and conversations are never deleted.
      assert.deepEqual(
        requests.map((request) => request.action),
        ["remove-checkout", "remove-stale-record"],
      );
      assert.equal(removeWorktreeCalls, 0);
      assert.isFalse(
        dispatchedCommands.some(
          (command) => command.type === "worktree.delete" || command.type === "thread.delete",
        ),
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("archives a worktree without touching its checkout or branch", () =>
    Effect.gen(function* () {
      const worktreeId = WorktreeId.make("worktree-stale-archive");
      const requests: Array<Parameters<WorkspaceLifecycleShape["applyCurrent"]>[0]> = [];
      let deleteBranchCalls = 0;
      let removeWorktreeCalls = 0;

      yield* buildAppUnderTest({
        layers: {
          gitVcsDriver: {
            deleteBranch: () =>
              Effect.sync(() => {
                deleteBranchCalls += 1;
              }),
            removeWorktree: () =>
              Effect.sync(() => {
                removeWorktreeCalls += 1;
              }),
          },
          workspaceLifecycle: {
            applyCurrent: (request) =>
              Effect.sync(() => {
                requests.push(request);
                return { outcome: "completed" as const, message: "done", steps: [] };
              }),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const refused = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitArchiveWorktree]({ worktreeId, deleteBranch: true }),
        ),
      ).pipe(Effect.result);
      assert.equal(refused._tag, "Failure");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitArchiveWorktree]({ worktreeId, deleteBranch: false }),
        ),
      );

      assert.deepEqual(
        requests.map((request) => request.action),
        ["archive"],
      );
      assert.equal(deleteBranchCalls, 0);
      assert.equal(removeWorktreeCalls, 0);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc git.pull errors", () =>
    Effect.gen(function* () {
      const gitError = new GitCommandError({
        operation: "pull",
        command: "git pull --ff-only",
        cwd: "/tmp/repo",
        detail: "upstream missing",
      });
      let invalidationCalls = 0;
      let statusCalls = 0;
      yield* buildAppUnderTest({
        layers: {
          gitVcsDriver: {
            pullCurrentBranch: () => Effect.fail(gitError),
          },
          gitManager: {
            invalidateLocalStatus: () =>
              Effect.sync(() => {
                invalidationCalls += 1;
              }),
            invalidateRemoteStatus: () =>
              Effect.sync(() => {
                invalidationCalls += 1;
              }),
            invalidateStatus: () =>
              Effect.sync(() => {
                invalidationCalls += 1;
              }),
            localStatus: () =>
              Effect.succeed({
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: true,
                refName: "main",
                hasWorkingTreeChanges: true,
                workingTree: { files: [], insertions: 0, deletions: 0 },
              }),
            remoteStatus: () =>
              Effect.sync(() => {
                statusCalls += 1;
                return {
                  hasUpstream: true,
                  aheadCount: 0,
                  behindCount: 0,
                  pr: null,
                };
              }),
            status: () =>
              Effect.sync(() => {
                statusCalls += 1;
                return {
                  isRepo: true,
                  hasPrimaryRemote: true,
                  isDefaultRef: true,
                  refName: "main",
                  hasWorkingTreeChanges: true,
                  workingTree: { files: [], insertions: 0, deletions: 0 },
                  hasUpstream: true,
                  aheadCount: 0,
                  behindCount: 0,
                  pr: null,
                };
              }),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) => client[WS_METHODS.vcsPull]({ cwd: "/tmp/repo" })).pipe(
          Effect.result,
        ),
      );

      assertFailure(result, gitError);
      assert.equal(invalidationCalls, 0);
      assert.equal(statusCalls, 0);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc git.runStackedAction errors after refreshing git status", () =>
    Effect.gen(function* () {
      const gitError = new GitCommandError({
        operation: "commit",
        command: "git commit",
        cwd: "/tmp/repo",
        detail: "nothing to commit",
      });
      let invalidationCalls = 0;
      let statusCalls = 0;
      yield* buildAppUnderTest({
        layers: {
          gitManager: {
            invalidateLocalStatus: () =>
              Effect.sync(() => {
                invalidationCalls += 1;
              }),
            invalidateRemoteStatus: () =>
              Effect.sync(() => {
                invalidationCalls += 1;
              }),
            invalidateStatus: () =>
              Effect.sync(() => {
                invalidationCalls += 1;
              }),
            localStatus: () =>
              Effect.succeed({
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: false,
                refName: "feature/demo",
                hasWorkingTreeChanges: true,
                workingTree: { files: [], insertions: 0, deletions: 0 },
              }),
            remoteStatus: () =>
              Effect.sync(() => {
                statusCalls += 1;
                return {
                  hasUpstream: true,
                  aheadCount: 0,
                  behindCount: 0,
                  pr: null,
                };
              }),
            status: () =>
              Effect.sync(() => {
                statusCalls += 1;
                return {
                  isRepo: true,
                  hasPrimaryRemote: true,
                  isDefaultRef: false,
                  refName: "feature/demo",
                  hasWorkingTreeChanges: true,
                  workingTree: { files: [], insertions: 0, deletions: 0 },
                  hasUpstream: true,
                  aheadCount: 0,
                  behindCount: 0,
                  pr: null,
                };
              }),
            runStackedAction: () => Effect.fail(gitError),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.gitRunStackedAction]({
            actionId: "action-1",
            cwd: "/tmp/repo",
            action: "commit",
          }).pipe(Stream.runCollect, Effect.result),
        ),
      );

      assertFailure(result, gitError);
      assert.equal(invalidationCalls, 0);
      assert.equal(statusCalls, 0);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("completes websocket rpc git.pull before background git status refresh finishes", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        layers: {
          gitVcsDriver: {
            pullCurrentBranch: () =>
              Effect.succeed({
                status: "pulled" as const,
                refName: "main",
                upstreamRef: "origin/main",
              }),
          },
          gitManager: {
            invalidateLocalStatus: () => Effect.void,
            invalidateRemoteStatus: () => Effect.void,
            localStatus: () =>
              Effect.succeed({
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: true,
                refName: "main",
                hasWorkingTreeChanges: false,
                workingTree: { files: [], insertions: 0, deletions: 0 },
              }),
            remoteStatus: () =>
              Effect.sleep(Duration.seconds(2)).pipe(
                Effect.as({
                  hasUpstream: true,
                  aheadCount: 0,
                  behindCount: 0,
                  pr: null,
                }),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const startedAt = Date.now();
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) => client[WS_METHODS.vcsPull]({ cwd: "/tmp/repo" })),
      );
      const elapsedMs = Date.now() - startedAt;

      assert.equal(result.status, "pulled");
      assertTrue(elapsedMs < 1_000);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "completes websocket rpc git.runStackedAction before background git status refresh finishes",
    () =>
      Effect.gen(function* () {
        yield* buildAppUnderTest({
          layers: {
            vcsDriver: {
              isInsideWorkTree: () => Effect.succeed(true),
            },
            gitManager: {
              invalidateLocalStatus: () => Effect.void,
              invalidateRemoteStatus: () => Effect.void,
              localStatus: () =>
                Effect.succeed({
                  isRepo: true,
                  hasPrimaryRemote: true,
                  isDefaultRef: false,
                  refName: "feature/demo",
                  hasWorkingTreeChanges: false,
                  workingTree: { files: [], insertions: 0, deletions: 0 },
                }),
              remoteStatus: () =>
                Effect.sleep(Duration.seconds(2)).pipe(
                  Effect.as({
                    hasUpstream: true,
                    aheadCount: 0,
                    behindCount: 0,
                    pr: null,
                  }),
                ),
              runStackedAction: () =>
                Effect.succeed({
                  action: "commit" as const,
                  branch: { status: "skipped_not_requested" as const },
                  commit: {
                    status: "created" as const,
                    commitSha: "abc123",
                    subject: "feat: demo",
                  },
                  push: { status: "skipped_not_requested" as const },
                  pr: { status: "skipped_not_requested" as const },
                  toast: {
                    title: "Committed abc123",
                    description: "feat: demo",
                    cta: {
                      kind: "run_action" as const,
                      label: "Push",
                      action: {
                        kind: "push" as const,
                      },
                    },
                  },
                }),
            },
          },
        });

        const wsUrl = yield* getWsServerUrl("/ws");
        const startedAt = Date.now();
        yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[WS_METHODS.gitRunStackedAction]({
              actionId: "action-1",
              cwd: "/tmp/repo",
              action: "commit",
            }).pipe(Stream.runCollect),
          ),
        );
        const elapsedMs = Date.now() - startedAt;

        assertTrue(elapsedMs < 1_000);
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "starts a background local git status refresh after a successful git.runStackedAction",
    () =>
      Effect.gen(function* () {
        const localRefreshStarted = yield* Deferred.make<void>();

        yield* buildAppUnderTest({
          layers: {
            vcsDriver: {
              isInsideWorkTree: () => Effect.succeed(true),
            },
            gitManager: {
              invalidateLocalStatus: () => Effect.void,
              invalidateRemoteStatus: () => Effect.void,
              localStatus: () =>
                Deferred.succeed(localRefreshStarted, undefined).pipe(
                  Effect.ignore,
                  Effect.andThen(
                    Effect.succeed({
                      isRepo: true,
                      hasPrimaryRemote: true,
                      isDefaultRef: false,
                      refName: "feature/demo",
                      hasWorkingTreeChanges: false,
                      workingTree: { files: [], insertions: 0, deletions: 0 },
                    }),
                  ),
                ),
              remoteStatus: () =>
                Effect.sleep(Duration.seconds(2)).pipe(
                  Effect.as({
                    hasUpstream: true,
                    aheadCount: 0,
                    behindCount: 0,
                    pr: null,
                  }),
                ),
              runStackedAction: () =>
                Effect.succeed({
                  action: "commit" as const,
                  branch: { status: "skipped_not_requested" as const },
                  commit: {
                    status: "created" as const,
                    commitSha: "abc123",
                    subject: "feat: demo",
                  },
                  push: { status: "skipped_not_requested" as const },
                  pr: { status: "skipped_not_requested" as const },
                  toast: {
                    title: "Committed abc123",
                    description: "feat: demo",
                    cta: {
                      kind: "run_action" as const,
                      label: "Push",
                      action: {
                        kind: "push" as const,
                      },
                    },
                  },
                }),
            },
          },
        });

        const wsUrl = yield* getWsServerUrl("/ws");
        yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[WS_METHODS.gitRunStackedAction]({
              actionId: "action-1",
              cwd: "/tmp/repo",
              action: "commit",
            }).pipe(Stream.runCollect),
          ),
        );

        yield* Deferred.await(localRefreshStarted);
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  /** A git manager whose push reports its start and phase, then waits for `release`. */
  const makeHeldPushGitManager = Effect.gen(function* () {
    const release = yield* Deferred.make<void>();
    const interrupted = yield* Deferred.make<void>();
    const localRefreshStarted = yield* Deferred.make<void>();
    const state = { runs: 0 };
    const gitManager: Partial<GitManagerShape> = {
      invalidateLocalStatus: () => Effect.void,
      invalidateRemoteStatus: () => Effect.void,
      localStatus: () =>
        Deferred.succeed(localRefreshStarted, undefined).pipe(
          Effect.as({
            isRepo: true,
            hasPrimaryRemote: true,
            isDefaultRef: false,
            refName: "feature/demo",
            hasWorkingTreeChanges: false,
            workingTree: { files: [], insertions: 0, deletions: 0 },
          }),
        ),
      remoteStatus: () =>
        Effect.succeed({ hasUpstream: true, aheadCount: 0, behindCount: 0, pr: null }),
      runStackedAction: (input, options) =>
        Effect.gen(function* () {
          state.runs += 1;
          const base = { actionId: input.actionId, cwd: input.cwd, action: input.action };
          const publish = (event: GitActionProgressEvent) =>
            options?.progressReporter?.publish(event) ?? Effect.void;
          yield* publish({ ...base, kind: "action_started", phases: ["push"] });
          yield* publish({ ...base, kind: "phase_started", phase: "push", label: "Pushing..." });
          yield* Deferred.await(release);
          const result = {
            action: input.action,
            branch: { status: "skipped_not_requested" as const },
            commit: { status: "skipped_not_requested" as const },
            push: { status: "pushed" as const, branch: "feature/demo" },
            pr: { status: "skipped_not_requested" as const },
            toast: { title: "Pushed feature/demo", cta: { kind: "none" as const } },
          };
          yield* publish({ ...base, kind: "action_finished", result });
          return result;
        }).pipe(Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined))),
    };
    return { release, interrupted, localRefreshStarted, state, gitManager };
  });

  const recoverablePush = () => ({
    actionId: crypto.randomUUID(),
    cwd: "/tmp/repo",
    action: "push" as const,
    recoverable: true,
  });

  it.effect(
    "keeps a recoverable git.runStackedAction running when its socket closes and re-attaches on a new socket",
    () =>
      Effect.gen(function* () {
        const push = yield* makeHeldPushGitManager;
        // The node's runner, told when the server lets go of a socket's stream: the
        // deterministic sign that the first socket's request is gone.
        const runner = yield* makeGitActionRunner;
        const observerReleased = yield* Deferred.make<void>();
        yield* buildAppUnderTest({
          layers: {
            vcsDriver: { isInsideWorkTree: () => Effect.succeed(true) },
            gitManager: push.gitManager,
            gitActionRunner: {
              ...runner,
              start: (input) =>
                runner
                  .start(input)
                  .pipe(Stream.ensuring(Deferred.succeed(observerReleased, undefined))),
            },
          },
        });
        const cookie = yield* getAuthenticatedSessionCookieHeader();
        const input = recoverablePush();

        // The first socket closes mid-push.
        const first = yield* Effect.scoped(
          withWsRpcClient(yield* getWsServerUrlForCookie(cookie), (client) =>
            client[WS_METHODS.gitRunStackedAction](input).pipe(Stream.take(2), Stream.runCollect),
          ),
        );
        assert.deepEqual(
          [...first].map((event) => event.kind),
          ["action_started", "phase_started"],
        );
        // The server let go of the first socket's stream: the push either goes on (the
        // runner's stream ended) or stopped with its request (a request-owned action).
        yield* Effect.raceFirst(Deferred.await(observerReleased), Deferred.await(push.interrupted));
        assert.isFalse(yield* Deferred.isDone(push.interrupted));

        // A new socket of the same client attaches again and sees it through.
        const events = yield* Effect.scoped(
          withWsRpcClient(yield* getWsServerUrlForCookie(cookie), (client) =>
            Effect.gen(function* () {
              const seen: GitActionProgressEvent[] = [];
              const attached = yield* Deferred.make<void>();
              const following = yield* client[WS_METHODS.gitResumeStackedAction](input).pipe(
                Stream.runForEach((event) =>
                  Effect.sync(() => void seen.push(event)).pipe(
                    Effect.andThen(Deferred.succeed(attached, undefined)),
                  ),
                ),
                Effect.forkScoped,
              );
              yield* Deferred.await(attached);
              yield* Deferred.succeed(push.release, undefined);
              yield* Fiber.join(following);
              return seen;
            }),
          ),
        );
        assert.deepEqual(
          events.map((event) => event.kind),
          ["action_started", "phase_started", "action_finished"],
        );
        assert.equal(push.state.runs, 1);
        assert.isFalse(yield* Deferred.isDone(push.interrupted));
        yield* Deferred.await(push.localRefreshStarted);
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("still stops an older client's git.runStackedAction when its socket closes", () =>
    Effect.gen(function* () {
      const push = yield* makeHeldPushGitManager;
      yield* buildAppUnderTest({
        layers: {
          vcsDriver: { isInsideWorkTree: () => Effect.succeed(true) },
          gitManager: push.gitManager,
        },
      });
      const { recoverable: _recoverable, ...legacy } = recoverablePush();
      yield* Effect.scoped(
        withWsRpcClient(yield* getWsServerUrl("/ws"), (client) =>
          client[WS_METHODS.gitRunStackedAction](legacy).pipe(Stream.take(1), Stream.runDrain),
        ),
      );
      yield* Deferred.await(push.interrupted);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("stops a running recoverable git action through git.cancelStackedAction", () =>
    Effect.gen(function* () {
      const push = yield* makeHeldPushGitManager;
      yield* buildAppUnderTest({
        layers: {
          vcsDriver: { isInsideWorkTree: () => Effect.succeed(true) },
          gitManager: push.gitManager,
        },
      });
      const cookie = yield* getAuthenticatedSessionCookieHeader();
      const input = recoverablePush();

      yield* Effect.scoped(
        withWsRpcClient(yield* getWsServerUrlForCookie(cookie), (client) =>
          Effect.gen(function* () {
            const seen: GitActionProgressEvent[] = [];
            const pushing = yield* Deferred.make<void>();
            const following = yield* client[WS_METHODS.gitRunStackedAction](input).pipe(
              Stream.runForEach((event) =>
                Effect.sync(() => void seen.push(event)).pipe(
                  Effect.andThen(
                    event.kind === "phase_started"
                      ? Deferred.succeed(pushing, undefined)
                      : Effect.void,
                  ),
                ),
              ),
              Effect.result,
              Effect.forkScoped,
            );
            yield* Deferred.await(pushing);

            // An id nothing of this client runs under stops nothing.
            assert.deepEqual(
              yield* client[WS_METHODS.gitCancelStackedAction]({
                actionId: crypto.randomUUID(),
              }),
              { cancelled: false },
            );
            assert.deepEqual(
              yield* client[WS_METHODS.gitCancelStackedAction]({ actionId: input.actionId }),
              { cancelled: true },
            );
            const outcome = yield* Fiber.join(following);
            assertTrue(outcome._tag === "Failure");
            assert.equal(
              outcome._tag === "Failure" ? outcome.failure._tag : null,
              "GitActionStoppedError",
            );
            assert.deepEqual(seen.at(-1), {
              actionId: input.actionId,
              cwd: input.cwd,
              action: input.action,
              kind: "action_failed",
              phase: "push",
              message: "Stopped.",
            });
            assert.deepEqual(
              yield* client[WS_METHODS.gitCancelStackedAction]({ actionId: input.actionId }),
              { cancelled: false },
            );
          }),
        ),
      );
      yield* Deferred.await(push.interrupted);
      assert.equal(push.state.runs, 1);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("keeps a pull request action's result when its worktree link update fails", () =>
    Effect.gen(function* () {
      yield* buildAppUnderTest({
        layers: {
          vcsDriver: { isInsideWorkTree: () => Effect.succeed(true) },
          projectionWorktreeRepository: {
            getById: () =>
              Effect.fail(
                new PersistenceSqlError({
                  operation: "ProjectionWorktreeRepository.getById:query",
                  detail: "database is locked",
                }),
              ),
          },
          gitManager: {
            invalidateLocalStatus: () => Effect.void,
            invalidateRemoteStatus: () => Effect.void,
            localStatus: () =>
              Effect.succeed({
                isRepo: true,
                hasPrimaryRemote: true,
                isDefaultRef: false,
                refName: "feature/demo",
                hasWorkingTreeChanges: false,
                workingTree: { files: [], insertions: 0, deletions: 0 },
              }),
            remoteStatus: () =>
              Effect.succeed({ hasUpstream: true, aheadCount: 0, behindCount: 0, pr: null }),
            runStackedAction: (input, options) =>
              Effect.gen(function* () {
                const result = {
                  action: input.action,
                  branch: { status: "skipped_not_requested" as const },
                  commit: { status: "skipped_not_requested" as const },
                  push: { status: "skipped_not_requested" as const },
                  pr: {
                    status: "created" as const,
                    number: 42,
                    url: "https://example.test/pull/42",
                    title: "Demo",
                  },
                  toast: { title: "Created PR #42", cta: { kind: "none" as const } },
                };
                yield* (
                  options?.progressReporter?.publish({
                    actionId: input.actionId,
                    cwd: input.cwd,
                    action: input.action,
                    kind: "action_finished",
                    result,
                  }) ?? Effect.void
                );
                return result;
              }),
          },
        },
      });

      const events = yield* Effect.scoped(
        withWsRpcClient(yield* getWsServerUrl("/ws"), (client) =>
          client[WS_METHODS.gitRunStackedAction]({
            actionId: "action-pr",
            cwd: "/tmp/repo",
            action: "create_pr",
            worktreeId: WorktreeId.make("worktree-pr"),
          }).pipe(Stream.runCollect),
        ),
      );
      // The pull request exists: a failed link update is logged, not reported as a failure.
      assert.deepEqual(
        [...events].map((event) => event.kind),
        ["action_finished"],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc orchestration methods", () =>
    Effect.gen(function* () {
      const now = new Date().toISOString();
      const snapshot = {
        snapshotSequence: 1,
        updatedAt: now,
        projects: [
          {
            id: ProjectId.make("project-a"),
            title: "Project A",
            workspaceRoot: "/tmp/project-a",
            defaultModelSelection,
            scripts: [],
            createdAt: now,
            updatedAt: now,
            deletedAt: null,
          },
        ],
        threads: [
          {
            id: ThreadId.make("thread-1"),
            projectId: ProjectId.make("project-a"),
            title: "Thread A",
            modelSelection: defaultModelSelection,
            interactionMode: "default" as const,
            runtimeMode: "full-access" as const,
            branch: null,
            worktreePath: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            latestTurn: null,
            messages: [],
            session: null,
            activities: [],
            proposedPlans: [],
            checkpoints: [],
            deletedAt: null,
          },
        ],
      };

      yield* buildAppUnderTest({
        layers: {
          projectionSnapshotQuery: {
            getSnapshot: () => Effect.succeed(snapshot),
          },
          orchestrationEngine: {
            dispatch: () => Effect.succeed({ sequence: 7 }),
            readEvents: () => Stream.empty,
          },
          checkpointDiffQuery: {
            getTurnDiff: () =>
              Effect.succeed({
                threadId: ThreadId.make("thread-1"),
                fromTurnCount: 0,
                toTurnCount: 1,
                diff: "turn-diff",
              }),
            getFullThreadDiff: () =>
              Effect.succeed({
                threadId: ThreadId.make("thread-1"),
                fromTurnCount: 0,
                toTurnCount: 1,
                diff: "full-diff",
              }),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const dispatchResult = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
            type: "thread.session.stop",
            commandId: CommandId.make("cmd-1"),
            threadId: ThreadId.make("thread-1"),
            createdAt: now,
          }),
        ),
      );
      assert.equal(dispatchResult.sequence, 7);

      const turnDiffResult = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.getTurnDiff]({
            threadId: ThreadId.make("thread-1"),
            fromTurnCount: 0,
            toTurnCount: 1,
          }),
        ),
      );
      assert.equal(turnDiffResult.diff, "turn-diff");

      const fullDiffResult = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.getFullThreadDiff]({
            threadId: ThreadId.make("thread-1"),
            toTurnCount: 1,
          }),
        ),
      );
      assert.equal(fullDiffResult.diff, "full-diff");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc orchestration shell snapshot errors", () =>
    Effect.gen(function* () {
      const projectionError = new PersistenceSqlError({
        operation: "ProjectionSnapshotQuery.getShellSnapshot:test",
        detail: "failed to read projection shell snapshot",
      });
      yield* buildAppUnderTest({
        layers: {
          projectionSnapshotQuery: {
            getShellSnapshot: () => Effect.fail(projectionError),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeShell]({}).pipe(Stream.runCollect),
        ).pipe(Effect.result),
      );

      assertTrue(result._tag === "Failure");
      assertTrue(result.failure._tag === "OrchestrationGetSnapshotError");
      assertTrue(result.failure.cause instanceof Error);
      assert.include(result.failure.cause.message, projectionError.message);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("replays shell handoff events and dedupes overlapping live events", () =>
    Effect.gen(function* () {
      const now = "2026-04-05T00:00:00.000Z";
      const threadId = ThreadId.make("thread-shell-handoff");
      const makeDeletedEvent = (sequence: number) =>
        ({
          sequence,
          eventId: EventId.make(`event-shell-handoff-${sequence}`),
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: now,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "thread.deleted",
          payload: {
            threadId,
            deletedAt: now,
          },
        }) satisfies Extract<OrchestrationEvent, { type: "thread.deleted" }>;
      const replayedEvent = makeDeletedEvent(11);
      const liveEvent = makeDeletedEvent(12);
      const livePubSub = yield* PubSub.unbounded<OrchestrationEvent>();

      yield* buildAppUnderTest({
        layers: {
          orchestrationEngine: {
            readEventsPage: (fromSequenceExclusive) => {
              assert.equal(fromSequenceExclusive, 10);
              return Effect.succeed({
                events: [replayedEvent],
                nextSequence: replayedEvent.sequence,
                hasMore: false,
              });
            },
            subscribeDomainEvents: Effect.gen(function* () {
              const subscription = yield* PubSub.subscribe(livePubSub);
              yield* PubSub.publish(livePubSub, replayedEvent);
              yield* PubSub.publish(livePubSub, liveEvent);
              return Stream.fromSubscription(subscription);
            }),
          },
          projectionSnapshotQuery: {
            getShellSnapshot: () =>
              Effect.succeed({
                snapshotSequence: 10,
                projects: [],
                threads: [],
                updatedAt: now,
              }),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeShell]({}).pipe(
            Stream.map(knownMember),
            Stream.take(3),
            Stream.runCollect,
            Effect.map((items) => Array.from(items)),
          ),
        ),
      );

      assert.deepEqual(
        result.map((item) => ("sequence" in item ? item.sequence : item.kind)),
        ["snapshot", 11, 12],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  const pagedShellThread = (id: string, archivedAt: string | null) => ({
    id: ThreadId.make(id),
    projectId: ProjectId.make("project-paged"),
    title: `Thread ${id}`,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "fixture" },
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    branch: null,
    worktreePath: null,
    latestTurn: null,
    goal: null,
    createdAt: "2026-04-05T00:00:00.000Z",
    updatedAt: "2026-04-05T00:00:00.000Z",
    archivedAt,
    settledOverride: null,
    settledAt: null,
    session: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
  });

  const pagedShellSnapshot = () => ({
    snapshotSequence: 7,
    projects: [],
    threads: [
      pagedShellThread("archived-1", "2026-04-04T00:00:00.000Z"),
      pagedShellThread("live-1", null),
      pagedShellThread("live-2", null),
    ],
    updatedAt: "2026-04-05T00:00:00.000Z",
  });
  const buildPagedShellApp = Effect.gen(function* () {
    const livePubSub = yield* PubSub.unbounded<OrchestrationEvent>();
    yield* buildAppUnderTest({
      layers: {
        orchestrationEngine: {
          readEventsPage: (fromSequenceExclusive) =>
            Effect.succeed({ events: [], nextSequence: fromSequenceExclusive, hasMore: false }),
          subscribeDomainEvents: Effect.map(PubSub.subscribe(livePubSub), Stream.fromSubscription),
        },
        projectionSnapshotQuery: {
          getShellSnapshot: () => Effect.succeed(pagedShellSnapshot()),
          getStubbedShellSnapshot: () => Effect.succeed(stubArchivedThreads(pagedShellSnapshot())),
        },
      },
    });
  });

  it.effect("pages the shell snapshot for a client that asks for it", () =>
    Effect.gen(function* () {
      yield* buildPagedShellApp;
      const wsUrl = yield* getWsServerUrl("/ws");
      const items = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeShell]({ snapshotDelivery: "paged" }).pipe(
            Stream.map(knownMember),
            Stream.takeUntil((item) => item.kind === "snapshot-end"),
            Stream.runCollect,
            Effect.map((collected) => Array.from(collected)),
          ),
        ),
      );

      assert.equal(items[0]?.kind, "snapshot-begin");
      const begin = items[0];
      assertTrue(begin?.kind === "snapshot-begin");
      assert.equal(begin.snapshotSequence, 7);
      assert.equal(begin.threadCount, 3);
      assert.equal(begin.archivedThreadCount, 1);
      // A node that never set its rule carries the shared default.
      assert.deepEqual(begin.settlementPolicy, { autoSettleAfterDays: 7 });
      assert.deepEqual(
        items.flatMap((item) =>
          item.kind === "snapshot-threads" ? item.threads.map((thread) => thread.id) : [],
        ),
        ["live-1", "live-2", "archived-1"],
      );
      assert.equal(items.at(-1)?.kind, "snapshot-end");
      assertTrue(items.every((item) => item.kind !== "snapshot"));
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("sends one snapshot item to a client that does not ask for pages", () =>
    Effect.gen(function* () {
      yield* buildPagedShellApp;
      const wsUrl = yield* getWsServerUrl("/ws");
      const first = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeShell]({}).pipe(
            Stream.map(knownMember),
            Stream.take(1),
            Stream.runCollect,
            Effect.map((collected) => Array.from(collected)[0]),
          ),
        ),
      );

      assertTrue(first?.kind === "snapshot");
      assert.deepEqual(
        first.snapshot.threads.map((thread) => thread.id),
        ["archived-1", "live-1", "live-2"],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("carries the node's own settlement rule in the shell snapshot", () =>
    Effect.gen(function* () {
      const livePubSub = yield* PubSub.unbounded<OrchestrationEvent>();
      yield* buildAppUnderTest({
        layers: {
          orchestrationEngine: {
            readEventsPage: (fromSequenceExclusive) =>
              Effect.succeed({ events: [], nextSequence: fromSequenceExclusive, hasMore: false }),
            subscribeDomainEvents: Effect.map(
              PubSub.subscribe(livePubSub),
              Stream.fromSubscription,
            ),
          },
          projectionSnapshotQuery: {
            getShellSnapshot: () => Effect.succeed(pagedShellSnapshot()),
          },
          serverSettings: {
            getSettings: Effect.succeed({
              ...DEFAULT_SERVER_SETTINGS,
              threadAutoSettleAfterDays: null,
            }),
          },
        },
      });
      const wsUrl = yield* getWsServerUrl("/ws");
      const first = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeShell]({}).pipe(
            Stream.map(knownMember),
            Stream.take(1),
            Stream.runCollect,
            Effect.map((collected) => Array.from(collected)[0]),
          ),
        ),
      );

      assertTrue(first?.kind === "snapshot");
      assert.deepEqual(first.snapshot.settlementPolicy, { autoSettleAfterDays: null });
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  const collectPagedShell = (input: Parameters<typeof subscribeShellInput>[0]) =>
    Effect.gen(function* () {
      const wsUrl = yield* getWsServerUrl("/ws");
      return yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeShell](subscribeShellInput(input)).pipe(
            Stream.map(knownMember),
            Stream.takeUntil((item) => item.kind === "snapshot-end" || item.kind === "snapshot"),
            Stream.runCollect,
            Effect.map((collected) => Array.from(collected)),
          ),
        ),
      );
    });
  const subscribeShellInput = (input: {
    readonly snapshotDelivery?: "paged";
    readonly archivedThreads?: "stub";
  }) => input;

  it.effect("sends archived threads as stubs to a paged client that asks for them", () =>
    Effect.gen(function* () {
      yield* buildPagedShellApp;
      const items = yield* collectPagedShell({
        snapshotDelivery: "paged",
        archivedThreads: "stub",
      });
      const begin = items[0];
      assertTrue(begin?.kind === "snapshot-begin");
      assert.equal(begin.threadCount, 3);
      assert.equal(begin.archivedThreadCount, 1);
      assert.deepEqual(
        items.flatMap((item) =>
          item.kind === "snapshot-threads" ? item.threads.map((thread) => thread.id) : [],
        ),
        ["live-1", "live-2"],
      );
      const stubs = items.flatMap((item) =>
        item.kind === "snapshot-archived-threads" ? item.threads : [],
      );
      assert.deepEqual(
        stubs.map((thread) => thread.id),
        ["archived-1"],
      );
      assertTrue(!("modelSelection" in stubs[0]!));
      assert.equal(items.at(-1)?.kind, "snapshot-end");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("ignores the stub request without paged delivery: one full snapshot item", () =>
    Effect.gen(function* () {
      yield* buildPagedShellApp;
      const items = yield* collectPagedShell({ archivedThreads: "stub" });
      const first = items[0];
      assertTrue(first?.kind === "snapshot");
      assert.deepEqual(
        first.snapshot.threads.map((thread) => [thread.id, thread.archivedAt]),
        [
          ["archived-1", "2026-04-04T00:00:00.000Z"],
          ["live-1", null],
          ["live-2", null],
        ],
      );
      assertTrue(!("archivedThreadStubs" in first.snapshot));
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  const buildThreadShellsApp = (titleChars = 20) => {
    const snapshot = () => ({
      snapshotSequence: 9,
      projects: [],
      threads: ["a", "b", "c"].map((id) => ({
        ...pagedShellThread(id, "2026-04-04T00:00:00.000Z"),
        title: `${id} ${"t".repeat(titleChars)}`,
      })),
      updatedAt: "2026-04-05T00:00:00.000Z",
    });
    return buildAppUnderTest({
      layers: {
        projectionSnapshotQuery: {
          getShellSnapshot: () => Effect.succeed(snapshot()),
          getScopedShellSnapshot: (scope) => Effect.succeed(scopeShellSnapshot(snapshot(), scope)),
        },
      },
    });
  };

  it.effect("loads full thread shells by id, in request order, leaving unknown ids out", () =>
    Effect.gen(function* () {
      yield* buildThreadShellsApp();
      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.getThreadShells]({
            threadIds: [ThreadId.make("c"), ThreadId.make("missing"), ThreadId.make("a")],
          }),
        ),
      );
      assert.equal(result.snapshotSequence, 9);
      assert.deepEqual(
        result.threads.map((thread) => thread.id),
        ["c", "a"],
      );
      assert.equal(result.threads[0]?.modelSelection.model, "fixture");
      assert.deepEqual(result.remainingThreadIds, []);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("bounds a thread shells response and names the shells left for another ask", () =>
    Effect.gen(function* () {
      // Each shell is ~600 KB: one fits the 1 MiB budget, two do not.
      yield* buildThreadShellsApp(600 * 1024);
      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.getThreadShells]({
            threadIds: [ThreadId.make("a"), ThreadId.make("b"), ThreadId.make("c")],
          }),
        ),
      );
      assert.deepEqual(
        result.threads.map((thread) => thread.id),
        ["a"],
      );
      assert.deepEqual(result.remainingThreadIds, [ThreadId.make("b"), ThreadId.make("c")]);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("refuses a thread shells request naming too many threads", () =>
    Effect.gen(function* () {
      yield* buildThreadShellsApp();
      const wsUrl = yield* getWsServerUrl("/ws");
      const exit = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.getThreadShells]({
            threadIds: Array.from({ length: 101 }, (_, index) => ThreadId.make(`t${index}`)),
          }),
        ),
      ).pipe(Effect.exit);
      assertTrue(exit._tag === "Failure");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  const makeShellDeletedEvent = (sequence: number, threadId: ThreadId) =>
    ({
      sequence,
      eventId: EventId.make(`event-shell-resume-${sequence}`),
      aggregateKind: "thread",
      aggregateId: threadId,
      occurredAt: "2026-04-05T00:00:00.000Z",
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "thread.deleted",
      payload: { threadId, deletedAt: "2026-04-05T00:00:00.000Z" },
    }) satisfies Extract<OrchestrationEvent, { type: "thread.deleted" }>;

  const makeResumeActivityEvent = (sequence: number, threadId: ThreadId) =>
    ({
      sequence,
      eventId: EventId.make(`event-thread-resume-${sequence}`),
      aggregateKind: "thread",
      aggregateId: threadId,
      occurredAt: "2026-04-05T00:00:00.000Z",
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "thread.activity-appended",
      payload: {
        threadId,
        activity: {
          id: EventId.make(`activity-thread-resume-${sequence}`),
          tone: "info",
          kind: "resume.test",
          summary: `resume event ${sequence}`,
          payload: {},
          turnId: null,
          sequence,
          createdAt: "2026-04-05T00:00:00.000Z",
        },
      },
    }) satisfies Extract<OrchestrationEvent, { type: "thread.activity-appended" }>;

  const buildShellResumeApp = (
    storedSequences: ReadonlyArray<number>,
    makeEvent: (sequence: number, threadId: ThreadId) => OrchestrationEvent = makeShellDeletedEvent,
  ) =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-shell-resume");
      const stored = storedSequences.map((sequence) => makeEvent(sequence, threadId));
      const livePubSub = yield* PubSub.unbounded<OrchestrationEvent>();
      let snapshotLoads = 0;
      yield* buildAppUnderTest({
        layers: {
          orchestrationEngine: {
            readEventsPage: (fromSequenceExclusive, limit) => {
              const after = stored.filter((event) => event.sequence > fromSequenceExclusive);
              const events = after.slice(0, limit);
              return Effect.succeed({
                events,
                nextSequence: events.at(-1)?.sequence ?? fromSequenceExclusive,
                hasMore: after.length > limit,
              });
            },
            subscribeDomainEvents: Effect.map(
              PubSub.subscribe(livePubSub),
              Stream.fromSubscription,
            ),
          },
          projectionSnapshotQuery: {
            getShellSnapshot: () =>
              Effect.sync(() => {
                snapshotLoads += 1;
                return {
                  snapshotSequence: storedSequences.at(-1) ?? 0,
                  projects: [],
                  threads: [],
                  updatedAt: "2026-04-05T00:00:00.000Z",
                };
              }),
          },
        },
      });
      return { snapshotLoads: () => snapshotLoads };
    });

  it.effect("resumes a shell subscription from the client's last sequence", () =>
    Effect.gen(function* () {
      const app = yield* buildShellResumeApp([9, 10, 11, 12]);
      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeShell]({ resumeFromSequence: 10 }).pipe(
            Stream.map(knownMember),
            Stream.take(3),
            Stream.runCollect,
            Effect.map((items) => Array.from(items)),
          ),
        ),
      );

      assert.deepEqual(result[0], { kind: "resumed", fromSequence: 10 });
      assert.deepEqual(
        result.slice(1).map((item) => ("sequence" in item ? item.sequence : item.kind)),
        [11, 12],
      );
      assert.equal(app.snapshotLoads(), 0);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("resumes a thread subscription with only that thread's missed events", () =>
    Effect.gen(function* () {
      yield* buildShellResumeApp([9, 10, 11, 12], makeResumeActivityEvent);
      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeThread]({
            threadId: ThreadId.make("thread-shell-resume"),
            resumeFromSequence: 10,
          }).pipe(
            Stream.map(knownMember),
            Stream.take(3),
            Stream.runCollect,
            Effect.map((items) => Array.from(items)),
          ),
        ),
      );

      assert.deepEqual(
        result.map((item) => (item.kind === "event" ? item.event.sequence : item.kind)),
        ["resumed", 11, 12],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("sends a snapshot when the resume cursor is not in this event log", () =>
    Effect.gen(function* () {
      // The client's cursor 10 predates a reset: this log starts at 20.
      yield* buildShellResumeApp([20, 21]);
      const wsUrl = yield* getWsServerUrl("/ws");
      const first = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeShell]({ resumeFromSequence: 10 }).pipe(
            Stream.map(knownMember),
            Stream.take(1),
            Stream.runCollect,
            Effect.map((items) => Array.from(items)[0]),
          ),
        ),
      );

      assert.equal(first?.kind, "snapshot");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("sends a snapshot when more than a replay page was missed", () =>
    Effect.gen(function* () {
      yield* buildShellResumeApp(Array.from({ length: 1_002 }, (_, index) => index + 1));
      const wsUrl = yield* getWsServerUrl("/ws");
      const first = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeShell]({ resumeFromSequence: 1 }).pipe(
            Stream.map(knownMember),
            Stream.take(1),
            Stream.runCollect,
            Effect.map((items) => Array.from(items)[0]),
          ),
        ),
      );

      assert.equal(first?.kind, "snapshot");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("bounds shell replay to the captured live high-water sequence", () =>
    Effect.gen(function* () {
      const now = "2026-04-05T00:00:00.000Z";
      const threadId = ThreadId.make("thread-shell-bounded-replay");
      const makeDeletedEvent = (sequence: number) =>
        ({
          sequence,
          eventId: EventId.make(`event-shell-bounded-replay-${sequence}`),
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: now,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "thread.deleted",
          payload: {
            threadId,
            deletedAt: now,
          },
        }) satisfies Extract<OrchestrationEvent, { type: "thread.deleted" }>;
      const replayedEvent = makeDeletedEvent(11);
      const liveBoundaryEvent = makeDeletedEvent(12);
      const shouldNotReplayEvent = makeDeletedEvent(13);
      const livePubSub = yield* PubSub.unbounded<OrchestrationEvent>();
      const replayPageCursors: number[] = [];

      yield* buildAppUnderTest({
        layers: {
          orchestrationEngine: {
            readEventsPage: (fromSequenceExclusive) => {
              replayPageCursors.push(fromSequenceExclusive);
              if (fromSequenceExclusive === 10) {
                return Effect.succeed({
                  events: [replayedEvent],
                  nextSequence: replayedEvent.sequence,
                  hasMore: true,
                });
              }
              if (fromSequenceExclusive === replayedEvent.sequence) {
                return Effect.succeed({
                  events: [shouldNotReplayEvent],
                  nextSequence: shouldNotReplayEvent.sequence,
                  hasMore: false,
                });
              }
              return Effect.succeed({
                events: [],
                nextSequence: fromSequenceExclusive,
                hasMore: false,
              });
            },
            subscribeDomainEvents: Effect.gen(function* () {
              const subscription = yield* PubSub.subscribe(livePubSub);
              yield* PubSub.publish(livePubSub, liveBoundaryEvent);
              return Stream.fromSubscription(subscription);
            }),
          },
          projectionSnapshotQuery: {
            getShellSnapshot: () =>
              Effect.succeed({
                snapshotSequence: 10,
                projects: [],
                threads: [],
                updatedAt: now,
              }),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeShell]({}).pipe(
            Stream.map(knownMember),
            Stream.take(3),
            Stream.runCollect,
            Effect.map((items) => Array.from(items)),
          ),
        ),
      );

      assert.deepEqual(replayPageCursors, [10, 11]);
      assert.deepEqual(
        result.map((item) => ("sequence" in item ? item.sequence : item.kind)),
        ["snapshot", 11, 12],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("replays thread handoff events and dedupes overlapping live events", () =>
    Effect.gen(function* () {
      const now = "2026-04-05T00:00:00.000Z";
      const threadId = ThreadId.make("thread-detail-handoff");
      const makeActivityEvent = (sequence: number) =>
        ({
          sequence,
          eventId: EventId.make(`event-thread-handoff-${sequence}`),
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: now,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "thread.activity-appended",
          payload: {
            threadId,
            activity: {
              id: EventId.make(`activity-thread-handoff-${sequence}`),
              tone: "info",
              kind: "handoff.test",
              summary: `handoff event ${sequence}`,
              payload: {},
              turnId: null,
              sequence,
              createdAt: now,
            },
          },
        }) satisfies Extract<OrchestrationEvent, { type: "thread.activity-appended" }>;
      const replayedEvent = makeActivityEvent(11);
      const liveEvent = makeActivityEvent(12);
      const livePubSub = yield* PubSub.unbounded<OrchestrationEvent>();

      yield* buildAppUnderTest({
        layers: {
          orchestrationEngine: {
            readEventsPage: (fromSequenceExclusive) => {
              assert.equal(fromSequenceExclusive, 10);
              return Effect.succeed({
                events: [replayedEvent],
                nextSequence: replayedEvent.sequence,
                hasMore: false,
              });
            },
            subscribeDomainEvents: Effect.gen(function* () {
              const subscription = yield* PubSub.subscribe(livePubSub);
              yield* PubSub.publish(livePubSub, replayedEvent);
              yield* PubSub.publish(livePubSub, liveEvent);
              return Stream.fromSubscription(subscription);
            }),
          },
          projectionSnapshotQuery: {
            getThreadDetailById: (requestedThreadId) =>
              Effect.succeed(
                requestedThreadId === threadId
                  ? Option.some({
                      ...makeDefaultOrchestrationReadModel().threads[0]!,
                      id: threadId,
                    })
                  : Option.none(),
              ),
            getSnapshotSequence: () => Effect.succeed({ snapshotSequence: 10 }),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeThread]({ threadId }).pipe(
            Stream.map(knownMember),
            Stream.take(3),
            Stream.runCollect,
            Effect.map((items) => Array.from(items)),
          ),
        ),
      );

      assert.deepEqual(
        result.map((item) => (item.kind === "event" ? item.event.sequence : item.kind)),
        ["snapshot", 11, 12],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("keeps a draining thread subscription alive beyond its cumulative byte budget", () =>
    Effect.gen(function* () {
      const now = "2026-04-05T00:00:00.000Z";
      const threadId = ThreadId.make("thread-detail-handoff");
      const makeActivityEvent = (sequence: number) =>
        ({
          sequence,
          eventId: EventId.make(`event-thread-handoff-${sequence}`),
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: now,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "thread.activity-appended",
          payload: {
            threadId,
            activity: {
              id: EventId.make(`activity-thread-handoff-${sequence}`),
              tone: "info",
              kind: "handoff.test",
              summary: `handoff event ${sequence}`,
              payload: { detail: "x".repeat(512 * 1024) },
              turnId: null,
              sequence,
              createdAt: now,
            },
          },
        }) satisfies Extract<OrchestrationEvent, { type: "thread.activity-appended" }>;
      const livePubSub = yield* PubSub.unbounded<OrchestrationEvent>();

      yield* buildAppUnderTest({
        layers: {
          orchestrationEngine: {
            readEventsPage: (fromSequenceExclusive) =>
              Effect.succeed({
                events: [],
                nextSequence: fromSequenceExclusive,
                hasMore: false,
              }),
            subscribeDomainEvents: Effect.gen(function* () {
              const subscription = yield* PubSub.subscribe(livePubSub);
              return Stream.fromSubscription(subscription);
            }),
          },
          projectionSnapshotQuery: {
            getThreadDetailById: (requestedThreadId) =>
              Effect.succeed(
                requestedThreadId === threadId
                  ? Option.some({
                      ...makeDefaultOrchestrationReadModel().threads[0]!,
                      id: threadId,
                    })
                  : Option.none(),
              ),
            getSnapshotSequence: () => Effect.succeed({ snapshotSequence: 10 }),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.subscribeThread]({ threadId }).pipe(
            Stream.map(knownMember),
            Stream.tap((item) => {
              const next = item.kind === "event" ? item.event.sequence + 1 : 11;
              return next <= 22 ? PubSub.publish(livePubSub, makeActivityEvent(next)) : Effect.void;
            }),
            Stream.take(13),
            Stream.runCollect,
            Effect.map((items) => Array.from(items)),
          ),
        ),
      );

      assert.deepEqual(
        result.map((item) => (item.kind === "event" ? item.event.sequence : item.kind)),
        ["snapshot", ...Array.from({ length: 12 }, (_, index) => index + 11)],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("stops the provider session and closes thread terminals after archive", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-archive");
      const effects: string[] = [];
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const now = new Date().toISOString();

      yield* buildAppUnderTest({
        layers: {
          terminalManager: {
            close: (input) =>
              Effect.sync(() => {
                effects.push(`terminal.close:${input.threadId}`);
              }),
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                effects.push(`dispatch:${command.type}`);
                return { sequence: dispatchedCommands.length };
              }),
          },
          projectionSnapshotQuery: {
            getThreadShellById: () =>
              Effect.succeed(
                Option.some(
                  makeDefaultOrchestrationThreadShell({
                    id: threadId,
                    updatedAt: now,
                    session: {
                      threadId,
                      status: "ready",
                      providerName: "claudeAgent",
                      runtimeMode: "full-access",
                      activeTurnId: null,
                      lastError: null,
                      updatedAt: now,
                    },
                  }),
                ),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const dispatchResult = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
            type: "thread.archive",
            commandId: CommandId.make("cmd-thread-archive"),
            threadId,
          }),
        ),
      );

      assert.equal(dispatchResult.sequence, 1);
      assert.deepEqual(effects, [
        "dispatch:thread.archive",
        "dispatch:thread.session.stop",
        `terminal.close:${threadId}`,
      ]);
      const sessionStopCommand = dispatchedCommands[1];
      assert.equal(sessionStopCommand?.type, "thread.session.stop");
      if (sessionStopCommand?.type === "thread.session.stop") {
        assert.equal(sessionStopCommand.threadId, threadId);
      }
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "carries a model switch's blocking background tasks to the client and its stop choice back",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-handoff-background");
        const dispatchedCommands: Array<OrchestrationCommand> = [];
        yield* buildAppUnderTest({
          layers: {
            orchestrationEngine: {
              dispatch: (command) => {
                dispatchedCommands.push(command);
                return command.type === "thread.turn.start" &&
                  command.keepBackgroundWork === true &&
                  command.stopBackgroundWork !== true
                  ? Effect.fail(
                      new OrchestrationModelSwitchBlockedError({
                        threadId,
                        taskIds: ["task-agent", "task-watch"],
                      }),
                    )
                  : Effect.succeed({ sequence: dispatchedCommands.length });
              },
            },
          },
        });

        const turnStart = {
          type: "thread.turn.start",
          commandId: CommandId.make("composer-send:handoff"),
          threadId,
          message: {
            messageId: MessageId.make("handoff-message"),
            role: "user",
            text: "Continue with Claude",
            attachments: [],
          },
          modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "fixture" },
          runtimeMode: "full-access",
          interactionMode: "default",
          keepBackgroundWork: true,
          createdAt: new Date().toISOString(),
        } as const;
        const { keepBackgroundWork: _keep, ...unmarked } = turnStart;
        const wsUrl = yield* getWsServerUrl("/ws");
        const [refused, accepted] = yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            Effect.all([
              Effect.flip(client[ORCHESTRATION_WS_METHODS.dispatchCommand](turnStart)),
              client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
                ...unmarked,
                stopBackgroundWork: true,
              }),
            ]),
          ),
        );

        // The tasks travel in their own key; the message stays readable without the choice.
        assert.deepInclude(refused, {
          _tag: "OrchestrationDispatchCommandError",
          modelSwitchBlockedByBackgroundWork: { taskIds: ["task-agent", "task-watch"] },
        });
        assertInclude(refused.message, "background tasks running");
        assert.equal(accepted.sequence, 2);
        assert.deepEqual(
          dispatchedCommands.map((command) =>
            command.type === "thread.turn.start"
              ? {
                  commandId: command.commandId,
                  keepBackgroundWork: command.keepBackgroundWork,
                  stopBackgroundWork: command.stopBackgroundWork,
                }
              : null,
          ),
          [
            {
              commandId: turnStart.commandId,
              keepBackgroundWork: true,
              stopBackgroundWork: undefined,
            },
            {
              commandId: turnStart.commandId,
              keepBackgroundWork: undefined,
              stopBackgroundWork: true,
            },
          ],
        );
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("checks session status before archiving removes the thread from active lookups", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-archive-precheck");
      const effects: string[] = [];
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const now = new Date().toISOString();
      let archived = false;

      yield* buildAppUnderTest({
        layers: {
          terminalManager: {
            close: (input) =>
              Effect.sync(() => {
                effects.push(`terminal.close:${input.threadId}`);
              }),
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                effects.push(`dispatch:${command.type}`);
                if (command.type === "thread.archive") {
                  archived = true;
                }
                return { sequence: dispatchedCommands.length };
              }),
          },
          projectionSnapshotQuery: {
            getThreadShellById: () =>
              Effect.sync(() => {
                effects.push(`query:thread-shell:${archived ? "archived" : "active"}`);
                return archived
                  ? Option.none()
                  : Option.some(
                      makeDefaultOrchestrationThreadShell({
                        id: threadId,
                        updatedAt: now,
                        session: {
                          threadId,
                          status: "ready",
                          providerName: "claudeAgent",
                          runtimeMode: "full-access",
                          activeTurnId: null,
                          lastError: null,
                          updatedAt: now,
                        },
                      }),
                    );
              }),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const dispatchResult = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
            type: "thread.archive",
            commandId: CommandId.make("cmd-thread-archive-precheck"),
            threadId,
          }),
        ),
      );

      assert.equal(dispatchResult.sequence, 1);
      assert.deepEqual(effects, [
        "query:thread-shell:active",
        "dispatch:thread.archive",
        "dispatch:thread.session.stop",
        `terminal.close:${threadId}`,
      ]);
      assert.deepEqual(
        dispatchedCommands.map((command) => command.type),
        ["thread.archive", "thread.session.stop"],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("archives without dispatching session stop when the thread has no session", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-archive-no-session");
      const effects: string[] = [];
      const dispatchedCommands: Array<OrchestrationCommand> = [];

      yield* buildAppUnderTest({
        layers: {
          terminalManager: {
            close: (input) =>
              Effect.sync(() => {
                effects.push(`terminal.close:${input.threadId}`);
              }),
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                effects.push(`dispatch:${command.type}`);
                return { sequence: dispatchedCommands.length };
              }),
          },
          projectionSnapshotQuery: {
            getThreadShellById: () =>
              Effect.succeed(
                Option.some(makeDefaultOrchestrationThreadShell({ id: threadId, session: null })),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const dispatchResult = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
            type: "thread.archive",
            commandId: CommandId.make("cmd-thread-archive-no-session"),
            threadId,
          }),
        ),
      );

      assert.equal(dispatchResult.sequence, 1);
      assert.deepEqual(effects, ["dispatch:thread.archive", `terminal.close:${threadId}`]);
      assert.deepEqual(
        dispatchedCommands.map((command) => command.type),
        ["thread.archive"],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect(
    "archives without dispatching session stop when the thread session is already stopped",
    () =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread-archive-stopped-session");
        const effects: string[] = [];
        const dispatchedCommands: Array<OrchestrationCommand> = [];
        const now = new Date().toISOString();

        yield* buildAppUnderTest({
          layers: {
            terminalManager: {
              close: (input) =>
                Effect.sync(() => {
                  effects.push(`terminal.close:${input.threadId}`);
                }),
            },
            orchestrationEngine: {
              dispatch: (command) =>
                Effect.sync(() => {
                  dispatchedCommands.push(command);
                  effects.push(`dispatch:${command.type}`);
                  return { sequence: dispatchedCommands.length };
                }),
            },
            projectionSnapshotQuery: {
              getThreadShellById: () =>
                Effect.succeed(
                  Option.some(
                    makeDefaultOrchestrationThreadShell({
                      id: threadId,
                      updatedAt: now,
                      session: {
                        threadId,
                        status: "stopped",
                        providerName: "claudeAgent",
                        runtimeMode: "full-access",
                        activeTurnId: null,
                        lastError: null,
                        updatedAt: now,
                      },
                    }),
                  ),
                ),
            },
          },
        });

        const wsUrl = yield* getWsServerUrl("/ws");
        const dispatchResult = yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
              type: "thread.archive",
              commandId: CommandId.make("cmd-thread-archive-stopped-session"),
              threadId,
            }),
          ),
        );

        assert.equal(dispatchResult.sequence, 1);
        assert.deepEqual(effects, ["dispatch:thread.archive", `terminal.close:${threadId}`]);
        assert.deepEqual(
          dispatchedCommands.map((command) => command.type),
          ["thread.archive"],
        );
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("archives and still closes terminals when session stop fails", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-archive-stop-failure");
      const effects: string[] = [];
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const now = new Date().toISOString();

      yield* buildAppUnderTest({
        layers: {
          terminalManager: {
            close: (input) =>
              Effect.sync(() => {
                effects.push(`terminal.close:${input.threadId}`);
              }),
          },
          orchestrationEngine: {
            dispatch: (command) => {
              dispatchedCommands.push(command);
              effects.push(`dispatch:${command.type}`);
              if (command.type === "thread.session.stop") {
                return Effect.fail(
                  new OrchestrationListenerCallbackError({
                    listener: "domain-event",
                    detail: "simulated archive stop failure",
                  }),
                );
              }
              return Effect.succeed({ sequence: dispatchedCommands.length });
            },
          },
          projectionSnapshotQuery: {
            getThreadShellById: () =>
              Effect.succeed(
                Option.some(
                  makeDefaultOrchestrationThreadShell({
                    id: threadId,
                    updatedAt: now,
                    session: {
                      threadId,
                      status: "ready",
                      providerName: "claudeAgent",
                      runtimeMode: "full-access",
                      activeTurnId: null,
                      lastError: null,
                      updatedAt: now,
                    },
                  }),
                ),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const dispatchResult = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
            type: "thread.archive",
            commandId: CommandId.make("cmd-thread-archive-stop-failure"),
            threadId,
          }),
        ),
      );

      assert.equal(dispatchResult.sequence, 1);
      assert.deepEqual(effects, [
        "dispatch:thread.archive",
        "dispatch:thread.session.stop",
        `terminal.close:${threadId}`,
      ]);
      assert.deepEqual(
        dispatchedCommands.map((command) => command.type),
        ["thread.archive", "thread.session.stop"],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("archives and still closes terminals when session stop defects", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread-archive-stop-defect");
      const effects: string[] = [];
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const now = new Date().toISOString();

      yield* buildAppUnderTest({
        layers: {
          terminalManager: {
            close: (input) =>
              Effect.sync(() => {
                effects.push(`terminal.close:${input.threadId}`);
              }),
          },
          orchestrationEngine: {
            dispatch: (command) => {
              dispatchedCommands.push(command);
              effects.push(`dispatch:${command.type}`);
              if (command.type === "thread.session.stop") {
                return Effect.die(new Error("simulated archive stop defect"));
              }
              return Effect.succeed({ sequence: dispatchedCommands.length });
            },
          },
          projectionSnapshotQuery: {
            getThreadShellById: () =>
              Effect.succeed(
                Option.some(
                  makeDefaultOrchestrationThreadShell({
                    id: threadId,
                    updatedAt: now,
                    session: {
                      threadId,
                      status: "ready",
                      providerName: "claudeAgent",
                      runtimeMode: "full-access",
                      activeTurnId: null,
                      lastError: null,
                      updatedAt: now,
                    },
                  }),
                ),
              ),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const dispatchResult = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
            type: "thread.archive",
            commandId: CommandId.make("cmd-thread-archive-stop-defect"),
            threadId,
          }),
        ),
      );

      assert.equal(dispatchResult.sequence, 1);
      assert.deepEqual(effects, [
        "dispatch:thread.archive",
        "dispatch:thread.session.stop",
        `terminal.close:${threadId}`,
      ]);
      assert.deepEqual(
        dispatchedCommands.map((command) => command.type),
        ["thread.archive", "thread.session.stop"],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  for (const scenario of [
    "success",
    "inherited-preferences",
    "missing-worktree",
    "wrong-project",
    "shared-result",
    "cancelled-setup",
    "replacement-task",
  ] as const) {
    it.effect(`required batch worktree: ${scenario}`, () =>
      Effect.gen(function* () {
        const commands: Array<OrchestrationCommand> = [];
        const createdAt = "2026-09-30T00:00:00.000Z";
        const threadId = ThreadId.make("fixture-batch-destination");
        let cancelled = false;
        let worktreeId: WorktreeId | null = null;
        const inherited = scenario === "inherited-preferences";
        const settings = {
          ...DEFAULT_SERVER_SETTINGS,
          worktreeRoot: "/tmp/fixture-node-batch-root",
          projectWorktreeRoots: { [defaultProjectId]: "/tmp/fixture-project-batch-root" },
          worktreeSubmodules: "recursive" as const,
          projectWorktreeSubmodules: { [defaultProjectId]: "none" as const },
          runSetupScript: true,
          projectPreferences: {
            [defaultProjectId]: { runSetupScript: false, worktreeBranchPrefix: "project/batch" },
          },
        };
        const createWorktree = vi.fn(
          (_input: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) =>
            Effect.succeed({
              worktree: {
                refName: "fixture/batch",
                path: scenario === "shared-result" ? "/tmp/project" : "/tmp/fixture-batch-worktree",
              },
            }),
        );
        const runForThread = vi.fn(() =>
          Effect.sync(() => {
            if (scenario === "cancelled-setup" || scenario === "replacement-task") cancelled = true;
            return { status: "no-script" as const };
          }),
        );
        const project = {
          id: scenario === "wrong-project" ? ProjectId.make("other") : defaultProjectId,
          title: "Fixture",
          workspaceRoot: "/tmp/project",
          projectMetadataDir: ".ryco",
          repositoryIdentity: null,
          defaultModelSelection,
          customSystemPrompt: null,
          customAvatarContentHash: null,
          preferredRemoteName: null,
          scripts: [],
          createdAt,
          updatedAt: createdAt,
          deletedAt: null,
        };
        yield* buildAppUnderTest({
          layers: {
            ...(inherited ? { serverSettings: { getSettings: Effect.succeed(settings) } } : {}),
            gitVcsDriver: { createWorktree },
            projectSetupScriptRunner: { runForThread },
            orchestrationEngine: {
              dispatch: (command) =>
                Effect.sync(() => {
                  commands.push(command);
                  if (command.type === "thread.attach-to-worktree") worktreeId = command.worktreeId;
                  return { sequence: commands.length };
                }),
            },
            projectionSnapshotQuery: {
              getProjectShellById: () => Effect.succeed(Option.some(project)),
              getActiveProjectByWorkspaceRoot: () => Effect.succeed(Option.some(project)),
              getThreadShellById: () =>
                Effect.succeed(
                  cancelled && scenario !== "replacement-task"
                    ? Option.none()
                    : Option.some({
                        ...makeDefaultOrchestrationReadModel().threads[0]!,
                        id: threadId,
                        projectId: defaultProjectId,
                        createdAt:
                          scenario === "replacement-task" && cancelled
                            ? "2026-09-30T00:01:00.000Z"
                            : createdAt,
                        worktreeId,
                        worktreePath: "/tmp/fixture-batch-worktree",
                        latestUserMessageAt: null,
                        hasPendingApprovals: false,
                        hasPendingUserInput: false,
                        hasActionableProposedPlan: false,
                      }),
                ),
            },
          },
        });
        const wsUrl = yield* getWsServerUrl("/ws");
        const dispatch = Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
              type: "thread.turn.start",
              commandId: CommandId.make(`fixture-batch-${scenario}`),
              threadId,
              message: {
                messageId: MessageId.make("fixture-batch-message"),
                role: "user",
                text: "Fixture prompt",
                attachments: [],
              },
              modelSelection: defaultModelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              createdAt,
              bootstrap: {
                requireWorktree: true,
                createThread: {
                  projectId: defaultProjectId,
                  title: "Fixture",
                  modelSelection: defaultModelSelection,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  createdAt,
                },
                ...(scenario === "missing-worktree"
                  ? {}
                  : {
                      prepareWorktree: {
                        projectCwd: "/tmp/project",
                        baseBranch: "main",
                        branch: "fixture/batch",
                      },
                    }),
                ...(inherited ? {} : { runSetupScript: true }),
              },
            }),
          ),
        );
        if (scenario === "success" || inherited) {
          yield* dispatch;
          assert.equal(commands.at(-1)?.type, "thread.turn.start");
          assert.isTrue(
            commands.findIndex((command) => command.type === "thread.attach-to-worktree") <
              commands.length - 1,
          );
          assert.equal(runForThread.mock.calls.length, inherited ? 0 : 1);
          if (inherited) {
            assert.equal(createWorktree.mock.calls.length, 1);
            const created = createWorktree.mock.calls[0]![0];
            assert.equal(created.projectId, defaultProjectId);
            assert.strictEqual(created.settingsSnapshot, settings);
            assert.equal(
              created.settingsSnapshot?.projectWorktreeSubmodules[defaultProjectId],
              "none",
            );
            assert.isTrue(
              created.path!.startsWith("/private/tmp/fixture-project-batch-root/") ||
                created.path!.startsWith("/tmp/fixture-project-batch-root/"),
            );
          }
        } else {
          yield* Effect.flip(dispatch);
          assert.isFalse(commands.some((command) => command.type === "thread.turn.start"));
          if (scenario === "missing-worktree" || scenario === "wrong-project") {
            assert.equal(commands.length, 0);
            assert.equal(createWorktree.mock.calls.length, 0);
          }
          if (scenario === "shared-result") assert.equal(runForThread.mock.calls.length, 0);
          if (scenario === "replacement-task")
            assert.isFalse(commands.some((command) => command.type === "thread.delete"));
        }
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
    );
  }

  for (const scenario of ["success", "turn-start-fails", "retired"] as const) {
    it.effect(`chat without a project first send: ${scenario}`, () =>
      Effect.gen(function* () {
        const commands: Array<OrchestrationCommand> = [];
        const removedFolders: Array<string> = [];
        const createdAt = "2026-10-08T12:00:00.000Z";
        const chatProjectId = ProjectId.make("project-chat-first-send");
        const threadId = ThreadId.make("thread-chat-first-send");
        const folder = "/chats/2026-10-08-sketch-a-logo-0123abcd";
        let chatProject: OrchestrationProjectShell | null = null;
        const chatFolders: ChatFoldersShape = {
          capability: Effect.succeed({ available: true, root: "/chats" }),
          changes: Stream.empty,
          allocateChatFolder: () => Effect.succeed(folder),
          ensureChatFolder: () => Effect.succeed({ created: false }),
          removeEmptyChatFolder: (path) =>
            Effect.sync(() => {
              removedFolders.push(path);
              return true;
            }),
          isInsideChatsRoot: () => Effect.succeed(true),
        };
        // A stale draft's chat that startup cleanup already deleted.
        const retiredRecord = {
          projectId: chatProjectId,
          kind: "chat",
          title: "Sketch a logo",
          workspaceRoot: folder,
          projectMetadataDir: ".ryco",
          defaultModelSelection: null,
          customAvatarContentHash: null,
          preferredRemoteName: null,
          scripts: [],
          createdAt,
          updatedAt: createdAt,
          deletedAt: "2026-10-08T13:00:00.000Z",
        } satisfies ProjectionProject;
        yield* buildAppUnderTest({
          layers: {
            chatFolders,
            projectionProjectRepository: {
              upsert: () => Effect.void,
              getById: () =>
                Effect.succeed(scenario === "retired" ? Option.some(retiredRecord) : Option.none()),
              listAll: () => Effect.succeed([]),
              deleteById: () => Effect.void,
              listRepositoryIdentityStates: () => Effect.succeed([]),
              recordRepositoryIdentity: () => Effect.succeed(false),
              listOrphanChatProjects: () => Effect.succeed([]),
            },
            orchestrationEngine: {
              dispatch: (command) => {
                if (command.type === "thread.turn.start" && scenario === "turn-start-fails") {
                  return Effect.fail(
                    new OrchestrationCommandInvariantError({
                      commandType: command.type,
                      detail: "Provider instance is disabled.",
                    }),
                  );
                }
                return Effect.sync(() => {
                  commands.push(command);
                  if (command.type === "project.create") {
                    chatProject = {
                      ...makeDefaultOrchestrationReadModel().projects[0]!,
                      id: command.projectId,
                      kind: command.kind,
                      title: command.title,
                      workspaceRoot: command.workspaceRoot,
                    };
                  }
                  return { sequence: commands.length };
                });
              },
            },
            projectionSnapshotQuery: {
              getProjectShellById: (id) =>
                Effect.succeed(
                  chatProject && id === chatProject.id ? Option.some(chatProject) : Option.none(),
                ),
              getActiveProjectByWorkspaceRoot: (root) =>
                Effect.succeed(
                  chatProject && root === chatProject.workspaceRoot
                    ? Option.some({
                        ...makeDefaultOrchestrationReadModel().projects[0]!,
                        ...chatProject,
                      })
                    : Option.none(),
                ),
              getFirstActiveThreadIdByProjectId: () => Effect.succeed(Option.none()),
            },
          },
        });
        const wsUrl = yield* getWsServerUrl("/ws");
        const config = yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) => client[WS_METHODS.serverGetConfig]({})),
        );
        assert.deepEqual(config.chats, { available: true, root: "/chats" });

        const dispatch = Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
              type: "thread.turn.start",
              commandId: CommandId.make(`chat-first-send-${scenario}`),
              threadId,
              message: {
                messageId: MessageId.make("chat-first-send-message"),
                role: "user",
                text: "Sketch a logo",
                attachments: [],
              },
              modelSelection: defaultModelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              createdAt,
              bootstrap: {
                createChatProject: { projectId: chatProjectId, titleSeed: "Sketch a logo" },
                createThread: {
                  projectId: chatProjectId,
                  title: "Sketch a logo",
                  modelSelection: defaultModelSelection,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  createdAt,
                },
              },
            }),
          ),
        );

        if (scenario === "success") {
          yield* dispatch;
          assert.deepEqual(
            commands.map((command) => command.type),
            ["project.create", "thread.create", "thread.turn.start"],
          );
          assert.deepInclude(commands[0], {
            projectId: chatProjectId,
            kind: "chat",
            title: "Sketch a logo",
            workspaceRoot: folder,
          });
          assert.deepInclude(commands[1], { projectId: chatProjectId, worktreePath: null });
          assert.deepEqual(removedFolders, []);
        } else if (scenario === "retired") {
          // Recognizable over the wire, and nothing was created: the client starts over.
          const error = yield* Effect.flip(dispatch);
          assert.deepInclude(error, {
            _tag: "OrchestrationDispatchCommandError",
            reason: "chat-project-retired",
          });
          assert.deepEqual(commands, []);
          assert.deepEqual(removedFolders, []);
        } else {
          yield* Effect.flip(dispatch);
          // The thread is rolled back and the empty folder removed; the chat stays for a retry.
          assert.deepEqual(
            commands.map((command) => command.type),
            ["project.create", "thread.create", "thread.delete"],
          );
          assert.deepEqual(removedFolders, [folder]);
        }
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
    );
  }

  it.effect(
    "bootstraps first-send worktree turns on the server before dispatching turn start",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeAuthorizedBootstrapFixture();
        const dispatchedCommands: Array<OrchestrationCommand> = [];
        const refreshStatus = vi.fn((_: string) =>
          Effect.succeed({
            isRepo: true,
            hasPrimaryRemote: true,
            isDefaultRef: false,
            refName: "ryco/bootstrap-refName",
            hasWorkingTreeChanges: false,
            workingTree: {
              files: [],
              insertions: 0,
              deletions: 0,
            },
            hasUpstream: true,
            aheadCount: 0,
            behindCount: 0,
            pr: null,
          }),
        );
        const createWorktree = vi.fn<GitVcsDriver.GitVcsDriverShape["createWorktree"]>(() =>
          Effect.sync(() => {
            assert.deepEqual(dispatchedCommands, []);
            return {
              worktree: {
                refName: "ryco/bootstrap-refName",
                path: fixture.worktreePath,
              },
            };
          }),
        );
        const runForThread = vi.fn(
          (_: Parameters<ProjectSetupScriptRunnerShape["runForThread"]>[0]) =>
            Effect.succeed({
              status: "started" as const,
              scriptId: "setup",
              scriptName: "Setup",
              terminalId: "setup-setup",
              cwd: fixture.worktreePath,
            }),
        );

        const config = yield* buildAppUnderTest({
          config: fixture.config,
          layers: {
            projectionSnapshotQuery: fixture.projectionSnapshotQuery,
            gitVcsDriver: {
              createWorktree,
            },
            vcsStatusBroadcaster: {
              refreshStatus,
            },
            orchestrationEngine: {
              dispatch: (command) =>
                Effect.sync(() => {
                  dispatchedCommands.push(command);
                  return { sequence: dispatchedCommands.length };
                }),
              readEvents: () => Stream.empty,
            },
            projectSetupScriptRunner: {
              runForThread,
            },
          },
        });

        const createdAt = new Date().toISOString();
        const wsUrl = yield* getWsServerUrl("/ws");
        const response = yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
              type: "thread.turn.start",
              commandId: CommandId.make("cmd-bootstrap-turn-start"),
              threadId: ThreadId.make("thread-bootstrap"),
              message: {
                messageId: MessageId.make("msg-bootstrap"),
                role: "user",
                text: "hello",
                attachments: [],
              },
              modelSelection: defaultModelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              bootstrap: {
                createThread: {
                  projectId: defaultProjectId,
                  title: "Bootstrap Thread",
                  modelSelection: defaultModelSelection,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  tokenMode: "aggressive",
                  branch: "main",
                  worktreePath: null,
                  createdAt,
                },
                prepareWorktree: {
                  projectCwd: fixture.projectCwd,
                  baseBranch: "main",
                  branch: "ryco/bootstrap-refName",
                },
                runSetupScript: true,
              },
              createdAt,
            }),
          ),
        );

        assert.equal(response.sequence, 6);
        assert.deepEqual(
          dispatchedCommands.map((command) => command.type),
          [
            "thread.create",
            "worktree.create",
            "thread.attach-to-worktree",
            "thread.activity.append",
            "thread.activity.append",
            "thread.turn.start",
          ],
        );
        // The thread is created on its worktree: no separate metadata update.
        assert.deepInclude(dispatchedCommands[0], {
          type: "thread.create",
          tokenMode: "aggressive",
          branch: "ryco/bootstrap-refName",
        });
        assert.equal(
          (dispatchedCommands[0] as Extract<OrchestrationCommand, { type: "thread.create" }>)
            .worktreePath,
          fixture.worktreePath,
        );
        const createdWorktreeInput = createWorktree.mock.calls[0]?.[0];
        assert.equal(createdWorktreeInput?.cwd, fixture.projectCwd);
        assert.equal(createdWorktreeInput?.refName, "main");
        assert.equal(createdWorktreeInput?.newRefName, "ryco/bootstrap-refName");
        assert.match(
          createdWorktreeInput?.path ?? "",
          new RegExp(
            `^${resolveManagedWorktreesRoot(config).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/[a-f0-9]{4}_default-project/[a-f0-9]{4}_bootstrap-thread$`,
          ),
        );
        assert.deepEqual(runForThread.mock.calls[0]?.[0], {
          threadId: ThreadId.make("thread-bootstrap"),
          projectId: defaultProjectId,
          projectCwd: fixture.projectCwd,
          worktreePath: fixture.worktreePath,
        });
        assert.deepEqual(refreshStatus.mock.calls[0]?.[0], fixture.worktreePath);

        const setupActivities = dispatchedCommands.filter(
          (command): command is Extract<OrchestrationCommand, { type: "thread.activity.append" }> =>
            command.type === "thread.activity.append",
        );
        assert.deepEqual(
          setupActivities.map((command) => command.activity.kind),
          ["setup-script.requested", "setup-script.started"],
        );
        const worktreeCommand = dispatchedCommands[1];
        assertTrue(worktreeCommand?.type === "worktree.create");
        if (worktreeCommand?.type === "worktree.create") {
          assert.equal(worktreeCommand.branch, "ryco/bootstrap-refName");
          assert.equal(worktreeCommand.worktreePath, fixture.worktreePath);
          assert.equal(worktreeCommand.projectId, defaultProjectId);
          assert.equal(dispatchedCommands[2]?.type, "thread.attach-to-worktree");
        }
        const finalCommand = dispatchedCommands[5];
        assertTrue(finalCommand?.type === "thread.turn.start");
        if (finalCommand?.type === "thread.turn.start") {
          assert.equal(finalCommand.bootstrap, undefined);
        }
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("records setup-script failures without aborting bootstrap turn start", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAuthorizedBootstrapFixture();
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const createWorktree = vi.fn(
        (_: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) =>
          Effect.succeed({
            worktree: {
              refName: "ryco/bootstrap-refName",
              path: fixture.worktreePath,
            },
          }),
      );
      const runForThread = vi.fn(
        (_: Parameters<ProjectSetupScriptRunnerShape["runForThread"]>[0]) =>
          Effect.fail(new Error("pty unavailable")),
      );

      yield* buildAppUnderTest({
        config: fixture.config,
        layers: {
          projectionSnapshotQuery: fixture.projectionSnapshotQuery,
          gitVcsDriver: {
            createWorktree,
          },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                return { sequence: dispatchedCommands.length };
              }),
            readEvents: () => Stream.empty,
          },
          projectSetupScriptRunner: {
            runForThread,
          },
        },
      });

      const createdAt = new Date().toISOString();
      const wsUrl = yield* getWsServerUrl("/ws");
      const response = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
            type: "thread.turn.start",
            commandId: CommandId.make("cmd-bootstrap-turn-start-setup-failure"),
            threadId: ThreadId.make("thread-bootstrap-setup-failure"),
            message: {
              messageId: MessageId.make("msg-bootstrap-setup-failure"),
              role: "user",
              text: "hello",
              attachments: [],
            },
            modelSelection: defaultModelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            bootstrap: {
              createThread: {
                projectId: defaultProjectId,
                title: "Bootstrap Thread",
                modelSelection: defaultModelSelection,
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: "main",
                worktreePath: null,
                createdAt,
              },
              prepareWorktree: {
                projectCwd: fixture.projectCwd,
                baseBranch: "main",
                branch: "ryco/bootstrap-refName",
              },
              runSetupScript: true,
            },
            createdAt,
          }),
        ),
      );

      assert.equal(response.sequence, 5);
      assert.deepEqual(
        dispatchedCommands.map((command) => command.type),
        [
          "thread.create",
          "worktree.create",
          "thread.attach-to-worktree",
          "thread.activity.append",
          "thread.turn.start",
        ],
      );
      const setupFailureActivity = dispatchedCommands.find(
        (command): command is Extract<OrchestrationCommand, { type: "thread.activity.append" }> =>
          command.type === "thread.activity.append",
      );
      assert.equal(setupFailureActivity?.activity.kind, "setup-script.failed");
      assert.deepEqual(setupFailureActivity?.activity.payload, {
        detail: "pty unavailable",
        worktreePath: fixture.worktreePath,
      });
      assertTrue(dispatchedCommands.every((command) => command.type !== "thread.delete"));
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  const bootstrapWorktreeTurnStart = (input: {
    readonly threadId: ThreadId;
    readonly projectCwd: string;
    readonly createdAt: string;
  }): Extract<OrchestrationCommand, { type: "thread.turn.start" }> => ({
    type: "thread.turn.start",
    commandId: CommandId.make(`cmd-${input.threadId}`),
    threadId: input.threadId,
    message: {
      messageId: MessageId.make(`msg-${input.threadId}`),
      role: "user",
      text: "hello",
      attachments: [],
    },
    modelSelection: defaultModelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    bootstrap: {
      createThread: {
        projectId: defaultProjectId,
        title: "Bootstrap Thread",
        modelSelection: defaultModelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "main",
        worktreePath: null,
        createdAt: input.createdAt,
      },
      prepareWorktree: {
        projectCwd: input.projectCwd,
        baseBranch: "origin/main",
        fetchOrigin: true,
        branch: "ryco/bootstrap-refName",
      },
      runSetupScript: true,
    },
    createdAt: input.createdAt,
  });

  it.effect("publishes a first send's worktree setup stages to a subscriber", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAuthorizedBootstrapFixture();
      const threadId = ThreadId.make("thread-bootstrap-progress");
      const createWorktree = vi.fn(
        (input: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) =>
          Effect.gen(function* () {
            yield* input.progress?.onFetchStarted?.() ?? Effect.void;
            yield* (
              input.progress?.onFetchFinished?.({ reused: true, branch: "main" }) ?? Effect.void
            );
            yield* input.progress?.onCheckoutStarted?.() ?? Effect.void;
            yield* input.progress?.onCheckoutProgress?.(50) ?? Effect.void;
            return {
              worktree: { refName: "ryco/bootstrap-refName", path: fixture.worktreePath },
            };
          }),
      );
      yield* buildAppUnderTest({
        config: fixture.config,
        layers: {
          projectionSnapshotQuery: fixture.projectionSnapshotQuery,
          gitVcsDriver: { createWorktree },
          orchestrationEngine: {
            dispatch: () => Effect.succeed({ sequence: 1 }),
            readEvents: () => Stream.empty,
          },
          projectSetupScriptRunner: {
            runForThread: () => Effect.succeed({ status: "no-script" as const }),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const snapshots = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          Effect.gen(function* () {
            yield* client[ORCHESTRATION_WS_METHODS.dispatchCommand](
              bootstrapWorktreeTurnStart({
                threadId,
                projectCwd: fixture.projectCwd,
                createdAt: new Date().toISOString(),
              }),
            );
            // A finished setup stays readable for a late subscriber (a client
            // that reconnected): it gets the settled snapshot first.
            return yield* client[WS_METHODS.subscribeWorktreeSetup]({ threadId }).pipe(
              Stream.take(1),
              Stream.runCollect,
            );
          }),
        ),
      );

      const final = snapshots.at(-1);
      assert.equal(final?.status, "done");
      assert.deepEqual(
        final?.stages.map((stage) => [stage.id, stage.status, stage.detail ?? null]),
        [
          ["fetch", "done", "prefetched"],
          ["checkout", "done", null],
          ["setup-script", "skipped", null],
          ["agent", "done", null],
        ],
      );
      assert.equal(final?.stages[1]?.percent, 100);
      assert.equal(final?.branch, "ryco/bootstrap-refName");
      assert.equal(final?.worktreePath, fixture.worktreePath);
      assert.equal(final?.baseRef, "origin/main");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("cancels a first send's worktree setup and removes its checkout", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAuthorizedBootstrapFixture();
      const threadId = ThreadId.make("thread-bootstrap-cancel");
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const checkoutEntered = yield* Deferred.make<void>();
      const checkoutRelease = yield* Deferred.make<void>();
      const createWorktree = vi.fn(() =>
        Effect.gen(function* () {
          yield* Deferred.succeed(checkoutEntered, undefined);
          yield* Deferred.await(checkoutRelease);
          return {
            worktree: { refName: "ryco/bootstrap-refName", path: fixture.worktreePath },
          };
        }),
      );
      const removeWorktree = vi.fn(
        (_input: Parameters<GitVcsDriver.GitVcsDriverShape["removeWorktree"]>[0]) => Effect.void,
      );
      const deleteBranch = vi.fn(
        (_input: Parameters<GitVcsDriver.GitVcsDriverShape["deleteBranch"]>[0]) => Effect.void,
      );
      yield* buildAppUnderTest({
        config: fixture.config,
        layers: {
          projectionSnapshotQuery: fixture.projectionSnapshotQuery,
          gitVcsDriver: { createWorktree, removeWorktree, deleteBranch },
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                dispatchedCommands.push(command);
                return { sequence: dispatchedCommands.length };
              }),
            readEvents: () => Stream.empty,
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const { exit, cancelResult, lateCancel } = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          Effect.gen(function* () {
            const send = yield* client[ORCHESTRATION_WS_METHODS.dispatchCommand](
              bootstrapWorktreeTurnStart({
                threadId,
                projectCwd: fixture.projectCwd,
                createdAt: new Date().toISOString(),
              }),
            ).pipe(Effect.exit, Effect.forkScoped);
            yield* Deferred.await(checkoutEntered);
            const cancelResult = yield* client[WS_METHODS.vcsCancelWorktreeSetup]({ threadId });
            yield* Deferred.succeed(checkoutRelease, undefined);
            const exit = yield* Fiber.join(send);
            const lateCancel = yield* client[WS_METHODS.vcsCancelWorktreeSetup]({ threadId });
            return { exit, cancelResult, lateCancel };
          }),
        ),
      );

      assert.deepEqual(cancelResult, { cancelled: true });
      assert.deepEqual(lateCancel, { cancelled: false });
      assertTrue(Exit.isFailure(exit));
      if (Exit.isFailure(exit)) {
        const error = Cause.squash(exit.cause);
        assert.equal(
          error instanceof Error ? error.message : String(error),
          WORKTREE_SETUP_CANCELLED_MESSAGE,
        );
      }
      // Nothing was published: the draft keeps its message.
      assert.deepEqual(dispatchedCommands, []);
      assert.equal(removeWorktree.mock.calls[0]?.[0].path, fixture.worktreePath);
      assert.equal(deleteBranch.mock.calls[0]?.[0].refName, "ryco/bootstrap-refName");
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("does not misattribute setup activity dispatch failures as setup launch failures", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAuthorizedBootstrapFixture();
      const dispatchedCommands: Array<OrchestrationCommand> = [];
      const createWorktree = vi.fn(
        (_: Parameters<GitVcsDriver.GitVcsDriverShape["createWorktree"]>[0]) =>
          Effect.succeed({
            worktree: {
              refName: "ryco/bootstrap-refName",
              path: fixture.worktreePath,
            },
          }),
      );
      const runForThread = vi.fn(
        (_: Parameters<ProjectSetupScriptRunnerShape["runForThread"]>[0]) =>
          Effect.succeed({
            status: "started" as const,
            scriptId: "setup",
            scriptName: "Setup",
            terminalId: "setup-setup",
            cwd: fixture.worktreePath,
          }),
      );
      let setupActivityAppendAttempt = 0;

      yield* buildAppUnderTest({
        config: fixture.config,
        layers: {
          projectionSnapshotQuery: fixture.projectionSnapshotQuery,
          gitVcsDriver: {
            createWorktree,
          },
          orchestrationEngine: {
            dispatch: (command) => {
              if (
                command.type === "thread.activity.append" &&
                command.activity.kind.startsWith("setup-script.")
              ) {
                setupActivityAppendAttempt += 1;
                if (setupActivityAppendAttempt === 2) {
                  return Effect.fail(
                    new OrchestrationListenerCallbackError({
                      listener: "domain-event",
                      detail: "failed to append setup-script.started activity",
                    }),
                  );
                }
              }

              return Effect.sync(() => {
                dispatchedCommands.push(command);
                return { sequence: dispatchedCommands.length };
              });
            },
            readEvents: () => Stream.empty,
          },
          projectSetupScriptRunner: {
            runForThread,
          },
        },
      });

      const createdAt = new Date().toISOString();
      const wsUrl = yield* getWsServerUrl("/ws");
      const response = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
            type: "thread.turn.start",
            commandId: CommandId.make("cmd-bootstrap-turn-start-setup-activity-failure"),
            threadId: ThreadId.make("thread-bootstrap-setup-activity-failure"),
            message: {
              messageId: MessageId.make("msg-bootstrap-setup-activity-failure"),
              role: "user",
              text: "hello",
              attachments: [],
            },
            modelSelection: defaultModelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            bootstrap: {
              createThread: {
                projectId: defaultProjectId,
                title: "Bootstrap Thread",
                modelSelection: defaultModelSelection,
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: "main",
                worktreePath: null,
                createdAt,
              },
              prepareWorktree: {
                projectCwd: fixture.projectCwd,
                baseBranch: "main",
                branch: "ryco/bootstrap-refName",
              },
              runSetupScript: true,
            },
            createdAt,
          }),
        ),
      );

      assert.equal(response.sequence, 5);
      assert.deepEqual(
        dispatchedCommands.map((command) => command.type),
        [
          "thread.create",
          "worktree.create",
          "thread.attach-to-worktree",
          "thread.activity.append",
          "thread.turn.start",
        ],
      );
      const setupActivities = dispatchedCommands.filter(
        (command): command is Extract<OrchestrationCommand, { type: "thread.activity.append" }> =>
          command.type === "thread.activity.append",
      );
      assert.deepEqual(
        setupActivities.map((command) => command.activity.kind),
        ["setup-script.requested"],
      );
      assertTrue(
        setupActivities.every((command) => command.activity.kind !== "setup-script.failed"),
      );
      assertTrue(dispatchedCommands.every((command) => command.type !== "thread.delete"));
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("fences deletion cleanup before a recreated thread can own resources", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAuthorizedBootstrapFixture();
      const trace: string[] = [];
      let nextSequence = 1;
      yield* buildAppUnderTest({
        config: fixture.config,
        layers: {
          projectionSnapshotQuery: fixture.projectionSnapshotQuery,
          orchestrationEngine: {
            dispatch: (command) =>
              Effect.sync(() => {
                trace.push(`dispatch:${command.type}`);
                return { sequence: nextSequence++ };
              }),
            readEvents: () => Stream.empty,
          },
          threadDeletionReactor: {
            drainThrough: (sequence) => Effect.sync(() => trace.push(`drain:${sequence}`)),
          },
        },
      });

      const createdAt = "2026-01-01T00:00:00.000Z";
      const wsUrl = yield* getWsServerUrl("/ws");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
            type: "thread.create",
            commandId: CommandId.make("cmd-direct-recreation-fence"),
            threadId: ThreadId.make("thread-direct-recreation-fence"),
            projectId: defaultProjectId,
            title: "Direct recreation",
            modelSelection: defaultModelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt,
          }),
        ),
      );
      assert.deepEqual(trace, ["dispatch:thread.create", "drain:1"]);

      trace.length = 0;
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
            type: "thread.turn.start",
            commandId: CommandId.make("cmd-bootstrap-recreation-fence"),
            threadId: ThreadId.make("thread-bootstrap-recreation-fence"),
            message: {
              messageId: MessageId.make("message-bootstrap-recreation-fence"),
              role: "user",
              text: "retry",
              attachments: [],
            },
            modelSelection: defaultModelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            bootstrap: {
              createThread: {
                projectId: defaultProjectId,
                title: "Bootstrap recreation",
                modelSelection: defaultModelSelection,
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: null,
                worktreePath: null,
                createdAt,
              },
              runSetupScript: false,
            },
            createdAt,
          }),
        ),
      );
      assert.deepEqual(trace, ["dispatch:thread.create", "drain:2", "dispatch:thread.turn.start"]);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("retries first send with the same thread id after partial bootstrap failure", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAuthorizedBootstrapFixture();
      const threadId = ThreadId.make("thread-bootstrap-partial-retry");
      const dispatched: OrchestrationCommand[] = [];
      let failFirstTurnStart = true;
      let nextSequence = 1;
      yield* buildAppUnderTest({
        config: fixture.config,
        layers: {
          projectionSnapshotQuery: fixture.projectionSnapshotQuery,
          orchestrationEngine: {
            dispatch: (command) => {
              dispatched.push(command);
              if (command.type === "thread.turn.start" && failFirstTurnStart) {
                failFirstTurnStart = false;
                return Effect.fail(
                  new OrchestrationListenerCallbackError({
                    listener: "domain-event",
                    detail: "provider admission failed",
                  }),
                );
              }
              return Effect.succeed({ sequence: nextSequence++ });
            },
            readEvents: () => Stream.empty,
          },
        },
      });

      const createdAt = "2026-01-01T00:00:00.000Z";
      const makeFirstSend = (commandId: string, messageId: string) => ({
        type: "thread.turn.start" as const,
        commandId: CommandId.make(commandId),
        threadId,
        message: {
          messageId: MessageId.make(messageId),
          role: "user" as const,
          text: "retry",
          attachments: [],
        },
        modelSelection: defaultModelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        bootstrap: {
          createThread: {
            projectId: defaultProjectId,
            title: "Partial bootstrap retry",
            modelSelection: defaultModelSelection,
            runtimeMode: "full-access" as const,
            interactionMode: "default" as const,
            branch: null,
            worktreePath: null,
            createdAt,
          },
          runSetupScript: false,
        },
        createdAt,
      });
      const wsUrl = yield* getWsServerUrl("/ws");
      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          Effect.gen(function* () {
            const first = yield* Effect.result(
              client[ORCHESTRATION_WS_METHODS.dispatchCommand](
                makeFirstSend("cmd-bootstrap-partial-retry-1", "message-bootstrap-partial-retry-1"),
              ),
            );
            assertTrue(first._tag === "Failure");

            const second = yield* client[ORCHESTRATION_WS_METHODS.dispatchCommand](
              makeFirstSend("cmd-bootstrap-partial-retry-2", "message-bootstrap-partial-retry-2"),
            );
            assert.equal(second.sequence, 4);
          }),
        ),
      );

      assert.deepEqual(
        dispatched.map((command) => ({
          type: command.type,
          threadId: "threadId" in command ? command.threadId : null,
        })),
        [
          { type: "thread.create", threadId },
          { type: "thread.turn.start", threadId },
          { type: "thread.delete", threadId },
          { type: "thread.create", threadId },
          { type: "thread.turn.start", threadId },
        ],
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("notes a first-send worktree fresh only when no setup script can write into it", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAuthorizedBootstrapFixture();
      const project = Option.getOrThrow(
        yield* fixture.projectionSnapshotQuery.getProjectShellById(defaultProjectId),
      );
      let scripts: OrchestrationProjectShell["scripts"] = [];
      const noteFreshCheckout = vi.fn<CheckpointStoreShape["noteFreshCheckout"]>(() => Effect.void);
      let sequence = 0;
      yield* buildAppUnderTest({
        config: fixture.config,
        layers: {
          projectionSnapshotQuery: {
            ...fixture.projectionSnapshotQuery,
            getProjectShellById: (id) =>
              Effect.succeed(
                id === project.id ? Option.some({ ...project, scripts }) : Option.none(),
              ),
          },
          gitVcsDriver: {
            createWorktree: () =>
              Effect.succeed({
                worktree: { refName: "ryco/fresh", path: fixture.worktreePath },
              }),
          },
          orchestrationEngine: {
            dispatch: () => Effect.sync(() => ({ sequence: ++sequence })),
            readEvents: () => Stream.empty,
          },
          checkpointStore: { noteFreshCheckout },
        },
      });
      const wsUrl = yield* getWsServerUrl("/ws");
      const firstSend = (key: string, runSetupScript: boolean) => {
        const createdAt = new Date().toISOString();
        return Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
              type: "thread.turn.start",
              commandId: CommandId.make(`cmd-fresh-${key}`),
              threadId: ThreadId.make(`thread-fresh-${key}`),
              message: {
                messageId: MessageId.make(`msg-fresh-${key}`),
                role: "user",
                text: "hello",
                attachments: [],
              },
              modelSelection: defaultModelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              bootstrap: {
                createThread: {
                  projectId: defaultProjectId,
                  title: "Fresh",
                  modelSelection: defaultModelSelection,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  branch: "main",
                  worktreePath: null,
                  createdAt,
                },
                prepareWorktree: { projectCwd: fixture.projectCwd, baseBranch: "main" },
                runSetupScript,
              },
              createdAt,
            }),
          ),
        );
      };

      // No setup script asked for, or none to run: the new checkout is HEAD's files.
      yield* firstSend("no-setup", false);
      yield* firstSend("no-script", true);
      assert.deepEqual(noteFreshCheckout.mock.calls, [
        [fixture.worktreePath],
        [fixture.worktreePath],
      ]);

      // A setup script writes into the checkout before or during the turn: never noted.
      scripts = [
        {
          id: "setup",
          name: "Setup",
          command: "bun install",
          icon: "configure",
          runOnWorktreeCreate: true,
        },
      ];
      yield* firstSend("setup", true);
      assert.equal(noteFreshCheckout.mock.calls.length, 2);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  for (const failureKind of ["failure", "defect"] as const) {
    it.effect(`preserves the draft for retry when worktree creation has a ${failureKind}`, () =>
      Effect.gen(function* () {
        const fixture = yield* makeAuthorizedBootstrapFixture();
        const dispatchedCommands: Array<OrchestrationCommand> = [];
        const createWorktree = vi.fn<GitVcsDriver.GitVcsDriverShape["createWorktree"]>(() =>
          failureKind === "defect"
            ? Effect.die(new Error("worktree exploded"))
            : Effect.fail(
                new GitCommandError({
                  operation: "GitVcsDriver.createWorktree",
                  command: "git worktree add",
                  cwd: fixture.projectCwd,
                  detail: "worktree exploded",
                }),
              ),
        );

        yield* buildAppUnderTest({
          config: fixture.config,
          layers: {
            projectionSnapshotQuery: fixture.projectionSnapshotQuery,
            gitVcsDriver: {
              createWorktree,
            },
            orchestrationEngine: {
              dispatch: (command) =>
                Effect.sync(() => {
                  dispatchedCommands.push(command);
                  return { sequence: dispatchedCommands.length };
                }),
              readEvents: () => Stream.empty,
            },
          },
        });

        const createdAt = new Date().toISOString();
        const wsUrl = yield* getWsServerUrl("/ws");
        const command = {
          type: "thread.turn.start",
          commandId: CommandId.make("cmd-bootstrap-turn-start-defect"),
          threadId: ThreadId.make("thread-bootstrap-defect"),
          message: {
            messageId: MessageId.make("msg-bootstrap-defect"),
            role: "user",
            text: "hello",
            attachments: [],
          },
          modelSelection: defaultModelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          bootstrap: {
            createThread: {
              projectId: defaultProjectId,
              title: "Bootstrap Thread",
              modelSelection: defaultModelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: "main",
              worktreePath: null,
              createdAt,
            },
            prepareWorktree: {
              projectCwd: fixture.projectCwd,
              baseBranch: "main",
              branch: "ryco/bootstrap-refName",
            },
            runSetupScript: false,
          },
          createdAt,
        } satisfies OrchestrationCommand;
        const result = yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[ORCHESTRATION_WS_METHODS.dispatchCommand](command),
          ).pipe(Effect.result),
        );

        assertTrue(result._tag === "Failure");
        assertTrue(result.failure._tag === "OrchestrationDispatchCommandError");
        assert.include(result.failure.message, "worktree exploded");
        assert.deepEqual(dispatchedCommands, []);

        createWorktree.mockImplementation(() =>
          Effect.succeed({
            worktree: { refName: "ryco/bootstrap-refName", path: fixture.worktreePath },
          }),
        );
        yield* Effect.scoped(
          withWsRpcClient(wsUrl, (client) =>
            client[ORCHESTRATION_WS_METHODS.dispatchCommand]({
              ...command,
              commandId: CommandId.make(`cmd-bootstrap-retry-${failureKind}`),
            }),
          ),
        );
        assert.equal(createWorktree.mock.calls.length, 2);
        assert.deepEqual(
          dispatchedCommands.map((command) => command.type),
          ["thread.create", "worktree.create", "thread.attach-to-worktree", "thread.turn.start"],
        );
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
    );
  }

  it.effect("routes websocket rpc terminal methods", () =>
    Effect.gen(function* () {
      const snapshot = {
        threadId: "thread-1",
        terminalId: "default",
        cwd: "/tmp/project",
        worktreePath: null,
        status: "running" as const,
        pid: 1234,
        history: "",
        exitCode: null,
        exitSignal: null,
        updatedAt: new Date().toISOString(),
      };

      yield* buildAppUnderTest({
        layers: {
          terminalManager: {
            open: () => Effect.succeed(snapshot),
            write: () => Effect.void,
            resize: () => Effect.void,
            clear: () => Effect.void,
            restart: () => Effect.succeed(snapshot),
            close: () => Effect.void,
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");

      const opened = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.terminalOpen]({
            threadId: "thread-1",
            terminalId: "default",
            cwd: "/tmp/project",
          }),
        ),
      );
      assert.equal(opened.terminalId, "default");

      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.terminalWrite]({
            threadId: "thread-1",
            terminalId: "default",
            data: "echo hi\n",
          }),
        ),
      );

      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.terminalResize]({
            threadId: "thread-1",
            terminalId: "default",
            cols: 120,
            rows: 40,
          }),
        ),
      );

      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.terminalClear]({
            threadId: "thread-1",
            terminalId: "default",
          }),
        ),
      );

      const restarted = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.terminalRestart]({
            threadId: "thread-1",
            terminalId: "default",
            cwd: "/tmp/project",
            cols: 120,
            rows: 40,
          }),
        ),
      );
      assert.equal(restarted.terminalId, "default");

      yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.terminalClose]({
            threadId: "thread-1",
            terminalId: "default",
          }),
        ),
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );

  it.effect("routes websocket rpc terminal.write errors", () =>
    Effect.gen(function* () {
      const terminalError = new TerminalNotRunningError({
        threadId: "thread-1",
        terminalId: "default",
      });
      yield* buildAppUnderTest({
        layers: {
          terminalManager: {
            write: () => Effect.fail(terminalError),
          },
        },
      });

      const wsUrl = yield* getWsServerUrl("/ws");
      const result = yield* Effect.scoped(
        withWsRpcClient(wsUrl, (client) =>
          client[WS_METHODS.terminalWrite]({
            threadId: "thread-1",
            terminalId: "default",
            data: "echo fail\n",
          }),
        ).pipe(Effect.result),
      );

      assertFailure(result, terminalError);
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
});
