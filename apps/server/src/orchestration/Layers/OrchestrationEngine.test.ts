import { makeStorageService } from "../../storage/StorageService.ts";
import { canonicalStoragePath, recordCreatedWorktree } from "../../storage/lifecycle.ts";
import { makeWorkspaceAccessPolicy } from "../../workspace/Layers/WorkspaceAccessPolicy.ts";
import { runProcess } from "../../processRunner.ts";
import type { ServerConfigShape } from "../../config.ts";
import { DEFAULT_SERVER_SETTINGS } from "@ryco/contracts";
import { storageLifecycleLock } from "../../storage/lifecycle.ts";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ApprovalRequestId, EventId, RuntimeSessionId } from "@ryco/contracts";
import {
  CheckpointRef,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
  WorktreeId,
  type ModelSelection,
  type OrchestrationCommand,
  type OrchestrationEvent,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@ryco/contracts";
import {
  Deferred,
  Effect,
  Layer,
  ManagedRuntime,
  Metric,
  Option,
  Queue,
  Semaphore,
  Stream,
} from "effect";
import { describe, expect, it } from "vite-plus/test";

import * as SqlClient from "effect/sql/SqlClient";
import {
  OrchestrationCommandAdmissionError,
  OrchestrationModelSwitchBlockedError,
} from "../Errors.ts";
import { PersistenceSqlError } from "../../persistence/Errors.ts";
import { makeCompletionReturnRepository } from "../../persistence/Layers/AgentControlCompletionReturns.ts";
import { buildDelegationReturnCommand } from "../../agentControl/completionReturnMessages.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../../persistence/Layers/OrchestrationCommandReceipts.ts";
import { OrchestrationEventStoreLive } from "../../persistence/Layers/OrchestrationEventStore.ts";
import {
  SqlitePersistenceMemory,
  makeSqlitePersistenceLive,
} from "../../persistence/Layers/Sqlite.ts";
import {
  OrchestrationEventStore,
  type OrchestrationEventStoreShape,
} from "../../persistence/Services/OrchestrationEventStore.ts";
import { ProjectAvatarStore } from "../../project/Services/ProjectAvatarStore.ts";
import { RepositoryIdentityResolverLive } from "../../project/Layers/RepositoryIdentityResolver.ts";
import { OrchestrationEngineLive } from "./OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "./ProjectionPipeline.ts";

const MockProjectAvatarStoreLive = Layer.succeed(ProjectAvatarStore, {
  write: () => Effect.die("ProjectAvatarStore.write not implemented in test"),
  read: () => Effect.succeed(null),
  remove: () => Effect.void,
});
import { OrchestrationProjectionSnapshotQueryLive } from "./ProjectionSnapshotQuery.ts";
import * as ThreadBackgroundLiveness from "../ThreadBackgroundLiveness.ts";
import * as ThreadSessionModelSelections from "../ThreadSessionModelSelections.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import {
  OrchestrationProjectionPipeline,
  type OrchestrationProjectionPipelineShape,
} from "../Services/ProjectionPipeline.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import { ServerConfig } from "../../config.ts";
import { threadSettlementInput } from "../threadSettlementInput.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { metricNames } from "../../observability/Metrics.ts";
import { hasMetricSnapshot } from "../../observability/testMetricSnapshots.ts";
import { describeStartupPhasesOverlapping } from "../../startupStallMonitor.ts";

const asProjectId = (value: string): ProjectId => ProjectId.make(value);
const asMessageId = (value: string): MessageId => MessageId.make(value);
const asTurnId = (value: string): TurnId => TurnId.make(value);
const asCheckpointRef = (value: string): CheckpointRef => CheckpointRef.make(value);

async function createOrchestrationSystem(databasePath?: string) {
  const ServerConfigLayer = ServerConfig.layerTest(process.cwd(), {
    prefix: "ryco-orchestration-engine-test-",
  });
  const orchestrationLayer = Layer.mergeAll(
    OrchestrationEngineLive.pipe(
      Layer.provide(OrchestrationProjectionSnapshotQueryLive),
      Layer.provide(ThreadBackgroundLiveness.layer),
      Layer.provide(OrchestrationProjectionPipelineLive),
    ),
    OrchestrationProjectionSnapshotQueryLive,
  ).pipe(
    // The same registry the engine reads (layers are memoized), so tests can feed it.
    Layer.provideMerge(ThreadBackgroundLiveness.layer),
    // What each session runs, as the provider command reactor would record it.
    Layer.provideMerge(ThreadSessionModelSelections.layer),
    Layer.provide(MockProjectAvatarStoreLive),
    Layer.provide(OrchestrationEventStoreLive),
    Layer.provide(OrchestrationCommandReceiptRepositoryLive),
    Layer.provide(RepositoryIdentityResolverLive),
    Layer.provideMerge(
      databasePath ? makeSqlitePersistenceLive(databasePath) : SqlitePersistenceMemory,
    ),
    Layer.provideMerge(ServerConfigLayer),
    Layer.provideMerge(NodeServices.layer),
  );
  const runtime = ManagedRuntime.make(orchestrationLayer);
  const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
  const snapshotQuery = await runtime.runPromise(Effect.service(ProjectionSnapshotQuery));
  return {
    engine,
    liveness: await runtime.runPromise(
      Effect.service(ThreadBackgroundLiveness.ThreadBackgroundLivenessService),
    ),
    sessionModelSelections: await runtime.runPromise(
      Effect.service(ThreadSessionModelSelections.ThreadSessionModelSelectionsService),
    ),
    sql: await runtime.runPromise(Effect.service(SqlClient.SqlClient)),
    readModel: () => runtime.runPromise(snapshotQuery.getSnapshot()),
    readShell: () => runtime.runPromise(snapshotQuery.getShellSnapshot()),
    readWindow: (threadId: ThreadId, activities: number) =>
      runtime.runPromise(
        snapshotQuery.getThreadWindow!({
          threadId,
          limits: { messages: 10, proposedPlans: 10, activities, checkpoints: 10 },
        }),
      ),
    // Before any dispatch after a (re)start, this is exactly the engine's bootstrap model.
    commandReadModel: () => runtime.runPromise(snapshotQuery.getCommandReadModel()),
    run: <A, E>(effect: Effect.Effect<A, E>) => runtime.runPromise(effect),
    dispose: () => runtime.dispose(),
  };
}

function now() {
  return new Date().toISOString();
}

