/**
 * A node for connected apps' tests: the real integration, proposal, execution and orchestration
 * layers on SQLite, the real Git driver on temporary repositories, and stubbed providers. No
 * provider runs, so a thread's session is set through engine commands.
 */
import type { TemporaryThreadRule } from "@ryco/contracts/temporary-thread";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationSessionStatus,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  type ServerSettings,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import type {
  HubAppCall,
  HubAppCallAccess,
  HubAppCallOutcome,
  HubAppOperation,
} from "@ryco/contracts/hub-app-calls";
import type { HubAppBrand } from "@ryco/contracts/hub-app-primitives";
import type { DeepPartial } from "@ryco/shared/Struct";
import { Effect, Layer, Logger, ManagedRuntime, Option, PubSub, Stream } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";

import { AgentControlActionValidatorLive } from "../agentControl/Layers/AgentControlActionValidator.ts";
import { AgentControlExecutionLive } from "../agentControl/Layers/AgentControlExecution.ts";
import { AgentControlExternalIntegrationServiceLive } from "../agentControl/Layers/AgentControlExternalIntegration.ts";
import { AgentControlExternalTaskServiceLive } from "../agentControl/Layers/AgentControlExternalTask.ts";
import { AgentControlExternalTopologyLive } from "../agentControl/Layers/AgentControlExternalTopology.ts";
import { AgentControlOperationStoreLive } from "../agentControl/Layers/AgentControlOperationStore.ts";
import { AgentControlPolicyLive } from "../agentControl/Layers/AgentControlPolicy.ts";
import { AgentControlProjectPlansLive } from "../agentControl/Layers/AgentControlProjectPlans.ts";
import { AgentControlProposalEventsLive } from "../agentControl/Layers/AgentControlProposalEvents.ts";
import { AgentControlProposalServiceLive } from "../agentControl/Layers/AgentControlProposalService.ts";
import { AgentControlProposalStoreLive } from "../agentControl/Layers/AgentControlProposalStore.ts";
import { AgentControlExternalIntegrationService } from "../agentControl/Services/AgentControlExternalIntegration.ts";
import { AgentControlProposalEvents } from "../agentControl/Services/AgentControlProposalEvents.ts";
import { AgentControlProposalService } from "../agentControl/Services/AgentControlProposalService.ts";
import { CheckpointDiffQuery } from "../checkpointing/Services/CheckpointDiffQuery.ts";
import { ServerConfig } from "../config.ts";
import { GitWorkflowService, type GitWorkflowServiceShape } from "../git/GitWorkflowService.ts";
import { hubAppsServices } from "../hubConnector/hubAppsServices.ts";
import { OrchestrationCommandApplicationLive } from "../orchestration/Layers/OrchestrationCommandApplication.ts";
import { OrchestrationEngineLive } from "../orchestration/Layers/OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "../orchestration/Layers/ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "../orchestration/Layers/ProjectionSnapshotQuery.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import * as ThreadBackgroundLiveness from "../orchestration/ThreadBackgroundLiveness.ts";
import { AgentControlAuditRepositoryLive } from "../persistence/Layers/AgentControlAudit.ts";
import { AgentControlExternalRepositoryLive } from "../persistence/Layers/AgentControlExternal.ts";
import { AgentControlExternalRepository } from "../persistence/Services/AgentControlExternal.ts";
import { AgentControlOperationRepositoryLive } from "../persistence/Layers/AgentControlOperations.ts";
import { AgentControlProposalRepositoryLive } from "../persistence/Layers/AgentControlProposals.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../persistence/Layers/OrchestrationCommandReceipts.ts";
import { OrchestrationEventStoreLive } from "../persistence/Layers/OrchestrationEventStore.ts";
import { ProjectionProjectRepositoryLive } from "../persistence/Layers/ProjectionProjects.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { RepositoryIdentityResolverLive } from "../project/Layers/RepositoryIdentityResolver.ts";
import { ProjectAvatarStore } from "../project/Services/ProjectAvatarStore.ts";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { PullRequestWatchService } from "../sourceControl/PullRequestWatchService.ts";
import { TerminalManager } from "../terminal/Services/Manager.ts";
import { makeGitVcsDriverCore } from "../vcs/GitVcsDriverCore.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import { WorkspaceAccessPolicyLive } from "../workspace/Layers/WorkspaceAccessPolicy.ts";
import { WorkspacePathsLive } from "../workspace/Layers/WorkspacePaths.ts";

