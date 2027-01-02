import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import {
  ProviderDriverKind,
  ProviderRuntimeEvent,
  ProviderSession,
  ProviderInstanceId,
} from "@ryco/contracts";
import {
  CheckpointRef,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EventId,
  MessageId,
  ProjectId,
  RuntimeSessionId,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Exit, Layer, ManagedRuntime, Option, PubSub, Scope, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { CheckpointStoreLive } from "../../checkpointing/Layers/CheckpointStore.ts";
import { CheckpointStore } from "../../checkpointing/Services/CheckpointStore.ts";
import * as VcsDriverRegistry from "../../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../../vcs/VcsProcess.ts";
import { VcsStatusBroadcaster } from "../../vcs/VcsStatusBroadcaster.ts";
import { TEST_GIT_COMMIT_IDENTITY_CONFIG } from "../../vcs/testing/GitTestRepo.ts";
import { ProjectAvatarStore } from "../../project/Services/ProjectAvatarStore.ts";
import { RepositoryIdentityResolverLive } from "../../project/Layers/RepositoryIdentityResolver.ts";
import { makeCheckpointReactorLive, type CheckpointReactorOptions } from "./CheckpointReactor.ts";
import { keptFilesDetail } from "../checkpointRevertSaga.ts";
import { LocalDiagnosticsMetricsLive } from "../../observability/Services/LocalDiagnosticsMetrics.ts";
import { OrchestrationEngineLive } from "./OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "./ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./ProjectionSnapshotQuery.ts";
import * as ThreadBackgroundLiveness from "../ThreadBackgroundLiveness.ts";
import { RuntimeReceiptBusLive } from "./RuntimeReceiptBus.ts";
import { OrchestrationEventStoreLive } from "../../persistence/Layers/OrchestrationEventStore.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../../persistence/Layers/OrchestrationCommandReceipts.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../Services/OrchestrationEngine.ts";
import { CheckpointReactor } from "../Services/CheckpointReactor.ts";
import {
  ProjectionSnapshotQuery,
  type ProjectionSnapshotQueryShape,
} from "../Services/ProjectionSnapshotQuery.ts";
import type { CheckpointStoreShape } from "../../checkpointing/Services/CheckpointStore.ts";
import { CheckpointInvariantError } from "../../checkpointing/Errors.ts";
import { OrchestrationCommandInvariantError } from "../Errors.ts";
import { PersistenceSqlError } from "../../persistence/Errors.ts";
import {
  ProviderService,
  type ProviderServiceShape,
} from "../../provider/Services/ProviderService.ts";
import {
  checkpointRefForThreadRevertRescue,
  checkpointRefForThreadTurn,
} from "../../checkpointing/Utils.ts";
import {
  ProviderAdapterRequestError,
  ProviderOperationTimeoutError,
  ProviderOperationUnsupportedError,
} from "../../provider/Errors.ts";
import { makeCheckpointRevertActivity } from "../checkpointRevertPolicy.ts";
import { ServerConfig } from "../../config.ts";
import { WorkspaceEntriesLive } from "../../workspace/Layers/WorkspaceEntries.ts";
import { WorkspaceAccessPolicyLayer } from "../../workspace/Layers/WorkspaceAccessPolicy.ts";
import { WorkspacePathsLive } from "../../workspace/Layers/WorkspacePaths.ts";

const asProjectId = (value: string): ProjectId => ProjectId.make(value);
const asTurnId = (value: string): TurnId => TurnId.make(value);

type LegacyProviderRuntimeEvent = {
  readonly type: string;
  readonly eventId: EventId;
  readonly provider: ProviderDriverKind;
  readonly createdAt: string;
  readonly threadId: ThreadId;
  readonly turnId?: string | undefined;
  readonly itemId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly payload?: unknown | undefined;
  readonly [key: string]: unknown;
};

function createProviderServiceHarness(
  cwd: string,
  hasSession = true,
  sessionCwd = cwd,
  providerName: ProviderSession["provider"] = ProviderDriverKind.make("codex"),
  binding: {
    /** The folder the persisted binding last recorded, with a resume cursor. */
    readonly resumeTargetCwd?: string;
    readonly resumeSurvivesCwdChange?: boolean;
  } = {},
) {
  const now = new Date().toISOString();
  const runtimeEventPubSub = Effect.runSync(PubSub.unbounded<ProviderRuntimeEvent>());
  const rollbackConversation = vi.fn<ProviderServiceShape["rollbackConversation"]>(
    () => Effect.void,
  );

  const unsupported = <A>() =>
    Effect.die(new Error("Unsupported provider call in test")) as Effect.Effect<A, never>;
  const listSessions = () =>
    hasSession
      ? Effect.succeed([
          {
            provider: providerName,
            status: "ready",
            runtimeMode: "full-access",
            threadId: ThreadId.make("thread-1"),
            cwd: sessionCwd,
            createdAt: now,
            updatedAt: now,
          },
        ] satisfies ReadonlyArray<ProviderSession>)
      : Effect.succeed([] as ReadonlyArray<ProviderSession>);
  const service: ProviderServiceShape = {
    startSession: () => unsupported(),
    startFreshSession: () => unsupported(),
    getSession: () => Effect.succeed(Option.none()),
    restoreSessionBinding: () => Effect.succeed(false),
    retireSessionBinding: () => Effect.succeed(false),
    stopSessionBinding: () => Effect.succeed("not-found"),
    listStaleSessionBindings: () => Effect.succeed([]),
    sendTurn: () => unsupported(),
    steerTurn: () => unsupported(),
    interruptTurn: () => unsupported(),
    stopBackgroundTask: () => unsupported(),
    messageBackgroundTask: () => unsupported(),
    respondToRequest: () => unsupported(),
    respondToUserInput: () => unsupported(),
    stopSession: () => unsupported(),
    listSessions,
    getCapabilities: () =>
      Effect.succeed({
        sessionModelSwitch: "in-session",
        ...(binding.resumeSurvivesCwdChange !== undefined
          ? { resumeSurvivesCwdChange: binding.resumeSurvivesCwdChange }
          : {}),
      }),
    readResumeTarget: () =>
      Effect.succeed(
        binding.resumeTargetCwd === undefined
          ? Option.none()
          : Option.some({
              providerInstanceId: ProviderInstanceId.make("codex"),
              cwd: binding.resumeTargetCwd,
              hasResumeCursor: true,
            }),
      ),
    getInstanceInfo: (instanceId) =>
      Effect.succeed({
        instanceId,
        driverKind: ProviderDriverKind.make(providerName),
        displayName: undefined,
        enabled: true,
        continuationIdentity: {
          driverKind: ProviderDriverKind.make(providerName),
          continuationKey: `${providerName}:instance:${instanceId}`,
        },
      }),
    rollbackConversation,
    get streamEvents() {
      return Stream.fromPubSub(runtimeEventPubSub);
    },
  };

  const emit = (event: LegacyProviderRuntimeEvent): void => {
    Effect.runSync(PubSub.publish(runtimeEventPubSub, event as unknown as ProviderRuntimeEvent));
  };

  return {
    service,
    rollbackConversation,
    emit,
  };
}

async function waitForThread(
  readModel: () => Promise<{
    readonly threads: ReadonlyArray<{
      readonly id: ThreadId;
      readonly latestTurn: { readonly turnId: string } | null;
      readonly checkpoints: ReadonlyArray<{ readonly checkpointTurnCount: number }>;
      readonly activities: ReadonlyArray<{ readonly kind: string }>;
    }>;
  }>,
  predicate: (thread: {
    latestTurn: { turnId: string } | null;
    checkpoints: ReadonlyArray<{ checkpointTurnCount: number }>;
    activities: ReadonlyArray<{ kind: string }>;
  }) => boolean,
  timeoutMs = 15_000,
) {
  const deadline = Date.now() + timeoutMs;
  const poll = async (): Promise<{
    latestTurn: { turnId: string } | null;
    checkpoints: ReadonlyArray<{ checkpointTurnCount: number }>;
    activities: ReadonlyArray<{ kind: string }>;
  }> => {
    const snapshot = await readModel();
    const thread = snapshot.threads.find((entry) => entry.id === ThreadId.make("thread-1"));
    if (thread && predicate(thread)) {
      return thread;
    }
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for thread state.");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    return poll();
  };
  return poll();
}

async function waitForEvent(
  engine: OrchestrationEngineShape,
  predicate: (event: { type: string }) => boolean,
  timeoutMs = 15_000,
) {
  const deadline = Date.now() + timeoutMs;
  const poll = async () => {
    const events = await Effect.runPromise(
      Stream.runCollect(engine.readEvents(0)).pipe(Effect.map((chunk) => Array.from(chunk))),
    );
    if (events.some(predicate)) {
      return events;
    }
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for orchestration event.");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    return poll();
  };
  return poll();
}

async function readAllEvents(engine: OrchestrationEngineShape) {
  return Effect.runPromise(
    Stream.runCollect(engine.readEvents(0)).pipe(Effect.map((chunk) => Array.from(chunk))),
  );
}

type RevertActivityPayload = {
  readonly status: string;
  readonly reason?: string;
  readonly detail?: string;
  readonly restoreFiles?: boolean;
  readonly rollbackConversation?: boolean;
  readonly filesFromTurnCount?: number;
};

/** Every recorded phase of one checkpoint revert, in event order. */
async function revertPhases(engine: OrchestrationEngineShape, commandId: string) {
  return (await readAllEvents(engine)).flatMap((event) =>
    event.type === "thread.activity-appended" &&
    event.payload.activity.id === `checkpoint-revert:${commandId}`
      ? [event.payload.activity.payload as RevertActivityPayload]
      : [],
  );
}

async function revertStatuses(engine: OrchestrationEngineShape, commandId: string) {
  return (await revertPhases(engine, commandId)).map((phase) => phase.status);
}

async function waitForRevertStatus(
  engine: OrchestrationEngineShape,
  commandId: string,
  status: string,
  timeoutMs = 15_000,
): Promise<RevertActivityPayload> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const match = (await readAllEvents(engine)).findLast(
      (event) =>
        event.type === "thread.activity-appended" &&
        event.payload.activity.id === `checkpoint-revert:${commandId}`,
    );
    const payload =
      match?.type === "thread.activity-appended"
        ? (match.payload.activity.payload as RevertActivityPayload)
        : undefined;
    if (payload?.status === status) return payload;
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out waiting for revert ${commandId} to reach ${status}; last: ${JSON.stringify(payload)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function runGit(cwd: string, args: ReadonlyArray<string>) {
  return execFileSync("git", args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
}

function createGitRepository() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ryco-checkpoint-handler-"));
  runGit(cwd, ["init", "--initial-branch=main"]);
  for (const [key, value] of TEST_GIT_COMMIT_IDENTITY_CONFIG) {
    runGit(cwd, ["config", key, value]);
  }
  fs.writeFileSync(path.join(cwd, "README.md"), "v1\n", "utf8");
  runGit(cwd, ["add", "."]);
  runGit(cwd, ["commit", "-m", "Initial"]);
  return cwd;
}

function gitRefExists(cwd: string, ref: string): boolean {
  try {
    runGit(cwd, ["show-ref", "--verify", "--quiet", ref]);
    return true;
  } catch {
    return false;
  }
}

function gitShowFileAtRef(cwd: string, ref: string, filePath: string): string {
  return runGit(cwd, ["show", `${ref}:${filePath}`]);
}

/** Every revert rescue snapshot left in the repository. */
function listRescueRefs(cwd: string): ReadonlyArray<string> {
  return runGit(cwd, ["for-each-ref", "--format=%(refname)", "refs/ryco/checkpoints"])
    .split("\n")
    .filter((refName) => refName.includes("/revert-rescue/"));
}

async function waitForGitRefExists(cwd: string, ref: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  const poll = async (): Promise<void> => {
    if (gitRefExists(cwd, ref)) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for git ref '${ref}'.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    return poll();
  };
  return poll();
}

describe("CheckpointReactor", () => {
  let runtime: ManagedRuntime.ManagedRuntime<
    OrchestrationEngineService | CheckpointReactor | CheckpointStore | ProjectionSnapshotQuery,
    unknown
  > | null = null;
  let scope: Scope.Closeable | null = null;
  const tempDirs: string[] = [];

  afterEach(async () => {
    if (scope) {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
    scope = null;
    if (runtime) {
      await runtime.dispose();
    }
    runtime = null;
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  async function createHarness(options?: {
    readonly hasSession?: boolean;
    readonly seedFilesystemCheckpoints?: boolean;
    readonly projectWorkspaceRoot?: string;
    readonly threadWorktreePath?: string | null;
    readonly providerSessionCwd?: string;
    readonly providerName?: ProviderDriverKind;
    readonly resumeTargetCwd?: string;
    readonly resumeSurvivesCwdChange?: boolean;
    readonly gitStatusRefreshCalls?: Array<string>;
    /** Fault injection: wrap the services the reactor sees. */
    readonly wrapEngine?: (engine: OrchestrationEngineShape) => OrchestrationEngineShape;
    readonly wrapCheckpointStore?: (store: CheckpointStoreShape) => CheckpointStoreShape;
    readonly wrapSnapshotQuery?: (
      query: ProjectionSnapshotQueryShape,
    ) => ProjectionSnapshotQueryShape;
    readonly loadRevertSagaModule?: CheckpointReactorOptions["loadRevertSagaModule"];
  }) {
    const cwd = createGitRepository();
    tempDirs.push(cwd);
    const provider = createProviderServiceHarness(
      cwd,
      options?.hasSession ?? true,
      options?.providerSessionCwd ?? cwd,
      options?.providerName ?? ProviderDriverKind.make("codex"),
      {
        ...(options?.resumeTargetCwd !== undefined
          ? { resumeTargetCwd: options.resumeTargetCwd }
          : {}),
        ...(options?.resumeSurvivesCwdChange !== undefined
          ? { resumeSurvivesCwdChange: options.resumeSurvivesCwdChange }
          : {}),
      },
    );
    const orchestrationLayer = OrchestrationEngineLive.pipe(
      Layer.provide(OrchestrationProjectionSnapshotQueryLive),
      Layer.provide(ThreadBackgroundLiveness.layer),
      Layer.provide(OrchestrationProjectionPipelineLive),
      Layer.provide(
        Layer.succeed(ProjectAvatarStore, {
          write: () => Effect.die("ProjectAvatarStore.write not implemented in test"),
          read: () => Effect.succeed(null),
          remove: () => Effect.void,
        }),
      ),
      Layer.provide(OrchestrationEventStoreLive),
      Layer.provide(OrchestrationCommandReceiptRepositoryLive),
      Layer.provide(RepositoryIdentityResolverLive),
      Layer.provide(SqlitePersistenceMemory),
    );
    const baseProjectionSnapshotLayer = OrchestrationProjectionSnapshotQueryLive.pipe(
      Layer.provide(ThreadBackgroundLiveness.layer),
      Layer.provide(RepositoryIdentityResolverLive),
      Layer.provide(SqlitePersistenceMemory),
    );
    const wrapSnapshotQuery = options?.wrapSnapshotQuery;
    const projectionSnapshotLayer = wrapSnapshotQuery
      ? Layer.effect(
          ProjectionSnapshotQuery,
          Effect.map(Effect.service(ProjectionSnapshotQuery), wrapSnapshotQuery),
        ).pipe(Layer.provide(baseProjectionSnapshotLayer))
      : baseProjectionSnapshotLayer;
    const wrapEngine = options?.wrapEngine;
    const engineLayer = wrapEngine
      ? Layer.effect(
          OrchestrationEngineService,
          Effect.map(Effect.service(OrchestrationEngineService), wrapEngine),
        ).pipe(Layer.provide(orchestrationLayer))
      : orchestrationLayer;
    const baseCheckpointStoreLayer = CheckpointStoreLive.pipe(
      Layer.provide(VcsDriverRegistry.layer),
    );
    const wrapCheckpointStore = options?.wrapCheckpointStore;
    const checkpointStoreLayer = wrapCheckpointStore
      ? Layer.effect(
          CheckpointStore,
          Effect.map(Effect.service(CheckpointStore), wrapCheckpointStore),
        ).pipe(Layer.provide(baseCheckpointStoreLayer))
      : baseCheckpointStoreLayer;

    const ServerConfigLayer = ServerConfig.layerTest(process.cwd(), {
      prefix: "ryco-checkpoint-reactor-test-",
    });
    const vcsStatusBroadcasterLayer = Layer.succeed(VcsStatusBroadcaster, {
      getStatus: () => Effect.die("getStatus should not be called in this test"),
      refreshLocalStatus: (cwd: string) =>
        Effect.sync(() => {
          options?.gitStatusRefreshCalls?.push(cwd);
        }).pipe(
          Effect.as({
            isRepo: true,
            hasPrimaryRemote: false,
            isDefaultRef: true,
            refName: "main",
            hasWorkingTreeChanges: false,
            workingTree: { files: [], insertions: 0, deletions: 0 },
          }),
        ),
      refreshStatus: () => Effect.die("refreshStatus should not be called in this test"),
      streamStatus: () => Stream.empty,
    });

    const layer = makeCheckpointReactorLive(
      options?.loadRevertSagaModule ? { loadRevertSagaModule: options.loadRevertSagaModule } : {},
    ).pipe(
      Layer.provideMerge(engineLayer),
      Layer.provideMerge(projectionSnapshotLayer),
      Layer.provideMerge(RuntimeReceiptBusLive),
      Layer.provideMerge(LocalDiagnosticsMetricsLive),
      Layer.provideMerge(Layer.succeed(ProviderService, provider.service)),
      Layer.provideMerge(vcsStatusBroadcasterLayer),
      Layer.provideMerge(checkpointStoreLayer),
      Layer.provideMerge(
        WorkspaceEntriesLive.pipe(
          Layer.provide(WorkspacePathsLive),
          Layer.provide(WorkspaceAccessPolicyLayer(undefined)),
          Layer.provideMerge(VcsDriverRegistry.layer),
        ),
      ),
      Layer.provideMerge(WorkspacePathsLive),
      Layer.provideMerge(VcsProcess.layer),
      Layer.provideMerge(ServerConfigLayer),
      Layer.provideMerge(NodeServices.layer),
    );

    runtime = ManagedRuntime.make(layer);
    const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
    const snapshotQuery = await runtime.runPromise(Effect.service(ProjectionSnapshotQuery));
    const reactor = await runtime.runPromise(Effect.service(CheckpointReactor));
    const checkpointStore = await runtime.runPromise(Effect.service(CheckpointStore));
    scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(reactor.start().pipe(Scope.provide(scope)));
    const drain = () => Effect.runPromise(reactor.drain);

    const createdAt = new Date().toISOString();
    await Effect.runPromise(
      engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-create"),
        projectId: asProjectId("project-1"),
        title: "Test Project",
        workspaceRoot: options?.projectWorkspaceRoot ?? cwd,
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        createdAt,
      }),
    );
    await Effect.runPromise(
      engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-create"),
        threadId: ThreadId.make("thread-1"),
        projectId: asProjectId("project-1"),
        title: "Thread",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: options?.threadWorktreePath ?? cwd,
        createdAt,
      }),
    );

    if (options?.seedFilesystemCheckpoints ?? true) {
      await runtime.runPromise(
        checkpointStore.captureCheckpoint({
          cwd,
          checkpointRef: checkpointRefForThreadTurn(ThreadId.make("thread-1"), 0),
        }),
      );
      fs.writeFileSync(path.join(cwd, "README.md"), "v2\n", "utf8");
      await runtime.runPromise(
        checkpointStore.captureCheckpoint({
          cwd,
          checkpointRef: checkpointRefForThreadTurn(ThreadId.make("thread-1"), 1),
        }),
      );
      fs.writeFileSync(path.join(cwd, "README.md"), "v3\n", "utf8");
      await runtime.runPromise(
        checkpointStore.captureCheckpoint({
          cwd,
          checkpointRef: checkpointRefForThreadTurn(ThreadId.make("thread-1"), 2),
        }),
      );
    }

    return {
      engine,
      readModel: () => Effect.runPromise(snapshotQuery.getSnapshot()),
      provider,
      cwd,
      drain,
      reactor,
      createdAt,
    };
  }

  it("captures pre-turn baseline on turn.started and post-turn checkpoint on turn.completed", async () => {
    const harness = await createHarness({ seedFilesystemCheckpoints: false });
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-capture"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "ready",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: null,
          lastError: null,
          updatedAt: createdAt,
        },
        createdAt,
      }),
    );

    harness.provider.emit({
      type: "turn.started",
      eventId: EventId.make("evt-turn-started-1"),
      provider: ProviderDriverKind.make("codex"),

      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-1"),
    });
    await waitForGitRefExists(
      harness.cwd,
      checkpointRefForThreadTurn(ThreadId.make("thread-1"), 0),
    );

    fs.writeFileSync(path.join(harness.cwd, "README.md"), "v2\n", "utf8");
    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make("evt-turn-completed-1"),
      provider: ProviderDriverKind.make("codex"),

      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-1"),
      payload: { state: "completed" },
    });

    await waitForEvent(harness.engine, (event) => event.type === "thread.turn-diff-completed");
    const thread = await waitForThread(
      harness.readModel,
      (entry) => entry.latestTurn?.turnId === "turn-1" && entry.checkpoints.length === 1,
    );
    expect(thread.checkpoints[0]?.checkpointTurnCount).toBe(1);
    expect(
      gitRefExists(harness.cwd, checkpointRefForThreadTurn(ThreadId.make("thread-1"), 0)),
    ).toBe(true);
    expect(
      gitRefExists(harness.cwd, checkpointRefForThreadTurn(ThreadId.make("thread-1"), 1)),
    ).toBe(true);
    expect(
      gitShowFileAtRef(
        harness.cwd,
        checkpointRefForThreadTurn(ThreadId.make("thread-1"), 0),
        "README.md",
      ),
    ).toBe("v1\n");
    expect(
      gitShowFileAtRef(
        harness.cwd,
        checkpointRefForThreadTurn(ThreadId.make("thread-1"), 1),
        "README.md",
      ),
    ).toBe("v2\n");
  });

  it.each(["completed", "interrupted", "cancelled"] as const)(
    "captures a turn that ends %s exactly once, as a ready checkpoint",
    async (state) => {
      const threadId = ThreadId.make("thread-1");
      const capturedRefs: string[] = [];
      const harness = await createHarness({
        seedFilesystemCheckpoints: false,
        wrapCheckpointStore: (store) => ({
          ...store,
          captureCheckpoint: (input) =>
            Effect.sync(() => capturedRefs.push(input.checkpointRef)).pipe(
              Effect.andThen(store.captureCheckpoint(input)),
            ),
        }),
      });

      harness.provider.emit({
        type: "turn.started",
        eventId: EventId.make(`evt-turn-started-once-${state}`),
        provider: ProviderDriverKind.make("codex"),
        createdAt: new Date().toISOString(),
        threadId,
        turnId: asTurnId("turn-1"),
      });
      await waitForGitRefExists(harness.cwd, checkpointRefForThreadTurn(threadId, 0));
      fs.writeFileSync(path.join(harness.cwd, "README.md"), "v2\n", "utf8");
      harness.provider.emit({
        type: "turn.completed",
        eventId: EventId.make(`evt-turn-completed-once-${state}`),
        provider: ProviderDriverKind.make("codex"),
        createdAt: new Date().toISOString(),
        threadId,
        turnId: asTurnId("turn-1"),
        payload: { state },
      });
      await waitForThread(harness.readModel, (entry) => entry.checkpoints.length === 1);

      // A provider placeholder for a later turn goes through the same domain stream and
      // thread lane after the reactor's own turn-1 event, so once it is captured the
      // turn-1 event has been handled too. It also shows placeholders are still replaced.
      const placeholderAt = new Date().toISOString();
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.turn.diff.complete",
          commandId: CommandId.make(`provider:test-placeholder-${state}`),
          threadId,
          turnId: asTurnId("turn-2"),
          completedAt: placeholderAt,
          checkpointRef: CheckpointRef.make("provider-diff:turn-2"),
          status: "missing",
          files: [],
          checkpointTurnCount: 2,
          createdAt: placeholderAt,
        }),
      );
      await waitForGitRefExists(harness.cwd, checkpointRefForThreadTurn(threadId, 2));
      await harness.drain();

      const thread = (await harness.readModel()).threads.find((entry) => entry.id === threadId);
      expect(capturedRefs.filter((ref) => ref === checkpointRefForThreadTurn(threadId, 1))).toEqual(
        [checkpointRefForThreadTurn(threadId, 1)],
      );
      expect(
        thread?.activities.filter(
          (activity) => activity.kind === "checkpoint.captured" && activity.turnId === "turn-1",
        ),
      ).toHaveLength(1);
      expect(
        thread?.checkpoints.find((checkpoint) => checkpoint.turnId === "turn-1"),
      ).toMatchObject({ checkpointTurnCount: 1, status: "ready" });
      expect(
        thread?.checkpoints.find((checkpoint) => checkpoint.turnId === "turn-2"),
      ).toMatchObject({ checkpointRef: checkpointRefForThreadTurn(threadId, 2), status: "ready" });
    },
  );

  it("confirms a baseline only after the thread's queued completion capture", async () => {
    let releaseCapture!: () => void;
    const captureHeld = new Promise<void>((resolve) => {
      releaseCapture = resolve;
    });
    const threadId = ThreadId.make("thread-1");
    const heldRef = checkpointRefForThreadTurn(threadId, 1);
    const harness = await createHarness({
      seedFilesystemCheckpoints: false,
      wrapCheckpointStore: (store) => ({
        ...store,
        captureCheckpoint: (input) =>
          input.checkpointRef === heldRef
            ? Effect.promise(() => captureHeld).pipe(Effect.andThen(store.captureCheckpoint(input)))
            : store.captureCheckpoint(input),
      }),
    });

    harness.provider.emit({
      type: "turn.started",
      eventId: EventId.make("evt-turn-started-queued"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId,
      turnId: asTurnId("turn-queued"),
    });
    await waitForGitRefExists(harness.cwd, checkpointRefForThreadTurn(threadId, 0));
    fs.writeFileSync(path.join(harness.cwd, "README.md"), "turn 1\n", "utf8");
    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make("evt-turn-completed-queued"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId,
      turnId: asTurnId("turn-queued"),
      payload: { state: "completed" },
    });

    let confirmed = false;
    const baseline = Effect.runPromise(harness.reactor.ensurePreTurnBaseline(threadId)).then(() => {
      confirmed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The next turn's baseline is turn 1's capture, which has not landed yet.
    expect(confirmed).toBe(false);

    releaseCapture();
    await baseline;
    expect(gitShowFileAtRef(harness.cwd, heldRef, "README.md")).toBe("turn 1\n");
  });

  it("keeps other threads' checkpoint work moving while one thread captures", async () => {
    const threadId = ThreadId.make("thread-1");
    const otherThreadId = ThreadId.make("thread-2");
    const harness = await createHarness({
      seedFilesystemCheckpoints: false,
      wrapCheckpointStore: (store) => ({
        ...store,
        captureCheckpoint: (input) =>
          input.checkpointRef === checkpointRefForThreadTurn(threadId, 0)
            ? Effect.never
            : store.captureCheckpoint(input),
      }),
    });
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-create-2"),
        threadId: otherThreadId,
        projectId: asProjectId("project-1"),
        title: "Other thread",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: harness.cwd,
        createdAt: new Date().toISOString(),
      }),
    );

    // thread-1's baseline capture never finishes...
    void Effect.runPromise(harness.reactor.ensurePreTurnBaseline(threadId));
    // ...and thread-2 still gets its own.
    await Effect.runPromise(harness.reactor.ensurePreTurnBaseline(otherThreadId));
    expect(gitRefExists(harness.cwd, checkpointRefForThreadTurn(otherThreadId, 0))).toBe(true);
    expect(gitRefExists(harness.cwd, checkpointRefForThreadTurn(threadId, 0))).toBe(false);
  });

  it("remembers the newest checkpoint ref instead of probing git on every turn start", async () => {
    const refProbes: Array<string> = [];
    const harness = await createHarness({
      seedFilesystemCheckpoints: false,
      wrapCheckpointStore: (store) => ({
        ...store,
        hasCheckpointRef: (input) => {
          refProbes.push(input.checkpointRef);
          return store.hasCheckpointRef(input);
        },
      }),
    });
    const threadId = ThreadId.make("thread-1");

    await Effect.runPromise(harness.reactor.ensurePreTurnBaseline(threadId));
    expect(refProbes).toEqual([checkpointRefForThreadTurn(threadId, 0)]);
    await Effect.runPromise(harness.reactor.ensurePreTurnBaseline(threadId));
    expect(refProbes).toHaveLength(1);
  });

  it("keys the turn's checkpoint on its reply, not on a page published after it", async () => {
    const harness = await createHarness({ seedFilesystemCheckpoints: false });
    const threadId = ThreadId.make("thread-1");
    const turnId = asTurnId("turn-reply-then-page");
    harness.provider.emit({
      type: "turn.started",
      eventId: EventId.make("evt-turn-started-reply-then-page"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: "2026-03-02T00:00:01.000Z",
      threadId,
      turnId,
    });
    await waitForGitRefExists(harness.cwd, checkpointRefForThreadTurn(threadId, 0));
    const complete = (messageId: string, at: string, page: boolean) =>
      Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.message.assistant.complete",
          commandId: CommandId.make(`cmd-${messageId}`),
          threadId,
          messageId: MessageId.make(messageId),
          turnId,
          // What ryco_html_render publishes: blank text carrying the page.
          text: page ? " " : "Revenue grew 40%; the chart breaks it down.",
          ...(page
            ? {
                attachments: [
                  {
                    type: "file" as const,
                    id: "thread-1-page",
                    name: "Chart.html",
                    mimeType: "text/html",
                    sizeBytes: 100,
                    htmlRender: { title: "Chart", height: 400 },
                  },
                ],
              }
            : {}),
          createdAt: at,
        }),
      );
    await complete("assistant-reply", "2026-03-02T00:00:02.000Z", false);
    await complete("assistant-page", "2026-03-02T00:00:03.000Z", true);

    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make("evt-turn-completed-reply-then-page"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: "2026-03-02T00:00:04.000Z",
      threadId,
      turnId,
      payload: { state: "completed" },
    });

    await waitForThread(harness.readModel, (entry) => entry.checkpoints.length === 1);
    const thread = (await harness.readModel()).threads.find((entry) => entry.id === threadId);
    expect(thread?.checkpoints[0]).toMatchObject({ turnId, assistantMessageId: "assistant-reply" });
    expect(thread?.latestTurn?.assistantMessageId).toBe("assistant-reply");
  });

  /** Simulates ProviderRuntimeIngestion projecting turn.started and turn.completed. */
  const projectIngestedTurn = async (
    harness: Awaited<ReturnType<typeof createHarness>>,
    turnId: TurnId,
    phase: "started" | "completed",
    at: string,
  ) => {
    const threadId = ThreadId.make("thread-1");
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make(`cmd-ingested-${phase}-${turnId}`),
        threadId,
        session: {
          threadId,
          status: phase === "started" ? "running" : "ready",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: phase === "started" ? turnId : null,
          lastError: null,
          updatedAt: at,
        },
        ...(phase === "completed"
          ? {
              turnOutcome: {
                turnId,
                state: "completed" as const,
                reason: "provider-turn-completed",
                completedAt: at,
              },
            }
          : {}),
        createdAt: at,
      }),
    );
  };

  it("keeps the released turn state and completedAt when the checkpoint capture lands later", async () => {
    const harness = await createHarness({ seedFilesystemCheckpoints: false });
    const turnId = asTurnId("turn-release-then-capture");
    await projectIngestedTurn(harness, turnId, "started", "2026-03-01T00:00:01.000Z");
    harness.provider.emit({
      type: "turn.started",
      eventId: EventId.make("evt-turn-started-release-then-capture"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: "2026-03-01T00:00:01.000Z",
      threadId: ThreadId.make("thread-1"),
      turnId,
    });
    await waitForGitRefExists(
      harness.cwd,
      checkpointRefForThreadTurn(ThreadId.make("thread-1"), 0),
    );
    fs.writeFileSync(path.join(harness.cwd, "README.md"), "v2\n", "utf8");

    // The release finalizes the turn before the capture runs.
    const releasedAt = "2026-03-01T00:00:05.000Z";
    await projectIngestedTurn(harness, turnId, "completed", releasedAt);
    // Engine dispatch projects synchronously, so the release is already visible.
    const readThread = async () =>
      (await harness.readModel()).threads.find((entry) => entry.id === "thread-1");
    expect((await readThread())?.latestTurn).toMatchObject({
      turnId,
      state: "completed",
      completedAt: releasedAt,
    });

    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make("evt-turn-completed-release-then-capture"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: "2026-03-01T00:00:09.000Z",
      threadId: ThreadId.make("thread-1"),
      turnId,
      payload: { state: "completed" },
    });
    await waitForThread(harness.readModel, (entry) => entry.checkpoints.length === 1);
    const thread = await readThread();
    expect(thread?.latestTurn).toMatchObject({
      turnId,
      state: "completed",
      completedAt: releasedAt,
    });
    expect(thread?.checkpoints[0]).toMatchObject({ turnId, status: "ready" });
  });

  it("leaves a released turn completed when its checkpoint capture fails", async () => {
    const harness = await createHarness({ seedFilesystemCheckpoints: false });
    const turnId = asTurnId("turn-release-capture-fails");
    // No turn.started reaches the reactor, so there is no baseline and capture fails.
    await projectIngestedTurn(harness, turnId, "started", "2026-03-01T00:00:01.000Z");
    const releasedAt = "2026-03-01T00:00:05.000Z";
    await projectIngestedTurn(harness, turnId, "completed", releasedAt);

    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make("evt-turn-completed-capture-fails"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: "2026-03-01T00:00:09.000Z",
      threadId: ThreadId.make("thread-1"),
      turnId,
      payload: { state: "completed" },
    });
    await waitForThread(harness.readModel, (entry) =>
      entry.activities.some((activity) => activity.kind === "checkpoint.capture.failed"),
    );
    const thread = (await harness.readModel()).threads.find((entry) => entry.id === "thread-1");
    expect(thread?.latestTurn).toMatchObject({
      turnId,
      state: "completed",
      completedAt: releasedAt,
    });
  });

  it("refreshes local git status state on turn completion using the session cwd", async () => {
    const gitStatusRefreshCalls: string[] = [];
    const harness = await createHarness({
      seedFilesystemCheckpoints: false,
      gitStatusRefreshCalls,
    });

    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make("evt-turn-completed-refresh-local-status"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-refresh-local-status"),
      payload: { state: "completed" },
    });

    await harness.drain();

    expect(gitStatusRefreshCalls).toEqual([harness.cwd]);
  });

  it("ignores auxiliary thread turn completion while primary turn is active", async () => {
    const harness = await createHarness({ seedFilesystemCheckpoints: false });
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-primary-running"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "running",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: asTurnId("turn-main"),
          lastError: null,
          updatedAt: createdAt,
        },
        createdAt,
      }),
    );

    harness.provider.emit({
      type: "turn.started",
      eventId: EventId.make("evt-turn-started-main"),
      provider: ProviderDriverKind.make("codex"),

      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-main"),
    });
    await waitForGitRefExists(
      harness.cwd,
      checkpointRefForThreadTurn(ThreadId.make("thread-1"), 0),
    );

    fs.writeFileSync(path.join(harness.cwd, "README.md"), "v2\n", "utf8");

    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make("evt-turn-completed-aux"),
      provider: ProviderDriverKind.make("codex"),

      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-aux"),
      payload: { state: "completed" },
    });

    await harness.drain();
    const midReadModel = await harness.readModel();
    const midThread = midReadModel.threads.find((entry) => entry.id === ThreadId.make("thread-1"));
    expect(midThread?.checkpoints).toHaveLength(0);

    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make("evt-turn-completed-main"),
      provider: ProviderDriverKind.make("codex"),

      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-main"),
      payload: { state: "completed" },
    });

    const thread = await waitForThread(
      harness.readModel,
      (entry) => entry.latestTurn?.turnId === "turn-main" && entry.checkpoints.length === 1,
    );
    expect(thread.checkpoints[0]?.checkpointTurnCount).toBe(1);
  });

  it("captures pre-turn and completion checkpoints for claude runtime events", async () => {
    const harness = await createHarness({
      seedFilesystemCheckpoints: false,
      providerName: ProviderDriverKind.make("claudeAgent"),
    });
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-capture-claude"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "ready",
          providerName: "claudeAgent",
          runtimeMode: "approval-required",
          activeTurnId: null,
          lastError: null,
          updatedAt: createdAt,
        },
        createdAt,
      }),
    );

    harness.provider.emit({
      type: "turn.started",
      eventId: EventId.make("evt-turn-started-claude-1"),
      provider: ProviderDriverKind.make("claudeAgent"),
      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-claude-1"),
    });
    await waitForGitRefExists(
      harness.cwd,
      checkpointRefForThreadTurn(ThreadId.make("thread-1"), 0),
    );

    fs.writeFileSync(path.join(harness.cwd, "README.md"), "v2\n", "utf8");
    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make("evt-turn-completed-claude-1"),
      provider: ProviderDriverKind.make("claudeAgent"),
      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-claude-1"),
      payload: { state: "completed" },
    });

    await waitForEvent(harness.engine, (event) => event.type === "thread.turn-diff-completed");
    const thread = await waitForThread(
      harness.readModel,
      (entry) => entry.latestTurn?.turnId === "turn-claude-1" && entry.checkpoints.length === 1,
    );

    expect(thread.checkpoints[0]?.checkpointTurnCount).toBe(1);
    expect(
      gitRefExists(harness.cwd, checkpointRefForThreadTurn(ThreadId.make("thread-1"), 1)),
    ).toBe(true);
  });

  it("appends capture failure activity when turn diff summary cannot be derived", async () => {
    const harness = await createHarness({ seedFilesystemCheckpoints: false });
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-missing-baseline-diff"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "ready",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: null,
          lastError: null,
          updatedAt: createdAt,
        },
        createdAt,
      }),
    );

    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make("evt-turn-completed-missing-baseline"),
      provider: ProviderDriverKind.make("codex"),

      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-missing-baseline"),
      payload: { state: "completed" },
    });

    await waitForEvent(harness.engine, (event) => event.type === "thread.turn-diff-completed");
    const thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.checkpoints.length === 1 &&
        entry.activities.some((activity) => activity.kind === "checkpoint.capture.failed"),
    );

    expect(thread.checkpoints[0]?.checkpointTurnCount).toBe(1);
    expect(
      thread.activities.some((activity) => activity.kind === "checkpoint.capture.failed"),
    ).toBe(true);
  });

  it("captures pre-turn baseline from project workspace root when thread worktree is unset", async () => {
    const harness = await createHarness({
      hasSession: false,
      seedFilesystemCheckpoints: false,
      threadWorktreePath: null,
    });

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-turn-start-for-baseline"),
        threadId: ThreadId.make("thread-1"),
        message: {
          messageId: MessageId.make("message-user-1"),
          role: "user",
          text: "start turn",
          attachments: [],
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        createdAt: new Date().toISOString(),
      }),
    );

    await waitForGitRefExists(
      harness.cwd,
      checkpointRefForThreadTurn(ThreadId.make("thread-1"), 0),
    );
    expect(
      gitShowFileAtRef(
        harness.cwd,
        checkpointRefForThreadTurn(ThreadId.make("thread-1"), 0),
        "README.md",
      ),
    ).toBe("v1\n");
  });

  it("captures turn completion checkpoint from project workspace root when provider session cwd is unavailable", async () => {
    const harness = await createHarness({
      hasSession: false,
      seedFilesystemCheckpoints: false,
      threadWorktreePath: null,
    });
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-missing-provider-cwd"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "running",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: asTurnId("turn-missing-cwd"),
          lastError: null,
          updatedAt: createdAt,
        },
        createdAt,
      }),
    );

    fs.writeFileSync(path.join(harness.cwd, "README.md"), "v2\n", "utf8");
    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make("evt-turn-completed-missing-provider-cwd"),
      provider: ProviderDriverKind.make("codex"),

      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-missing-cwd"),
      payload: { state: "completed" },
    });

    await waitForEvent(harness.engine, (event) => event.type === "thread.turn-diff-completed");
    expect(
      gitRefExists(harness.cwd, checkpointRefForThreadTurn(ThreadId.make("thread-1"), 1)),
    ).toBe(true);
    expect(
      gitShowFileAtRef(
        harness.cwd,
        checkpointRefForThreadTurn(ThreadId.make("thread-1"), 1),
        "README.md",
      ),
    ).toBe("v2\n");
  });

  it("ignores non-v2 checkpoint.captured runtime events", async () => {
    const harness = await createHarness();
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-checkpoint-captured"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "ready",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: null,
          lastError: null,
          updatedAt: createdAt,
        },
        createdAt,
      }),
    );

    harness.provider.emit({
      type: "checkpoint.captured",
      eventId: EventId.make("evt-checkpoint-captured-3"),
      provider: ProviderDriverKind.make("codex"),

      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-3"),
      turnCount: 3,
      status: "completed",
    });

    await harness.drain();
    const readModel = await harness.readModel();
    const thread = readModel.threads.find((entry) => entry.id === ThreadId.make("thread-1"));
    expect(thread?.checkpoints.some((checkpoint) => checkpoint.checkpointTurnCount === 3)).toBe(
      false,
    );
  });

  it("continues processing runtime events after a single checkpoint runtime failure", async () => {
    const nonRepositorySessionCwd = fs.mkdtempSync(
      path.join(os.tmpdir(), "ryco-checkpoint-runtime-non-repo-"),
    );
    tempDirs.push(nonRepositorySessionCwd);

    const harness = await createHarness({
      seedFilesystemCheckpoints: false,
      providerSessionCwd: nonRepositorySessionCwd,
    });
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-non-repo-runtime"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "ready",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: null,
          lastError: null,
          updatedAt: createdAt,
        },
        createdAt,
      }),
    );

    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make("evt-runtime-capture-failure"),
      provider: ProviderDriverKind.make("codex"),

      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-runtime-failure"),
      payload: { state: "completed" },
    });

    harness.provider.emit({
      type: "turn.started",
      eventId: EventId.make("evt-turn-started-after-runtime-failure"),
      provider: ProviderDriverKind.make("codex"),

      createdAt: new Date().toISOString(),
      threadId: ThreadId.make("thread-1"),
      turnId: asTurnId("turn-after-runtime-failure"),
    });

    await waitForGitRefExists(
      harness.cwd,
      checkpointRefForThreadTurn(ThreadId.make("thread-1"), 0),
    );
    expect(
      gitRefExists(harness.cwd, checkpointRefForThreadTurn(ThreadId.make("thread-1"), 0)),
    ).toBe(true);
  });

  it("executes provider revert and emits thread.reverted for checkpoint revert requests", async () => {
    const harness = await createHarness();
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "ready",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: null,
          lastError: null,
          updatedAt: createdAt,
        },
        createdAt,
      }),
    );

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.diff.complete",
        commandId: CommandId.make("cmd-diff-1"),
        threadId: ThreadId.make("thread-1"),
        turnId: asTurnId("turn-1"),
        completedAt: createdAt,
        checkpointRef: checkpointRefForThreadTurn(ThreadId.make("thread-1"), 1),
        status: "ready",
        files: [],
        checkpointTurnCount: 1,
        createdAt,
      }),
    );
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.diff.complete",
        commandId: CommandId.make("cmd-diff-2"),
        threadId: ThreadId.make("thread-1"),
        turnId: asTurnId("turn-2"),
        completedAt: createdAt,
        checkpointRef: checkpointRefForThreadTurn(ThreadId.make("thread-1"), 2),
        status: "ready",
        files: [],
        checkpointTurnCount: 2,
        createdAt,
      }),
    );

    // The rewind may have to start the session again, which must then be the bot's.
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "project.bot.set",
        commandId: CommandId.make("cmd-bot-before-revert"),
        projectId: asProjectId("project-1"),
        threadId: ThreadId.make("thread-1"),
      }),
    );
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.checkpoint.revert",
        commandId: CommandId.make("cmd-revert-request"),
        threadId: ThreadId.make("thread-1"),
        turnCount: 1,
        createdAt,
      }),
    );

    await waitForEvent(harness.engine, (event) => event.type === "thread.reverted");
    const thread = await waitForThread(
      harness.readModel,
      (entry) => entry.checkpoints.length === 1,
    );

    expect(thread.latestTurn?.turnId).toBe("turn-1");
    expect(thread.checkpoints).toHaveLength(1);
    expect(thread.checkpoints[0]?.checkpointTurnCount).toBe(1);
    expect(harness.provider.rollbackConversation).toHaveBeenCalledTimes(1);
    expect(harness.provider.rollbackConversation).toHaveBeenCalledWith({
      threadId: ThreadId.make("thread-1"),
      numTurns: 1,
      targetTurnId: asTurnId("turn-1"),
      droppedTurnIds: [asTurnId("turn-2")],
      cwd: harness.cwd,
      role: "project-bot",
    });
    expect(fs.readFileSync(path.join(harness.cwd, "README.md"), "utf8")).toBe("v2\n");
    await waitForRevertStatus(harness.engine, "cmd-revert-request", "completed");
    expect(await revertStatuses(harness.engine, "cmd-revert-request")).toEqual([
      "requested",
      "rolling-back",
      "restoring-files",
      "completed",
    ]);
    expect(
      gitRefExists(harness.cwd, checkpointRefForThreadTurn(ThreadId.make("thread-1"), 2)),
    ).toBe(false);
  });

  it("executes provider revert and emits thread.reverted for claude sessions", async () => {
    const harness = await createHarness({ providerName: ProviderDriverKind.make("claudeAgent") });
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-claude"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "ready",
          providerName: "claudeAgent",
          runtimeMode: "approval-required",
          activeTurnId: null,
          lastError: null,
          updatedAt: createdAt,
        },
        createdAt,
      }),
    );

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.diff.complete",
        commandId: CommandId.make("cmd-diff-claude-1"),
        threadId: ThreadId.make("thread-1"),
        turnId: asTurnId("turn-claude-1"),
        completedAt: createdAt,
        checkpointRef: checkpointRefForThreadTurn(ThreadId.make("thread-1"), 1),
        status: "ready",
        files: [],
        checkpointTurnCount: 1,
        createdAt,
      }),
    );
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.diff.complete",
        commandId: CommandId.make("cmd-diff-claude-2"),
        threadId: ThreadId.make("thread-1"),
        turnId: asTurnId("turn-claude-2"),
        completedAt: createdAt,
        checkpointRef: checkpointRefForThreadTurn(ThreadId.make("thread-1"), 2),
        status: "ready",
        files: [],
        checkpointTurnCount: 2,
        createdAt,
      }),
    );

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.checkpoint.revert",
        commandId: CommandId.make("cmd-revert-request-claude"),
        threadId: ThreadId.make("thread-1"),
        turnCount: 1,
        createdAt,
      }),
    );

    await waitForEvent(harness.engine, (event) => event.type === "thread.reverted");
    expect(harness.provider.rollbackConversation).toHaveBeenCalledTimes(1);
    expect(harness.provider.rollbackConversation).toHaveBeenCalledWith({
      threadId: ThreadId.make("thread-1"),
      numTurns: 1,
      targetTurnId: asTurnId("turn-claude-1"),
      droppedTurnIds: [asTurnId("turn-claude-2")],
      cwd: harness.cwd,
    });
  });

  it("processes consecutive revert requests with deterministic rollback sequencing", async () => {
    const harness = await createHarness();
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-inline-revert"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "ready",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: null,
          lastError: null,
          updatedAt: createdAt,
        },
        createdAt,
      }),
    );

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.diff.complete",
        commandId: CommandId.make("cmd-inline-revert-diff-1"),
        threadId: ThreadId.make("thread-1"),
        turnId: asTurnId("turn-1"),
        completedAt: createdAt,
        checkpointRef: checkpointRefForThreadTurn(ThreadId.make("thread-1"), 1),
        status: "ready",
        files: [],
        checkpointTurnCount: 1,
        createdAt,
      }),
    );
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.diff.complete",
        commandId: CommandId.make("cmd-inline-revert-diff-2"),
        threadId: ThreadId.make("thread-1"),
        turnId: asTurnId("turn-2"),
        completedAt: createdAt,
        checkpointRef: checkpointRefForThreadTurn(ThreadId.make("thread-1"), 2),
        status: "ready",
        files: [],
        checkpointTurnCount: 2,
        createdAt,
      }),
    );

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.checkpoint.revert",
        commandId: CommandId.make("cmd-sequenced-revert-request-1"),
        threadId: ThreadId.make("thread-1"),
        turnCount: 1,
        createdAt,
      }),
    );
    // A second revert is only admitted once the first one finished.
    await waitForRevertStatus(harness.engine, "cmd-sequenced-revert-request-1", "completed");
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.checkpoint.revert",
        commandId: CommandId.make("cmd-sequenced-revert-request-0"),
        threadId: ThreadId.make("thread-1"),
        turnCount: 0,
        createdAt,
      }),
    );

    await harness.drain();

    expect(harness.provider.rollbackConversation).toHaveBeenCalledTimes(2);
    expect(harness.provider.rollbackConversation.mock.calls[0]?.[0]).toEqual({
      threadId: ThreadId.make("thread-1"),
      numTurns: 1,
      targetTurnId: asTurnId("turn-1"),
      droppedTurnIds: [asTurnId("turn-2")],
      cwd: harness.cwd,
    });
    expect(harness.provider.rollbackConversation.mock.calls[1]?.[0]).toEqual({
      threadId: ThreadId.make("thread-1"),
      numTurns: 1,
      targetTurnId: null,
      droppedTurnIds: [asTurnId("turn-1")],
      cwd: harness.cwd,
    });
    expect(fs.readFileSync(path.join(harness.cwd, "README.md"), "utf8")).toBe("v1\n");
  });

  async function seedCheckpoints(
    harness: Awaited<ReturnType<typeof createHarness>>,
    input: {
      readonly completedAt?: ReadonlyArray<string>;
      readonly sessionStatus?: "ready";
      /** Paths each turn changed, by checkpoint turn count. */
      readonly changedPaths?: Readonly<Partial<Record<1 | 2, ReadonlyArray<string>>>>;
    } = {},
  ) {
    const createdAt = new Date().toISOString();
    if (input.sessionStatus) {
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.session.set",
          commandId: CommandId.make("cmd-seed-session"),
          threadId: ThreadId.make("thread-1"),
          session: {
            threadId: ThreadId.make("thread-1"),
            status: input.sessionStatus,
            providerName: "codex",
            runtimeMode: "approval-required",
            activeTurnId: null,
            lastError: null,
            updatedAt: createdAt,
          },
          createdAt,
        }),
      );
    }
    for (const count of [1, 2]) {
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.turn.diff.complete",
          commandId: CommandId.make(`cmd-seed-diff-${count}`),
          threadId: ThreadId.make("thread-1"),
          turnId: asTurnId(`turn-${count}`),
          completedAt: input.completedAt?.[count - 1] ?? createdAt,
          checkpointRef: checkpointRefForThreadTurn(ThreadId.make("thread-1"), count),
          status: "ready",
          files: (input.changedPaths?.[count as 1 | 2] ?? []).map((filePath) => ({
            path: filePath,
            kind: "modified",
            additions: 1,
            deletions: 0,
          })),
          checkpointTurnCount: count,
          createdAt,
        }),
      );
    }
  }

  async function createNeighbour(
    harness: Awaited<ReturnType<typeof createHarness>>,
    input: {
      readonly worktreePath?: string | null;
      readonly running?: boolean;
      readonly lastActivityAt?: string;
    } = {},
  ) {
    const createdAt = new Date().toISOString();
    const threadId = ThreadId.make("thread-2");
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-2-create"),
        threadId,
        projectId: asProjectId("project-1"),
        title: "Neighbour",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: input.worktreePath ?? null,
        createdAt,
      }),
    );
    if (input.lastActivityAt) {
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.turn.diff.complete",
          commandId: CommandId.make("cmd-thread-2-diff"),
          threadId,
          turnId: asTurnId("turn-neighbour"),
          completedAt: input.lastActivityAt,
          checkpointRef: checkpointRefForThreadTurn(threadId, 1),
          status: "ready",
          files: [],
          checkpointTurnCount: 1,
          createdAt,
        }),
      );
    }
    if (input.running) {
      await Effect.runPromise(markNeighbourRunning(harness.engine));
    }
    return threadId;
  }

  function markNeighbourRunning(engine: OrchestrationEngineShape) {
    const now = new Date().toISOString();
    return engine
      .dispatch({
        type: "thread.session.set",
        commandId: CommandId.make(`cmd-thread-2-running-${crypto.randomUUID()}`),
        threadId: ThreadId.make("thread-2"),
        session: {
          threadId: ThreadId.make("thread-2"),
          status: "running",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: asTurnId("turn-neighbour-running"),
          lastError: null,
          updatedAt: now,
        },
        createdAt: now,
      })
      .pipe(Effect.asVoid, Effect.orDie);
  }

  async function requestRevert(
    harness: Awaited<ReturnType<typeof createHarness>>,
    commandId: string,
    turnCount: number,
    threadId: ThreadId = ThreadId.make("thread-1"),
    type:
      | "thread.checkpoint.revert"
      | "thread.conversation.revert"
      | "thread.files.revert" = "thread.checkpoint.revert",
  ) {
    await Effect.runPromise(
      harness.engine.dispatch({
        type,
        commandId: CommandId.make(commandId),
        threadId,
        turnCount,
        createdAt: new Date().toISOString(),
      }),
    );
  }

  const readme = (cwd: string) => fs.readFileSync(path.join(cwd, "README.md"), "utf8");
  const ref = (count: number) => checkpointRefForThreadTurn(ThreadId.make("thread-1"), count);
  const rescueRef = (commandId: string, snapshot?: "recovery") =>
    checkpointRefForThreadRevertRescue(ThreadId.make("thread-1"), commandId, snapshot);
  const hasReverted = async (engine: OrchestrationEngineShape) =>
    (await readAllEvents(engine)).some((event) => event.type === "thread.reverted");

  it("leaves files and history untouched when the provider rollback fails", async () => {
    const harness = await createHarness();
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    harness.provider.rollbackConversation.mockImplementationOnce(() =>
      Effect.fail(
        new ProviderAdapterRequestError({
          provider: "codex",
          method: "thread/rollback",
          detail: "boom",
        }),
      ),
    );

    await requestRevert(harness, "cmd-revert-provider-fails", 1);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-provider-fails",
      "failed",
    );

    expect(activity.reason).toBe("provider-failed");
    // The adapter's own detail, not its internal "Provider adapter request failed" wrapper.
    expect(activity.detail).toBe(
      "Ryco could not rewind the agent's conversation. boom. Nothing was changed.",
    );
    expect(readme(harness.cwd)).toBe("v3\n");
    expect(gitRefExists(harness.cwd, ref(2))).toBe(true);
    expect(await hasReverted(harness.engine)).toBe(false);
  });

  it("says nothing was changed only once when the provider already says so", async () => {
    const harness = await createHarness();
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    harness.provider.rollbackConversation.mockImplementationOnce(() =>
      Effect.fail(
        new ProviderAdapterRequestError({
          provider: "claudeAgent",
          method: "thread/rollback",
          detail:
            "Claude refused to rewind this conversation, so nothing was changed. Resume rejected",
        }),
      ),
    );

    await requestRevert(harness, "cmd-revert-claude-refused", 1);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-claude-refused",
      "failed",
    );

    expect(activity.detail).toBe(
      "Ryco could not rewind the agent's conversation. Claude refused to rewind this conversation, so nothing was changed. Resume rejected.",
    );
  });

  it("never says nothing was changed when Ryco stopped waiting for the rewind itself", async () => {
    const harness = await createHarness();
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    harness.provider.rollbackConversation.mockImplementationOnce(() =>
      Effect.fail(
        new ProviderOperationTimeoutError({
          provider: "codex",
          operation: "conversation.rollback",
          timeoutMs: 150_000,
          detail:
            "Provider 'codex' did not confirm the conversation rewind within 150s; it may or may not have been applied.",
        }),
      ),
    );

    await requestRevert(harness, "cmd-revert-provider-times-out", 1);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-provider-times-out",
      "interrupted",
    );

    expect(activity.reason).toBe("provider-failed");
    expect(activity.detail).toContain("it may or may not have been applied.");
    expect(activity.detail).toContain("The agent may already have forgotten the newer turns");
    expect(activity.detail).not.toContain("Nothing was changed");
    expect(readme(harness.cwd)).toBe("v3\n");
    expect(await hasReverted(harness.engine)).toBe(false);
  });

  it("marks the revert interrupted when the provider rollback dies midway", async () => {
    const harness = await createHarness();
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    harness.provider.rollbackConversation.mockImplementationOnce(() =>
      Effect.die(new Error("adapter crashed")),
    );

    await requestRevert(harness, "cmd-revert-provider-dies", 1);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-provider-dies",
      "interrupted",
    );

    expect(activity.reason).toBe("provider-failed");
    expect(activity.detail).toContain("The agent may already have forgotten the newer turns");
    expect(activity.detail).not.toContain("adapter crashed");
    expect(readme(harness.cwd)).toBe("v3\n");
    expect(await hasReverted(harness.engine)).toBe(false);
  });

  it("does not call the provider when the rolling-back phase cannot be journaled", async () => {
    const harness = await createHarness({
      wrapEngine: (engine) =>
        Object.assign(Object.create(engine) as OrchestrationEngineShape, {
          dispatch: ((command, options) =>
            command.type === "thread.activity.append" &&
            command.activity.kind === "checkpoint.revert" &&
            (command.activity.payload as { status?: string }).status === "rolling-back"
              ? Effect.fail(
                  new OrchestrationCommandInvariantError({
                    commandType: command.type,
                    detail: "journal unavailable",
                  }),
                )
              : engine.dispatch(command, options)) satisfies OrchestrationEngineShape["dispatch"],
        }),
    });
    await seedCheckpoints(harness, { sessionStatus: "ready" });

    await requestRevert(harness, "cmd-revert-journal-fails", 1);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-journal-fails",
      "failed",
    );

    expect(activity.reason).toBe("internal-error");
    expect(activity.detail).toBe(
      "Ryco could not record the revert before rewinding the agent's conversation. Nothing was changed.",
    );
    expect(harness.provider.rollbackConversation).not.toHaveBeenCalled();
    expect(readme(harness.cwd)).toBe("v3\n");
  });

  it("still projects the revert when the checkpoint store fails after the provider rewound", async () => {
    let storeDown = false;
    const harness = await createHarness({
      wrapCheckpointStore: (store) => ({
        ...store,
        hasCheckpointRef: (input) =>
          storeDown
            ? Effect.fail(
                new CheckpointInvariantError({
                  operation: "hasCheckpointRef",
                  detail: "git is locked",
                }),
              )
            : store.hasCheckpointRef(input),
      }),
    });
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    harness.provider.rollbackConversation.mockImplementationOnce(() =>
      Effect.sync(() => {
        storeDown = true;
      }),
    );

    await requestRevert(harness, "cmd-revert-store-fails", 1);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-store-fails",
      "files-not-restored",
    );

    expect(await hasReverted(harness.engine)).toBe(true);
    expect(activity.reason).toBe("files-failed");
    expect(activity.detail).toContain("git is locked");
    expect(activity.detail).toContain("The checkout still contains changes from those turns.");
    expect(readme(harness.cwd)).toBe("v3\n");
  });

  const isRescueRef = (checkpointRef: string) => checkpointRef.includes("/revert-rescue/");
  // git restore rewrote README, then a later step (clean/reset) failed; putting the
  // rescue snapshot back works.
  const partlyRestoringStore = (store: CheckpointStoreShape): CheckpointStoreShape => ({
    ...store,
    restoreCheckpoint: (input) =>
      isRescueRef(input.checkpointRef)
        ? store.restoreCheckpoint(input)
        : store.restoreCheckpoint(input).pipe(
            Effect.andThen(
              Effect.fail(
                new CheckpointInvariantError({
                  operation: "restoreCheckpoint",
                  detail: "git clean failed",
                }),
              ),
            ),
          ),
  });
  // ...and putting the snapshot back fails too, before it changes anything.
  const unrecoverableStore = (store: CheckpointStoreShape): CheckpointStoreShape => {
    const partly = partlyRestoringStore(store);
    return {
      ...partly,
      restoreCheckpoint: (input) =>
        isRescueRef(input.checkpointRef)
          ? Effect.fail(
              new CheckpointInvariantError({
                operation: "restoreCheckpoint",
                detail: "index.lock exists",
              }),
            )
          : partly.restoreCheckpoint(input),
    };
  };

  it("puts the files back when a restore fails midway after the provider rewound", async () => {
    const harness = await createHarness({ wrapCheckpointStore: partlyRestoringStore });
    await seedCheckpoints(harness, { sessionStatus: "ready" });

    await requestRevert(harness, "cmd-revert-partial", 1);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-partial",
      "files-not-restored",
    );

    expect(await hasReverted(harness.engine)).toBe(true);
    expect(activity.reason).toBe("files-failed");
    expect(activity.detail).toBe(
      "The agent forgot the discarded turns, but files were not restored: git clean failed. Ryco put the files back as they were. The checkout still contains changes from those turns. Review them in Changes or with git before continuing.",
    );
    expect(readme(harness.cwd)).toBe("v3\n");
    expect(listRescueRefs(harness.cwd)).toEqual([]);
  });

  it("keeps and names the snapshot when the files cannot be put back after the provider rewound", async () => {
    const harness = await createHarness({ wrapCheckpointStore: unrecoverableStore });
    await seedCheckpoints(harness, { sessionStatus: "ready" });

    await requestRevert(harness, "cmd-revert-unrecoverable", 1);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-unrecoverable",
      "files-not-restored",
    );

    const snapshot = rescueRef("cmd-revert-unrecoverable");
    expect(activity.detail).toBe(
      `The agent forgot the discarded turns, but files may be only partly restored: git clean failed. Review them in Changes or with git before continuing. The files from before are kept in the git ref ${snapshot}.`,
    );
    expect(readme(harness.cwd)).toBe("v2\n");
    expect(listRescueRefs(harness.cwd)).toEqual([snapshot]);
    expect(gitShowFileAtRef(harness.cwd, snapshot, "README.md")).toBe("v3\n");
  });

  it("does not claim nothing changed when a files-only revert fails midway", async () => {
    const harness = await createHarness({ wrapCheckpointStore: unrecoverableStore });
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    fs.writeFileSync(path.join(harness.cwd, "README.md"), "edited\n", "utf8");

    await requestRevert(harness, "cmd-revert-files-only-partial", 2);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-files-only-partial",
      "failed",
    );

    const snapshot = rescueRef("cmd-revert-files-only-partial");
    expect(activity.reason).toBe("files-failed");
    expect(activity.detail).toBe(
      `Files may be only partly restored: git clean failed. Review them in Changes or with git before continuing. The files from before are kept in the git ref ${snapshot}.`,
    );
    expect(readme(harness.cwd)).toBe("v3\n");
    expect(gitShowFileAtRef(harness.cwd, snapshot, "README.md")).toBe("edited\n");
    expect(harness.provider.rollbackConversation).not.toHaveBeenCalled();
  });

  it("rolls the provider back before restoring files", async () => {
    const harness = await createHarness();
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    let readmeAtRollback: string | null = null;
    harness.provider.rollbackConversation.mockImplementationOnce(() =>
      Effect.sync(() => {
        readmeAtRollback = readme(harness.cwd);
      }),
    );

    await requestRevert(harness, "cmd-revert-ordering", 1);
    await waitForRevertStatus(harness.engine, "cmd-revert-ordering", "completed");

    expect(readmeAtRollback).toBe("v3\n");
    expect(readme(harness.cwd)).toBe("v2\n");
    // The rescue snapshot is dropped once the files are restored.
    expect(listRescueRefs(harness.cwd)).toEqual([]);
  });

  it("refuses providers that cannot roll back without touching files", async () => {
    const harness = await createHarness();
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    harness.provider.rollbackConversation.mockImplementationOnce(() =>
      Effect.fail(
        new ProviderOperationUnsupportedError({
          provider: "cursor",
          operation: "rollbackConversation",
          detail:
            "Cursor can't remove turns from its conversation, so this thread can't be reverted. Start a new thread to try a different approach.",
        }),
      ),
    );

    await requestRevert(harness, "cmd-revert-unsupported", 1);
    const activity = await waitForRevertStatus(harness.engine, "cmd-revert-unsupported", "failed");

    expect(activity.reason).toBe("provider-unsupported");
    expect(activity.detail).toContain("Cursor can't remove turns from its conversation");
    expect(readme(harness.cwd)).toBe("v3\n");
    expect(gitRefExists(harness.cwd, ref(2))).toBe(true);
  });

  describe("conversation-only revert", () => {
    const requestConversationRevert = (
      harness: Awaited<ReturnType<typeof createHarness>>,
      commandId: string,
      turnCount: number,
    ) => requestRevert(harness, commandId, turnCount, undefined, "thread.conversation.revert");

    it("rewinds the agent and the history but keeps the files", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });

      await requestConversationRevert(harness, "cmd-keep-files", 1);
      const activity = await waitForRevertStatus(harness.engine, "cmd-keep-files", "completed");

      expect(harness.provider.rollbackConversation).toHaveBeenCalledWith({
        threadId: ThreadId.make("thread-1"),
        numTurns: 1,
        targetTurnId: asTurnId("turn-1"),
        droppedTurnIds: [asTurnId("turn-2")],
        cwd: harness.cwd,
      });
      expect(readme(harness.cwd)).toBe("v3\n");
      // The dropped turn's checkpoint is stale either way.
      expect(gitRefExists(harness.cwd, ref(2))).toBe(false);
      const thread = await waitForThread(
        harness.readModel,
        (entry) => entry.checkpoints.length === 1,
      );
      expect(thread.latestTurn?.turnId).toBe("turn-1");
      // Every phase carries the choice, so a restart never restores the files.
      const phases = await revertPhases(harness.engine, "cmd-keep-files");
      expect(phases.map((phase) => phase.status)).toEqual([
        "requested",
        "rolling-back",
        "restoring-files",
        "completed",
      ]);
      expect(phases.every((phase) => phase.restoreFiles === false)).toBe(true);
      expect(activity.reason).toBeUndefined();
      expect(activity.detail).toBeUndefined();
    });

    it("names the files that keep the removed turns' changes", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, {
        sessionStatus: "ready",
        changedPaths: { 1: ["src/first.ts"], 2: ["README.md", "src/app.ts"] },
      });

      await requestConversationRevert(harness, "cmd-keep-files-named", 1);
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-keep-files-named",
        "completed",
      );

      expect(activity.detail).toBe("The removed turns' changes stay in README.md and src/app.ts.");
    });

    it("keeps the files in a checkout another thread is working in", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      await createNeighbour(harness, { worktreePath: null, running: true });

      await requestConversationRevert(harness, "cmd-keep-files-shared", 1);
      await waitForRevertStatus(harness.engine, "cmd-keep-files-shared", "completed");

      expect(harness.provider.rollbackConversation).toHaveBeenCalledTimes(1);
      expect(readme(harness.cwd)).toBe("v3\n");
    });

    it("changes nothing when the provider cannot forget turns", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      harness.provider.rollbackConversation.mockImplementationOnce(() =>
        Effect.fail(
          new ProviderOperationUnsupportedError({
            provider: "cursor",
            operation: "rollbackConversation",
            detail: "Cursor can't remove turns from its conversation.",
          }),
        ),
      );

      await requestConversationRevert(harness, "cmd-keep-files-unsupported", 1);
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-keep-files-unsupported",
        "failed",
      );

      expect(activity.reason).toBe("provider-unsupported");
      expect(activity.restoreFiles).toBe(false);
      expect(await hasReverted(harness.engine)).toBe(false);
      expect(readme(harness.cwd)).toBe("v3\n");
      expect(gitRefExists(harness.cwd, ref(2))).toBe(true);
    });
  });

  describe("files-only revert", () => {
    const requestFilesRevert = (
      harness: Awaited<ReturnType<typeof createHarness>>,
      commandId: string,
      turnCount: number,
    ) => requestRevert(harness, commandId, turnCount, undefined, "thread.files.revert");

    it("restores the files and keeps every turn, without the provider", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      // Works where the provider cannot forget turns: it is never asked.
      harness.provider.rollbackConversation.mockImplementation(() =>
        Effect.fail(
          new ProviderOperationUnsupportedError({
            provider: "cursor",
            operation: "rollbackConversation",
            detail: "Cursor can't remove turns from its conversation.",
          }),
        ),
      );

      await requestFilesRevert(harness, "cmd-files", 1);
      const activity = await waitForRevertStatus(harness.engine, "cmd-files", "completed");

      expect(readme(harness.cwd)).toBe("v2\n");
      expect(harness.provider.rollbackConversation).not.toHaveBeenCalled();
      expect(await hasReverted(harness.engine)).toBe(false);
      // The later turn stays, and so does its checkpoint, for its diff.
      const thread = await waitForThread(harness.readModel, () => true);
      expect(thread.checkpoints.map((checkpoint) => checkpoint.checkpointTurnCount)).toEqual([
        1, 2,
      ]);
      expect(thread.latestTurn?.turnId).toBe("turn-2");
      expect(gitRefExists(harness.cwd, ref(2))).toBe(true);
      expect(gitShowFileAtRef(harness.cwd, ref(2), "README.md")).toBe("v3\n");
      expect(listRescueRefs(harness.cwd)).toEqual([]);
      const phases = await revertPhases(harness.engine, "cmd-files");
      expect(phases.map((phase) => phase.status)).toEqual([
        "requested",
        "restoring-files",
        "completed",
      ]);
      expect(phases.every((phase) => phase.rollbackConversation === false)).toBe(true);
      // An older server ignores `rollbackConversation`; without `fromTurnCount` its
      // recovery ends the entry instead of finishing it as a full revert.
      expect(phases.some((phase) => "fromTurnCount" in phase)).toBe(false);
      expect(phases[1]).toMatchObject({ status: "restoring-files", filesFromTurnCount: 2 });
      expect(activity.detail).toBe(
        "The chat was kept as it is. The agent isn't told that the files changed.",
      );
    });

    it("leaves a checkout that already holds the checkpoint's files alone", async () => {
      let restores = 0;
      const harness = await createHarness({
        wrapCheckpointStore: (store) => ({
          ...store,
          restoreCheckpoint: (input) =>
            Effect.sync(() => {
              restores += 1;
            }).pipe(Effect.andThen(store.restoreCheckpoint(input))),
        }),
      });
      await seedCheckpoints(harness, { sessionStatus: "ready" });

      await requestFilesRevert(harness, "cmd-files-noop", 2);
      const activity = await waitForRevertStatus(harness.engine, "cmd-files-noop", "completed");

      expect(activity.detail).toBe(
        "The files already matched checkpoint 2, so nothing was changed.",
      );
      expect(restores).toBe(0);
      expect(readme(harness.cwd)).toBe("v3\n");
      expect(listRescueRefs(harness.cwd)).toEqual([]);
    });

    it("refuses before touching files when the checkout cannot be saved first", async () => {
      const harness = await createHarness({
        wrapCheckpointStore: (store) => ({
          ...store,
          captureCheckpoint: (input) =>
            isRescueRef(input.checkpointRef)
              ? Effect.fail(
                  new CheckpointInvariantError({
                    operation: "captureCheckpoint",
                    detail: "disk full",
                  }),
                )
              : store.captureCheckpoint(input),
        }),
      });
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      fs.writeFileSync(path.join(harness.cwd, "README.md"), "edited\n", "utf8");

      await requestFilesRevert(harness, "cmd-files-no-snapshot", 1);
      const activity = await waitForRevertStatus(harness.engine, "cmd-files-no-snapshot", "failed");

      expect(activity.reason).toBe("files-failed");
      expect(activity.detail).toBe(
        "Files were not restored: Ryco could not save the current files before restoring them (disk full). Nothing was changed.",
      );
      expect(readme(harness.cwd)).toBe("edited\n");
      expect(listRescueRefs(harness.cwd)).toEqual([]);
    });

    it("puts the files back when the restore fails midway", async () => {
      const harness = await createHarness({ wrapCheckpointStore: partlyRestoringStore });
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      fs.writeFileSync(path.join(harness.cwd, "README.md"), "edited\n", "utf8");

      await requestFilesRevert(harness, "cmd-files-put-back", 1);
      const activity = await waitForRevertStatus(harness.engine, "cmd-files-put-back", "failed");

      expect(activity.detail).toBe(
        "Files were not restored: git clean failed. Ryco put the files back as they were. Nothing was changed.",
      );
      expect(readme(harness.cwd)).toBe("edited\n");
      expect(listRescueRefs(harness.cwd)).toEqual([]);
    });

    it("ends the revert when the saga fails to load, and loads it again next time", async () => {
      let loads = 0;
      const harness = await createHarness({
        loadRevertSagaModule: () => {
          loads += 1;
          return loads === 1
            ? Promise.reject(new Error("chunk missing"))
            : import("../checkpointRevertSaga.ts");
        },
      });
      await seedCheckpoints(harness, { sessionStatus: "ready" });

      await requestFilesRevert(harness, "cmd-files-unloaded", 1);
      const failed = await waitForRevertStatus(harness.engine, "cmd-files-unloaded", "failed");
      expect(failed).toMatchObject({
        reason: "internal-error",
        rollbackConversation: false,
        detail: "Ryco could not start the revert. Nothing was changed. Try again.",
      });
      expect(readme(harness.cwd)).toBe("v3\n");

      await requestFilesRevert(harness, "cmd-files-reloaded", 1);
      await waitForRevertStatus(harness.engine, "cmd-files-reloaded", "completed");
      expect(loads).toBe(2);
      expect(readme(harness.cwd)).toBe("v2\n");
    });

    it("refuses while another thread is working in the same checkout", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      await createNeighbour(harness, { worktreePath: null, running: true });

      await requestFilesRevert(harness, "cmd-files-shared", 1);
      const activity = await waitForRevertStatus(harness.engine, "cmd-files-shared", "failed");

      expect(activity.reason).toBe("shared-checkout");
      expect(activity.rollbackConversation).toBe(false);
      expect(readme(harness.cwd)).toBe("v3\n");
    });

    it("does not touch files when the restoring-files phase cannot be journaled", async () => {
      const harness = await createHarness({
        wrapEngine: (engine) =>
          Object.assign(Object.create(engine) as OrchestrationEngineShape, {
            dispatch: ((command, options) =>
              command.type === "thread.activity.append" &&
              command.activity.kind === "checkpoint.revert" &&
              (command.activity.payload as { status?: string }).status === "restoring-files"
                ? Effect.fail(
                    new OrchestrationCommandInvariantError({
                      commandType: command.type,
                      detail: "journal unavailable",
                    }),
                  )
                : engine.dispatch(command, options)) satisfies OrchestrationEngineShape["dispatch"],
          }),
      });
      await seedCheckpoints(harness, { sessionStatus: "ready" });

      await requestFilesRevert(harness, "cmd-files-journal-fails", 1);
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-files-journal-fails",
        "failed",
      );

      expect(activity.reason).toBe("internal-error");
      expect(readme(harness.cwd)).toBe("v3\n");
      expect(listRescueRefs(harness.cwd)).toEqual([]);
    });
  });

  it("refuses a revert while another thread is working in the same checkout", async () => {
    const harness = await createHarness();
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    await createNeighbour(harness, { worktreePath: null, running: true });

    await requestRevert(harness, "cmd-revert-shared-busy", 1);
    const activity = await waitForRevertStatus(harness.engine, "cmd-revert-shared-busy", "failed");

    expect(activity.reason).toBe("shared-checkout");
    expect(activity.detail).toBe(
      'Nothing was changed. "Neighbour" is working in this checkout. Wait for it to finish, or give this thread its own worktree.',
    );
    expect(harness.provider.rollbackConversation).not.toHaveBeenCalled();
    expect(readme(harness.cwd)).toBe("v3\n");
  });

  it("refuses when an idle neighbour changed the checkout after the target checkpoint", async () => {
    const base = Date.now() - 60_000;
    const iso = (offsetMs: number) => new Date(base + offsetMs).toISOString();
    const harness = await createHarness();
    await seedCheckpoints(harness, {
      sessionStatus: "ready",
      completedAt: [iso(0), iso(20_000)],
    });
    await createNeighbour(harness, { worktreePath: null, lastActivityAt: iso(10_000) });

    await requestRevert(harness, "cmd-revert-shared-newer", 1);
    const activity = await waitForRevertStatus(harness.engine, "cmd-revert-shared-newer", "failed");

    expect(activity.reason).toBe("shared-checkout");
    expect(activity.detail).toContain('"Neighbour" changed this checkout after checkpoint 1');
    expect(harness.provider.rollbackConversation).not.toHaveBeenCalled();
    expect(readme(harness.cwd)).toBe("v3\n");
  });

  it("proceeds when an idle neighbour's last activity predates the target checkpoint", async () => {
    const base = Date.now() - 60_000;
    const iso = (offsetMs: number) => new Date(base + offsetMs).toISOString();
    const harness = await createHarness();
    await seedCheckpoints(harness, {
      sessionStatus: "ready",
      completedAt: [iso(10_000), iso(20_000)],
    });
    await createNeighbour(harness, { worktreePath: null, lastActivityAt: iso(0) });

    await requestRevert(harness, "cmd-revert-shared-older", 1);
    await waitForRevertStatus(harness.engine, "cmd-revert-shared-older", "completed");

    expect(readme(harness.cwd)).toBe("v2\n");
  });

  /** This thread, and a neighbour that rewound its conversation but kept its changes. */
  async function seedNeighbourThatKeptChanges() {
    const base = Date.now() - 60_000;
    const iso = (offsetMs: number) => new Date(base + offsetMs).toISOString();
    const harness = await createHarness();
    await seedCheckpoints(harness, {
      sessionStatus: "ready",
      completedAt: [iso(10_000), iso(20_000)],
    });
    const neighbour = await createNeighbour(harness, { worktreePath: null });
    // The neighbour's second turn changed the checkout after this thread's checkpoint 1.
    for (const [count, offsetMs] of [
      [1, 0],
      [2, 15_000],
    ] as const) {
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.turn.diff.complete",
          commandId: CommandId.make(`cmd-thread-2-diff-${count}`),
          threadId: neighbour,
          turnId: asTurnId(`turn-neighbour-${count}`),
          completedAt: iso(offsetMs),
          checkpointRef: checkpointRefForThreadTurn(neighbour, count),
          status: "ready",
          files: [{ path: "README.md", kind: "modified", additions: 1, deletions: 0 }],
          checkpointTurnCount: count,
          createdAt: iso(offsetMs),
        }),
      );
    }
    // It forgets that turn but keeps its changes, which moves its recency back before them.
    await requestRevert(
      harness,
      "cmd-neighbour-keep-files",
      1,
      neighbour,
      "thread.conversation.revert",
    );
    await waitForRevertStatus(harness.engine, "cmd-neighbour-keep-files", "completed");
    return { harness, neighbour };
  }

  it("still counts the changes a neighbour kept when it rewound its conversation", async () => {
    const { harness } = await seedNeighbourThatKeptChanges();

    await requestRevert(harness, "cmd-revert-after-kept", 1);
    const activity = await waitForRevertStatus(harness.engine, "cmd-revert-after-kept", "failed");

    expect(activity.reason).toBe("shared-checkout");
    expect(activity.detail).toContain('"Neighbour" changed this checkout after checkpoint 1');
    expect(harness.provider.rollbackConversation).toHaveBeenCalledTimes(1);
    expect(readme(harness.cwd)).toBe("v3\n");
  });

  it("counts a neighbour's files-only undo as a change to the checkout", async () => {
    const base = Date.now() - 60_000;
    const iso = (offsetMs: number) => new Date(base + offsetMs).toISOString();
    const harness = await createHarness();
    await seedCheckpoints(harness, {
      sessionStatus: "ready",
      completedAt: [iso(10_000), iso(20_000)],
    });
    // The neighbour's only turn predates checkpoint 1, but it undid files since.
    const neighbour = await createNeighbour(harness, {
      worktreePath: null,
      lastActivityAt: iso(0),
    });
    const undoneAt = new Date().toISOString();
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.activity.append",
        commandId: CommandId.make("cmd-neighbour-files-undo"),
        threadId: neighbour,
        activity: makeCheckpointRevertActivity({
          revertRequestId: CommandId.make("cmd-neighbour-files"),
          turnCount: 0,
          fromTurnCount: 1,
          status: "completed",
          rollbackConversation: false,
          createdAt: undoneAt,
        }),
        createdAt: undoneAt,
      }),
    );

    await requestRevert(harness, "cmd-revert-after-files-undo", 1);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-after-files-undo",
      "failed",
    );

    expect(activity.reason).toBe("shared-checkout");
    expect(activity.detail).toContain('"Neighbour" changed this checkout after checkpoint 1');
    expect(readme(harness.cwd)).toBe("v3\n");
  });

  it("still counts a neighbour's kept changes after its next revert failed", async () => {
    const { harness, neighbour } = await seedNeighbourThatKeptChanges();
    // The neighbour's next revert changes nothing, and must not hide the kept changes.
    harness.provider.rollbackConversation.mockImplementationOnce(() =>
      Effect.fail(
        new ProviderAdapterRequestError({
          provider: "codex",
          method: "thread/rollback",
          detail: "boom",
        }),
      ),
    );
    await requestRevert(
      harness,
      "cmd-neighbour-refused",
      0,
      neighbour,
      "thread.conversation.revert",
    );
    const refused = await waitForRevertStatus(harness.engine, "cmd-neighbour-refused", "failed");
    expect(refused.reason).toBe("provider-failed");

    await requestRevert(harness, "cmd-revert-after-refused", 1);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-after-refused",
      "failed",
    );

    expect(activity.reason).toBe("shared-checkout");
    expect(activity.detail).toContain('"Neighbour" changed this checkout after checkpoint 1');
    expect(readme(harness.cwd)).toBe("v3\n");
  });

  it("proceeds while a neighbour works in a nested worktree", async () => {
    const harness = await createHarness();
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    const nested = path.join(harness.cwd, ".ryco", "worktrees", "n");
    runGit(harness.cwd, ["worktree", "add", "-b", "nested", nested]);
    await createNeighbour(harness, { worktreePath: nested, running: true });

    await requestRevert(harness, "cmd-revert-nested", 1);
    await waitForRevertStatus(harness.engine, "cmd-revert-nested", "completed");

    expect(readme(harness.cwd)).toBe("v2\n");
    expect(fs.existsSync(path.join(nested, "README.md"))).toBe(true);
  });

  it("refuses a HEAD-fallback restore of checkpoint 0 in a shared checkout", async () => {
    const harness = await createHarness();
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    runGit(harness.cwd, ["update-ref", "-d", ref(0)]);
    await createNeighbour(harness, {
      worktreePath: null,
      lastActivityAt: new Date(Date.now() - 3_600_000).toISOString(),
    });

    await requestRevert(harness, "cmd-revert-head-shared", 0);
    const activity = await waitForRevertStatus(harness.engine, "cmd-revert-head-shared", "failed");

    expect(activity.reason).toBe("shared-checkout");
    expect(activity.detail).toContain("Checkpoint 0 is missing");
    expect(harness.provider.rollbackConversation).not.toHaveBeenCalled();
    expect(readme(harness.cwd)).toBe("v3\n");
  });

  it("restores checkpoint 0 from HEAD when no other thread shares the checkout", async () => {
    const harness = await createHarness();
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    runGit(harness.cwd, ["update-ref", "-d", ref(0)]);

    await requestRevert(harness, "cmd-revert-head-alone", 0);
    await waitForRevertStatus(harness.engine, "cmd-revert-head-alone", "completed");

    expect(readme(harness.cwd)).toBe("v1\n");
  });

  it("reports files-not-restored when the checkout becomes shared after the provider rewound", async () => {
    const harness = await createHarness();
    await seedCheckpoints(harness, { sessionStatus: "ready" });
    await createNeighbour(harness, { worktreePath: null });
    harness.provider.rollbackConversation.mockImplementationOnce(() =>
      markNeighbourRunning(harness.engine),
    );

    await requestRevert(harness, "cmd-revert-files-fail", 1);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-files-fail",
      "files-not-restored",
    );

    expect(await hasReverted(harness.engine)).toBe(true);
    expect(activity.reason).toBe("shared-checkout");
    expect(activity.detail).toContain(
      "The agent forgot the discarded turns, but files were not restored:",
    );
    expect(activity.detail).toContain(
      "The checkout still contains changes from those turns. Review them in Changes or with git before continuing.",
    );
    expect(readme(harness.cwd)).toBe("v3\n");
    expect(gitRefExists(harness.cwd, ref(2))).toBe(false);

    // API-level recovery: once the checkout is no longer shared, reverting to the
    // current checkpoint restores files without another provider call.
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.trash",
        commandId: CommandId.make("cmd-thread-2-delete"),
        threadId: ThreadId.make("thread-2"),
      }),
    );
    await requestRevert(harness, "cmd-revert-files-retry", 1);
    await waitForRevertStatus(harness.engine, "cmd-revert-files-retry", "completed");

    expect(readme(harness.cwd)).toBe("v2\n");
    expect(harness.provider.rollbackConversation).toHaveBeenCalledTimes(1);
  });

  it("reverts without a live provider session using the thread workspace", async () => {
    const harness = await createHarness({ hasSession: false });
    await seedCheckpoints(harness);

    await requestRevert(harness, "cmd-revert-no-session", 1);
    await waitForRevertStatus(harness.engine, "cmd-revert-no-session", "completed");

    expect(harness.provider.rollbackConversation).toHaveBeenCalledWith({
      threadId: ThreadId.make("thread-1"),
      numTurns: 1,
      targetTurnId: asTurnId("turn-1"),
      droppedTurnIds: [asTurnId("turn-2")],
      cwd: harness.cwd,
    });
    expect(readme(harness.cwd)).toBe("v2\n");
  });

  // A move (a chat turned into a project, a relocated worktree) stops the
  // session and leaves the binding recording the old folder until a turn starts.
  it("rewinds a moved conversation in the thread's current folder when it resumes there", async () => {
    const harness = await createHarness({
      hasSession: false,
      resumeTargetCwd: "/tmp/ryco-moved-chat-folder",
      resumeSurvivesCwdChange: true,
    });
    await seedCheckpoints(harness);

    await requestRevert(harness, "cmd-revert-moved-resumable", 1);
    await waitForRevertStatus(harness.engine, "cmd-revert-moved-resumable", "completed");

    expect(harness.provider.rollbackConversation).toHaveBeenCalledWith({
      threadId: ThreadId.make("thread-1"),
      numTurns: 1,
      targetTurnId: asTurnId("turn-1"),
      droppedTurnIds: [asTurnId("turn-2")],
      cwd: harness.cwd,
    });
    expect(readme(harness.cwd)).toBe("v2\n");
  });

  it("refuses to revert a moved conversation the provider cannot resume in the new folder", async () => {
    const harness = await createHarness({
      hasSession: false,
      providerName: ProviderDriverKind.make("claudeAgent"),
      resumeTargetCwd: "/tmp/ryco-moved-chat-folder",
      resumeSurvivesCwdChange: false,
    });
    await seedCheckpoints(harness);

    await requestRevert(harness, "cmd-revert-moved-unresumable", 1);
    const activity = await waitForRevertStatus(
      harness.engine,
      "cmd-revert-moved-unresumable",
      "failed",
    );

    // Rewinding would resume the conversation in the old folder.
    expect(activity.reason).toBe("provider-unsupported");
    expect(activity.detail).toContain("Nothing was changed.");
    expect(harness.provider.rollbackConversation).not.toHaveBeenCalled();
    expect(readme(harness.cwd)).toBe("v3\n");
    expect(gitRefExists(harness.cwd, ref(2))).toBe(true);
  });

  type Harness = Awaited<ReturnType<typeof createHarness>>;

  /** Publishes a fork of thread-1 that shares its checkout, as ThreadFork does. */
  async function publishFork(
    harness: Harness,
    forkId: ThreadId,
    providerContext: "native" | "handoff",
  ) {
    // The source's turns ran before the fork was made.
    const inheritedAt = new Date(Date.now() - 60_000).toISOString();
    const createdAt = new Date().toISOString();
    const forked = {
      schemaVersion: 1 as const,
      sourceThreadId: ThreadId.make("thread-1"),
      sourceMessageId: MessageId.make("message-source-boundary"),
      sourceTurnId: asTurnId("turn-source-boundary"),
      sourceTitle: "Thread",
      inheritedMessageCount: 2,
      providerContext,
      ...(providerContext === "handoff" ? { handoffReason: "provider-unsupported" as const } : {}),
      checkout: { kind: "current-checkout" as const, worktreePath: harness.cwd, branch: null },
      notices: [],
    };
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.fork.create",
        commandId: CommandId.make(`cmd-fork-${forkId}`),
        threadId: forkId,
        projectId: asProjectId("project-1"),
        title: "Thread (fork)",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: harness.cwd,
        createdAt,
        sourceThreadId: forked.sourceThreadId,
        sourceMessageId: forked.sourceMessageId,
        sourceTurnId: forked.sourceTurnId,
        worktreeId: null,
        newWorktree: null,
        messages: [
          {
            id: MessageId.make(`${forkId}:inherited:message-source-question`),
            role: "user",
            text: "Question",
            turnId: forked.sourceTurnId,
            streaming: false,
            createdAt: inheritedAt,
            updatedAt: inheritedAt,
          },
          {
            id: MessageId.make(`${forkId}:inherited:message-source-boundary`),
            role: "assistant",
            text: "Answer",
            turnId: forked.sourceTurnId,
            streaming: false,
            createdAt: inheritedAt,
            updatedAt: inheritedAt,
          },
        ],
        proposedPlans: [],
        activities: [],
        forked,
      }),
    );
  }

  /**
   * The fork's first own turn: sent through the real decider, then run by the provider on the
   * fork's own runtime (`runtimeSessionId`), which captures checkpoints 0 and 1. A handoff
   * fork's turn carries its inherited conversation; the coordinator records it consumed once the
   * provider accepts the turn. Returns the handoff activity the decider requested, if any.
   */
  async function runFirstForkTurn(harness: Harness, forkId: ThreadId, runtimeSessionId: string) {
    const turnId = asTurnId(`${forkId}-turn-1`);
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make(`cmd-${forkId}-turn-1`),
        threadId: forkId,
        message: {
          messageId: MessageId.make(`${forkId}-message-own-1`),
          role: "user",
          text: "Continue",
          attachments: [],
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        createdAt: new Date().toISOString(),
      }),
    );
    const requested = (await readAllEvents(harness.engine)).flatMap((event) =>
      event.type === "thread.activity-appended" &&
      event.payload.threadId === forkId &&
      event.payload.activity.kind === "context-handoff"
        ? [event.payload.activity]
        : [],
    )[0];

    const sessionAt = new Date().toISOString();
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make(`cmd-${forkId}-session`),
        threadId: forkId,
        session: {
          threadId: forkId,
          status: "ready",
          providerName: "codex",
          providerInstanceId: ProviderInstanceId.make("codex"),
          runtimeSessionId: RuntimeSessionId.make(runtimeSessionId),
          runtimeMode: "approval-required",
          activeTurnId: null,
          lastError: null,
          updatedAt: sessionAt,
        },
        createdAt: sessionAt,
      }),
    );
    harness.provider.emit({
      type: "turn.started",
      eventId: EventId.make(`evt-${forkId}-turn-started`),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: forkId,
      turnId,
    });
    await waitForGitRefExists(harness.cwd, checkpointRefForThreadTurn(forkId, 0));

    if (requested !== undefined) {
      const consumedAt = new Date().toISOString();
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.activity.append",
          commandId: CommandId.make(`cmd-${forkId}-handoff-consumed`),
          threadId: forkId,
          activity: {
            ...requested,
            summary: "Context handoff completed",
            payload: {
              ...(requested.payload as object),
              status: "consumed",
              targetTurnId: turnId,
              targetRuntimeSessionId: runtimeSessionId,
              sources: [
                { providerInstanceId: "codex", driverKind: "codex", modelSlug: "gpt-5-codex" },
              ],
              target: {
                providerInstanceId: "codex",
                driverKind: "codex",
                modelSlug: "gpt-5-codex",
              },
              contextVersion: 1,
              contextDigest: "a".repeat(64),
            },
          },
          createdAt: consumedAt,
        }),
      );
    }

    fs.writeFileSync(path.join(harness.cwd, "README.md"), "v2\n", "utf8");
    harness.provider.emit({
      type: "turn.completed",
      eventId: EventId.make(`evt-${forkId}-turn-completed`),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: forkId,
      turnId,
      payload: { state: "completed" },
    });
    await waitForEvent(
      harness.engine,
      (event) =>
        event.type === "thread.turn-diff-completed" &&
        (event as unknown as { readonly payload: { readonly threadId: string } }).payload
          .threadId === forkId,
    );
    await harness.drain();
    return { turnId, requested };
  }

  // A handoff fork's first own turn carried its inherited conversation to a fresh provider
  // session: undoing that turn would leave the provider without it while the inherited
  // history stays visible. The model-change rule applies: the boundary turn stays.
  it("refuses to undo the turn that carried a handoff fork's inherited conversation", async () => {
    const harness = await createHarness({ hasSession: false, seedFilesystemCheckpoints: false });
    const forkId = ThreadId.make("fork-handoff");
    await publishFork(harness, forkId, "handoff");
    const { requested } = await runFirstForkTurn(harness, forkId, "runtime-fork-handoff");
    expect(requested?.payload).toMatchObject({ reason: "fork", status: "requested" });

    await requestRevert(harness, "cmd-revert-handoff-fork", 0, forkId);
    const activity = await waitForRevertStatus(harness.engine, "cmd-revert-handoff-fork", "failed");

    expect(activity.reason).toBe("handoff-boundary");
    expect(activity.detail).toContain(
      "Reverting to checkpoint 0 would discard the turn that carried the context handoff (checkpoint 1).",
    );
    expect(harness.provider.rollbackConversation).not.toHaveBeenCalled();
    expect(readme(harness.cwd)).toBe("v2\n");
    expect(gitRefExists(harness.cwd, checkpointRefForThreadTurn(forkId, 1))).toBe(true);
  });

  it("rewinds a native fork to the end of its inherited conversation on a revert to 0", async () => {
    const harness = await createHarness({ hasSession: false, seedFilesystemCheckpoints: false });
    const forkId = ThreadId.make("fork-native");
    await publishFork(harness, forkId, "native");
    const { turnId, requested } = await runFirstForkTurn(harness, forkId, "runtime-fork-native");
    expect(requested).toBeUndefined();

    await requestRevert(harness, "cmd-revert-native-fork", 0, forkId);
    await waitForRevertStatus(harness.engine, "cmd-revert-native-fork", "completed");

    // Not a fresh session: the provider keeps the inherited turns (Claude rewinds before the
    // first dropped prompt; Codex drops the fork's own turns by count and first dropped turn).
    expect(harness.provider.rollbackConversation).toHaveBeenCalledWith({
      threadId: forkId,
      numTurns: 1,
      targetTurnId: asTurnId("turn-source-boundary"),
      droppedTurnIds: [turnId],
      cwd: harness.cwd,
    });
    expect(readme(harness.cwd)).toBe("v1\n");
  });

  it("captures no pre-turn baseline for a fork's inherited prompts, only for its own", async () => {
    const harness = await createHarness({ hasSession: false, seedFilesystemCheckpoints: false });
    const forkId = ThreadId.make("fork-baseline");
    const createdAt = new Date().toISOString();
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.fork.create",
        commandId: CommandId.make("cmd-fork-baseline"),
        threadId: forkId,
        projectId: asProjectId("project-1"),
        title: "Thread (fork)",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: harness.cwd,
        createdAt,
        sourceThreadId: ThreadId.make("thread-1"),
        sourceMessageId: MessageId.make("message-source-answer"),
        sourceTurnId: asTurnId("turn-source"),
        worktreeId: null,
        newWorktree: null,
        messages: [
          {
            // An inherited prompt without a known turn looks like a live send to the reactor.
            id: MessageId.make(`${forkId}:inherited:message-source-question`),
            role: "user",
            text: "Question",
            turnId: null,
            streaming: false,
            createdAt,
            updatedAt: createdAt,
          },
        ],
        proposedPlans: [],
        activities: [],
        forked: {
          schemaVersion: 1,
          sourceThreadId: ThreadId.make("thread-1"),
          sourceMessageId: MessageId.make("message-source-answer"),
          sourceTurnId: asTurnId("turn-source"),
          sourceTitle: "Thread",
          inheritedMessageCount: 1,
          providerContext: "native",
          checkout: { kind: "current-checkout", worktreePath: harness.cwd, branch: null },
          notices: [],
        },
      }),
    );
    await harness.drain();
    expect(gitRefExists(harness.cwd, checkpointRefForThreadTurn(forkId, 0))).toBe(false);

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-fork-baseline-turn"),
        threadId: forkId,
        message: {
          messageId: MessageId.make("message-fork-own"),
          role: "user",
          text: "Continue",
          attachments: [],
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        createdAt: new Date().toISOString(),
      }),
    );
    await waitForGitRefExists(harness.cwd, checkpointRefForThreadTurn(forkId, 0));
  });

  describe("startup recovery", () => {
    async function seedRevertActivity(
      harness: Awaited<ReturnType<typeof createHarness>>,
      input: {
        readonly threadId?: ThreadId;
        readonly revertRequestId: string;
        readonly status: "requested" | "rolling-back" | "restoring-files";
        readonly cwd?: string;
        readonly createdAt?: string;
        readonly restoreFiles?: false;
        readonly rollbackConversation?: false;
      },
    ) {
      const createdAt = input.createdAt ?? new Date().toISOString();
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.activity.append",
          commandId: CommandId.make(`cmd-seed-${input.revertRequestId}`),
          threadId: input.threadId ?? ThreadId.make("thread-1"),
          activity: makeCheckpointRevertActivity({
            revertRequestId: CommandId.make(input.revertRequestId),
            turnCount: 1,
            fromTurnCount: 2,
            status: input.status,
            cwd: input.cwd,
            restoreFiles: input.restoreFiles,
            rollbackConversation: input.rollbackConversation,
            createdAt,
          }),
          createdAt,
        }),
      );
    }

    const revertedEventCount = async (engine: OrchestrationEngineShape) =>
      (await readAllEvents(engine)).filter((event) => event.type === "thread.reverted").length;

    it("does not finish a revert when the thread moved past it before the restart", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      await seedRevertActivity(harness, {
        revertRequestId: "cmd-recover-moved-on",
        status: "restoring-files",
        cwd: harness.cwd,
      });
      // The pending revert went stale and the user kept working: turn 3 landed.
      fs.writeFileSync(path.join(harness.cwd, "README.md"), "v4\n", "utf8");
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.turn.diff.complete",
          commandId: CommandId.make("cmd-seed-diff-3"),
          threadId: ThreadId.make("thread-1"),
          turnId: asTurnId("turn-3"),
          completedAt: new Date(Date.now() + 1_000).toISOString(),
          checkpointRef: ref(3),
          status: "ready",
          files: [],
          checkpointTurnCount: 3,
          createdAt: new Date().toISOString(),
        }),
      );

      await Effect.runPromise(harness.reactor.recover());
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-moved-on",
        "interrupted",
      );

      expect(activity.reason).toBe("restart");
      expect(activity.detail).toContain("this thread changed afterwards");
      // Files may already have been restored before the crash; say so.
      expect(activity.detail).toContain("files may be partly restored");
      expect(activity.detail).not.toContain("Files and history were not changed");
      expect(await hasReverted(harness.engine)).toBe(false);
      expect(readme(harness.cwd)).toBe("v4\n");
      expect(gitRefExists(harness.cwd, ref(2))).toBe(true);
    });

    it("does not finish a revert when the thread gained a message without a new checkpoint", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      // A message stamped after the journal entry (a client clock running ahead),
      // whose turn produced no checkpoint before Ryco restarted.
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("cmd-recover-new-message"),
          threadId: ThreadId.make("thread-1"),
          message: {
            messageId: MessageId.make("message-after-revert"),
            role: "user",
            text: "keep going",
            attachments: [],
          },
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "approval-required",
          createdAt: new Date(Date.now() + 60_000).toISOString(),
        }),
      );
      await seedRevertActivity(harness, {
        revertRequestId: "cmd-recover-new-message",
        status: "restoring-files",
        cwd: harness.cwd,
      });
      fs.writeFileSync(path.join(harness.cwd, "README.md"), "in-flight edit\n", "utf8");

      await Effect.runPromise(harness.reactor.recover());
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-new-message",
        "interrupted",
      );

      expect(activity.detail).toContain("this thread changed afterwards");
      expect(await hasReverted(harness.engine)).toBe(false);
      expect(readme(harness.cwd)).toBe("in-flight edit\n");
      expect(gitRefExists(harness.cwd, ref(2))).toBe(true);
    });

    it("projects a stale revert the provider already finished without restoring files", async () => {
      const base = Date.now() - 30 * 60_000;
      const iso = (offsetMs: number) => new Date(base + offsetMs).toISOString();
      const harness = await createHarness();
      await seedCheckpoints(harness, {
        sessionStatus: "ready",
        completedAt: [iso(0), iso(60_000)],
      });
      await seedRevertActivity(harness, {
        revertRequestId: "cmd-recover-stale",
        status: "restoring-files",
        cwd: harness.cwd,
        createdAt: iso(120_000),
      });

      await Effect.runPromise(harness.reactor.recover());
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-stale",
        "files-not-restored",
      );

      // The agent already forgot turn 2, so the conversation must follow; the
      // checkout may hold newer work, so files are left alone.
      expect(activity.reason).toBe("restart");
      expect(activity.detail).toBe(
        "The agent forgot the discarded turns, but files may be only partly restored: Ryco stopped while restoring them too long ago to finish safely. Review them in Changes or with git before continuing.",
      );
      expect(await revertedEventCount(harness.engine)).toBe(1);
      expect(readme(harness.cwd)).toBe("v3\n");
      expect(harness.provider.rollbackConversation).not.toHaveBeenCalled();
      const thread = await waitForThread(
        harness.readModel,
        (entry) => entry.checkpoints.length === 1,
      );
      expect(thread.checkpoints.map((checkpoint) => checkpoint.checkpointTurnCount)).toEqual([1]);
    });

    it("does not revert again when only the final status was lost", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      await seedRevertActivity(harness, {
        revertRequestId: "cmd-recover-projected",
        status: "restoring-files",
        cwd: harness.cwd,
      });
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.revert.complete",
          commandId: CommandId.make("cmd-recover-projected-complete"),
          threadId: ThreadId.make("thread-1"),
          turnCount: 1,
          droppedTurnIds: [asTurnId("turn-2")],
          createdAt: new Date().toISOString(),
        }),
      );

      await Effect.runPromise(harness.reactor.recover());
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-projected",
        "interrupted",
      );

      expect(activity.detail).toContain("The conversation was reverted to checkpoint 1");
      expect(await revertedEventCount(harness.engine)).toBe(1);
      expect(readme(harness.cwd)).toBe("v3\n");
    });

    it("keeps recovering other threads when one thread's recovery fails", async () => {
      let detailReadsFail = false;
      const harness = await createHarness({
        wrapSnapshotQuery: (query) => ({
          ...query,
          getThreadDetailById: (threadId) =>
            detailReadsFail && threadId === ThreadId.make("thread-1")
              ? Effect.fail(
                  new PersistenceSqlError({
                    operation: "getThreadDetailById",
                    detail: "database is locked",
                  }),
                )
              : query.getThreadDetailById(threadId),
        }),
      });
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      await createNeighbour(harness, { worktreePath: "/tmp/ryco-unrelated-neighbour" });
      await seedRevertActivity(harness, {
        revertRequestId: "cmd-recover-broken",
        status: "restoring-files",
        cwd: harness.cwd,
      });
      await seedRevertActivity(harness, {
        threadId: ThreadId.make("thread-2"),
        revertRequestId: "cmd-recover-after-broken",
        status: "requested",
      });
      detailReadsFail = true;

      await Effect.runPromise(harness.reactor.recover());

      // thread-1 sorts first; its failure must not leave thread-2 pending.
      const failed = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-after-broken",
        "failed",
      );
      expect(failed.reason).toBe("restart");
      const broken = await waitForRevertStatus(harness.engine, "cmd-recover-broken", "interrupted");
      expect(broken.reason).toBe("restart");
      expect(readme(harness.cwd)).toBe("v3\n");
    });

    it("finishes a revert that stopped while restoring files", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      await seedRevertActivity(harness, {
        revertRequestId: "cmd-recover-restoring",
        status: "restoring-files",
        cwd: harness.cwd,
      });

      await Effect.runPromise(harness.reactor.recover());
      await waitForRevertStatus(harness.engine, "cmd-recover-restoring", "completed");

      expect(await hasReverted(harness.engine)).toBe(true);
      expect(readme(harness.cwd)).toBe("v2\n");
      expect(harness.provider.rollbackConversation).not.toHaveBeenCalled();
    });

    it("finishes a conversation-only revert without restoring files", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      await seedRevertActivity(harness, {
        revertRequestId: "cmd-recover-keep-files",
        status: "restoring-files",
        cwd: harness.cwd,
        restoreFiles: false,
      });

      await Effect.runPromise(harness.reactor.recover());
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-keep-files",
        "completed",
      );

      expect(activity.restoreFiles).toBe(false);
      expect(await hasReverted(harness.engine)).toBe(true);
      expect(readme(harness.cwd)).toBe("v3\n");
      expect(harness.provider.rollbackConversation).not.toHaveBeenCalled();
    });

    it("completes a conversation-only revert whose final status was lost", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      await seedRevertActivity(harness, {
        revertRequestId: "cmd-recover-keep-files-projected",
        status: "restoring-files",
        cwd: harness.cwd,
        restoreFiles: false,
      });
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.revert.complete",
          commandId: CommandId.make("cmd-recover-keep-files-projected-complete"),
          threadId: ThreadId.make("thread-1"),
          turnCount: 1,
          droppedTurnIds: [asTurnId("turn-2")],
          createdAt: new Date().toISOString(),
        }),
      );

      await Effect.runPromise(harness.reactor.recover());
      await waitForRevertStatus(harness.engine, "cmd-recover-keep-files-projected", "completed");

      expect(await revertedEventCount(harness.engine)).toBe(1);
      expect(readme(harness.cwd)).toBe("v3\n");
    });

    it("finishes a files-only revert that stopped while restoring files", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      await seedRevertActivity(harness, {
        revertRequestId: "cmd-recover-files",
        status: "restoring-files",
        cwd: harness.cwd,
        rollbackConversation: false,
      });

      await Effect.runPromise(harness.reactor.recover());
      const activity = await waitForRevertStatus(harness.engine, "cmd-recover-files", "completed");

      expect(activity.rollbackConversation).toBe(false);
      expect(readme(harness.cwd)).toBe("v2\n");
      expect(await hasReverted(harness.engine)).toBe(false);
      expect(harness.provider.rollbackConversation).not.toHaveBeenCalled();
      expect(gitRefExists(harness.cwd, ref(2))).toBe(true);
    });

    /** A first attempt that saved "before revert", then stopped with the checkout half restored. */
    async function seedInterruptedFilesRevert(
      harness: Awaited<ReturnType<typeof createHarness>>,
      revertRequestId: string,
    ) {
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      fs.writeFileSync(path.join(harness.cwd, "README.md"), "before revert\n", "utf8");
      // A commit of the checkout as it is, without touching the stash list.
      const original = runGit(harness.cwd, ["stash", "create"]).trim();
      runGit(harness.cwd, ["update-ref", rescueRef(revertRequestId), original]);
      // Half restored, or edited by the user after the crash.
      fs.writeFileSync(path.join(harness.cwd, "README.md"), "after the crash\n", "utf8");
      await seedRevertActivity(harness, {
        revertRequestId,
        status: "restoring-files",
        cwd: harness.cwd,
        rollbackConversation: false,
      });
    }

    it("puts back the checkout as recovery found it and keeps the first snapshot", async () => {
      const harness = await createHarness({ wrapCheckpointStore: partlyRestoringStore });
      await seedInterruptedFilesRevert(harness, "cmd-recover-files-rescue");

      await Effect.runPromise(harness.reactor.recover());
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-files-rescue",
        "failed",
      );

      // Edits made after the crash survive; the files from before the revert stay saved.
      expect(readme(harness.cwd)).toBe("after the crash\n");
      const snapshot = rescueRef("cmd-recover-files-rescue");
      expect(activity.detail).toBe(
        `Files may be only partly restored: git clean failed. Ryco put the files back as they were when it resumed the revert. Review them in Changes or with git before continuing. The files from before are kept in the git ref ${snapshot}.`,
      );
      expect(listRescueRefs(harness.cwd)).toEqual([snapshot]);
      expect(gitShowFileAtRef(harness.cwd, snapshot, "README.md")).toBe("before revert\n");
    });

    it("keeps and names both snapshots when recovery cannot put the files back either", async () => {
      const harness = await createHarness({ wrapCheckpointStore: unrecoverableStore });
      await seedInterruptedFilesRevert(harness, "cmd-recover-files-both");

      await Effect.runPromise(harness.reactor.recover());
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-files-both",
        "failed",
      );

      const first = rescueRef("cmd-recover-files-both");
      const second = rescueRef("cmd-recover-files-both", "recovery");
      expect(activity.detail).toContain(
        `The files from before the revert are kept in the git ref ${first}, and the files from before Ryco resumed it in ${second}.`,
      );
      expect(listRescueRefs(harness.cwd).toSorted()).toEqual([first, second].toSorted());
      expect(gitShowFileAtRef(harness.cwd, second, "README.md")).toBe("after the crash\n");
    });

    it("keeps the first snapshot when the target vanishes during recovery", async () => {
      const harness = await createHarness({
        wrapCheckpointStore: (store) => ({
          ...store,
          // The target stopped resolving between the plan and the restore.
          restoreCheckpoint: (input) =>
            isRescueRef(input.checkpointRef)
              ? store.restoreCheckpoint(input)
              : Effect.succeed(false),
        }),
      });
      await seedInterruptedFilesRevert(harness, "cmd-recover-files-vanished");

      await Effect.runPromise(harness.reactor.recover());
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-files-vanished",
        "failed",
      );

      const snapshot = rescueRef("cmd-recover-files-vanished");
      expect(activity.detail).toBe(
        `Files may be only partly restored: the files for checkpoint 1 are no longer available. Review them in Changes or with git before continuing. The files from before are kept in the git ref ${snapshot}.`,
      );
      expect(readme(harness.cwd)).toBe("after the crash\n");
      expect(listRescueRefs(harness.cwd)).toEqual([snapshot]);
    });

    it("says files may be partly restored when recovery fails before restoring", async () => {
      const harness = await createHarness({
        wrapCheckpointStore: (store) => ({
          ...store,
          hasCheckpointRef: (input) =>
            isRescueRef(input.checkpointRef)
              ? store.hasCheckpointRef(input)
              : Effect.fail(
                  new CheckpointInvariantError({
                    operation: "hasCheckpointRef",
                    detail: "git is locked",
                  }),
                ),
        }),
      });
      await seedInterruptedFilesRevert(harness, "cmd-recover-files-locked");

      await Effect.runPromise(harness.reactor.recover());
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-files-locked",
        "failed",
      );

      const snapshot = rescueRef("cmd-recover-files-locked");
      expect(activity.detail).toContain("Files may be only partly restored");
      expect(activity.detail).not.toContain("Nothing was changed");
      expect(activity.detail).toContain(
        `The files from before are kept in the git ref ${snapshot}.`,
      );
      expect(listRescueRefs(harness.cwd)).toEqual([snapshot]);
    });

    it("drops both snapshots once recovery restores the files", async () => {
      const harness = await createHarness();
      await seedInterruptedFilesRevert(harness, "cmd-recover-files-done");

      await Effect.runPromise(harness.reactor.recover());
      await waitForRevertStatus(harness.engine, "cmd-recover-files-done", "completed");

      expect(readme(harness.cwd)).toBe("v2\n");
      expect(listRescueRefs(harness.cwd)).toEqual([]);
    });

    it("names the first attempt's snapshot when recovery may not restore files any more", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      const snapshot = rescueRef("cmd-recover-files-busy");
      runGit(harness.cwd, ["update-ref", snapshot, "HEAD"]);
      fs.writeFileSync(path.join(harness.cwd, "README.md"), "half restored\n", "utf8");
      await seedRevertActivity(harness, {
        revertRequestId: "cmd-recover-files-busy",
        status: "restoring-files",
        cwd: harness.cwd,
        rollbackConversation: false,
      });
      // Another thread started working in the checkout meanwhile.
      await createNeighbour(harness, { worktreePath: null, running: true });

      await Effect.runPromise(harness.reactor.recover());
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-files-busy",
        "failed",
      );

      expect(activity.reason).toBe("shared-checkout");
      expect(activity.detail).toContain("Files may be only partly restored");
      expect(activity.detail).toContain(
        `The files from before are kept in the git ref ${snapshot}.`,
      );
      expect(readme(harness.cwd)).toBe("half restored\n");
      expect(listRescueRefs(harness.cwd)).toEqual([snapshot]);
    });

    it("leaves a stale files-only revert's files alone and names its snapshot", async () => {
      const base = Date.now() - 30 * 60_000;
      const iso = (offsetMs: number) => new Date(base + offsetMs).toISOString();
      const harness = await createHarness();
      await seedCheckpoints(harness, {
        sessionStatus: "ready",
        completedAt: [iso(0), iso(60_000)],
      });
      const snapshot = rescueRef("cmd-recover-files-stale");
      runGit(harness.cwd, ["update-ref", snapshot, "HEAD"]);
      fs.writeFileSync(path.join(harness.cwd, "README.md"), "half restored\n", "utf8");
      await seedRevertActivity(harness, {
        revertRequestId: "cmd-recover-files-stale",
        status: "restoring-files",
        cwd: harness.cwd,
        createdAt: iso(120_000),
        rollbackConversation: false,
      });

      await Effect.runPromise(harness.reactor.recover());
      const activity = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-files-stale",
        "interrupted",
      );

      expect(activity.reason).toBe("restart");
      expect(activity.rollbackConversation).toBe(false);
      expect(activity.detail).toBe(
        `Ryco stopped while restoring files from checkpoint 1 and did not finish, because that was too long ago to finish safely. The chat was not changed, but files may be only partly restored. Review them in Changes or with git before continuing. The files from before are kept in the git ref ${snapshot}.`,
      );
      expect(readme(harness.cwd)).toBe("half restored\n");
      expect(listRescueRefs(harness.cwd)).toEqual([snapshot]);
      expect(await hasReverted(harness.engine)).toBe(false);
    });

    it("terminalizes reverts that stopped before or during the provider rollback", async () => {
      const harness = await createHarness();
      await seedCheckpoints(harness, { sessionStatus: "ready" });
      await createNeighbour(harness, { worktreePath: "/tmp/ryco-unrelated-neighbour" });
      await seedRevertActivity(harness, {
        revertRequestId: "cmd-recover-rolling-back",
        status: "rolling-back",
        cwd: harness.cwd,
      });
      await seedRevertActivity(harness, {
        threadId: ThreadId.make("thread-2"),
        revertRequestId: "cmd-recover-requested",
        status: "requested",
      });

      await Effect.runPromise(harness.reactor.recover());

      const interrupted = await waitForRevertStatus(
        harness.engine,
        "cmd-recover-rolling-back",
        "interrupted",
      );
      expect(interrupted.reason).toBe("restart");
      expect(interrupted.detail).toContain("Revert to checkpoint 1 again to finish.");
      const failed = await waitForRevertStatus(harness.engine, "cmd-recover-requested", "failed");
      expect(failed.reason).toBe("restart");
      expect(failed.detail).toBe("Ryco restarted before this revert started. Nothing was changed.");
      expect(readme(harness.cwd)).toBe("v3\n");
      expect(await hasReverted(harness.engine)).toBe(false);
    });
  });
});

describe("keptFilesDetail", () => {
  const checkpoint = (...paths: ReadonlyArray<string>) => ({
    files: paths.map((filePath) => ({
      path: filePath,
      kind: "modified",
      additions: 1,
      deletions: 0,
    })),
  });

  it("names each kept file once, and at most three", () => {
    expect(keptFilesDetail([])).toBeUndefined();
    expect(keptFilesDetail([checkpoint()])).toBeUndefined();
    expect(keptFilesDetail([checkpoint("a.ts"), checkpoint("a.ts")])).toBe(
      "The removed turns' changes stay in a.ts.",
    );
    expect(keptFilesDetail([checkpoint("a.ts", "b.ts", "c.ts")])).toBe(
      "The removed turns' changes stay in a.ts, b.ts and c.ts.",
    );
    expect(keptFilesDetail([checkpoint("a.ts", "b.ts"), checkpoint("c.ts", "d.ts")])).toBe(
      "The removed turns' changes stay in a.ts, b.ts, c.ts and 1 more file.",
    );
    expect(keptFilesDetail([checkpoint("a.ts", "b.ts", "c.ts", "d.ts", "e.ts")])).toBe(
      "The removed turns' changes stay in a.ts, b.ts, c.ts and 2 more files.",
    );
  });
});