describe("OrchestrationEngine", () => {
  it("attributes projection bootstrap and the read-model load as named startup phases", async () => {
    const inFlightPhaseNames = () =>
      describeStartupPhasesOverlapping(Date.now(), 0)
        .filter((phase) => phase.endsWith(", in flight)"))
        .map((phase) => phase.slice(0, phase.indexOf(" (")));
    let duringBootstrap: ReadonlyArray<string> = [];
    let duringReadModelLoad: ReadonlyArray<string> = [];
    const layer = OrchestrationEngineLive.pipe(
      Layer.provide(ThreadBackgroundLiveness.layer),
      Layer.provide(
        Layer.succeed(OrchestrationProjectionPipeline, {
          bootstrap: Effect.sync(() => {
            duringBootstrap = inFlightPhaseNames();
          }),
          projectEvent: () => Effect.void,
          projectEventInTransaction: () => Effect.succeed(Effect.void),
        } satisfies OrchestrationProjectionPipelineShape),
      ),
      Layer.provide(
        Layer.effect(
          ProjectionSnapshotQuery,
          Effect.gen(function* () {
            const snapshotQuery = yield* ProjectionSnapshotQuery;
            return {
              ...snapshotQuery,
              getCommandReadModel: () =>
                Effect.sync(() => {
                  duringReadModelLoad = inFlightPhaseNames();
                }).pipe(Effect.andThen(snapshotQuery.getCommandReadModel())),
            };
          }),
        ).pipe(Layer.provide(OrchestrationProjectionSnapshotQueryLive)),
      ),
      Layer.provide(ThreadBackgroundLiveness.layer),
      Layer.provide(MockProjectAvatarStoreLive),
      Layer.provide(OrchestrationEventStoreLive),
      Layer.provide(OrchestrationCommandReceiptRepositoryLive),
      Layer.provide(RepositoryIdentityResolverLive),
      Layer.provideMerge(SqlitePersistenceMemory),
      Layer.provideMerge(
        ServerConfig.layerTest(process.cwd(), { prefix: "ryco-orchestration-engine-test-" }),
      ),
      Layer.provideMerge(NodeServices.layer),
    );
    const runtime = ManagedRuntime.make(layer);
    try {
      await runtime.runPromise(Effect.service(OrchestrationEngineService));
      expect(duringBootstrap).toContain("orchestration.projection.bootstrap");
      expect(duringReadModelLoad).toContain("orchestration.read-model.load");
      expect(duringReadModelLoad).not.toContain("orchestration.projection.bootstrap");
    } finally {
      await runtime.dispose();
    }
  });

  it("refuses queued turn activation beneath a checkout claimed by cleanup", async () => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "ryco-storage-admission-")),
    );
    const checkout = path.join(root, "checkout");
    const nested = path.join(checkout, "src");
    await fs.mkdir(nested, { recursive: true });
    const system = await createOrchestrationSystem();
    const projectId = ProjectId.make("storage-project");
    const threadId = ThreadId.make("storage-thread");
    const createdAt = now();
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "fixture" };
    try {
      await system.run(
        system.engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("storage-project-create"),
          projectId,
          title: "Fixture",
          workspaceRoot: root,
          defaultModelSelection: modelSelection,
          createdAt,
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("storage-thread-create"),
          threadId,
          projectId,
          title: "Fixture",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "fixture",
          worktreePath: nested,
          createdAt,
        }),
      );
      // A cleanup claim holds the lock exclusively while it fences the checkout.
      const claimEntered = Effect.runSync(Deferred.make<void>());
      const claimDecided = Effect.runSync(Deferred.make<void>());
      const claim = system.run(
        storageLifecycleLock.withPermit(
          Deferred.succeed(claimEntered, undefined).pipe(
            Effect.andThen(Deferred.await(claimDecided)),
          ),
        ),
      );
      await system.run(Deferred.await(claimEntered));
      const activated = system.run(
        system.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("storage-turn-race"),
          threadId,
          message: {
            messageId: MessageId.make("storage-message"),
            role: "user",
            text: "fixture",
            attachments: [],
          },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdAt,
        }),
      );
      try {
        await system.run(
          system.sql`INSERT INTO storage_owned_entries (id, path, category, identity_json, created_at, state) VALUES ('fixture', ${checkout}, 'worktree', '{}', ${createdAt}, 'removing')`,
        );
      } finally {
        await system.run(Deferred.succeed(claimDecided, undefined));
        await claim;
      }
      await expect(activated).rejects.toThrow("Checkout cleanup is pending or complete");
      expect((await system.readShell()).threads[0]?.latestTurn).toBeNull();
      await expect(
        system.run(
          system.engine.dispatch({
            type: "thread.meta.update",
            commandId: CommandId.make("storage-meta-race"),
            threadId,
            worktreePath: nested,
          }),
        ),
      ).rejects.toThrow("Checkout cleanup is pending or complete");
    } finally {
      await system.dispose();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("refuses a turn in a chat whose folder is moving, retryably, until the move settles", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ryco-chat-move-")));
    const chat = path.join(root, "chats", "2026-10-08-plan-0a1b2c3d");
    await fs.mkdir(chat, { recursive: true });
    const system = await createOrchestrationSystem();
    const projectId = ProjectId.make("chat-move-project");
    const threadId = ThreadId.make("chat-move-thread");
    const createdAt = now();
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "fixture" };
    const turnStart: OrchestrationCommand = {
      type: "thread.turn.start",
      commandId: CommandId.make("chat-move-turn"),
      threadId,
      message: {
        messageId: MessageId.make("chat-move-message"),
        role: "user",
        text: "fixture",
        attachments: [],
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      createdAt,
    };
    try {
      await system.run(
        system.engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("chat-move-project-create"),
          projectId,
          kind: "chat",
          title: "Plan",
          workspaceRoot: chat,
          defaultModelSelection: modelSelection,
          createdAt,
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("chat-move-thread-create"),
          threadId,
          projectId,
          title: "Plan",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdAt,
        }),
      );
      await system.run(
        system.sql`INSERT INTO project_relocations (relocation_id, project_id, source_path, destination_path, strategy, state, destination_created, error, created_at, updated_at)
          VALUES ('relocation-fixture', ${projectId}, ${chat}, ${path.join(root, "plan")}, 'rename', 'pending', 0, NULL, ${createdAt}, ${createdAt})`,
      );

      const refused = await system.run(Effect.flip(system.engine.dispatch(turnStart)));
      expect(refused).toBeInstanceOf(OrchestrationCommandAdmissionError);
      expect(refused.message).toBe(
        "This chat is being moved into a project. Try again in a moment.",
      );
      expect((await system.readShell()).threads[0]?.latestTurn).toBeNull();

      // No receipt was rejected: the same command goes through once the move settles.
      await system.run(
        system.sql`UPDATE project_relocations SET state = 'failed' WHERE relocation_id = 'relocation-fixture'`,
      );
      await system.run(system.engine.dispatch(turnStart));
      expect((await system.readShell()).threads[0]?.latestUserMessageAt).not.toBeNull();
    } finally {
      await system.dispose();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("protects an accepted archived turn before a paused reactor makes it visible in the shell", async () => {
    const root = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), "ryco-storage-pending-")),
    );
    const repo = path.join(root, "repository");
    const checkout = path.join(root, "checkout");
    await fs.mkdir(repo);
    const git = (cwd: string, args: readonly string[]) =>
      runProcess("git", args, {
        cwd,
        timeoutMs: 10_000,
        maxBufferBytes: 256 * 1024,
        env: {
          ...process.env,
          GIT_CONFIG_GLOBAL: path.join(root, "empty-config"),
          GIT_CONFIG_NOSYSTEM: "1",
        },
      });
    await git(repo, ["init", "--initial-branch=main"]);
    await git(repo, ["config", "user.name", "Fixture"]);
    await git(repo, ["config", "user.email", "fixture@example.invalid"]);
    await fs.writeFile(path.join(repo, "tracked.txt"), "fixture");
    await git(repo, ["add", "tracked.txt"]);
    await git(repo, ["commit", "-m", "fixture"]);
    await git(repo, ["worktree", "add", "-b", "fixture", checkout]);
    // No ProviderCommandReactor is started: accepted intent remains durably queued.
    const system = await createOrchestrationSystem();
    const projectId = ProjectId.make("pending-project");
    const threadId = ThreadId.make("pending-thread");
    const createdAt = now();
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "fixture" };
    try {
      await system.run(
        system.engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("pending-project-create"),
          projectId,
          title: "Fixture",
          workspaceRoot: repo,
          defaultModelSelection: modelSelection,
          createdAt,
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("pending-thread-create"),
          threadId,
          projectId,
          title: "Fixture",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "fixture",
          worktreePath: checkout,
          createdAt,
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("pending-initial-message"),
          threadId,
          message: {
            messageId: MessageId.make("initial-message"),
            role: "user",
            text: "completed fixture history",
            attachments: [],
          },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdAt,
        }),
      );
      // Simulate the already-finished historical intent, before the delayed new acceptance.
      await system.run(
        system.sql`DELETE FROM projection_turns WHERE thread_id = ${threadId} AND state = 'pending'`,
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.archive",
          commandId: CommandId.make("pending-thread-archive"),
          threadId,
        }),
      );
      await system.run(recordCreatedWorktree(system.sql, repo, checkout));
      const policy = await Effect.runPromise(
        makeWorkspaceAccessPolicy(undefined).pipe(Effect.provide(NodeServices.layer)),
      );
      let removals = 0;
      const storage = makeStorageService({
        sql: system.sql,
        config: {
          stateDir: root,
          dbPath: path.join(root, "node.db"),
          attachmentsDir: path.join(root, "attachments"),
          taskFilesDir: path.join(root, "task-files"),
          logsDir: path.join(root, "logs"),
        } as ServerConfigShape,
        providerProtection: { resolve: () => [] },
        settings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        snapshots: {
          getShellSnapshot: () => Effect.tryPromise(() => system.readShell()) as never,
          getSnapshotSequence: () =>
            Effect.tryPromise(async () => ({
              snapshotSequence: (await system.readShell()).snapshotSequence,
            })) as never,
        },
        providers: { listBindings: () => Effect.succeed([]) },
        terminals: { listDiagnostics: Effect.succeed([]) },
        policy,
        git: {
          listWorktreePaths: () => Effect.succeed([repo, checkout]),
          removeWorktree: () =>
            Effect.sync(() => {
              removals++;
            }),
        },
      });
      const entry = (await system.run(storage.scan())).entries.find(
        (item) => item.path === checkout,
      )!;
      expect(entry.eligible).toBe(true);
      const preview = await system.run(storage.preview("fixture-owner", [entry.id]));
      await system.run(
        system.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("pending-turn-accept"),
          threadId,
          message: {
            messageId: MessageId.make("pending-message"),
            role: "user",
            text: "resume archived work",
            attachments: [],
          },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdAt,
        }),
      );
      const shellThread = (await system.readShell()).threads.find(
        (thread) => thread.id === threadId,
      )!;
      expect(shellThread.archivedAt).not.toBeNull();
      expect(shellThread.latestTurn).toBeNull();
      expect(
        await system.run(
          system.sql`SELECT thread_id FROM projection_turns WHERE state = 'pending'`,
        ),
      ).toHaveLength(1);
      const result = await system.run(storage.execute("fixture-owner", preview.token));
      expect(result.results[0]?.status).toBe("protected");
      expect(result.results[0]?.detail).toContain("accepted turn start");
      expect(removals).toBe(0);
      expect(await fs.readFile(path.join(checkout, "tracked.txt"), "utf8")).toBe("fixture");
    } finally {
      await system.dispose();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("rolls back rejected admission, keeps its receipt retryable and skips admission for accepted retries", async () => {
    const system = await createOrchestrationSystem();
    try {
      const sql = system.sql;
      await system.run(sql`CREATE TABLE synthetic_admission (marker TEXT)`);
      let allowed = false,
        admissions = 0;
      const admission = {
        admit: <A, E>(commit: Effect.Effect<A, E>) =>
          sql
            .withTransaction(
              Effect.gen(function* () {
                admissions++;
                yield* sql`INSERT INTO synthetic_admission VALUES ('binding')`;
                if (!allowed)
                  return yield* new OrchestrationCommandAdmissionError({
                    detail: "Synthetic admission changed",
                  });
                return yield* commit;
              }),
            )
            .pipe(
              Effect.catchTag("SqlError", () =>
                Effect.fail(
                  new OrchestrationCommandAdmissionError({
                    detail: "Synthetic transaction failed",
                  }),
                ),
              ),
            ),
      };
      const command = {
        type: "project.create" as const,
        commandId: CommandId.make("admission-command"),
        projectId: ProjectId.make("admission-project"),
        title: "Synthetic admission",
        workspaceRoot: "/synthetic/project",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "fixture-model",
        },
        createdAt: now(),
      };
      expect((await system.run(Effect.exit(system.engine.dispatch(command, admission))))._tag).toBe(
        "Failure",
      );
      expect(await system.run(sql`SELECT * FROM synthetic_admission`)).toHaveLength(0);
      expect((await system.readModel()).projects).toHaveLength(0);
      allowed = true;
      const accepted = await system.run(system.engine.dispatch(command, admission));
      expect(await system.run(sql`SELECT * FROM synthetic_admission`)).toHaveLength(1);
      expect((await system.readModel()).projects).toHaveLength(1);
      allowed = false;
      expect(await system.run(system.engine.dispatch(command, admission))).toEqual(accepted);
      expect(admissions).toBe(2);
      expect(await system.run(sql`SELECT * FROM synthetic_admission`)).toHaveLength(1);
    } finally {
      await system.dispose();
    }
  });

  it("exposes its in-memory command read model, matching the SQL one at boot", async () => {
    const system = await createOrchestrationSystem();
    try {
      const getReadModel = system.engine.getReadModel;
      expect(getReadModel).toBeDefined();
      if (getReadModel === undefined) return;
      // Before any dispatch the engine holds exactly its SQL bootstrap model.
      expect(await system.run(getReadModel())).toEqual(await system.commandReadModel());
      const createdAt = now();
      await system.run(
        system.engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("read-model-project-create"),
          projectId: asProjectId("read-model-project"),
          title: "Read model",
          workspaceRoot: "/tmp/ryco-read-model",
          defaultModelSelection: null,
          createdAt,
        }),
      );
      // Committed commands advance it synchronously; no SQL hydration involved.
      const model = await system.run(getReadModel());
      expect(model.projects.map((project) => project.id)).toContain("read-model-project");
      expect(model.snapshotSequence).toBeGreaterThan(0);
    } finally {
      await system.dispose();
    }
  });

  it("hydrates delegated lineage from SQL after closing and reopening the database", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-lineage-restart-"));
    const database = path.join(directory, "state.sqlite");
    const projectId = ProjectId.make("lineage-project");
    const parentId = ThreadId.make("lineage-parent");
    const childId = ThreadId.make("lineage-child");
    const grandchildId = ThreadId.make("lineage-grandchild");
    const createdAt = now();
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" };
    const threadFields = (threadId: ThreadId) => ({
      commandId: CommandId.make(`create-${threadId}`),
      threadId,
      projectId,
      title: `Thread ${threadId}`,
      modelSelection,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: "full-access" as const,
      branch: null,
      worktreePath: null,
      createdAt,
    });
    let system = await createOrchestrationSystem(database);
    try {
      await system.run(
        system.engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("lineage-project-create"),
          projectId,
          title: "Lineage",
          workspaceRoot: directory,
          defaultModelSelection: modelSelection,
          createdAt,
        }),
      );
      await system.run(
        system.engine.dispatch({ type: "thread.create", ...threadFields(parentId) }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.delegated.create",
          ...threadFields(childId),
          parentThreadId: parentId,
        }),
      );
      await system.dispose();

      system = await createOrchestrationSystem(database);
      await system.run(
        system.engine.dispatch({
          type: "thread.delegated.create",
          ...threadFields(grandchildId),
          parentThreadId: childId,
        }),
      );
      const rows = await system.run(
        system.sql<{ readonly payload: string }>`
          SELECT payload_json AS "payload"
          FROM orchestration_events
          WHERE event_type = 'thread.created' AND stream_id = ${grandchildId}
        `,
      );
      expect(rows).toHaveLength(1);
      expect(JSON.parse(rows[0]!.payload).lineage).toEqual({
        parentThreadId: childId,
        rootThreadId: parentId,
        relationship: "delegated",
      });
      const shell = await system.readShell();
      expect(shell.threads.find((thread) => thread.id === grandchildId)?.lineage).toEqual({
        parentThreadId: childId,
        rootThreadId: parentId,
        relationship: "delegated",
      });
    } finally {
      await system.dispose();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("restores durable approval claims after closing and reopening the database", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-approval-restart-"));
    const database = path.join(directory, "state.sqlite");
    const projectId = ProjectId.make("approval-project");
    const threadId = ThreadId.make("approval-thread");
    const runtimeSessionId = RuntimeSessionId.make("approval-runtime");
    const createdAt = now();
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" };
    const command = {
      type: "thread.approval.respond" as const,
      commandId: CommandId.make("claim-before-restart"),
      threadId,
      requestId: ApprovalRequestId.make("provider-request"),
      decision: "accept" as const,
      createdAt,
      approvalIdentity: {
        requestEventId: EventId.make("callback-before-restart"),
        runtimeSessionId,
      },
    };
    let system = await createOrchestrationSystem(database);
    try {
      await system.run(
        system.engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("approval-project-create"),
          projectId,
          title: "Approval",
          workspaceRoot: directory,
          defaultModelSelection: modelSelection,
          createdAt,
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("approval-thread-create"),
          threadId,
          projectId,
          title: "Approval",
          modelSelection,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "approval-required",
          branch: null,
          worktreePath: null,
          createdAt,
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.session.set",
          commandId: CommandId.make("approval-session"),
          threadId,
          session: {
            threadId,
            status: "running",
            providerName: "codex",
            runtimeSessionId,
            runtimeMode: "approval-required",
            activeTurnId: null,
            lastError: null,
            updatedAt: createdAt,
          },
          createdAt,
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.activity.append",
          commandId: CommandId.make("approval-open"),
          threadId,
          activity: {
            id: command.approvalIdentity.requestEventId,
            kind: "approval.requested",
            tone: "approval",
            summary: "Approval",
            turnId: null,
            payload: { requestId: command.requestId, requestKind: "command", runtimeSessionId },
            createdAt,
          },
          createdAt,
        }),
      );
      const receipt = await system.run(system.engine.dispatch(command));
      await system.dispose();
      system = await createOrchestrationSystem(database);
      expect(await system.run(system.engine.dispatch(command))).toEqual(receipt);
      await expect(
        system.run(
          system.engine.dispatch({
            ...command,
            commandId: CommandId.make("claim-after-restart"),
            decision: "decline",
          }),
        ),
      ).rejects.toThrow("already submitted");
    } finally {
      await system.dispose();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    "restores durable question claims after closing and reopening the database (optional=%s)",
    async (nonBlocking) => {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-question-restart-"));
      const database = path.join(directory, "state.sqlite");
      const projectId = ProjectId.make("approval-project");
      const threadId = ThreadId.make("approval-thread");
      const runtimeSessionId = RuntimeSessionId.make("approval-runtime");
      const createdAt = now();
      const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" };
      const command = {
        type: "thread.user-input.respond" as const,
        commandId: CommandId.make("claim-before-restart"),
        threadId,
        requestId: ApprovalRequestId.make("provider-request"),
        answers: { answer: "Yes" },
        createdAt,
        userInputIdentity: {
          requestEventId: EventId.make("callback-before-restart"),
          runtimeSessionId,
        },
      };
      let system = await createOrchestrationSystem(database);
      try {
        await system.run(
          system.engine.dispatch({
            type: "project.create",
            commandId: CommandId.make("approval-project-create"),
            projectId,
            title: "Approval",
            workspaceRoot: directory,
            defaultModelSelection: modelSelection,
            createdAt,
          }),
        );
        await system.run(
          system.engine.dispatch({
            type: "thread.create",
            commandId: CommandId.make("approval-thread-create"),
            threadId,
            projectId,
            title: "Approval",
            modelSelection,
            interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
            runtimeMode: "approval-required",
            branch: null,
            worktreePath: null,
            createdAt,
          }),
        );
        await system.run(
          system.engine.dispatch({
            type: "thread.session.set",
            commandId: CommandId.make("approval-session"),
            threadId,
            session: {
              threadId,
              status: "running",
              providerName: "codex",
              runtimeSessionId,
              runtimeMode: "approval-required",
              activeTurnId: null,
              lastError: null,
              updatedAt: createdAt,
            },
            createdAt,
          }),
        );
        await system.run(
          system.engine.dispatch({
            type: "thread.activity.append",
            commandId: CommandId.make("approval-open"),
            threadId,
            activity: {
              id: command.userInputIdentity.requestEventId,
              kind: "user-input.requested",
              tone: "approval",
              summary: "Approval",
              turnId: null,
              payload: {
                requestId: command.requestId,
                requestKind: "command",
                runtimeSessionId,
                nonBlocking,
              },
              createdAt,
            },
            createdAt,
          }),
        );
        expect(
          (await system.readShell()).threads.find((thread) => thread.id === threadId)
            ?.hasPendingUserInput,
        ).toBe(!nonBlocking);
        const receipt = await system.run(system.engine.dispatch(command));
        await system.dispose();
        system = await createOrchestrationSystem(database);
        expect(
          (await system.readShell()).threads.find((thread) => thread.id === threadId)
            ?.hasPendingUserInput,
        ).toBe(!nonBlocking);
        expect(await system.run(system.engine.dispatch(command))).toEqual(receipt);
        await expect(
          system.run(
            system.engine.dispatch({
              ...command,
              commandId: CommandId.make("claim-after-restart"),
              answers: { answer: "No" },
            }),
          ),
        ).rejects.toThrow("already submitted");
      } finally {
        await system.dispose();
        await fs.rm(directory, { recursive: true, force: true });
      }
    },
  );

  it("answers an optional question after its turn with one new message and refuses a second answer", async () => {
    const system = await createOrchestrationSystem();
    const projectId = ProjectId.make("late-answer-project");
    const threadId = ThreadId.make("late-answer-thread");
    const runtimeSessionId = RuntimeSessionId.make("late-answer-runtime");
    const createdAt = now();
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" };
    const question = (id: string, nonBlocking: boolean) => ({
      type: "thread.activity.append" as const,
      commandId: CommandId.make(`open:${id}`),
      threadId,
      activity: {
        id: EventId.make(`asked:${id}`),
        kind: "user-input.requested",
        tone: "info" as const,
        summary: "Optional question",
        turnId: asTurnId("ended-turn"),
        payload: {
          requestId: id,
          runtimeSessionId,
          ...(nonBlocking ? { nonBlocking: true, itemId: "item-1" } : {}),
          questions: [{ id: "0", header: "Audience", question: "Audience?", options: [] }],
        },
        createdAt,
      },
      createdAt,
    });
    const answer = (id: string, attempt: string) => ({
      type: "thread.turn.start" as const,
      commandId: CommandId.make(`answer:${attempt}`),
      threadId,
      message: {
        messageId: asMessageId(`answer-message:${attempt}`),
        role: "user" as const,
        text: "Reply to your optional questions (item item-1, turn ended-turn):\n\nAudience?\nAnswer: Engineers",
        attachments: [],
      },
      modelSelection,
      runtimeMode: "full-access" as const,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      optionalAnswer: {
        requestId: ApprovalRequestId.make(id),
        userInputIdentity: { requestEventId: EventId.make(`asked:${id}`), runtimeSessionId },
        answers: { "0": "Engineers" },
      },
      createdAt,
    });
    try {
      await system.run(
        system.engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("late-answer-project-create"),
          projectId,
          title: "Late answer",
          workspaceRoot: process.cwd(),
          defaultModelSelection: modelSelection,
          createdAt,
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("late-answer-thread-create"),
          threadId,
          projectId,
          title: "Late answer",
          modelSelection,
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "full-access",
          branch: null,
          worktreePath: null,
          createdAt,
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.session.set",
          commandId: CommandId.make("late-answer-session"),
          threadId,
          session: {
            threadId,
            status: "ready",
            providerName: "codex",
            runtimeSessionId,
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: createdAt,
          },
          createdAt,
        }),
      );
      await system.run(system.engine.dispatch(question("optional:late", true)));
      await system.run(system.engine.dispatch(question("blocking", false)));
      for (const index of [1, 2, 3]) {
        await system.run(
          system.engine.dispatch({
            type: "thread.activity.append",
            commandId: CommandId.make(`later-work:${index}`),
            threadId,
            activity: {
              id: EventId.make(`later-work:${index}`),
              kind: "tool.completed",
              tone: "tool",
              summary: "Ran a command",
              turnId: asTurnId("ended-turn"),
              payload: {},
              // Provider-ordered, after the questions' orchestration sequence.
              sequence: 1_000 + index,
              createdAt,
            },
            createdAt,
          }),
        );
      }
      // However much the agent did since, every window brings the open questions along.
      const windowIds = (await system.readWindow(threadId, 2)).thread.activities.map(
        (activity) => activity.id,
      );
      expect(windowIds).toEqual([
        "asked:optional:late",
        "asked:blocking",
        "later-work:2",
        "later-work:3",
      ]);

      await system.run(system.engine.dispatch(answer("optional:late", "first")));
      const thread = (await system.readModel()).threads.find((entry) => entry.id === threadId)!;
      expect(thread.messages.map((message) => message.id)).toEqual(["answer-message:first"]);
      expect(
        thread.activities.find(
          (activity) =>
            activity.kind === "user-input.resolved" &&
            (activity.payload as { requestId?: string }).requestId === "optional:late",
        )?.payload,
      ).toMatchObject({ answers: { "0": "Engineers" }, runtimeSessionId });
      const rows = await system.run(
        system.sql<{ requestId: string; isPending: number; responseState: string | null }>`
          SELECT request_id AS "requestId", is_pending AS "isPending", response_state AS "responseState"
          FROM projection_thread_user_input_requests WHERE thread_id = ${threadId}
          ORDER BY request_id`,
      );
      expect(rows).toEqual([
        { requestId: "blocking", isPending: 1, responseState: null },
        { requestId: "optional:late", isPending: 0, responseState: "settled" },
      ]);

      // Another client's answer, or the same one sent twice, finds it answered: nothing is sent.
      await expect(
        system.run(system.engine.dispatch(answer("optional:late", "second"))),
      ).rejects.toThrow("already answered");
      await expect(
        system.run(system.engine.dispatch(answer("blocking", "blocking"))),
      ).rejects.toThrow("Only an optional question");
      const after = (await system.readModel()).threads.find((entry) => entry.id === threadId)!;
      expect(after.messages.map((message) => message.id)).toEqual(["answer-message:first"]);
      // Answered, it no longer rides along.
      expect(
        (await system.readWindow(threadId, 1)).thread.activities.map((activity) => activity.id),
      ).toEqual(["asked:blocking", "later-work:3"]);
    } finally {
      await system.dispose();
    }
  });

  it("bootstraps command handling from persisted projections without reading the full snapshot", async () => {
    let nextSequence = 8;
    let signalAppend!: () => void;
    let releaseAppend!: () => void;
    const appendEntered = new Promise<void>((resolve) => {
      signalAppend = resolve;
    });
    const appendReleased = new Promise<void>((resolve) => {
      releaseAppend = resolve;
    });
    const eventStore: OrchestrationEventStoreShape = {
      append: (event) =>
        Effect.promise(() => {
          signalAppend();
          return appendReleased;
        }).pipe(
          Effect.andThen(
            Effect.sync(() => {
              const savedEvent = {
                ...event,
                sequence: nextSequence,
              } as OrchestrationEvent;
              nextSequence += 1;
              return savedEvent;
            }),
          ),
        ),
      readFromSequence: () => Stream.empty,
      readThroughSequence: () => Stream.empty,
      latestSequence: Effect.succeed(7),
      readPage: (sequenceExclusive) =>
        Effect.succeed({
          events: [],
          nextSequence: sequenceExclusive,
          hasMore: false,
        }),
      readAll: () =>
        Stream.fail(
          new PersistenceSqlError({
            operation: "test.readAll",
            detail: "historical replay should not be used during bootstrap",
          }),
        ),
      hasEventAfter: () => Effect.succeed(false),
      readStreamEventsPage: (input) =>
        Effect.succeed({
          events: [],
          nextSequence: input.fromSequenceExclusive,
          hasMore: false,
        }),
    };

    const projectionSnapshot = {
      snapshotSequence: 7,
      updatedAt: "2026-03-03T00:00:04.000Z",
      projects: [
        {
          id: asProjectId("project-bootstrap"),
          title: "Bootstrap Project",
          workspaceRoot: "/tmp/project-bootstrap",
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5-codex",
          },
          scripts: [],
          createdAt: "2026-03-03T00:00:00.000Z",
          updatedAt: "2026-03-03T00:00:01.000Z",
          deletedAt: null,
        },
      ],
      threads: [
        {
          id: ThreadId.make("thread-bootstrap"),
          projectId: asProjectId("project-bootstrap"),
          title: "Bootstrap Thread",
          modelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5-codex",
          },
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "full-access" as const,
          branch: null,
          worktreePath: null,
          latestTurn: null,
          createdAt: "2026-03-03T00:00:02.000Z",
          updatedAt: "2026-03-03T00:00:03.000Z",
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          deletedAt: null,
          messages: [],
          proposedPlans: [],
          activities: [],
          checkpoints: [],
          session: null,
        },
      ],
    };
    const commandReadModel = {
      ...projectionSnapshot,
      threads: projectionSnapshot.threads.map((thread) => ({
        ...thread,
        messages: [],
        proposedPlans: [],
        activities: [],
        checkpoints: [],
      })),
    };
    let fullSnapshotReadCount = 0;

    const layer = OrchestrationEngineLive.pipe(
      Layer.provide(
        Layer.succeed(ProjectionSnapshotQuery, {
          getCommandReadModel: () => Effect.succeed(commandReadModel),
          getSnapshot: () =>
            Effect.sync(() => {
              fullSnapshotReadCount += 1;
              return projectionSnapshot;
            }),
          getShellSnapshot: () =>
            Effect.succeed({
              snapshotSequence: projectionSnapshot.snapshotSequence,
              projects: [],
              threads: [],
              updatedAt: projectionSnapshot.updatedAt,
            }),
          getSnapshotSequence: () =>
            Effect.succeed({ snapshotSequence: projectionSnapshot.snapshotSequence }),
          getCounts: () => Effect.succeed({ projectCount: 1, threadCount: 1 }),
          getActiveProjectByWorkspaceRoot: () => Effect.succeed(Option.none()),
          getProjectShellById: () => Effect.succeed(Option.none()),
          getFirstActiveThreadIdByProjectId: () => Effect.succeed(Option.none()),
          getThreadCheckpointContext: () => Effect.succeed(Option.none()),
          getThreadShellById: () => Effect.succeed(Option.none()),
          getThreadDetailById: () => Effect.succeed(Option.none()),
          searchThreadMessages: () => Effect.succeed([]),
        }),
      ),
      Layer.provide(
        Layer.succeed(OrchestrationProjectionPipeline, {
          bootstrap: Effect.void,
          projectEvent: () => Effect.void,
          projectEventInTransaction: () => Effect.succeed(Effect.void),
        } satisfies OrchestrationProjectionPipelineShape),
      ),
      Layer.provide(Layer.succeed(OrchestrationEventStore, eventStore)),
      Layer.provide(OrchestrationCommandReceiptRepositoryLive),
      Layer.provide(SqlitePersistenceMemory),
    );

    const runtime = ManagedRuntime.make(layer);

    const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
    const workspace = {
      threadId: "thread-bootstrap",
      cwd: "/tmp/project-bootstrap",
      worktreePath: null,
    };
    const beforeUpdate = engine.captureThreadWorkspace!(workspace)!;
    expect(beforeUpdate()).toBe(true);
    const dispatching = runtime.runPromise(
      engine.dispatch({
        type: "thread.meta.update",
        commandId: CommandId.make("cmd-bootstrap-thread-update"),
        threadId: ThreadId.make("thread-bootstrap"),
        title: "Updated Bootstrap Thread",
      }),
    );

    await appendEntered;
    expect(beforeUpdate()).toBe(false);
    expect(engine.captureThreadWorkspace!(workspace)).toBeUndefined();
    releaseAppend();
    const result = await dispatching;
    expect(beforeUpdate()).toBe(false);
    expect(engine.captureThreadWorkspace!(workspace)!()).toBe(true);
    expect(
      engine.captureThreadWorkspace!({ ...workspace, cwd: "/synthetic/stale" }),
    ).toBeUndefined();
    expect(result.sequence).toBe(8);
    expect(fullSnapshotReadCount).toBe(0);

    await runtime.dispose();
  });

  it("dispatches worktree title metadata updates", async () => {
    const createdAt = now();
    const changedAt = now();
    const system = await createOrchestrationSystem();
    const { engine } = system;
    const projectId = asProjectId("project-worktree-title");
    const worktreeId = WorktreeId.make("worktree-title");

    try {
      await system.run(
        engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("cmd-worktree-title-project-create"),
          projectId,
          title: "Worktree Title Project",
          workspaceRoot: "/tmp/project-worktree-title",
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5-codex",
          },
          createdAt,
        }),
      );

      await system.run(
        engine.dispatch({
          type: "worktree.create",
          commandId: CommandId.make("cmd-worktree-title-create"),
          worktreeId,
          projectId,
          branch: "feature/title",
          worktreePath: "/tmp/project-worktree-title-feature",
          origin: "branch",
          prNumber: null,
          issueNumber: null,
          prTitle: null,
          issueTitle: null,
          createdAt,
        }),
      );

      await system.run(
        engine.dispatch({
          type: "worktree.meta.update",
          commandId: CommandId.make("cmd-worktree-title-update"),
          worktreeId,
          title: "Renamed Worktree",
          branch: "feature/renamed",
          changedAt,
        }),
      );

      const readModel = await system.readModel();
      expect(
        readModel.worktrees?.find((worktree) => worktree.worktreeId === worktreeId)?.title,
      ).toBe("Renamed Worktree");
      expect(
        readModel.worktrees?.find((worktree) => worktree.worktreeId === worktreeId)?.branch,
      ).toBe("feature/renamed");
    } finally {
      await system.dispose();
    }
  });

  it("dispatches worktree create with Jira work item metadata", async () => {
    const createdAt = now();
    const system = await createOrchestrationSystem();
    const { engine } = system;
    const projectId = asProjectId("project-jira-worktree");
    const worktreeId = WorktreeId.make("worktree-jira-kan-4");

    try {
      await system.run(
        engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("cmd-jira-worktree-project-create"),
          projectId,
          title: "Jira Worktree Project",
          workspaceRoot: "/tmp/project-jira-worktree",
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5-codex",
          },
          createdAt,
        }),
      );

      await system.run(
        engine.dispatch({
          type: "worktree.create",
          commandId: CommandId.make("cmd-jira-worktree-create"),
          worktreeId,
          projectId,
          branch: "KAN-4-super-toll",
          worktreePath: "/tmp/project-jira-worktree/KAN-4-super-toll",
          origin: "issue",
          prNumber: null,
          issueNumber: null,
          prTitle: null,
          issueTitle: null,
          workItemProvider: "jira",
          workItemKey: "KAN-4",
          workItemTitle: "SUPER TOLL",
          workItemState: "open",
          workItemStateName: "Next to come",
          workItemUrl: "https://ryco-app.atlassian.net/browse/KAN-4",
          createdAt,
        }),
      );

      const readModel = await system.readModel();
      const worktree = readModel.worktrees?.find((entry) => entry.worktreeId === worktreeId);
      expect(worktree?.workItemProvider).toBe("jira");
      expect(worktree?.workItemKey).toBe("KAN-4");
      expect(worktree?.workItemState).toBe("open");
      expect(worktree?.workItemStateName).toBe("Next to come");
    } finally {
      await system.dispose();
    }
  });

  it("persists deterministic read models for repeated snapshot reads", async () => {
    const createdAt = now();
    const system = await createOrchestrationSystem();
    const { engine } = system;

    await system.run(
      engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-1-create"),
        projectId: asProjectId("project-1"),
        title: "Project 1",
        workspaceRoot: "/tmp/project-1",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        createdAt,
      }),
    );
    await system.run(
      engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-1-create"),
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
        worktreePath: null,
        createdAt,
      }),
    );
    await system.run(
      engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-turn-start-1"),
        threadId: ThreadId.make("thread-1"),
        message: {
          messageId: asMessageId("msg-1"),
          role: "user",
          text: "hello",
          attachments: [],
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        createdAt,
      }),
    );

    const readModelA = await system.readModel();
    const readModelB = await system.readModel();
    expect(readModelB).toEqual(readModelA);
    await system.dispose();
  });

  it("archives and unarchives threads through orchestration commands", async () => {
    const system = await createOrchestrationSystem();
    const { engine } = system;
    const createdAt = now();

    await system.run(
      engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-archive-create"),
        projectId: asProjectId("project-archive"),
        title: "Project Archive",
        workspaceRoot: "/tmp/project-archive",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        createdAt,
      }),
    );
    await system.run(
      engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-archive-create"),
        threadId: ThreadId.make("thread-archive"),
        projectId: asProjectId("project-archive"),
        title: "Archive me",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "full-access",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );
    await system.run(
      engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-thread-archive-message"),
        threadId: ThreadId.make("thread-archive"),
        message: {
          messageId: MessageId.make("message-thread-archive"),
          role: "user",
          text: "archive-ready",
          attachments: [],
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "full-access",
        createdAt,
      }),
    );

    await system.run(
      engine.dispatch({
        type: "thread.archive",
        commandId: CommandId.make("cmd-thread-archive"),
        threadId: ThreadId.make("thread-archive"),
      }),
    );
    expect(
      (await system.readModel()).threads.find((thread) => thread.id === "thread-archive")
        ?.archivedAt,
    ).not.toBeNull();

    await system.run(
      engine.dispatch({
        type: "thread.unarchive",
        commandId: CommandId.make("cmd-thread-unarchive"),
        threadId: ThreadId.make("thread-archive"),
      }),
    );
    expect(
      (await system.readModel()).threads.find((thread) => thread.id === "thread-archive")
        ?.archivedAt,
    ).toBeNull();

    await system.dispose();
  });

  it("replays append-only events from sequence", async () => {
    const system = await createOrchestrationSystem();
    const { engine } = system;
    const createdAt = now();

    await system.run(
      engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-replay-create"),
        projectId: asProjectId("project-replay"),
        title: "Replay Project",
        workspaceRoot: "/tmp/project-replay",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        createdAt,
      }),
    );
    await system.run(
      engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-replay-create"),
        threadId: ThreadId.make("thread-replay"),
        projectId: asProjectId("project-replay"),
        title: "replay",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );
    await system.run(
      engine.dispatch({
        type: "thread.delete",
        commandId: CommandId.make("cmd-thread-replay-delete"),
        threadId: ThreadId.make("thread-replay"),
      }),
    );

    const events = await system.run(
      Stream.runCollect(engine.readEvents(0)).pipe(
        Effect.map((chunk): OrchestrationEvent[] => Array.from(chunk)),
      ),
    );
    expect(events.map((event) => event.type)).toEqual([
      "project.created",
      "thread.created",
      "thread.deleted",
    ]);
    await system.dispose();
  });

  it("streams persisted domain events in order", async () => {
    const system = await createOrchestrationSystem();
    const { engine } = system;
    const createdAt = now();

    await system.run(
      engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-stream-create"),
        projectId: asProjectId("project-stream"),
        title: "Stream Project",
        workspaceRoot: "/tmp/project-stream",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        createdAt,
      }),
    );

    const eventTypes: string[] = [];
    await system.run(
      Effect.gen(function* () {
        const eventQueue = yield* Queue.unbounded<OrchestrationEvent>();
        yield* Effect.forkScoped(
          Stream.take(engine.streamDomainEvents, 2).pipe(
            Stream.runForEach((event) => Queue.offer(eventQueue, event).pipe(Effect.asVoid)),
          ),
        );
        yield* Effect.sleep("10 millis");
        yield* engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd-stream-thread-create"),
          threadId: ThreadId.make("thread-stream"),
          projectId: asProjectId("project-stream"),
          title: "domain-stream",
          modelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5-codex",
          },
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "approval-required",
          branch: null,
          worktreePath: null,
          createdAt,
        });
        yield* engine.dispatch({
          type: "thread.meta.update",
          commandId: CommandId.make("cmd-stream-thread-update"),
          threadId: ThreadId.make("thread-stream"),
          title: "domain-stream-updated",
        });
        eventTypes.push((yield* Queue.take(eventQueue)).type);
        eventTypes.push((yield* Queue.take(eventQueue)).type);
      }).pipe(Effect.scoped),
    );

    expect(eventTypes).toEqual(["thread.created", "thread.meta-updated"]);
    await system.dispose();
  });

  it("records command ack duration using the first committed event type", async () => {
    const system = await createOrchestrationSystem();
    const { engine } = system;
    const createdAt = now();

    await system.run(
      engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-ack-create"),
        projectId: asProjectId("project-ack"),
        title: "Ack Project",
        workspaceRoot: "/tmp/project-ack",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        createdAt,
      }),
    );

    await system.run(
      engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-ack-create"),
        threadId: ThreadId.make("thread-ack"),
        projectId: asProjectId("project-ack"),
        title: "Ack Thread",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "full-access",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );

    const snapshots = await system.run(Metric.snapshot);
    expect(
      hasMetricSnapshot(snapshots, metricNames.orchestrationCommandAckDuration, {
        commandType: "thread.create",
        aggregateKind: "thread",
        ackEventType: "thread.created",
      }),
    ).toBe(true);

    await system.dispose();
  });

  it("records failed command dispatches as metric failures", async () => {
    const system = await createOrchestrationSystem();
    const { engine } = system;
    const createdAt = now();

    await expect(
      system.run(
        engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd-thread-missing-project"),
          threadId: ThreadId.make("thread-missing-project"),
          projectId: asProjectId("project-missing"),
          title: "Missing Project Thread",
          modelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5-codex",
          },
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "full-access",
          branch: null,
          worktreePath: null,
          createdAt,
        }),
      ),
    ).rejects.toThrow("does not exist");

    const snapshots = await system.run(Metric.snapshot);
    expect(
      hasMetricSnapshot(snapshots, metricNames.orchestrationCommandsTotal, {
        commandType: "thread.create",
        aggregateKind: "thread",
        outcome: "failure",
      }),
    ).toBe(true);

    await system.dispose();
  });

  it("stores completed checkpoint summaries even when no files changed", async () => {
    const system = await createOrchestrationSystem();
    const { engine } = system;
    const createdAt = now();

    await system.run(
      engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-turn-diff-create"),
        projectId: asProjectId("project-turn-diff"),
        title: "Turn Diff Project",
        workspaceRoot: "/tmp/project-turn-diff",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        createdAt,
      }),
    );
    await system.run(
      engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-turn-diff-create"),
        threadId: ThreadId.make("thread-turn-diff"),
        projectId: asProjectId("project-turn-diff"),
        title: "Turn diff thread",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );
    await system.run(
      engine.dispatch({
        type: "thread.turn.diff.complete",
        commandId: CommandId.make("cmd-turn-diff-complete"),
        threadId: ThreadId.make("thread-turn-diff"),
        turnId: asTurnId("turn-1"),
        completedAt: createdAt,
        checkpointRef: asCheckpointRef("refs/ryco/checkpoints/thread-turn-diff/turn/1"),
        status: "ready",
        files: [],
        checkpointTurnCount: 1,
        createdAt,
      }),
    );

    const thread = (await system.readModel()).threads.find(
      (entry) => entry.id === "thread-turn-diff",
    );
    expect(thread?.checkpoints).toEqual([
      {
        turnId: asTurnId("turn-1"),
        checkpointTurnCount: 1,
        checkpointRef: asCheckpointRef("refs/ryco/checkpoints/thread-turn-diff/turn/1"),
        status: "ready",
        files: [],
        assistantMessageId: null,
        completedAt: createdAt,
      },
    ]);
    await system.dispose();
  });

  it("keeps processing queued commands after a storage failure", async () => {
    type StoredEvent =
      ReturnType<OrchestrationEventStoreShape["append"]> extends Effect.Effect<infer A, any, any>
        ? A
        : never;
    const events: StoredEvent[] = [];
    let nextSequence = 1;
    let shouldFailFirstAppend = true;

    const flakyStore: OrchestrationEventStoreShape = {
      append(event) {
        if (shouldFailFirstAppend && event.commandId === CommandId.make("cmd-flaky-1")) {
          shouldFailFirstAppend = false;
          return Effect.fail(
            new PersistenceSqlError({
              operation: "test.append",
              detail: "append failed",
            }),
          );
        }
        const savedEvent = {
          ...event,
          sequence: nextSequence,
        } as StoredEvent;
        nextSequence += 1;
        events.push(savedEvent);
        return Effect.succeed(savedEvent);
      },
      readFromSequence(sequenceExclusive) {
        return Stream.fromIterable(events.filter((event) => event.sequence > sequenceExclusive));
      },
      readThroughSequence(sequenceExclusive, sequenceInclusive) {
        return Stream.fromIterable(
          events.filter(
            (event) => event.sequence > sequenceExclusive && event.sequence <= sequenceInclusive,
          ),
        );
      },
      latestSequence: Effect.sync(() => events.at(-1)?.sequence ?? 0),
      readPage(sequenceExclusive, limit) {
        const pageEvents = events
          .filter((event) => event.sequence > sequenceExclusive)
          .slice(0, limit);
        return Effect.succeed({
          events: pageEvents,
          nextSequence:
            pageEvents.length === 0
              ? sequenceExclusive
              : pageEvents[pageEvents.length - 1]!.sequence,
          hasMore: events.some(
            (event) => event.sequence > (pageEvents.at(-1)?.sequence ?? sequenceExclusive),
          ),
        });
      },
      readAll() {
        return Stream.fromIterable(events);
      },
      hasEventAfter: () => Effect.succeed(false),
      readStreamEventsPage: (input) =>
        Effect.succeed({
          events: [],
          nextSequence: input.fromSequenceExclusive,
          hasMore: false,
        }),
    };

    const ServerConfigLayer = ServerConfig.layerTest(process.cwd(), {
      prefix: "ryco-orchestration-engine-test-",
    });

    const runtime = ManagedRuntime.make(
      OrchestrationEngineLive.pipe(
        Layer.provide(OrchestrationProjectionSnapshotQueryLive),
        Layer.provide(ThreadBackgroundLiveness.layer),
        Layer.provide(OrchestrationProjectionPipelineLive),
        Layer.provide(MockProjectAvatarStoreLive),
        Layer.provide(Layer.succeed(OrchestrationEventStore, flakyStore)),
        Layer.provide(OrchestrationCommandReceiptRepositoryLive),
        Layer.provide(RepositoryIdentityResolverLive),
        Layer.provide(SqlitePersistenceMemory),
        Layer.provideMerge(ServerConfigLayer),
        Layer.provideMerge(NodeServices.layer),
      ),
    );
    const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
    const createdAt = now();

    await runtime.runPromise(
      engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-flaky-create"),
        projectId: asProjectId("project-flaky"),
        title: "Flaky Project",
        workspaceRoot: "/tmp/project-flaky",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        createdAt,
      }),
    );

    await expect(
      runtime.runPromise(
        engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd-flaky-1"),
          threadId: ThreadId.make("thread-flaky-fail"),
          projectId: asProjectId("project-flaky"),
          title: "flaky-fail",
          modelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5-codex",
          },
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "approval-required",
          branch: null,
          worktreePath: null,
          createdAt,
        }),
      ),
    ).rejects.toThrow("append failed");

    const result = await runtime.runPromise(
      engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-flaky-2"),
        threadId: ThreadId.make("thread-flaky-ok"),
        projectId: asProjectId("project-flaky"),
        title: "flaky-ok",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );

    expect(result.sequence).toBe(2);
    const eventsAfterRetry = await runtime.runPromise(
      Stream.runCollect(engine.readEvents(0)).pipe(
        Effect.map((chunk): OrchestrationEvent[] => Array.from(chunk)),
      ),
    );
    expect(eventsAfterRetry.map((event) => event.type)).toEqual([
      "project.created",
      "thread.created",
    ]);
    await runtime.dispose();
  });

  it("rolls back all events for a multi-event command when projection fails mid-dispatch", async () => {
    let shouldFailRequestedProjection = true;
    const flakyProjectionPipeline: OrchestrationProjectionPipelineShape = {
      bootstrap: Effect.void,
      projectEvent: () => Effect.void,
      projectEventInTransaction: (event) => {
        if (
          shouldFailRequestedProjection &&
          event.commandId === CommandId.make("cmd-turn-start-atomic") &&
          event.type === "thread.turn-start-requested"
        ) {
          shouldFailRequestedProjection = false;
          return Effect.fail(
            new PersistenceSqlError({
              operation: "test.projection",
              detail: "projection failed",
            }),
          );
        }
        return Effect.succeed(Effect.void);
      },
    };

    const runtime = ManagedRuntime.make(
      OrchestrationEngineLive.pipe(
        Layer.provide(OrchestrationProjectionSnapshotQueryLive),
        Layer.provide(ThreadBackgroundLiveness.layer),
        Layer.provide(Layer.succeed(OrchestrationProjectionPipeline, flakyProjectionPipeline)),
        Layer.provide(OrchestrationEventStoreLive),
        Layer.provide(OrchestrationCommandReceiptRepositoryLive),
        Layer.provideMerge(SqlitePersistenceMemory),
      ),
    );
    const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
    const createdAt = now();

    await runtime.runPromise(
      engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-atomic-create"),
        projectId: asProjectId("project-atomic"),
        title: "Atomic Project",
        workspaceRoot: "/tmp/project-atomic",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        createdAt,
      }),
    );
    await runtime.runPromise(
      engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-atomic-create"),
        threadId: ThreadId.make("thread-atomic"),
        projectId: asProjectId("project-atomic"),
        title: "atomic",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );

    const turnStartCommand = {
      type: "thread.turn.start" as const,
      commandId: CommandId.make("cmd-turn-start-atomic"),
      threadId: ThreadId.make("thread-atomic"),
      message: {
        messageId: asMessageId("msg-atomic-1"),
        role: "user" as const,
        text: "hello",
        attachments: [],
      },
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: "approval-required" as const,
      createdAt,
    };

    await expect(runtime.runPromise(engine.dispatch(turnStartCommand))).rejects.toThrow(
      "projection failed",
    );

    const eventsAfterFailure = await runtime.runPromise(
      Stream.runCollect(engine.readEvents(0)).pipe(
        Effect.map((chunk): OrchestrationEvent[] => Array.from(chunk)),
      ),
    );
    expect(eventsAfterFailure.map((event) => event.type)).toEqual([
      "project.created",
      "thread.created",
    ]);
    // The intent row was written after the request event's append, inside the
    // same transaction: the rollback removes it too.
    const openIntentSequences = () =>
      runtime.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<{
            readonly sequence: number;
          }>`SELECT sequence FROM provider_effect_intents ORDER BY sequence`;
          return rows.map((row) => row.sequence);
        }),
      );
    expect(await openIntentSequences()).toEqual([]);

    const retryResult = await runtime.runPromise(engine.dispatch(turnStartCommand));
    expect(retryResult.sequence).toBe(4);
    expect(await openIntentSequences()).toEqual([4]);

    const eventsAfterRetry = await runtime.runPromise(
      Stream.runCollect(engine.readEvents(0)).pipe(
        Effect.map((chunk): OrchestrationEvent[] => Array.from(chunk)),
      ),
    );
    expect(eventsAfterRetry.map((event) => event.type)).toEqual([
      "project.created",
      "thread.created",
      "thread.message-sent",
      "thread.turn-start-requested",
    ]);
    expect(
      eventsAfterRetry.filter((event) => event.commandId === turnStartCommand.commandId),
    ).toHaveLength(2);

    await runtime.dispose();
  });

  it("reconciles command state when append persists but projection fails", async () => {
    type StoredEvent =
      ReturnType<OrchestrationEventStoreShape["append"]> extends Effect.Effect<infer A, any, any>
        ? A
        : never;
    const events: StoredEvent[] = [];
    let nextSequence = 1;

    const nonTransactionalStore: OrchestrationEventStoreShape = {
      append(event) {
        const savedEvent = {
          ...event,
          sequence: nextSequence,
        } as StoredEvent;
        nextSequence += 1;
        events.push(savedEvent);
        return Effect.succeed(savedEvent);
      },
      readFromSequence(sequenceExclusive) {
        return Stream.fromIterable(events.filter((event) => event.sequence > sequenceExclusive));
      },
      readThroughSequence(sequenceExclusive, sequenceInclusive) {
        return Stream.fromIterable(
          events.filter(
            (event) => event.sequence > sequenceExclusive && event.sequence <= sequenceInclusive,
          ),
        );
      },
      latestSequence: Effect.sync(() => events.at(-1)?.sequence ?? 0),
      readPage(sequenceExclusive, limit) {
        const pageEvents = events
          .filter((event) => event.sequence > sequenceExclusive)
          .slice(0, limit);
        return Effect.succeed({
          events: pageEvents,
          nextSequence:
            pageEvents.length === 0
              ? sequenceExclusive
              : pageEvents[pageEvents.length - 1]!.sequence,
          hasMore: events.some(
            (event) => event.sequence > (pageEvents.at(-1)?.sequence ?? sequenceExclusive),
          ),
        });
      },
      readAll() {
        return Stream.fromIterable(events);
      },
      hasEventAfter: () => Effect.succeed(false),
      readStreamEventsPage: (input) =>
        Effect.succeed({
          events: [],
          nextSequence: input.fromSequenceExclusive,
          hasMore: false,
        }),
    };

    let shouldFailProjection = true;
    const flakyProjectionPipeline: OrchestrationProjectionPipelineShape = {
      bootstrap: Effect.void,
      projectEvent: () => Effect.void,
      projectEventInTransaction: (event) => {
        if (
          shouldFailProjection &&
          event.commandId === CommandId.make("cmd-thread-archive-sync-fail")
        ) {
          shouldFailProjection = false;
          return Effect.fail(
            new PersistenceSqlError({
              operation: "test.projection",
              detail: "projection failed",
            }),
          );
        }
        return Effect.succeed(Effect.void);
      },
    };

    const runtime = ManagedRuntime.make(
      OrchestrationEngineLive.pipe(
        Layer.provide(OrchestrationProjectionSnapshotQueryLive),
        Layer.provide(ThreadBackgroundLiveness.layer),
        Layer.provide(Layer.succeed(OrchestrationProjectionPipeline, flakyProjectionPipeline)),
        Layer.provide(Layer.succeed(OrchestrationEventStore, nonTransactionalStore)),
        Layer.provide(OrchestrationCommandReceiptRepositoryLive),
        Layer.provide(SqlitePersistenceMemory),
      ),
    );
    const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
    const createdAt = now();

    await runtime.runPromise(
      engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-sync-create"),
        projectId: asProjectId("project-sync"),
        title: "Sync Project",
        workspaceRoot: "/tmp/project-sync",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        createdAt,
      }),
    );
    await runtime.runPromise(
      engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-sync-create"),
        threadId: ThreadId.make("thread-sync"),
        projectId: asProjectId("project-sync"),
        title: "sync-before",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );
    await runtime.runPromise(
      engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-thread-sync-message"),
        threadId: ThreadId.make("thread-sync"),
        message: {
          messageId: MessageId.make("message-thread-sync"),
          role: "user",
          text: "sync-ready",
          attachments: [],
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        createdAt,
      }),
    );

    await expect(
      runtime.runPromise(
        engine.dispatch({
          type: "thread.archive",
          commandId: CommandId.make("cmd-thread-archive-sync-fail"),
          threadId: ThreadId.make("thread-sync"),
        }),
      ),
    ).rejects.toThrow("projection failed");

    await expect(
      runtime.runPromise(
        engine.dispatch({
          type: "thread.archive",
          commandId: CommandId.make("cmd-thread-archive-sync-retry"),
          threadId: ThreadId.make("thread-sync"),
        }),
      ),
    ).rejects.toThrow("already archived");

    await runtime.dispose();
  });

  it("fails command dispatch when command invariants are violated", async () => {
    const system = await createOrchestrationSystem();
    const { engine } = system;

    await expect(
      system.run(
        engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("cmd-invariant-missing-thread"),
          threadId: ThreadId.make("thread-missing"),
          message: {
            messageId: asMessageId("msg-missing"),
            role: "user",
            text: "hello",
            attachments: [],
          },
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "approval-required",
          createdAt: now(),
        }),
      ),
    ).rejects.toThrow("Thread 'thread-missing' does not exist");

    await system.dispose();
  });

  it("keeps receipts of process-scoped command ids in memory and still dedupes their retries", async () => {
    const system = await createOrchestrationSystem();
    const { engine } = system;
    const createdAt = now();
    const receiptRows = (commandId: string) =>
      system.run(
        system.sql<{
          readonly status: string;
        }>`SELECT status FROM orchestration_command_receipts WHERE command_id = ${commandId}`,
      );
    const eventCount = async () =>
      (
        await system.run(
          system.sql<{
            readonly count: number;
          }>`SELECT COUNT(*) AS count FROM orchestration_events`,
        )
      )[0]!.count;
    try {
      await system.run(
        engine.dispatch({
          type: "project.create",
          commandId: CommandId.make("cmd-process-scoped-project"),
          projectId: asProjectId("project-process-scoped"),
          title: "Process scoped",
          workspaceRoot: "/tmp/project-process-scoped",
          defaultModelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5-codex",
          },
          createdAt,
        }),
      );
      await system.run(
        engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd-process-scoped-thread"),
          threadId: ThreadId.make("thread-process-scoped"),
          projectId: asProjectId("project-process-scoped"),
          title: "Process scoped",
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
          runtimeMode: "full-access",
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          branch: null,
          worktreePath: null,
          createdAt,
        }),
      );
      // Client ids keep their durable receipt.
      expect(await receiptRows("cmd-process-scoped-thread")).toEqual([{ status: "accepted" }]);

      const activity = (commandId: string, threadId: string) =>
        ({
          type: "thread.activity.append",
          commandId: CommandId.make(commandId),
          threadId: ThreadId.make(threadId),
          activity: {
            id: EventId.make(`activity-${commandId}`),
            tone: "tool",
            kind: "tool.updated",
            summary: "Running",
            turnId: null,
            payload: {},
            createdAt,
          },
          createdAt,
        }) as const;
      const accepted = activity(
        "provider:0f8fad5b-d9cb-469f-a165-70867728950e:thread-activity-append",
        "thread-process-scoped",
      );
      const first = await system.run(engine.dispatch(accepted));
      const eventsAfterFirst = await eventCount();
      expect(await system.run(engine.dispatch(accepted))).toEqual(first);
      expect(await eventCount()).toBe(eventsAfterFirst);
      expect(await receiptRows(accepted.commandId)).toEqual([]);

      const rejected = activity(
        "provider:7c9e6679-7425-40de-944b-e07fc1f90ae7:thread-activity-append",
        "thread-process-scoped-missing",
      );
      await expect(system.run(engine.dispatch(rejected))).rejects.toThrow("does not exist");
      await expect(system.run(engine.dispatch(rejected))).rejects.toThrow(
        "Command previously rejected",
      );
      expect(await receiptRows(rejected.commandId)).toEqual([]);

      const clientRejected = activity("cmd-process-scoped-client", "thread-process-scoped-missing");
      await expect(system.run(engine.dispatch(clientRejected))).rejects.toThrow("does not exist");
      expect(await receiptRows(clientRejected.commandId)).toEqual([{ status: "rejected" }]);
    } finally {
      await system.dispose();
    }
  });

  it("rejects duplicate thread creation", async () => {
    const system = await createOrchestrationSystem();
    const { engine } = system;
    const createdAt = now();

    await system.run(
      engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-project-duplicate-create"),
        projectId: asProjectId("project-duplicate"),
        title: "Duplicate Project",
        workspaceRoot: "/tmp/project-duplicate",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        createdAt,
      }),
    );

    await system.run(
      engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-duplicate-1"),
        threadId: ThreadId.make("thread-duplicate"),
        projectId: asProjectId("project-duplicate"),
        title: "duplicate",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );

    await expect(
      system.run(
        engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd-thread-duplicate-2"),
          threadId: ThreadId.make("thread-duplicate"),
          projectId: asProjectId("project-duplicate"),
          title: "duplicate",
          modelSelection: {
            instanceId: ProviderInstanceId.make("codex"),
            model: "gpt-5-codex",
          },
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "approval-required",
          branch: null,
          worktreePath: null,
          createdAt,
        }),
      ),
    ).rejects.toThrow("already exists");

    await system.dispose();
  });
});