const effortOption = (id: string, levels: ReadonlyArray<string>, current: string) => ({
  id,
  label: "Effort",
  type: "select" as const,
  options: levels.map((level) => ({
    id: level,
    label: level === "xhigh" ? "Extra High" : level,
    ...(level === current ? { isDefault: true as const } : {}),
  })),
});

export const providerFixture = (overrides: {
  readonly instanceId: string;
  readonly driver: string;
  readonly displayName?: string;
  readonly models: ReadonlyArray<
    Pick<ServerProvider["models"][number], "slug" | "name"> &
      Partial<ServerProvider["models"][number]>
  >;
  readonly status?: ServerProvider["status"];
  readonly message?: string;
}): ServerProvider => ({
  instanceId: ProviderInstanceId.make(overrides.instanceId),
  driver: ProviderDriverKind.make(overrides.driver),
  ...(overrides.displayName === undefined ? {} : { displayName: overrides.displayName }),
  ...(overrides.message === undefined ? {} : { message: overrides.message }),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: overrides.status ?? "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-27T00:00:00.000Z",
  models: overrides.models.map((model) => ({ isCustom: false, capabilities: null, ...model })),
  slashCommands: [],
  skills: [],
});

const LEVELS = ["low", "medium", "high", "xhigh"];

const speedOption = (id: "fastMode" | "ultrafastMode") => ({
  id,
  label: id === "fastMode" ? "Fast Mode" : "Ultrafast",
  type: "boolean" as const,
});

export const CODEX = providerFixture({
  instanceId: "codex",
  driver: "codex",
  models: ["gpt-5.6", "gpt-5.6-codex"].map((slug) => ({
    slug,
    name: slug === "gpt-5.6" ? "GPT-5.6" : "GPT-5.6 Codex",
    capabilities: {
      optionDescriptors: [
        effortOption("reasoningEffort", LEVELS, "medium"),
        // Only the second model has faster tiers.
        ...(slug === "gpt-5.6" ? [] : [speedOption("fastMode"), speedOption("ultrafastMode")]),
      ],
    },
  })),
});
export const CLAUDE = providerFixture({
  instanceId: "claude",
  driver: "claudeAgent",
  models: [
    {
      slug: "claude-fable-5-2",
      name: "Claude Fable 5.2",
      isDefault: true,
      capabilities: {
        optionDescriptors: [effortOption("effort", LEVELS, "medium"), speedOption("fastMode")],
      },
    },
    {
      slug: "claude-fable-5-1",
      name: "Claude Fable 5.1",
      capabilities: { optionDescriptors: [effortOption("effort", ["low", "high"], "high")] },
    },
    { slug: "claude-haiku-5-5", name: "Claude Haiku 5.5", supportsAutoMode: false },
  ],
});

export const CONNECTION_ID = `hac_${"a".repeat(22)}`;

export const FULL_ACCESS: HubAppCallAccess = {
  role: "owner",
  permissions: ["projects:read", "threads:read", "changes:read", "threads:write", "projects:write"],
  maxRuntimeMode: "full-access",
  approvals: "none",
  projectIds: null,
};

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", ...args], {
    cwd,
    stdio: "pipe",
  }).toString();

let calls = 0;