async function seedSidebarUndoSystem(databasePath?: string) {
  const system = await createOrchestrationSystem(databasePath);
  const projectId = ProjectId.make("undo-project");
  const threadId = ThreadId.make("undo-thread");
  const createdAt = "2020-01-01T00:00:00.000Z";
  const modelSelection = { instanceId: ProviderInstanceId.make("synthetic"), model: "synthetic" };
  await system.run(
    system.engine.dispatch({
      type: "project.create",
      commandId: CommandId.make("undo-project-create"),
      projectId,
      title: "Synthetic Undo",
      workspaceRoot: "/tmp/ryco-synthetic-undo",
      defaultModelSelection: modelSelection,
      createdAt,
    }),
  );
  await system.run(
    system.engine.dispatch({
      type: "thread.create",
      commandId: CommandId.make("undo-thread-create"),
      threadId,
      projectId,
      title: "Synthetic Undo",
      modelSelection,
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: "full-access",
      branch: null,
      worktreePath: null,
      createdAt,
    }),
  );
  // This system includes only the engine/projectors, with no provider reactors or drivers.
  await system.run(
    system.engine.dispatch({
      type: "thread.turn.start",
      commandId: CommandId.make("undo-synthetic-message"),
      threadId,
      message: {
        messageId: MessageId.make("undo-message"),
        role: "user",
        text: "Synthetic fixture",
        attachments: [],
      },
      runtimeMode: "full-access",
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      createdAt,
    }),
  );
  await system.run(
    system.engine.dispatch({
      type: "thread.manual-position.set",
      commandId: CommandId.make("undo-position"),
      threadId,
      position: 17,
      changedAt: createdAt,
    }),
  );
  return { ...system, projectId, threadId };
}

function sidebarFields(
  thread: Pick<
    import("@ryco/contracts").OrchestrationReadModel["threads"][number],
    | "archivedAt"
    | "settledOverride"
    | "settledAt"
    | "snoozedUntil"
    | "snoozedAt"
    | "updatedAt"
    | "manualPosition"
  >,
) {
  return {
    archivedAt: thread.archivedAt,
    settledOverride: thread.settledOverride,
    settledAt: thread.settledAt,
    snoozedUntil: thread.snoozedUntil ?? null,
    snoozedAt: thread.snoozedAt ?? null,
    updatedAt: thread.updatedAt,
    manualPosition: thread.manualPosition,
  };
}

describe("server-owned sidebar undo", () => {
  it.each(["archive", "settle", "snooze"] as const)(
    "restores exact %s state, timestamps and manual ordering in the shell and durable projection",
    async (action) => {
      const system = await seedSidebarUndoSystem();
      try {
        if (action === "snooze")
          await system.run(
            system.engine.dispatch({
              type: "thread.settle",
              commandId: CommandId.make("undo-prior-settle"),
              threadId: system.threadId,
            }),
          );
        if (action === "settle")
          await system.run(
            system.engine.dispatch({
              type: "thread.snooze",
              commandId: CommandId.make("undo-prior-snooze"),
              threadId: system.threadId,
              snoozedUntil: new Date(Date.now() + 3_600_000).toISOString(),
            }),
          );
        const before = sidebarFields((await system.readModel()).threads[0]!);
        const original = {
          type: `thread.${action}` as const,
          commandId: CommandId.make("undo-original"),
          threadId: system.threadId,
          snoozedUntil: new Date(Date.now() + 7_200_000).toISOString(),
        };
        await system.run(system.engine.dispatch(original));
        const undo = {
          type: "thread.sidebar.undo" as const,
          commandId: CommandId.make("undo-restore"),
          threadId: system.threadId,
          undoCommandId: original.commandId,
        };
        const result = await system.run(system.engine.dispatch(undo));
        expect(sidebarFields((await system.readModel()).threads[0]!)).toEqual(before);
        expect(sidebarFields((await system.readShell()).threads[0]!)).toEqual(before);
        expect(await system.run(system.engine.dispatch(undo))).toEqual(result);
        await expect(
          system.run(system.engine.dispatch({ ...undo, commandId: CommandId.make("undo-again") })),
        ).rejects.toThrow("Undo expired or the thread changed");
      } finally {
        await system.dispose();
      }
    },
  );
  it.each(["thread", "project", "delete", "rapid", "wrong-thread", "failed-original"])(
    "refuses %s changes without overwriting authoritative state",
    async (change) => {
      const system = await seedSidebarUndoSystem();
      try {
        const commandId = CommandId.make("undo-original");
        if (change === "failed-original") {
          await expect(
            system.run(
              system.engine.dispatch({
                type: "thread.snooze",
                commandId,
                threadId: system.threadId,
                snoozedUntil: "2020-01-01T00:00:00.000Z",
              }),
            ),
          ).rejects.toThrow();
        } else
          await system.run(
            system.engine.dispatch({ type: "thread.settle", commandId, threadId: system.threadId }),
          );
        if (change === "thread")
          await system.run(
            system.engine.dispatch({
              type: "thread.meta.update",
              commandId: CommandId.make("remote-rename"),
              threadId: system.threadId,
              title: "Remote change",
            }),
          );
        if (change === "project")
          await system.run(
            system.engine.dispatch({
              type: "project.meta.update",
              commandId: CommandId.make("remote-project"),
              projectId: system.projectId,
              title: "Remote project",
            }),
          );
        if (change === "delete")
          await system.run(
            system.engine.dispatch({
              type: "thread.trash",
              commandId: CommandId.make("remote-delete"),
              threadId: system.threadId,
            }),
          );
        if (change === "rapid")
          await system.run(
            system.engine.dispatch({
              type: "thread.unsettle",
              commandId: CommandId.make("remote-unsettle"),
              threadId: system.threadId,
              reason: "user",
            }),
          );
        const before = await system.readModel();
        await expect(
          system.run(
            system.engine.dispatch({
              type: "thread.sidebar.undo",
              commandId: CommandId.make("stale-undo"),
              threadId: change === "wrong-thread" ? ThreadId.make("other-thread") : system.threadId,
              undoCommandId: commandId,
            }),
          ),
        ).rejects.toThrow("Undo expired or the thread changed");
        expect(await system.readModel()).toEqual(before);
      } finally {
        await system.dispose();
      }
    },
  );
  it("does not let a restarted server reuse an old receipt", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-sidebar-undo-restart-"));
    const database = path.join(directory, "state.sqlite");
    let system = await seedSidebarUndoSystem(database);
    try {
      await system.run(
        system.engine.dispatch({
          type: "thread.settle",
          commandId: CommandId.make("before-restart"),
          threadId: system.threadId,
        }),
      );
      await system.dispose();
      const restarted = await createOrchestrationSystem(database);
      system = { ...restarted, projectId: system.projectId, threadId: system.threadId };
      await expect(
        system.run(
          system.engine.dispatch({
            type: "thread.sidebar.undo",
            commandId: CommandId.make("after-restart"),
            threadId: system.threadId,
            undoCommandId: CommandId.make("before-restart"),
          }),
        ),
      ).rejects.toThrow("Undo expired or the thread changed");
      expect((await system.readModel()).threads[0]?.settledOverride).toBe("settled");
    } finally {
      await system.dispose();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});

it("keeps undo receipts for rapid actions on different threads independent", async () => {
  const system = await seedSidebarUndoSystem();
  const otherId = ThreadId.make("undo-other-thread");
  const createdAt = "2020-01-01T00:00:00.000Z";
  try {
    await system.run(
      system.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("other-create"),
        threadId: otherId,
        projectId: system.projectId,
        title: "Other synthetic thread",
        modelSelection: { instanceId: ProviderInstanceId.make("synthetic"), model: "synthetic" },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "full-access",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );
    for (const threadId of [system.threadId, otherId])
      await system.run(
        system.engine.dispatch({
          type: "thread.settle",
          commandId: CommandId.make(`settle-${threadId}`),
          threadId,
        }),
      );
    for (const threadId of [system.threadId, otherId])
      await system.run(
        system.engine.dispatch({
          type: "thread.sidebar.undo",
          commandId: CommandId.make(`undo-${threadId}`),
          undoCommandId: CommandId.make(`settle-${threadId}`),
          threadId,
        }),
      );
    expect((await system.readModel()).threads.map((thread) => thread.settledOverride)).toEqual([
      null,
      null,
    ]);
  } finally {
    await system.dispose();
  }
});

it("keeps Snooze Undo usable during response streaming without rolling newer content or timestamps back", async () => {
  const system = await seedSidebarUndoSystem();
  try {
    await system.run(
      system.engine.dispatch({
        type: "thread.snooze",
        commandId: CommandId.make("streaming-snooze"),
        threadId: system.threadId,
        snoozedUntil: new Date(Date.now() + 3_600_000).toISOString(),
      }),
    );
    const updatedAt = new Date().toISOString();
    const messageId = MessageId.make("synthetic-response-progress");
    await system.run(
      system.engine.dispatch({
        type: "thread.message.assistant.delta",
        commandId: CommandId.make("response-progress"),
        threadId: system.threadId,
        messageId,
        delta: "Synthetic response progress",
        createdAt: updatedAt,
      }),
    );
    await system.run(
      system.engine.dispatch({
        type: "thread.sidebar.undo",
        commandId: CommandId.make("streaming-undo"),
        threadId: system.threadId,
        undoCommandId: CommandId.make("streaming-snooze"),
      }),
    );
    const thread = (await system.readModel()).threads[0]!;
    expect(thread).toMatchObject({
      snoozedUntil: null,
      snoozedAt: null,
      settledOverride: null,
      updatedAt,
      manualPosition: 17,
    });
    expect(thread.messages.find((message) => message.id === messageId)?.text).toBe(
      "Synthetic response progress",
    );
  } finally {
    await system.dispose();
  }
});

it.each([true, false])(
  "refuses sidebar Undo after cleanup claims the unchanged checkout (worktree: %s)",
  async (hasWorktree) => {
    const system = await seedSidebarUndoSystem();
    const checkout = hasWorktree ? "/tmp/ryco-synthetic-undo/checkout" : "/tmp/ryco-synthetic-undo";
    try {
      if (hasWorktree)
        await system.run(
          system.engine.dispatch({
            type: "thread.meta.update",
            commandId: CommandId.make("undo-checkout"),
            threadId: system.threadId,
            worktreePath: checkout,
          }),
        );
      const archiveId = CommandId.make("undo-before-cleanup");
      await system.run(
        system.engine.dispatch({
          type: "thread.archive",
          commandId: archiveId,
          threadId: system.threadId,
        }),
      );
      const before = sidebarFields((await system.readShell()).threads[0]!);
      const canonical = await canonicalStoragePath(checkout);
      await system.run(
        system.sql`INSERT INTO storage_owned_entries (id, path, category, identity_json, created_at, state) VALUES ('undo-cleanup', ${canonical}, 'worktree', '{}', '2026-01-01', 'removing')`,
      );
      await expect(
        system.run(
          system.engine.dispatch({
            type: "thread.sidebar.undo",
            commandId: CommandId.make("undo-after-cleanup"),
            undoCommandId: archiveId,
            threadId: system.threadId,
          }),
        ),
      ).rejects.toThrow("Checkout cleanup is pending or complete");
      expect(sidebarFields((await system.readShell()).threads[0]!)).toEqual(before);
    } finally {
      await system.dispose();
    }
  },
);

it("acquires an import settings lease before storage admission without blocking a queued settings writer", async () => {
  const system = await createOrchestrationSystem();
  const settings = Semaphore.makeUnsafe(1);
  const attempted = Deferred.makeUnsafe<void>();
  await system.run(settings.take(1));
  const publication = system.run(
    system.engine.dispatch(
      {
        type: "project.create",
        commandId: CommandId.make("ordered-admission"),
        projectId: ProjectId.make("ordered-project"),
        title: "Synthetic admission",
        workspaceRoot: "/synthetic/project",
        defaultModelSelection: {
          instanceId: ProviderInstanceId.make("synthetic"),
          model: "synthetic",
        },
        createdAt: now(),
      },
      {
        withCommitLease: <A, E>(commit: Effect.Effect<A, E>) =>
          Deferred.succeed(attempted, undefined).pipe(Effect.andThen(settings.withPermit(commit))),
        admit: <A, E>(commit: Effect.Effect<A, E>) => commit,
      },
    ),
  );
  try {
    await system.run(Deferred.await(attempted));
    // This represents a settings writer already owning its semaphore. The
    // import must wait outside storage admission so the writer can finish.
    await system.run(
      storageLifecycleLock.withPermit(Effect.void).pipe(Effect.timeout("2 seconds")),
    );
  } finally {
    await system.run(settings.release(1));
    await publication;
    await system.dispose();
  }
});

it("keeps import publication retryable when storage cleanup blocks its project root", async () => {
  const system = await seedSidebarUndoSystem();
  const root = await canonicalStoragePath("/tmp/ryco-synthetic-undo");
  const command = {
    type: "thread.history.import" as const,
    commandId: CommandId.make("import-storage-admission"),
    threadId: ThreadId.make("synthetic-import"),
    projectId: system.projectId,
    title: "Synthetic import",
    modelSelection: { instanceId: ProviderInstanceId.make("synthetic"), model: "synthetic" },
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    branch: null,
    worktreePath: null,
    createdAt: now(),
    source: "codex" as const,
    archived: false,
    messages: [],
  };
  try {
    await system.run(
      system.sql`INSERT INTO storage_owned_entries (id, path, category, identity_json, created_at, state) VALUES ('import-blocked', ${root}, 'worktree', '{}', '2026-01-01', 'removed')`,
    );
    await expect(system.run(system.engine.dispatch(command))).rejects.toThrow(
      "Checkout cleanup is pending or complete",
    );
    expect(
      (await system.readShell()).threads.some((thread) => thread.id === command.threadId),
    ).toBe(false);
    await system.run(
      system.sql`UPDATE storage_owned_entries SET state = 'owned' WHERE id = 'import-blocked'`,
    );
    const accepted = await system.run(system.engine.dispatch(command));
    await system.run(
      system.sql`UPDATE storage_owned_entries SET state = 'removing' WHERE id = 'import-blocked'`,
    );
    expect(await system.run(system.engine.dispatch(command))).toEqual(accepted);
  } finally {
    await system.dispose();
  }
});

async function seedAttachedSidebarUndoSystem(threadPath: string | null) {
  const system = await seedSidebarUndoSystem();
  const worktreeId = WorktreeId.make("undo-id-only-tree");
  const checkout = "/tmp/ryco-synthetic-undo/id-only-checkout";
  try {
    await system.run(
      system.engine.dispatch({
        type: "worktree.create",
        commandId: CommandId.make("undo-id-only-create"),
        worktreeId,
        projectId: system.projectId,
        branch: "synthetic",
        worktreePath: checkout,
        origin: "branch",
        prNumber: null,
        issueNumber: null,
        prTitle: null,
        issueTitle: null,
        createdAt: now(),
      }),
    );
    await system.run(
      system.engine.dispatch({
        type: "thread.attach-to-worktree",
        commandId: CommandId.make("undo-id-only-attach"),
        threadId: system.threadId,
        worktreeId,
        attachedAt: now(),
      }),
    );
    // A normal metadata edit retains the ID association while changing its
    // legacy path, and gives both projections the same event timestamp.
    await system.run(
      system.engine.dispatch({
        type: "thread.meta.update",
        commandId: CommandId.make("legacy-checkout-path"),
        threadId: system.threadId,
        title: "Synthetic attached fixture",
        worktreePath: threadPath,
      }),
    );
    return { ...system, worktreeId, checkout };
  } catch (error) {
    await system.dispose();
    throw error;
  }
}

function storageGuardCommands(
  threadId: ThreadId,
  undoCommandId: CommandId,
): OrchestrationCommand[] {
  const message = {
    messageId: MessageId.make("blocked-message"),
    role: "user" as const,
    text: "Synthetic",
    attachments: [],
  };
  const at = now();
  return [
    {
      type: "thread.sidebar.undo",
      commandId: CommandId.make("undo-id-only"),
      undoCommandId,
      threadId,
    },
    {
      type: "thread.turn.start",
      commandId: CommandId.make("blocked-turn"),
      threadId,
      message,
      runtimeMode: "full-access",
      interactionMode: "default",
      createdAt: at,
    },
    {
      type: "thread.turn.steer",
      commandId: CommandId.make("blocked-steer"),
      threadId,
      message,
      expectedTurnId: TurnId.make("synthetic-turn"),
      createdAt: at,
      requestedAt: at,
    },
    {
      type: "thread.goal.set",
      commandId: CommandId.make("blocked-goal"),
      threadId,
      objective: "Synthetic goal",
      status: "active",
      createdAt: at,
    },
  ];
}

it.each([
  { state: "removing", target: "attached" },
  { state: "removed", target: "attached" },
  { state: "removing", target: "project" },
  { state: "removed", target: "project" },
])(
  "refuses Undo and activation for an ID-only worktree or its effective cwd: %j",
  async ({ state, target }) => {
    const system = await seedAttachedSidebarUndoSystem(null);
    const archiveId = CommandId.make("undo-id-only-archive");
    try {
      await system.run(
        system.engine.dispatch({
          type: "thread.archive",
          commandId: archiveId,
          threadId: system.threadId,
        }),
      );
      const before = (await system.readModel()).threads[0]!;
      expect(before.worktreePath).toBeNull();
      expect(before.worktreeId).toBe(system.worktreeId);
      const canonical = await canonicalStoragePath(
        target === "attached" ? system.checkout : "/tmp/ryco-synthetic-undo",
      );
      await system.run(
        system.sql`INSERT INTO storage_owned_entries (id, path, category, identity_json, created_at, state) VALUES ('undo-id-only', ${canonical}, 'worktree', '{}', '2026-01-01', ${state})`,
      );
      for (const command of storageGuardCommands(system.threadId, archiveId))
        await expect(system.run(system.engine.dispatch(command))).rejects.toThrow(
          "Checkout cleanup is pending or complete",
        );
      expect((await system.readModel()).threads[0]).toEqual(before);
    } finally {
      await system.dispose();
    }
  },
);

it.each([
  { state: "removing", target: "legacy" },
  { state: "removed", target: "legacy" },
  { state: "removing", target: "attached" },
  { state: "removed", target: "attached" },
])(
  "checks both paths of a mismatched attachment while preserving healthy Undo: %j",
  async ({ state, target }) => {
    const legacyPath = "/tmp/ryco-synthetic-undo/legacy-checkout";
    const system = await seedAttachedSidebarUndoSystem(legacyPath);
    const archiveId = CommandId.make("mismatch-archive");
    try {
      const original = (await system.readModel()).threads[0]!;
      await system.run(
        system.engine.dispatch({
          type: "thread.archive",
          commandId: CommandId.make("healthy-mismatch-archive"),
          threadId: system.threadId,
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.sidebar.undo",
          commandId: CommandId.make("healthy-mismatch-undo"),
          undoCommandId: CommandId.make("healthy-mismatch-archive"),
          threadId: system.threadId,
        }),
      );
      expect(sidebarFields((await system.readModel()).threads[0]!)).toEqual(
        sidebarFields(original),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.archive",
          commandId: archiveId,
          threadId: system.threadId,
        }),
      );
      const before = (await system.readModel()).threads[0]!;
      expect(before.worktreePath).toBe(legacyPath);
      expect(before.worktreeId).toBe(system.worktreeId);
      const canonical = await canonicalStoragePath(
        target === "legacy" ? legacyPath : system.checkout,
      );
      await system.run(
        system.sql`INSERT INTO storage_owned_entries (id, path, category, identity_json, created_at, state) VALUES ('undo-mismatch', ${canonical}, 'worktree', '{}', '2026-01-01', ${state})`,
      );
      for (const command of storageGuardCommands(system.threadId, archiveId))
        await expect(system.run(system.engine.dispatch(command))).rejects.toThrow(
          "Checkout cleanup is pending or complete",
        );
      expect((await system.readModel()).threads[0]).toEqual(before);
    } finally {
      await system.dispose();
    }
  },
);