export async function createHubAppsHarness(options?: {
  readonly settings?: DeepPartial<ServerSettings>;
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly diffs?: Partial<CheckpointDiffQuery["Service"]>;
  /** Where commands run; absent: terminals that only close. */
  readonly terminals?: TerminalManager["Service"];
  /** Takes the server log's lines, in order. */
  readonly logs?: Array<readonly [level: string, message: unknown, fields: unknown]>;
}) {
  const { logs } = options ?? {};
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ryco-hub-apps-")));
  const providers = { current: options?.providers ?? [CODEX, CLAUDE] };

  const platform = ServerConfig.layerTest(process.cwd(), { prefix: "ryco-hub-apps-test-" }).pipe(
    Layer.provideMerge(NodeServices.layer),
  );
  const orchestration = Layer.mergeAll(
    OrchestrationEngineLive.pipe(
      Layer.provide(OrchestrationProjectionSnapshotQueryLive),
      Layer.provide(OrchestrationProjectionPipelineLive),
    ),
    OrchestrationProjectionSnapshotQueryLive,
    ProjectionProjectRepositoryLive,
  ).pipe(
    Layer.provide(ThreadBackgroundLiveness.layer),
    Layer.provide(
      Layer.succeed(ProjectAvatarStore, {
        write: () => Effect.die("unused"),
        read: () => Effect.succeed(null),
        remove: () => Effect.void,
      }),
    ),
    Layer.provide(OrchestrationEventStoreLive),
    Layer.provideMerge(OrchestrationCommandReceiptRepositoryLive),
    Layer.provideMerge(RepositoryIdentityResolverLive),
  );
  const gitWorkflow = Layer.effect(
    GitWorkflowService,
    Effect.map(
      makeGitVcsDriverCore(),
      (driver) =>
        ({
          createWorktree: driver.createWorktree,
          removeWorktree: driver.removeWorktree,
          deleteBranch: driver.deleteBranch,
          listRefs: driver.listRefs,
          assertWorktreeSetupComplete: driver.assertWorktreeSetupComplete,
          listLocalBranchNames: driver.listLocalBranchNames,
          prefetchWorktreeBase: driver.prefetchWorktreeBase,
          invalidateStatus: () => Effect.void,
          invalidateLocalStatus: () => Effect.void,
        }) as unknown as GitWorkflowServiceShape,
    ),
  );
  const stubs = Layer.mergeAll(
    Layer.succeed(ProviderRegistry, {
      getProviders: Effect.sync(() => providers.current),
    } as unknown as ProviderRegistry["Service"]),
    Layer.succeed(ServerRuntimeStartup, {
      awaitCommandReady: Effect.void,
      markHttpServing: Effect.void,
      enqueueCommand: (effect) => effect,
    }),
    Layer.succeed(
      TerminalManager,
      options?.terminals ?? ({ close: () => Effect.void } as unknown as TerminalManager["Service"]),
    ),
    Layer.succeed(PullRequestWatchService, {} as unknown as PullRequestWatchService["Service"]),
    Layer.succeed(CheckpointDiffQuery, {
      getTurnDiff: () => Effect.die("unused"),
      getFullThreadDiff: () => Effect.die("unused"),
      ...options?.diffs,
    }),
  );
  const agentControl = Layer.mergeAll(
    AgentControlExecutionLive,
    AgentControlExternalTaskServiceLive,
  ).pipe(
    Layer.provideMerge(AgentControlActionValidatorLive),
    Layer.provideMerge(AgentControlProjectPlansLive),
    Layer.provideMerge(OrchestrationCommandApplicationLive),
    Layer.provideMerge(AgentControlExternalIntegrationServiceLive),
    Layer.provideMerge(AgentControlProposalServiceLive),
    Layer.provideMerge(
      Layer.mergeAll(AgentControlProposalStoreLive, AgentControlOperationStoreLive),
    ),
    Layer.provideMerge(Layer.mergeAll(AgentControlProposalEventsLive, AgentControlPolicyLive)),
    Layer.provideMerge(
      Layer.mergeAll(
        AgentControlProposalRepositoryLive,
        AgentControlOperationRepositoryLive,
        AgentControlAuditRepositoryLive,
        AgentControlExternalRepositoryLive,
        AgentControlExternalTopologyLive,
      ),
    ),
  );
  // The in-memory settings, with the change stream the real service has.
  const settings = Layer.effect(
    ServerSettingsService,
    Effect.gen(function* () {
      const memory = yield* ServerSettingsService;
      const changes = yield* PubSub.unbounded<ServerSettings>();
      return {
        ...memory,
        updateSettings: (patch) =>
          memory
            .updateSettings(patch)
            .pipe(Effect.tap((settings) => PubSub.publish(changes, settings))),
        streamChanges: Stream.fromPubSub(changes),
      } satisfies ServerSettingsService["Service"];
    }),
  ).pipe(
    Layer.provide(
      ServerSettingsService.layerTest({
        hubApps: { enabled: true },
        worktreeRoot: join(root, "worktrees"),
        initialModelSelection: { instanceId: CLAUDE.instanceId, model: "claude-fable-5-2" },
        ...options?.settings,
      } as DeepPartial<ServerSettings>),
    ),
  );
  const layer = agentControl.pipe(
    Layer.provideMerge(stubs),
    Layer.provideMerge(gitWorkflow),
    Layer.provideMerge(Layer.mergeAll(WorkspaceAccessPolicyLive, WorkspacePathsLive)),
    Layer.provideMerge(settings),
    Layer.provideMerge(orchestration),
    Layer.provideMerge(VcsProcess.layer),
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(platform),
    Layer.provideMerge(
      logs === undefined
        ? Layer.empty
        : Logger.layer([
            Logger.make(({ logLevel, message }) => {
              const [text, fields] = Array.isArray(message) ? message : [message];
              logs.push([logLevel, text, fields]);
            }),
          ]),
    ),
  );
  const runtime = ManagedRuntime.make(layer);
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    runtime.runPromise(effect);
  const services = await run(
    Effect.all({
      engine: Effect.service(OrchestrationEngineService),
      projections: Effect.service(ProjectionSnapshotQuery),
      settings: Effect.service(ServerSettingsService),
      integrations: Effect.service(AgentControlExternalIntegrationService),
      proposals: Effect.service(AgentControlProposalService),
      proposalEvents: Effect.service(AgentControlProposalEvents),
      integrationRows: Effect.service(AgentControlExternalRepository),
      hubApps: Effect.map(hubAppsServices, Option.getOrThrow),
      sql: Effect.service(SqlClient.SqlClient),
    }),
  );

  const commandId = () => CommandId.make(`fixture-${(calls += 1)}`);
  const at = () => new Date().toISOString();

  /** One request as the Hub would send it. */
  const call = (
    operation: HubAppOperation | (string & {}),
    input: unknown,
    from: {
      readonly access?: Partial<HubAppCallAccess>;
      readonly connectionId?: string;
      readonly name?: string;
      readonly brand?: HubAppBrand;
      readonly expiresAt?: number;
    } = {},
  ): Promise<HubAppCallOutcome> =>
    run(
      services.hubApps.handle({
        version: 1,
        callId: `hcl_${String((calls += 1)).padStart(22, "0")}`,
        replyToken: "t".repeat(43),
        expiresAt: from.expiresAt ?? Date.now() + 55_000,
        connection: {
          connectionId: from.connectionId ?? CONNECTION_ID,
          name: from.name ?? "ChatGPT",
          ...(from.brand === undefined ? {} : { brand: from.brand }),
        },
        access: { ...FULL_ACCESS, ...from.access },
        operation,
        input,
      } as HubAppCall),
    );

  return {
    ...services,
    root,
    providers,
    run,
    /** Everything the node provides, for a layer built on it. */
    context: () => run(Effect.context<Layer.Success<typeof layer>>()),
    call,
    /** The value of an answer that has to be `ok`. */
    ok: async <T>(...args: Parameters<typeof call>): Promise<T> => {
      const outcome = await call(...args);
      if (outcome.kind !== "ok") throw new Error(`${outcome.code}: ${outcome.message}`);
      return outcome.value as T;
    },
    /** `[code, message]` of an answer that has to be an error. */
    refused: async (...args: Parameters<typeof call>): Promise<readonly [string, string]> => {
      const outcome = await call(...args);
      if (outcome.kind === "ok") throw new Error(`Expected an error: ${JSON.stringify(outcome)}`);
      return [outcome.code, outcome.message];
    },
    dispose: async () => {
      await runtime.dispose();
      rmSync(root, { recursive: true, force: true });
    },
    /** A folder of the project, a Git repository with one commit unless told otherwise. */
    addProject: async (
      id: string,
      title: string,
      input: {
        readonly folder?: string;
        readonly repository?: boolean;
        readonly kind?: "chat";
      } = {},
    ) => {
      const workspaceRoot = join(root, input.folder ?? id);
      mkdirSync(workspaceRoot, { recursive: true });
      if (input.repository !== false) {
        git(workspaceRoot, "init", "-b", "main");
        writeFileSync(join(workspaceRoot, "README.md"), `# ${title}\n`);
        git(workspaceRoot, "add", ".");
        git(workspaceRoot, "commit", "-m", "init");
        git(workspaceRoot, "branch", "release");
      }
      const projectId = ProjectId.make(id);
      await run(
        services.engine.dispatch({
          type: "project.create",
          commandId: commandId(),
          projectId,
          title,
          workspaceRoot,
          ...(input.kind === undefined ? {} : { kind: input.kind }),
          createdAt: at(),
        }),
      );
      return projectId;
    },
    addThread: async (
      id: string,
      project: string,
      input: {
        readonly title?: string;
        readonly runtimeMode?: RuntimeMode;
        readonly modelSelection?: ModelSelection;
        readonly message?: string;
        readonly temporary?: TemporaryThreadRule;
      } = {},
    ) => {
      const threadId = ThreadId.make(id);
      const modelSelection = input.modelSelection ?? {
        instanceId: CODEX.instanceId,
        model: "gpt-5.6",
      };
      const runtimeMode = input.runtimeMode ?? "full-access";
      await run(
        services.engine.dispatch({
          type: "thread.create",
          commandId: commandId(),
          threadId,
          projectId: ProjectId.make(project),
          title: input.title ?? id,
          modelSelection,
          runtimeMode,
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          ...(input.temporary ? { temporary: input.temporary } : {}),
          createdAt: at(),
        }),
      );
      await run(
        services.engine.dispatch({
          type: "thread.turn.start",
          commandId: commandId(),
          threadId,
          message: {
            messageId: MessageId.make(`${id}-first`),
            role: "user",
            text: input.message ?? `Work on ${id}`,
            attachments: [],
          },
          modelSelection,
          runtimeMode,
          interactionMode: "default",
          createdAt: at(),
        }),
      );
      return threadId;
    },
    setSession: (
      threadId: ThreadId,
      status: OrchestrationSessionStatus,
      activeTurn: string | null = null,
    ) =>
      run(
        services.engine.dispatch({
          type: "thread.session.set",
          commandId: commandId(),
          threadId,
          session: {
            threadId,
            status,
            providerName: "codex",
            providerInstanceId: CODEX.instanceId,
            runtimeMode: "full-access",
            activeTurnId: activeTurn === null ? null : TurnId.make(activeTurn),
            lastError: null,
            updatedAt: at(),
          },
          createdAt: at(),
        }),
      ),
    say: (threadId: ThreadId, messageId: string, text: string, turnId: string) =>
      run(
        services.engine
          .dispatch({
            type: "thread.message.assistant.delta",
            commandId: commandId(),
            threadId,
            messageId: MessageId.make(messageId),
            delta: text,
            turnId: TurnId.make(turnId),
            createdAt: at(),
          })
          .pipe(
            Effect.andThen(
              services.engine.dispatch({
                type: "thread.message.assistant.complete",
                commandId: commandId(),
                threadId,
                messageId: MessageId.make(messageId),
                turnId: TurnId.make(turnId),
                createdAt: at(),
              }),
            ),
          ),
      ),
    /** Payloads of the thread's recorded events of one type. */
    events: (threadId: string, eventType: string) =>
      run(
        services.sql<{ readonly payload: string }>`
          SELECT payload_json AS payload FROM orchestration_events
          WHERE event_type = ${eventType} AND stream_id = ${threadId} ORDER BY sequence`,
      ).then((rows) => rows.map(({ payload }) => JSON.parse(payload) as Record<string, unknown>)),
    /** Resolves once the app's request for `operation` was let in: it runs, or waits, by then. */
    admitted: (operation: HubAppOperation) =>
      vi.waitFor(async () => {
        const rows = await run(
          services.sql<{ readonly at: string }>`
            SELECT created_at AS at FROM agent_control_external_audit WHERE tool = ${operation}`,
        );
        if (rows.length === 0) throw new Error(`${operation} was not asked for yet`);
      }),
    thread: (threadId: string) =>
      run(services.projections.getThreadShellById(ThreadId.make(threadId))).then(
        Option.getOrUndefined,
      ),
  };
}

export type HubAppsHarness = Awaited<ReturnType<typeof createHubAppsHarness>>;