const DELEGATION_PARENT_ID = ThreadId.make("delegation-parent");
const delegationAt = (seconds: number) =>
  new Date(Date.parse("2026-01-01T00:00:00.000Z") + seconds * 1000).toISOString();

type DelegationSystem = Awaited<ReturnType<typeof createOrchestrationSystem>>;
type DelegationReturnCommand = Extract<OrchestrationCommand, { type: "thread.turn.start" }>;

// Engine commands only (no provider reactors): a parent with two completed turns,
// each bound to its own user message through projection_turns.pending_message_id.
async function seedDelegationParent(
  databasePath?: string,
  options: { readonly driver?: "codex" | "claudeAgent" } = {},
) {
  const driver = options.driver ?? "codex";
  const system = await createOrchestrationSystem(databasePath);
  try {
    const projectId = ProjectId.make("delegation-project");
    const threadId = DELEGATION_PARENT_ID;
    const modelSelection = { instanceId: ProviderInstanceId.make(driver), model: "fixture" };
    await system.run(
      system.engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("delegation-project-create"),
        projectId,
        title: "Delegation fixture",
        workspaceRoot: "/tmp/ryco-delegation-fixture",
        defaultModelSelection: modelSelection,
        createdAt: delegationAt(0),
      }),
    );
    await system.run(
      system.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("delegation-thread-create"),
        threadId,
        projectId,
        title: "Delegation parent",
        modelSelection,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "full-access",
        branch: null,
        worktreePath: null,
        createdAt: delegationAt(0),
      }),
    );
    for (const turn of [1, 2]) {
      const t = turn === 1 ? 1 : 10;
      const turnId = TurnId.make(`turn-${turn}`);
      const session = {
        threadId,
        status: "running" as const,
        providerName: driver,
        providerInstanceId: ProviderInstanceId.make(driver),
        runtimeSessionId: RuntimeSessionId.make("runtime-1"),
        runtimeMode: "full-access" as const,
        activeTurnId: turnId,
        lastError: null,
        updatedAt: delegationAt(t + 1),
      };
      await system.run(
        system.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make(`start-${turn}`),
          threadId,
          message: {
            messageId: MessageId.make(`msg-${turn}`),
            role: "user",
            text: `Fixture ${turn}`,
            attachments: [],
          },
          runtimeMode: "full-access",
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          createdAt: delegationAt(t),
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.session.set",
          commandId: CommandId.make(`running-${turn}`),
          threadId,
          session,
          createdAt: delegationAt(t + 1),
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.message.assistant.complete",
          commandId: CommandId.make(`answer-${turn}`),
          threadId,
          messageId: MessageId.make(`answer-${turn}`),
          turnId,
          text: "Fixture answer",
          createdAt: delegationAt(t + 2),
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.session.set",
          commandId: CommandId.make(`ready-${turn}`),
          threadId,
          session: {
            ...session,
            status: "ready",
            activeTurnId: null,
            updatedAt: delegationAt(t + 3),
          },
          // Mirrors ingestion: a provider turn.completed releases the turn with its outcome.
          turnOutcome: {
            turnId,
            state: "completed",
            reason: "provider-turn-completed",
            completedAt: delegationAt(t + 3),
          },
          createdAt: delegationAt(t + 3),
        }),
      );
      await system.run(
        system.engine.dispatch({
          type: "thread.turn.diff.complete",
          commandId: CommandId.make(`diff-${turn}`),
          threadId,
          turnId,
          completedAt: delegationAt(t + 3),
          checkpointRef: CheckpointRef.make(`fixture-checkpoint-${turn}`),
          status: "ready",
          files: [],
          assistantMessageId: MessageId.make(`answer-${turn}`),
          checkpointTurnCount: turn,
          createdAt: delegationAt(t + 3),
        }),
      );
    }
    return system;
  } catch (error) {
    await system.dispose();
    throw error;
  }
}

function delegationRepository(system: DelegationSystem) {
  return system.run(
    makeCompletionReturnRepository.pipe(Effect.provideService(SqlClient.SqlClient, system.sql)),
  );
}

// The command CompletionReturnDelivery dispatches, built by the shared builder.
async function buildDelegatedReturn(
  system: DelegationSystem,
  options: {
    readonly latestUserMessageId?: MessageId | null;
    readonly anchorChildThreadId?: string;
    readonly now?: string;
  } = {},
): Promise<DelegationReturnCommand> {
  const shell = (await system.readShell()).threads.find(
    (thread) => thread.id === DELEGATION_PARENT_ID,
  );
  if (!shell) throw new Error("Delegation parent fixture missing");
  const repository = await delegationRepository(system);
  return buildDelegationReturnCommand({
    parent: shell,
    latestUserMessageId:
      options.latestUserMessageId !== undefined
        ? options.latestUserMessageId
        : await system.run(repository.latestUserMessageId(DELEGATION_PARENT_ID)),
    sections: ["Fixture delegated result"],
    anchorChildThreadId: ThreadId.make(options.anchorChildThreadId ?? "child-1"),
    attempt: 0,
    now: options.now ?? delegationAt(30),
  });
}

describe("delegated return fence across restarts", () => {
  it("accepts a delegated return without a restart (fixture control)", async () => {
    const system = await seedDelegationParent();
    try {
      await system.run(system.engine.dispatch(await buildDelegatedReturn(system)));
      const repository = await delegationRepository(system);
      expect(await system.run(repository.latestUserMessageId(DELEGATION_PARENT_ID))).toBe(
        "delegation-result:child-1",
      );
    } finally {
      await system.dispose();
    }
  });

  it("accepts a delegated return to a parent whose latest user message predates a restart", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-delegation-restart-"));
    const database = path.join(directory, "state.sqlite");
    let system = await seedDelegationParent(database);
    try {
      await system.dispose();
      system = await createOrchestrationSystem(database);
      const model = await system.commandReadModel();
      const parent = model.threads.find((thread) => thread.id === DELEGATION_PARENT_ID)!;
      expect(parent.messages.map((message) => message.id)).toEqual(["msg-1", "msg-2"]);
      const latestUserMessage = parent.messages.findLast((message) => message.role === "user");
      const repository = await delegationRepository(system);
      expect(await system.run(repository.latestUserMessageId(DELEGATION_PARENT_ID))).toBe("msg-2");
      expect(latestUserMessage?.id).toBe("msg-2");
      const [projected] = await system.run(
        system.sql<{ readonly latestUserMessageAt: string | null }>`
          SELECT latest_user_message_at AS "latestUserMessageAt"
          FROM projection_threads WHERE thread_id = ${DELEGATION_PARENT_ID}
        `,
      );
      expect(projected?.latestUserMessageAt).toBe(delegationAt(10));
      expect(threadSettlementInput(model, parent, delegationAt(30)).latestUserMessageAt).toBe(
        delegationAt(10),
      );
      expect(latestUserMessage?.createdAt).toBe(delegationAt(10));

      await expect(
        system.run(system.engine.dispatch(await buildDelegatedReturn(system))),
      ).resolves.toBeDefined();
    } finally {
      await system.dispose();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps rejecting a guard pinned to an older user message after a restart", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-delegation-fence-"));
    const database = path.join(directory, "state.sqlite");
    let system = await seedDelegationParent(database);
    try {
      await system.dispose();
      system = await createOrchestrationSystem(database);
      // After a restart the fence was weaker than before it. This is not reachable through
      // CompletionReturnDelivery, which re-reads the latest id from SQL, and a guard only
      // adds rejections.
      const command = await buildDelegatedReturn(system, {
        latestUserMessageId: MessageId.make("msg-1"),
      });
      await expect(system.run(system.engine.dispatch(command))).rejects.toThrow(
        "Delegated result origin changed",
      );
    } finally {
      await system.dispose();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("accepts the minimal guard after a restart when the reaper stopped the parent session", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-delegation-reaped-"));
    const database = path.join(directory, "state.sqlite");
    let system = await seedDelegationParent(database);
    try {
      await system.dispose();
      system = await createOrchestrationSystem(database);
      await system.run(
        system.engine.dispatch({
          type: "thread.session.set",
          commandId: CommandId.make("reaped"),
          threadId: DELEGATION_PARENT_ID,
          session: {
            threadId: DELEGATION_PARENT_ID,
            status: "stopped",
            providerName: "codex",
            providerInstanceId: ProviderInstanceId.make("codex"),
            runtimeSessionId: RuntimeSessionId.make("runtime-1"),
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: delegationAt(20),
          },
          createdAt: delegationAt(20),
        }),
      );
      const command = await buildDelegatedReturn(system);
      expect(command.delegationReturnGuard).toEqual({
        latestUserMessageId: "msg-2",
        projectId: "delegation-project",
        runtimeMode: "full-access",
        worktreePath: null,
      });
      await expect(system.run(system.engine.dispatch(command))).resolves.toBeDefined();
    } finally {
      await system.dispose();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("accepts the next return after a user message whose createdAt predates the delivered wake", async () => {
    // Both fence sides order by max(createdAt), ties by insertion order (review major #2).
    const system = await seedDelegationParent();
    try {
      await system.run(system.engine.dispatch(await buildDelegatedReturn(system)));
      await system.run(
        system.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("skewed-user-start"),
          threadId: DELEGATION_PARENT_ID,
          message: {
            messageId: MessageId.make("skewed-user-message"),
            role: "user",
            text: "Sent from a client whose clock is behind",
            attachments: [],
          },
          runtimeMode: "full-access",
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          createdAt: delegationAt(20),
        }),
      );
      const next = await buildDelegatedReturn(system, {
        anchorChildThreadId: "child-2",
        now: delegationAt(40),
      });
      expect(next.delegationReturnGuard?.latestUserMessageId).toBe("delegation-result:child-1");
      await expect(system.run(system.engine.dispatch(next))).resolves.toBeDefined();
    } finally {
      await system.dispose();
    }
  });
});

describe("model switches past native background work", () => {
  // The delegation parent: two settled Codex turns on a ready runtime. Sent as the composer
  // sends it: asking the node to refuse a switch that would end background tasks.
  const handoffTo = (
    overrides: Partial<Extract<OrchestrationCommand, { type: "thread.turn.start" }>> = {},
  ): Extract<OrchestrationCommand, { type: "thread.turn.start" }> => ({
    type: "thread.turn.start",
    commandId: CommandId.make("composer-send:handoff"),
    threadId: DELEGATION_PARENT_ID,
    message: {
      messageId: MessageId.make("handoff-message"),
      role: "user",
      text: "Continue with Claude",
      attachments: [],
    },
    modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "fixture" },
    runtimeMode: "full-access",
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    keepBackgroundWork: true,
    createdAt: delegationAt(20),
    ...overrides,
  });
  // As ingestion records it: tagged with the runtime that reported it (the seeded session's).
  const startBackgroundTask = (
    system: DelegationSystem,
    taskId: string,
    runtimeSessionId = "runtime-1",
  ) =>
    system.liveness.recordTaskLiveness({
      threadId: DELEGATION_PARENT_ID,
      taskId,
      taskType: "local_agent",
      status: "running",
      kind: "started",
      runtimeSessionId,
    });
  const handoffActivities = async (system: DelegationSystem) =>
    (await system.readModel()).threads
      .find((thread) => thread.id === DELEGATION_PARENT_ID)!
      .activities.filter((activity) => activity.kind === "context-handoff");

  it("refuses the handoff with the live tasks and keeps the same command retryable", async () => {
    const system = await seedDelegationParent();
    try {
      startBackgroundTask(system, "task-agent");
      startBackgroundTask(system, "task-watch");
      const refused = await system.run(Effect.flip(system.engine.dispatch(handoffTo())));
      expect(refused).toBeInstanceOf(OrchestrationModelSwitchBlockedError);
      expect(refused).toMatchObject({
        threadId: DELEGATION_PARENT_ID,
        taskIds: ["task-agent", "task-watch"],
      });
      expect(await handoffActivities(system)).toEqual([]);

      // No rejected receipt: once the tasks are gone the same command id hands off.
      for (const taskId of ["task-agent", "task-watch"]) {
        system.liveness.recordTaskLiveness({
          threadId: DELEGATION_PARENT_ID,
          taskId,
          taskType: "local_agent",
          status: "completed",
          kind: "completed",
          runtimeSessionId: "runtime-1",
        });
      }
      await system.run(system.engine.dispatch(handoffTo()));
      expect(await handoffActivities(system)).toHaveLength(1);
    } finally {
      await system.dispose();
    }
  });

  it("hands off when the user chose to stop the tasks", async () => {
    const system = await seedDelegationParent();
    try {
      startBackgroundTask(system, "task-agent");
      await system.run(Effect.flip(system.engine.dispatch(handoffTo())));
      await system.run(system.engine.dispatch(handoffTo({ stopBackgroundWork: true })));
      expect(await handoffActivities(system)).toHaveLength(1);
    } finally {
      await system.dispose();
    }
  });

  it("hands off as before for a sender that does not ask to keep the tasks", async () => {
    const system = await seedDelegationParent();
    try {
      startBackgroundTask(system, "task-agent");
      // An older client cannot handle the refusal (its outbox would drop the message), so its
      // turn start switches as it always did.
      await system.run(system.engine.dispatch(handoffTo({ keepBackgroundWork: undefined })));
      expect(await handoffActivities(system)).toHaveLength(1);
    } finally {
      await system.dispose();
    }
  });

  it("leaves turns without a handoff, and threads without a live runtime, alone", async () => {
    const system = await seedDelegationParent();
    try {
      startBackgroundTask(system, "task-agent");
      // Another model on the thread's own instance: Codex switches inside the running
      // session, so the turn replaces no runtime and the tasks do not block it.
      await system.run(
        system.engine.dispatch(
          handoffTo({
            commandId: CommandId.make("composer-send:same-model"),
            message: {
              messageId: MessageId.make("same-model-message"),
              role: "user",
              text: "Keep going",
              attachments: [],
            },
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "fixture-2" },
          }),
        ),
      );
      expect(await handoffActivities(system)).toEqual([]);
    } finally {
      await system.dispose();
    }

    const stopped = await seedDelegationParent();
    try {
      startBackgroundTask(stopped, "task-agent");
      // A stopped runtime has nothing left for the handoff to end.
      await stopped.run(
        stopped.engine.dispatch({
          type: "thread.session.set",
          commandId: CommandId.make("session-stopped"),
          threadId: DELEGATION_PARENT_ID,
          session: {
            threadId: DELEGATION_PARENT_ID,
            status: "stopped",
            providerName: "codex",
            providerInstanceId: ProviderInstanceId.make("codex"),
            runtimeSessionId: RuntimeSessionId.make("runtime-1"),
            runtimeMode: "full-access",
            activeTurnId: null,
            lastError: null,
            updatedAt: delegationAt(15),
          },
          createdAt: delegationAt(15),
        }),
      );
      await stopped.run(stopped.engine.dispatch(handoffTo()));
      expect(await handoffActivities(stopped)).toHaveLength(1);
    } finally {
      await stopped.dispose();
    }
  });
  it("refuses a model or option change that restarts a Claude session", async () => {
    const system = await seedDelegationParent(undefined, { driver: "claudeAgent" });
    try {
      startBackgroundTask(system, "task-shell");
      const claude = ProviderInstanceId.make("claudeAgent");
      const turn = (id: string, modelSelection: ModelSelection, stopBackgroundWork?: true) =>
        handoffTo({
          commandId: CommandId.make(`composer-send:${id}`),
          message: {
            messageId: MessageId.make(`${id}-message`),
            role: "user",
            text: "Keep going",
            attachments: [],
          },
          modelSelection,
          ...(stopBackgroundWork ? { stopBackgroundWork } : {}),
        });
      // The Claude driver restarts its session for any other model or options, which ends
      // the runtime's background work as surely as a handoff would.
      for (const [id, modelSelection] of [
        ["other-model", { instanceId: claude, model: "fixture-2" }],
        [
          "other-options",
          { instanceId: claude, model: "fixture", options: [{ id: "effort", value: "low" }] },
        ],
      ] as const) {
        const refused = await system.run(
          Effect.flip(system.engine.dispatch(turn(id, modelSelection))),
        );
        expect(refused).toBeInstanceOf(OrchestrationModelSwitchBlockedError);
        expect(refused).toMatchObject({ taskIds: ["task-shell"] });
      }
      expect(await handoffActivities(system)).toEqual([]);
      // The thread's own selection restarts nothing.
      await system.run(
        system.engine.dispatch(turn("same", { instanceId: claude, model: "fixture" })),
      );
      // Nor does Fast mode, which the live session applies in-session, either way.
      for (const [id, fastMode] of [
        ["fast-on", true],
        ["fast-off", false],
      ] as const) {
        await system.run(
          system.engine.dispatch(
            turn(id, {
              instanceId: claude,
              model: "fixture",
              options: [{ id: "fastMode", value: fastMode }],
            }),
          ),
        );
      }
      // The user chose to stop the tasks: the change goes through.
      await system.run(
        system.engine.dispatch(
          turn("other-model", { instanceId: claude, model: "fixture-2" }, true),
        ),
      );
    } finally {
      await system.dispose();
    }
  });

  it("keeps asking when a pick stored on the thread differs from what the Claude session runs", async () => {
    const system = await seedDelegationParent(undefined, { driver: "claudeAgent" });
    try {
      const claude = ProviderInstanceId.make("claudeAgent");
      // The provider command reactor recorded what the live session applied.
      system.sessionModelSelections.set(DELEGATION_PARENT_ID, {
        instanceId: claude,
        model: "fixture",
      });
      startBackgroundTask(system, "task-shell");
      // A client stored the pick when it was made: the thread already names the new model,
      // and the session takes it at the next turn.
      const picked = { instanceId: claude, model: "fixture-2" };
      await system.run(
        system.engine.dispatch({
          type: "thread.meta.update",
          commandId: CommandId.make("composer-pick"),
          threadId: DELEGATION_PARENT_ID,
          modelSelection: picked,
        }),
      );
      const send = handoffTo({
        commandId: CommandId.make("composer-send:picked"),
        message: {
          messageId: MessageId.make("picked-message"),
          role: "user",
          text: "Keep going",
          attachments: [],
        },
        modelSelection: picked,
      });
      // That turn still restarts the session, which would end its background work.
      const refused = await system.run(Effect.flip(system.engine.dispatch(send)));
      expect(refused).toBeInstanceOf(OrchestrationModelSwitchBlockedError);
      expect(refused).toMatchObject({ taskIds: ["task-shell"] });

      // Once the session runs the stored pick, the same turn restarts nothing.
      system.sessionModelSelections.set(DELEGATION_PARENT_ID, picked);
      await system.run(system.engine.dispatch(send));
    } finally {
      await system.dispose();
    }
  });

  it("does not count the tasks of a runtime the thread no longer runs", async () => {
    const system = await seedDelegationParent();
    try {
      // Reported by a runtime the thread has since replaced: they died with it, even though
      // its late terminal events are dropped as stale and never clear them.
      startBackgroundTask(system, "task-agent", "runtime-replaced");
      await system.run(system.engine.dispatch(handoffTo()));
      expect(await handoffActivities(system)).toHaveLength(1);
    } finally {
      await system.dispose();
    }
  });
});

describe("usage limits across projections and restarts", () => {
  const limitThreadId = ThreadId.make("usage-limit-thread");
  const limitTurnId = TurnId.make("usage-limit-turn");
  const limitId = `usage-limit:${limitThreadId}:${limitTurnId}`;
  const claude = ProviderInstanceId.make("claudeAgent");
  const at = (seconds: number) => new Date(Date.UTC(2026, 9, 4, 10, 0, seconds)).toISOString();

  async function seedLimitedThread(databasePath: string) {
    const system = await createOrchestrationSystem(databasePath);
    const projectId = ProjectId.make("usage-limit-project");
    const modelSelection = { instanceId: claude, model: "claude-sonnet-4-5" };
    const session = (overrides: Record<string, unknown>) => ({
      threadId: limitThreadId,
      status: "running" as const,
      providerName: "claudeAgent",
      providerInstanceId: claude,
      runtimeSessionId: RuntimeSessionId.make("runtime-limit"),
      runtimeMode: "full-access" as const,
      activeTurnId: limitTurnId,
      lastError: null,
      updatedAt: at(2),
      ...overrides,
    });
    const commands: OrchestrationCommand[] = [
      {
        type: "project.create",
        commandId: CommandId.make("limit-project-create"),
        projectId,
        title: "Limits",
        workspaceRoot: "/tmp/ryco-usage-limit-fixture",
        defaultModelSelection: modelSelection,
        createdAt: at(0),
      },
      {
        type: "thread.create",
        commandId: CommandId.make("limit-thread-create"),
        threadId: limitThreadId,
        projectId,
        title: "Limited",
        modelSelection,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "full-access",
        branch: null,
        worktreePath: null,
        createdAt: at(0),
      },
      {
        type: "thread.turn.start",
        commandId: CommandId.make("limit-start"),
        threadId: limitThreadId,
        message: {
          messageId: MessageId.make("limit-message"),
          role: "user",
          text: "Work",
          attachments: [],
        },
        runtimeMode: "full-access",
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        createdAt: at(1),
      },
      {
        type: "thread.session.set",
        commandId: CommandId.make("limit-running"),
        threadId: limitThreadId,
        session: session({}),
        createdAt: at(2),
      },
      {
        type: "thread.session.set",
        commandId: CommandId.make("limit-error"),
        threadId: limitThreadId,
        session: session({ status: "error", activeTurnId: null, lastError: "Limited" }),
        turnOutcome: { turnId: limitTurnId, state: "error", reason: "usage-limit" },
        createdAt: at(3),
      },
      {
        type: "thread.usage-limit.record",
        commandId: CommandId.make(`usage-limit-record:${limitId}`),
        threadId: limitThreadId,
        limitId,
        provider: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: claude,
        turnId: limitTurnId,
        message: "Claude usage limit reached.",
        resetAt: at(50),
        createdAt: at(3),
      },
    ];
    for (const command of commands) {
      await system.run(system.engine.dispatch(command));
    }
    return system;
  }

  const resume = (commandId: string): OrchestrationCommand => ({
    type: "thread.turn.start",
    commandId: CommandId.make(commandId),
    threadId: limitThreadId,
    message: {
      messageId: MessageId.make(commandId),
      role: "user",
      text: "Continue where you left off.",
      attachments: [],
    },
    usageLimitResumeGuard: { limitId, origin: "auto" },
    runtimeMode: "full-access",
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    createdAt: at(60),
  });

  it("projects the limit into shells, detail and the command model, and fences resumes after a restart", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-usage-limit-restart-"));
    const database = path.join(directory, "state.sqlite");
    let system = await seedLimitedThread(database);
    try {
      const shell = (await system.readShell()).threads.find((t) => t.id === limitThreadId);
      expect(shell?.usageLimit).toMatchObject({ limitId, resetAt: at(50), autoResume: null });
      const detail = (await system.readModel()).threads.find((t) => t.id === limitThreadId);
      expect(detail?.usageLimit?.limitId).toBe(limitId);

      await system.dispose();
      system = await createOrchestrationSystem(database);
      const hydrated = (await system.commandReadModel()).threads.find(
        (t) => t.id === limitThreadId,
      );
      expect(hydrated?.usageLimit?.limitId).toBe(limitId);

      await system.run(system.engine.dispatch(resume("usage-limit-resume-first")));
      await expect(
        system.run(system.engine.dispatch(resume("usage-limit-resume-second"))),
      ).rejects.toThrow("usage-limit resume is stale");
      const cleared = (await system.readShell()).threads.find((t) => t.id === limitThreadId);
      expect(cleared?.usageLimit ?? null).toBeNull();
    } finally {
      await system.dispose();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});

describe("OrchestrationEngine provider effect intents", () => {
  const intentThreadId = ThreadId.make("thread-intents");
  const intentMessageId = asMessageId("message-intents");

  const seedIntentThread = async (
    system: Awaited<ReturnType<typeof createOrchestrationSystem>>,
  ) => {
    const createdAt = now();
    await system.run(
      system.engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-intents-project"),
        projectId: asProjectId("project-intents"),
        title: "Intents",
        workspaceRoot: "/tmp/project-intents",
        defaultModelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt" },
        createdAt,
      }),
    );
    await system.run(
      system.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-intents-thread"),
        threadId: intentThreadId,
        projectId: asProjectId("project-intents"),
        title: "intents",
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt" },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );
  };

  const openIntents = (system: Awaited<ReturnType<typeof createOrchestrationSystem>>) =>
    system.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{ readonly sequence: number; readonly kind: string; messageId: string }>`
          SELECT sequence, kind, message_id AS "messageId" FROM provider_effect_intents
          ORDER BY sequence ASC
        `;
      }).pipe(Effect.provideService(SqlClient.SqlClient, system.sql)),
    );

  it("records a turn start intent with its request and settles it with the visible failure", async () => {
    const system = await createOrchestrationSystem();
    try {
      await seedIntentThread(system);
      const createdAt = now();
      const { sequence } = await system.run(
        system.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("cmd-intents-start"),
          threadId: intentThreadId,
          message: { messageId: intentMessageId, role: "user", text: "hi", attachments: [] },
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "approval-required",
          createdAt,
        }),
      );
      const events = await system.run(
        Stream.runCollect(system.engine.readEvents(0)).pipe(
          Effect.map((chunk): OrchestrationEvent[] => Array.from(chunk)),
        ),
      );
      expect(events.at(-1)).toMatchObject({ sequence, type: "thread.turn-start-requested" });
      expect(await openIntents(system)).toEqual([
        { sequence, kind: "turn-start", messageId: intentMessageId },
      ]);

      await system.run(
        system.engine.dispatch({
          type: "thread.activity.append",
          commandId: CommandId.make("cmd-intents-failure"),
          threadId: intentThreadId,
          activity: {
            id: EventId.make("activity-intents-failure"),
            tone: "error",
            kind: "provider.turn.start.failed",
            summary: "Provider turn start failed",
            payload: { messageId: intentMessageId, detail: "boom" },
            turnId: null,
            createdAt,
          },
          createdAt,
        }),
      );
      expect(await openIntents(system)).toEqual([]);
    } finally {
      await system.dispose();
    }
  });

  it("captures the boot sequence before any dispatch of this engine", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-intents-boot-"));
    const database = path.join(directory, "state.sqlite");
    let system = await createOrchestrationSystem(database);
    try {
      expect(system.engine.bootSequence).toBe(0);
      await seedIntentThread(system);
      expect(system.engine.bootSequence).toBe(0);
      await system.dispose();

      system = await createOrchestrationSystem(database);
      const head = await system.run(
        system.engine.readEventsPage(0, 100).pipe(Effect.map((page) => page.events.length)),
      );
      expect(head).toBe(2);
      expect(system.engine.bootSequence).toBe(2);
      // The engine serves one stream's page from the stream index (thread resume replay).
      const threadPage = await system.run(
        system.engine.readStreamEventsPage!({
          aggregateKind: "thread",
          streamId: intentThreadId,
          fromSequenceExclusive: 0,
          limit: 100,
        }),
      );
      expect(threadPage.events.map((event) => event.aggregateId)).toEqual([intentThreadId]);
      expect(threadPage.hasMore).toBe(false);
      await system.run(
        system.engine.dispatch({
          type: "thread.session.stop",
          commandId: CommandId.make("cmd-intents-stop"),
          threadId: intentThreadId,
          createdAt: now(),
        }),
      );
      expect(system.engine.bootSequence).toBe(2);
      expect(await openIntents(system)).toEqual([
        { sequence: 3, kind: "session-stop", messageId: null },
      ]);
    } finally {
      await system.dispose();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});

describe("OrchestrationEngine thread.fork.create", () => {
  const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "fixture" };
  const sourceId = ThreadId.make("fork-engine-source");
  const forkId = ThreadId.make("fork-engine-fork");
  const boundaryMessage = MessageId.make("fork-engine-answer");
  const boundaryTurn = TurnId.make("fork-engine-turn");
  const inherited = (id: string) => `${forkId}:inherited:${id}`;

  const forkCommand = (projectId: ProjectId, createdAt: string): OrchestrationCommand => ({
    type: "thread.fork.create",
    commandId: CommandId.make("fork-engine-publish"),
    threadId: forkId,
    projectId,
    title: "Source (fork)",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt,
    sourceThreadId: sourceId,
    sourceMessageId: boundaryMessage,
    sourceTurnId: boundaryTurn,
    worktreeId: null,
    newWorktree: null,
    messages: [
      {
        id: MessageId.make(inherited("fork-engine-question")),
        role: "user",
        text: "Question",
        turnId: boundaryTurn,
        streaming: false,
        createdAt: "2026-10-11T10:00:00.000Z",
        updatedAt: "2026-10-11T10:00:00.000Z",
      },
      {
        id: MessageId.make(inherited(boundaryMessage)),
        role: "assistant",
        text: "Answer",
        turnId: boundaryTurn,
        streaming: false,
        createdAt: "2026-10-11T10:00:01.000Z",
        updatedAt: "2026-10-11T10:00:01.000Z",
      },
    ],
    proposedPlans: [],
    activities: [],
    forked: {
      schemaVersion: 1,
      sourceThreadId: sourceId,
      sourceMessageId: boundaryMessage,
      sourceTurnId: boundaryTurn,
      sourceTitle: "Source",
      inheritedMessageCount: 2,
      providerContext: "handoff",
      handoffReason: "provider-unsupported",
      checkout: { kind: "current-checkout", worktreePath: null, branch: null },
      notices: [],
    },
  });

  const seed = async (
    system: Awaited<ReturnType<typeof createOrchestrationSystem>>,
    projectId: ProjectId,
    workspaceRoot: string,
    kind: "project" | "chat" = "project",
  ) => {
    await system.run(
      system.engine.dispatch({
        type: "project.create",
        commandId: CommandId.make(`fork-engine-project-${projectId}`),
        projectId,
        kind,
        title: "Fixture",
        workspaceRoot,
        defaultModelSelection: modelSelection,
        createdAt: now(),
      }),
    );
    await system.run(
      system.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`fork-engine-source-${projectId}`),
        threadId: sourceId,
        projectId,
        title: "Source",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdAt: now(),
      }),
    );
  };

  it("persists fork provenance and keeps the inherited handoff pending across a restart", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-fork-engine-"));
    const database = path.join(directory, "state.sqlite");
    const projectId = ProjectId.make("fork-engine-project");
    const expectedLineage = {
      parentThreadId: sourceId,
      rootThreadId: sourceId,
      relationship: "forked",
      sourceMessageId: boundaryMessage,
      sourceTurnId: boundaryTurn,
    };
    let system = await createOrchestrationSystem(database);
    try {
      await seed(system, projectId, directory);
      await system.run(system.engine.dispatch(forkCommand(projectId, now())));
      // Later projections rewrite the thread row from a read of it.
      await system.run(
        system.engine.dispatch({
          type: "thread.meta.update",
          commandId: CommandId.make("fork-engine-rename"),
          threadId: forkId,
          title: "Renamed fork",
        }),
      );
      const shell = (await system.readShell()).threads.find((thread) => thread.id === forkId);
      expect(shell?.lineage).toEqual(expectedLineage);
      expect(shell?.latestTurn).toBeNull();
      const detail = (await system.readModel()).threads.find((thread) => thread.id === forkId);
      expect(detail?.messages.map((message) => message.id)).toEqual([
        inherited("fork-engine-question"),
        inherited(boundaryMessage),
      ]);
      await system.dispose();

      // After a restart the engine bootstraps from SQL: the provenance activity is hydrated, so
      // the first turn still delivers the inherited conversation.
      system = await createOrchestrationSystem(database);
      const hydrated = (await system.commandReadModel()).threads.find(
        (thread) => thread.id === forkId,
      );
      expect(hydrated?.lineage).toEqual(expectedLineage);
      expect(hydrated?.activities.map((activity) => activity.kind)).toEqual(["thread.forked"]);
      await system.run(
        system.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("fork-engine-first-turn"),
          threadId: forkId,
          message: {
            messageId: MessageId.make("fork-engine-first"),
            role: "user",
            text: "Continue",
            attachments: [],
          },
          runtimeMode: "full-access",
          interactionMode: "default",
          createdAt: now(),
        }),
      );
      const handoff = (await system.readModel()).threads
        .find((thread) => thread.id === forkId)
        ?.activities.find((activity) => activity.kind === "context-handoff");
      expect(handoff?.payload).toMatchObject({ reason: "fork", status: "requested" });
    } finally {
      await system.dispose();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("refuses a fork into a moving chat retryably, without a rejected receipt", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "ryco-fork-move-")));
    const chat = path.join(root, "chats", "2026-10-11-fork-0a1b2c3d");
    await fs.mkdir(chat, { recursive: true });
    const system = await createOrchestrationSystem();
    const projectId = ProjectId.make("fork-engine-chat");
    try {
      await seed(system, projectId, chat, "chat");
      await system.run(
        system.sql`INSERT INTO project_relocations (relocation_id, project_id, source_path, destination_path, strategy, state, destination_created, error, created_at, updated_at)
          VALUES ('fork-relocation', ${projectId}, ${chat}, ${path.join(root, "fork")}, 'rename', 'pending', 0, NULL, ${now()}, ${now()})`,
      );
      const command = forkCommand(projectId, now());
      const refused = await system.run(Effect.flip(system.engine.dispatch(command)));
      expect(refused).toBeInstanceOf(OrchestrationCommandAdmissionError);
      expect((await system.readShell()).threads.some((thread) => thread.id === forkId)).toBe(false);

      await system.run(
        system.sql`UPDATE project_relocations SET state = 'failed' WHERE relocation_id = 'fork-relocation'`,
      );
      await system.run(system.engine.dispatch(command));
      expect((await system.readShell()).threads.some((thread) => thread.id === forkId)).toBe(true);
    } finally {
      await system.dispose();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
