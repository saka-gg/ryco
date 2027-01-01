import {
  CompletionReturnRepository,
  makeCompletionReturnRepository,
} from "../../persistence/Layers/AgentControlCompletionReturns.ts";
import { completionFixture } from "../../agentControl/completionReturnTestSupport.ts";
import {
  derivePendingThreadRequests,
  derivePendingThreadRequestState,
} from "@ryco/shared/pendingThreadRequests";
import { isContextCompactionActivity } from "@ryco/shared/threadActivity";
import fs from "node:fs";
import * as SqlClient from "effect/sql/SqlClient";
import os from "node:os";
import path from "node:path";

import {
  type OrchestrationCommand,
  OrchestrationReadModel,
  ProviderDriverKind,
  ProviderRuntimeEvent,
  ProviderSession,
  ProviderInstanceId,
  RuntimeSessionId,
} from "@ryco/contracts";
import {
  ApprovalRequestId,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  EventId,
  MessageId,
  ProjectId,
  ProviderItemId,
  RuntimeItemId,
  type ServerSettings,
  type ServerSettingsPatch,
  ThreadId,
  TurnId,
} from "@ryco/contracts";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  ManagedRuntime,
  Option,
  PubSub,
  Scope,
  Stream,
} from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { OrchestrationEventStoreLive } from "../../persistence/Layers/OrchestrationEventStore.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../../persistence/Layers/OrchestrationCommandReceipts.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import {
  ProviderService,
  type ProviderServiceShape,
} from "../../provider/Services/ProviderService.ts";
import { ProjectAvatarStore } from "../../project/Services/ProjectAvatarStore.ts";
import { RepositoryIdentityResolverLive } from "../../project/Layers/RepositoryIdentityResolver.ts";
import { OrchestrationEngineLive } from "./OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "./ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./ProjectionSnapshotQuery.ts";
import * as ThreadBackgroundLiveness from "../ThreadBackgroundLiveness.ts";
import { ProviderRuntimeIngestionLive } from "./ProviderRuntimeIngestion.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../Services/OrchestrationEngine.ts";
import {
  type HistoryRecoveryTrigger,
  ProviderRuntimeIngestionService,
} from "../Services/ProviderRuntimeIngestion.ts";
import { HISTORY_RECOVERY_SETTLED_SPACING_MS } from "../historyRecoveryPolicy.ts";
import { isOrphanedProviderSession } from "../restartReconciliation.ts";
import {
  ProjectionSnapshotQuery,
  type ProjectionSnapshotQueryShape,
} from "../Services/ProjectionSnapshotQuery.ts";
import { ServerConfig } from "../../config.ts";
import { WorkspaceAccessPolicyLayer } from "../../workspace/Layers/WorkspaceAccessPolicy.ts";
import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { ProviderAdapterRequestError } from "../../provider/Errors.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";

function makeTestServerSettingsLayer(overrides: Partial<ServerSettings> = {}) {
  return ServerSettingsService.layerTest(overrides);
}

const asProjectId = (value: string): ProjectId => ProjectId.make(value);
const asItemId = (value: string): ProviderItemId => ProviderItemId.make(value);
const asEventId = (value: string): EventId => EventId.make(value);
const asMessageId = (value: string): MessageId => MessageId.make(value);
const asThreadId = (value: string): ThreadId => ThreadId.make(value);
const asTurnId = (value: string): TurnId => TurnId.make(value);

type LegacyProviderRuntimeEvent = {
  readonly type: string;
  readonly eventId: EventId;
  readonly provider: ProviderRuntimeEvent["provider"];
  readonly createdAt: string;
  readonly threadId: ThreadId;
  readonly turnId?: string | undefined;
  readonly itemId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly payload?: unknown | undefined;
  readonly [key: string]: unknown;
};

type LegacyTurnCompletedEvent = LegacyProviderRuntimeEvent & {
  readonly type: "turn.completed";
  readonly payload?: undefined;
  readonly status: "completed" | "failed" | "interrupted" | "cancelled";
  readonly errorMessage?: string | undefined;
};

function isLegacyTurnCompletedEvent(
  event: LegacyProviderRuntimeEvent,
): event is LegacyTurnCompletedEvent {
  return (
    event.type === "turn.completed" &&
    event.payload === undefined &&
    typeof event.status === "string"
  );
}

function createProviderServiceHarness() {
  const runtimeEventPubSub = Effect.runSync(PubSub.unbounded<ProviderRuntimeEvent>());
  const runtimeSessions: ProviderSession[] = [];

  const unsupported = () => Effect.die(new Error("Unsupported provider call in test")) as never;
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
    listSessions: () => Effect.succeed([...runtimeSessions]),
    getCapabilities: () => Effect.succeed({ sessionModelSwitch: "in-session" }),
    getInstanceInfo: (instanceId) => {
      const driverKind = ProviderDriverKind.make(String(instanceId));
      return Effect.succeed({
        instanceId,
        driverKind,
        displayName: undefined,
        enabled: true,
        continuationIdentity: {
          driverKind,
          continuationKey: `${driverKind}:instance:${instanceId}`,
        },
      });
    },
    rollbackConversation: () => unsupported(),
    get streamEvents() {
      return Stream.fromPubSub(runtimeEventPubSub);
    },
  };

  const setSession = (session: ProviderSession): void => {
    const existingIndex = runtimeSessions.findIndex((entry) => entry.threadId === session.threadId);
    if (existingIndex >= 0) {
      runtimeSessions[existingIndex] = session;
      return;
    }
    runtimeSessions.push(session);
  };

  const normalizeLegacyEvent = (event: LegacyProviderRuntimeEvent): ProviderRuntimeEvent => {
    if (isLegacyTurnCompletedEvent(event)) {
      const normalized: Extract<ProviderRuntimeEvent, { type: "turn.completed" }> = {
        ...(event as Omit<Extract<ProviderRuntimeEvent, { type: "turn.completed" }>, "payload">),
        payload: {
          state: event.status,
          ...(typeof event.errorMessage === "string" ? { errorMessage: event.errorMessage } : {}),
        },
      };
      return normalized;
    }

    return event as ProviderRuntimeEvent;
  };

  const emit = (event: LegacyProviderRuntimeEvent): void => {
    // Model the provider emitter's source runtime; explicit stale/missing identities
    // supplied by a test remain authoritative and are never overwritten.
    const session = runtimeSessions.find((entry) => entry.threadId === event.threadId);
    Effect.runSync(
      PubSub.publish(
        runtimeEventPubSub,
        normalizeLegacyEvent({
          ...(session?.runtimeSessionId ? { runtimeSessionId: session.runtimeSessionId } : {}),
          ...event,
        }),
      ),
    );
  };

  return {
    service,
    emit,
    setSession,
  };
}

type ProviderRuntimeTestReadModel = OrchestrationReadModel;
type ProviderRuntimeTestThread = ProviderRuntimeTestReadModel["threads"][number];
type ProviderRuntimeTestMessage = ProviderRuntimeTestThread["messages"][number];
type ProviderRuntimeTestProposedPlan = ProviderRuntimeTestThread["proposedPlans"][number];
type ProviderRuntimeTestActivity = ProviderRuntimeTestThread["activities"][number];
type ProviderRuntimeTestCheckpoint = ProviderRuntimeTestThread["checkpoints"][number];

async function waitForThread(
  readModel: () => Promise<ProviderRuntimeTestReadModel>,
  predicate: (thread: ProviderRuntimeTestThread) => boolean,
  timeoutMs = 2000,
  threadId: ThreadId = asThreadId("thread-1"),
) {
  const deadline = Date.now() + timeoutMs;
  const poll = async (): Promise<ProviderRuntimeTestThread> => {
    const snapshot = await readModel();
    const thread = snapshot.threads.find((entry) => entry.id === threadId);
    if (thread && predicate(thread)) {
      return thread;
    }
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for thread state");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    return poll();
  };
  return poll();
}

// Captured at import, before any test installs fake timers.
const realSetTimeout = globalThis.setTimeout;

/** Polls on real time, so it keeps working while a test drives fake timers by hand. */
async function untilReal(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    if (performance.now() >= deadline) {
      throw new Error("Timed out waiting for condition");
    }
    await new Promise<void>((resolve) => realSetTimeout(resolve, 5));
  }
}

interface RecordedActivityUpsert {
  readonly id: string;
  readonly kind: string;
  readonly payload: Record<string, unknown>;
}

/** Records every activity upsert the engine is asked to persist. */
function recordActivityUpserts() {
  const upserts: RecordedActivityUpsert[] = [];
  return {
    upserts,
    interceptDispatch: (
      command: OrchestrationCommand,
      dispatch: OrchestrationEngineShape["dispatch"],
    ) => {
      if (command.type === "thread.activity.append") {
        upserts.push({
          id: command.activity.id,
          kind: command.activity.kind,
          payload: (command.activity.payload ?? {}) as Record<string, unknown>,
        });
      }
      return dispatch(command);
    },
  };
}

describe("ProviderRuntimeIngestion", () => {
  let runtime: ManagedRuntime.ManagedRuntime<
    | OrchestrationEngineService
    | ProviderRuntimeIngestionService
    | ProjectionSnapshotQuery
    | SqlClient.SqlClient,
    unknown
  > | null = null;
  let scope: Scope.Closeable | null = null;
  const tempDirs: string[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    if (scope) {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    }
    scope = null;
    if (runtime) {
      await runtime.dispose();
    }
    runtime = null;
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  async function createHarness(options?: {
    callbackRuntime?: boolean;
    onCompletionObservation?: () => void;
    getThreadGoal?: NonNullable<ProviderServiceShape["getThreadGoal"]>;
    serverSettings?: Partial<ServerSettings>;
    readThreadHistory?: NonNullable<ProviderServiceShape["readThreadHistory"]>;
    /** Wraps the snapshot query ingestion reads through. */
    wrapSnapshotQuery?: (query: ProjectionSnapshotQueryShape) => ProjectionSnapshotQueryShape;
    /** Wraps every engine dispatch, so a test can interleave a competing command. */
    interceptDispatch?: (
      command: OrchestrationCommand,
      dispatch: OrchestrationEngineShape["dispatch"],
    ) => ReturnType<OrchestrationEngineShape["dispatch"]>;
    /** Hides the engine's in-memory read model, as a narrow engine double would. */
    omitReadModel?: boolean;
  }) {
    const workspaceRoot = makeTempDir("ryco-provider-project-");
    fs.mkdirSync(path.join(workspaceRoot, ".git"));
    const provider = createProviderServiceHarness();
    const engineLayer = OrchestrationEngineLive.pipe(
      Layer.provide(OrchestrationProjectionSnapshotQueryLive),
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
    const interceptDispatch = options?.interceptDispatch;
    const orchestrationLayer =
      interceptDispatch || options?.omitReadModel
        ? Layer.effect(
            OrchestrationEngineService,
            Effect.map(Effect.service(OrchestrationEngineService), (engine) => {
              const { getReadModel: _inMemoryModel, ...withoutReadModel } = engine;
              const visible = options?.omitReadModel ? withoutReadModel : engine;
              return interceptDispatch
                ? {
                    ...visible,
                    dispatch: (command: OrchestrationCommand) =>
                      interceptDispatch(command, engine.dispatch),
                  }
                : visible;
            }),
          ).pipe(Layer.provide(engineLayer))
        : engineLayer;
    const baseSnapshotLayer = OrchestrationProjectionSnapshotQueryLive.pipe(
      Layer.provide(RepositoryIdentityResolverLive),
      Layer.provide(SqlitePersistenceMemory),
    );
    const wrapSnapshotQuery = options?.wrapSnapshotQuery;
    const projectionSnapshotLayer = wrapSnapshotQuery
      ? Layer.effect(
          ProjectionSnapshotQuery,
          Effect.map(Effect.service(ProjectionSnapshotQuery), wrapSnapshotQuery),
        ).pipe(Layer.provide(baseSnapshotLayer))
      : baseSnapshotLayer;
    const completionLayer = options?.onCompletionObservation
      ? Layer.effect(
          CompletionReturnRepository,
          Effect.gen(function* () {
            const repository = yield* makeCompletionReturnRepository;
            return {
              ...repository,
              observe: (input: Parameters<typeof repository.observe>[0]) => {
                options.onCompletionObservation?.();
                return repository.observe(input);
              },
            };
          }),
        )
      : Layer.empty;
    const layer = ProviderRuntimeIngestionLive.pipe(
      Layer.provideMerge(completionLayer),
      Layer.provideMerge(orchestrationLayer),
      Layer.provideMerge(projectionSnapshotLayer),
      // Single shared liveness instance across ingestion (writer), the
      // engine, and the snapshot query (reader).
      Layer.provideMerge(ThreadBackgroundLiveness.layer),
      Layer.provideMerge(SqlitePersistenceMemory),
      Layer.provideMerge(
        Layer.succeed(ProviderService, {
          ...provider.service,
          ...(options?.getThreadGoal ? { getThreadGoal: options.getThreadGoal } : {}),
          ...(options?.readThreadHistory ? { readThreadHistory: options.readThreadHistory } : {}),
        }),
      ),
      Layer.provideMerge(makeTestServerSettingsLayer(options?.serverSettings)),
      Layer.provideMerge(WorkspaceAccessPolicyLayer(workspaceRoot)),
      Layer.provideMerge(ServerConfig.layerTest(workspaceRoot, workspaceRoot)),
      Layer.provideMerge(NodeServices.layer),
    );
    const harnessRuntime = ManagedRuntime.make(layer);
    runtime = harnessRuntime;
    const sql = await runtime.runPromise(Effect.service(SqlClient.SqlClient));
    const serverSettings = await harnessRuntime.runPromise(Effect.service(ServerSettingsService));
    const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
    const snapshotQuery = await runtime.runPromise(Effect.service(ProjectionSnapshotQuery));
    const ingestion = await runtime.runPromise(Effect.service(ProviderRuntimeIngestionService));
    const completionRepository = await runtime.runPromise(
      Effect.serviceOption(CompletionReturnRepository),
    );
    scope = await Effect.runPromise(Scope.make("sequential"));
    await Effect.runPromise(ingestion.start().pipe(Scope.provide(scope)));
    const drain = () => Effect.runPromise(ingestion.drain);

    const createdAt = new Date().toISOString();
    await Effect.runPromise(
      engine.dispatch({
        type: "project.create",
        commandId: CommandId.make("cmd-provider-project-create"),
        projectId: asProjectId("project-1"),
        title: "Provider Project",
        workspaceRoot,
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
        worktreePath: null,
        createdAt,
      }),
    );
    await Effect.runPromise(
      engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-seed"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "ready",
          ...(options?.callbackRuntime
            ? { runtimeSessionId: RuntimeSessionId.make("test-runtime") }
            : {}),
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: null,
          updatedAt: createdAt,
          lastError: null,
        },
        createdAt,
      }),
    );
    provider.setSession({
      ...(options?.callbackRuntime
        ? { runtimeSessionId: RuntimeSessionId.make("test-runtime") }
        : {}),
      provider: ProviderDriverKind.make("codex"),
      status: "ready",
      runtimeMode: "approval-required",
      threadId: ThreadId.make("thread-1"),
      createdAt,
      updatedAt: createdAt,
    });

    return {
      countEvents: (eventType: string) =>
        Effect.runPromise(
          sql<{ count: number }>`
            SELECT count(*) AS count FROM orchestration_events WHERE event_type = ${eventType}
          `.pipe(Effect.map((rows) => rows[0]!.count)),
        ),
      chunkCount: () =>
        Effect.runPromise(
          sql<{ count: number }>`SELECT count(*) AS count FROM projection_message_chunks`.pipe(
            Effect.map((rows) => rows[0]!.count),
          ),
        ),
      completionRepository,
      sql,
      workspaceRoot,
      attachmentsDir: path.join(workspaceRoot, "userdata", "attachments"),
      reconcileThread: (threadId: ThreadId, trigger?: HistoryRecoveryTrigger) =>
        Effect.runPromise(ingestion.reconcileThread!(threadId, trigger)),
      forkReconcileThread: (threadId: ThreadId, trigger?: HistoryRecoveryTrigger) =>
        Effect.runFork(ingestion.reconcileThread!(threadId, trigger)),
      engine,
      readModel: () => Effect.runPromise(snapshotQuery.getSnapshot()),
      readShell: () => Effect.runPromise(snapshotQuery.getShellSnapshot()),
      emit: provider.emit,
      setProviderSession: provider.setSession,
      drain,
      updateServerSettings: (patch: ServerSettingsPatch) =>
        Effect.runPromise(serverSettings.updateSettings(patch)),
    };
  }

  it("acknowledges delegated initial completion only after output finalization and never reads its ledger for text deltas", async () => {
    let observations = 0;
    const harness = await createHarness({
      callbackRuntime: true,
      onCompletionObservation: () => {
        observations += 1;
      },
    });
    if (Option.isNone(harness.completionRepository)) throw new Error("missing return repository");
    const repo = harness.completionRepository.value;
    const record = completionFixture({ childThreadId: asThreadId("thread-1") });
    await Effect.runPromise(repo.insert(record));
    const now = new Date().toISOString();
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("delegate-initial"),
        threadId: record.childThreadId,
        message: {
          messageId: record.initialMessageId,
          role: "user",
          text: "Fixture task",
          attachments: [],
        },
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdAt: now,
      }),
    );
    harness.emit({
      type: "turn.started",
      eventId: asEventId("delegate-start"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: record.childThreadId,
      turnId: "initial-turn",
    });
    await waitForThread(
      harness.readModel,
      (thread) => thread.session?.activeTurnId === "initial-turn",
    );
    for (let i = 0; i < 10; i++)
      harness.emit({
        type: "content.delta",
        eventId: asEventId(`delegate-delta-${i}`),
        provider: ProviderDriverKind.make("codex"),
        createdAt: now,
        threadId: record.childThreadId,
        turnId: "initial-turn",
        itemId: "answer",
        payload: { streamKind: "assistant_text", delta: "part " },
      });
    harness.emit({
      type: "item.completed",
      eventId: asEventId("delegate-item-done"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: record.childThreadId,
      turnId: "initial-turn",
      itemId: "answer",
      payload: { itemType: "assistant_message", status: "completed" },
    });
    await waitForThread(harness.readModel, (thread) =>
      thread.messages.some((message) => message.text === "part ".repeat(10) && !message.streaming),
    );
    await harness.drain();
    expect(observations).toBe(0);
    expect((await Effect.runPromise(repo.get(record.childThreadId)))?.settled).toBeNull();
    harness.emit({
      type: "task.started",
      eventId: asEventId("delegated-background-start"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: record.childThreadId,
      turnId: "initial-turn",
      payload: { taskId: "background", taskType: "agent" },
    });
    await waitForThread(harness.readModel, (thread) =>
      thread.activities.some((activity) => activity.kind === "task.started"),
    );
    await harness.drain();
    harness.emit({
      type: "turn.completed",
      eventId: asEventId("delegate-turn-done"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: record.childThreadId,
      turnId: "initial-turn",
      payload: { state: "completed" },
    });
    await waitForThread(harness.readModel, (thread) => thread.session?.status === "ready");
    await harness.drain();
    const persisted = await Effect.runPromise(repo.get(record.childThreadId));
    expect(persisted?.settled?.turnId).toBe("initial-turn");
    expect(persisted?.settled?.state).toBe("completed");
    expect(persisted?.settled?.backgroundPending).toBe(true);
    expect(observations).toBe(2);
    harness.emit({
      type: "task.completed",
      eventId: asEventId("delegated-background-complete"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: record.childThreadId,
      turnId: "initial-turn",
      payload: { taskId: "background", status: "completed" },
    });
    await waitForThread(harness.readModel, (thread) =>
      thread.activities.some((activity) => activity.kind === "task.completed"),
    );
    await harness.drain();
    expect(
      (await Effect.runPromise(repo.get(record.childThreadId)))?.settled?.backgroundPending,
    ).toBe(false);
    expect(observations).toBe(3);
    expect(
      await Effect.runPromise(repo.output(record.childThreadId, asTurnId("initial-turn"))),
    ).toEqual({ text: "part ".repeat(10), messageId: "assistant:answer", streaming: 0 });
  });

  it("returns a delegated child's narration, not a blank, when its turn ends on an HTML page", async () => {
    const harness = await createHarness({
      callbackRuntime: true,
      onCompletionObservation: () => {},
    });
    if (Option.isNone(harness.completionRepository)) throw new Error("missing return repository");
    const repo = harness.completionRepository.value;
    const record = completionFixture({ childThreadId: asThreadId("thread-1") });
    await Effect.runPromise(repo.insert(record));
    const at = (second: number) => `2026-10-07T10:00:${String(second).padStart(2, "0")}.000Z`;
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("delegate-render-initial"),
        threadId: record.childThreadId,
        message: {
          messageId: record.initialMessageId,
          role: "user",
          text: "Chart the revenue",
          attachments: [],
        },
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdAt: at(0),
      }),
    );
    const event = (type: string, id: string, second: number, rest: object) =>
      harness.emit({
        type,
        eventId: asEventId(id),
        provider: ProviderDriverKind.make("codex"),
        createdAt: at(second),
        threadId: record.childThreadId,
        turnId: "initial-turn",
        ...rest,
      } as ProviderRuntimeEvent);
    event("turn.started", "render-start", 1, {});
    await waitForThread(
      harness.readModel,
      (thread) => thread.session?.activeTurnId === "initial-turn",
    );
    // The agent narrates, then publishes the page and ends without more text.
    event("content.delta", "render-narration", 2, {
      itemId: "narration",
      payload: { streamKind: "assistant_text", delta: "Revenue grew 40%; Q3 led." },
    });
    event("item.completed", "render-narration-done", 3, {
      itemId: "narration",
      payload: { itemType: "assistant_message", status: "completed" },
    });
    await waitForThread(harness.readModel, (thread) =>
      thread.messages.some((message) => message.text.startsWith("Revenue") && !message.streaming),
    );
    await harness.drain();
    // What turnAttachmentDelivery publishes for ryco_html_render.
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.message.assistant.complete",
        commandId: CommandId.make("render-html-page"),
        threadId: record.childThreadId,
        messageId: MessageId.make("html-render-page"),
        turnId: asTurnId("initial-turn"),
        text: " ",
        attachments: [
          {
            type: "file",
            id: "thread-1-page",
            name: "Revenue.html",
            mimeType: "text/html",
            sizeBytes: 100,
            htmlRender: { title: "Revenue", height: 400 },
          },
        ],
        createdAt: at(4),
      }),
    );
    await harness.drain();
    event("turn.completed", "render-done", 5, { payload: { state: "completed" } });
    await waitForThread(harness.readModel, (thread) => thread.session?.status === "ready");
    await harness.drain();

    const thread = (await harness.readModel()).threads.find(
      (entry) => entry.id === record.childThreadId,
    );
    const narration = thread?.messages.find((message) => message.text.startsWith("Revenue"));
    expect(thread?.latestTurn?.assistantMessageId).toBe(narration?.id);
    expect(
      await Effect.runPromise(repo.output(record.childThreadId, asTurnId("initial-turn"))),
    ).toEqual({
      text: "Revenue grew 40%; Q3 led.",
      messageId: "assistant:narration",
      streaming: 0,
    });
  });

  it("does not resurrect a cleared native goal from a delayed update", async () => {
    let reads = 0;
    const harness = await createHarness({
      getThreadGoal: () => {
        reads += 1;
        return Effect.succeed(null);
      },
    });
    const now = new Date().toISOString();
    await harness.emit({
      type: "thread.goal.updated",
      eventId: asEventId("delayed-goal"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: now,
      payload: {
        goal: {
          objective: "Old goal",
          status: "active",
          tokenBudget: null,
          tokensUsed: 0,
          timeUsedSeconds: 0,
          createdAt: now,
          updatedAt: now,
        },
      },
    });
    await waitForThread(harness.readModel, () => reads > 0);
    await harness.drain();
    expect((await harness.readModel()).threads[0]?.goal).toBeNull();
  });

  it("restores missed completed history through persistence and rejects stale recovery commands", async () => {
    const threadId = asThreadId("thread-1");
    const instanceId = ProviderInstanceId.make("codex");
    const runtimeSessionId = RuntimeSessionId.make("recovery-runtime");
    const turnId = TurnId.make("completed-turn");
    const at = "2026-09-05T10:00:00.000Z";
    const harness = await createHarness({
      readThreadHistory: () =>
        Effect.succeed(
          Option.some({
            binding: {
              threadId,
              provider: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              runtimeSessionId,
              resumeCursor: { threadId: "remote-thread" },
            },
            history: {
              messages: [
                {
                  id: MessageId.make("user:remote-prompt"),
                  turnId,
                  role: "user",
                  text: "question",
                  createdAt: at,
                },
                {
                  id: MessageId.make("assistant:partial"),
                  turnId,
                  role: "assistant",
                  text: "complete response",
                  createdAt: at,
                },
                {
                  id: MessageId.make("assistant:missing"),
                  turnId,
                  role: "assistant",
                  text: "previously missing",
                  createdAt: at,
                },
              ],
              items: [],
              completedTurnIds: [turnId],
              failedTurnIds: [],
            },
          }),
        ),
    });
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("recovery-user-start"),
        threadId,
        message: {
          messageId: MessageId.make("local-prompt"),
          role: "user",
          text: "question",
          attachments: [],
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        createdAt: "2026-09-05T09:59:59.900Z",
      }),
    );
    const before = (await harness.readModel()).threads[0]!;
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        threadId,
        commandId: CommandId.make("recovery-session"),
        createdAt: at,
        session: {
          ...before.session!,
          providerInstanceId: instanceId,
          runtimeSessionId,
          activeTurnId: turnId,
          status: "running",
          updatedAt: at,
        },
      }),
    );
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.message.assistant.delta",
        threadId,
        commandId: CommandId.make("partial-message"),
        messageId: MessageId.make("assistant:partial"),
        turnId,
        delta: "complete",
        createdAt: at,
      }),
    );
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.activity.append",
        commandId: CommandId.make("recovery-pending-input"),
        threadId,
        activity: {
          id: asEventId("recovery-pending-input"),
          kind: "user-input.requested",
          turnId,
          payload: { requestId: "abandoned-question", runtimeSessionId },
          tone: "info",
          summary: "Question",
          createdAt: at,
        },
        createdAt: at,
      }),
    );
    expect(await harness.chunkCount()).toBeGreaterThan(0);
    await harness.reconcileThread(threadId);
    expect(await harness.chunkCount()).toBe(0);
    const recovered = (await harness.readModel()).threads[0]!;
    expect(recovered.messages.map((message) => message.text)).toEqual([
      "question",
      "complete response",
      "previously missing",
    ]);
    expect(recovered.messages.every((message) => !message.streaming)).toBe(true);
    expect(recovered.session?.activeTurnId).toBeNull();
    expect(recovered.session?.status).toBe("ready");
    // The restore's session-set finalizes the recovered turn with the provider's verdict.
    expect(recovered.latestTurn).toMatchObject({ turnId, state: "completed" });
    expect(recovered.latestTurn?.completedAt).not.toBeNull();
    expect(derivePendingThreadRequestState(recovered.activities).pendingUserInputCount).toBe(0);
    for (const itemId of ["partial", "missing"]) {
      harness.emit({
        type: "content.delta",
        eventId: asEventId(`late-${itemId}`),
        provider: ProviderDriverKind.make("codex"),
        providerInstanceId: instanceId,
        runtimeSessionId,
        threadId,
        turnId,
        itemId: ProviderItemId.make(itemId),
        createdAt: at,
        payload: { streamKind: "assistant_text", delta: "late duplicate" },
      });
    }
    await harness.drain();
    expect((await harness.readModel()).threads[0]?.messages).toEqual(recovered.messages);
    await harness.reconcileThread(threadId);
    expect((await harness.readModel()).threads[0]?.messages).toEqual(recovered.messages);

    const stale = {
      type: "thread.history.restore" as const,
      threadId,
      providerInstanceId: instanceId,
      runtimeSessionId,
      commandId: CommandId.make("stale-history"),
      expectedUpdatedAt: at,
      messages: [{ ...recovered.messages[0]!, text: "stale overwrite" }],
      activities: [],
      completedTurnIds: [turnId],
      failedTurnIds: [],
      createdAt: at,
    };
    await expect(Effect.runPromise(harness.engine.dispatch(stale))).rejects.toThrow(
      "Thread changed",
    );
    expect((await harness.readModel()).threads[0]?.messages).toEqual(recovered.messages);
    await expect(
      Effect.runPromise(
        harness.engine.dispatch({
          ...stale,
          commandId: CommandId.make("wrong-epoch-history"),
          expectedUpdatedAt: recovered.updatedAt,
          runtimeSessionId: RuntimeSessionId.make("other-runtime"),
        }),
      ),
    ).rejects.toThrow("Thread changed");
  });

  it.each([
    { name: "bounded repair reads", bounded: true },
    { name: "the full-thread fallback", bounded: false },
  ])("restores history the same way through $name", async ({ bounded }) => {
    const threadId = asThreadId("thread-1");
    const instanceId = ProviderInstanceId.make("codex");
    const runtimeSessionId = RuntimeSessionId.make("bounded-runtime");
    const turnId = TurnId.make("bounded-turn");
    const otherTurnId = TurnId.make("unrelated-turn");
    const at = "2026-09-05T10:00:00.000Z";
    const reads = { detail: 0, repair: 0 };
    const harness = await createHarness({
      wrapSnapshotQuery: (query) => {
        const { getThreadHistoryRepairContext, ...rest } = query;
        return {
          ...rest,
          getThreadDetailById: (id) => {
            reads.detail += 1;
            return query.getThreadDetailById(id);
          },
          ...(bounded && getThreadHistoryRepairContext
            ? {
                getThreadHistoryRepairContext: (input) => {
                  reads.repair += 1;
                  return getThreadHistoryRepairContext(input);
                },
              }
            : {}),
        };
      },
      readThreadHistory: () =>
        Effect.succeed(
          Option.some({
            binding: {
              threadId,
              provider: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              runtimeSessionId,
              resumeCursor: { threadId: "remote-thread" },
            },
            history: {
              messages: [
                {
                  id: MessageId.make("assistant:partial"),
                  turnId,
                  role: "assistant",
                  text: "complete response",
                  createdAt: at,
                },
                {
                  id: MessageId.make("assistant:missing"),
                  turnId,
                  role: "assistant",
                  text: "previously missing",
                  createdAt: at,
                },
              ],
              items: [
                {
                  type: "item.completed",
                  eventId: asEventId("history-tool-known"),
                  provider: ProviderDriverKind.make("codex"),
                  threadId,
                  turnId,
                  itemId: RuntimeItemId.make("tool-known"),
                  createdAt: at,
                  payload: { itemType: "command_execution", status: "completed", title: "ls" },
                },
                {
                  type: "item.completed",
                  eventId: asEventId("history-tool-missing"),
                  provider: ProviderDriverKind.make("codex"),
                  threadId,
                  turnId,
                  itemId: RuntimeItemId.make("tool-missing"),
                  createdAt: at,
                  payload: { itemType: "command_execution", status: "completed", title: "pwd" },
                },
              ],
              completedTurnIds: [turnId],
              failedTurnIds: [],
            },
          }),
        ),
    });
    const before = (await harness.readModel()).threads[0]!;
    const dispatch = (command: OrchestrationCommand) =>
      Effect.runPromise(harness.engine.dispatch(command));
    await dispatch({
      type: "thread.session.set",
      threadId,
      commandId: CommandId.make("bounded-session"),
      createdAt: at,
      session: {
        ...before.session!,
        providerInstanceId: instanceId,
        runtimeSessionId,
        activeTurnId: turnId,
        status: "running",
        updatedAt: at,
      },
    });
    await dispatch({
      type: "thread.message.assistant.delta",
      threadId,
      commandId: CommandId.make("bounded-partial"),
      messageId: MessageId.make("assistant:partial"),
      turnId,
      delta: "complete",
      createdAt: at,
    });
    // The tool the transcript already shows, and a large unrelated activity it cannot match.
    await dispatch({
      type: "thread.activity.append",
      commandId: CommandId.make("bounded-known-tool"),
      threadId,
      activity: {
        id: asEventId("local-known-tool"),
        kind: "tool.completed",
        turnId,
        payload: { providerItemId: "tool-known", itemType: "command_execution" },
        tone: "tool",
        summary: "ls",
        createdAt: at,
      },
      createdAt: at,
    });
    await dispatch({
      type: "thread.activity.append",
      commandId: CommandId.make("bounded-unrelated"),
      threadId,
      activity: {
        id: asEventId("unrelated-output"),
        kind: "tool.completed",
        turnId: otherTurnId,
        payload: { providerItemId: "tool-known", output: "x".repeat(64 * 1024) },
        tone: "tool",
        summary: "old",
        createdAt: at,
      },
      createdAt: at,
    });
    await dispatch({
      type: "thread.activity.append",
      commandId: CommandId.make("bounded-pending-input"),
      threadId,
      activity: {
        id: asEventId("bounded-pending-input"),
        kind: "user-input.requested",
        turnId,
        payload: { requestId: "bounded-question", runtimeSessionId },
        tone: "info",
        summary: "Question",
        createdAt: at,
      },
      createdAt: at,
    });

    reads.detail = 0;
    await harness.reconcileThread(threadId);
    expect(reads).toEqual(bounded ? { detail: 0, repair: 1 } : { detail: 1, repair: 0 });
    const recovered = (await harness.readModel()).threads[0]!;
    expect(recovered.messages.map((message) => [message.text, message.streaming])).toEqual([
      ["complete response", false],
      ["previously missing", false],
    ]);
    expect(
      recovered.activities
        .filter((activity) => activity.kind.startsWith("tool."))
        .map((activity) => activity.id)
        .toSorted(),
    ).toEqual(
      ["local-known-tool", "unrelated-output", expect.stringContaining("tool-missing")].toSorted(),
    );
    expect(derivePendingThreadRequestState(recovered.activities).pendingUserInputCount).toBe(0);
    expect(recovered.session?.activeTurnId).toBeNull();
  });

  it("spaces a thread's history reads instead of reading on every signal", async () => {
    let reads = 0;
    const harness = await createHarness({
      readThreadHistory: () =>
        Effect.sync(() => {
          reads += 1;
          return Option.none();
        }),
    });
    const threadId = asThreadId("thread-1");
    await harness.reconcileThread(threadId);
    await harness.reconcileThread(threadId);
    await harness.reconcileThread(threadId, "session-settled");
    expect(reads).toBe(1);
  });

  it("backs off a thread whose history read fails", async () => {
    let reads = 0;
    const harness = await createHarness({
      readThreadHistory: () =>
        Effect.suspend(() => {
          reads += 1;
          return Effect.fail(
            new ProviderAdapterRequestError({
              provider: "codex",
              method: "thread/read",
              detail: "codex app-server could not start",
            }),
          );
        }),
    });
    const threadId = asThreadId("thread-1");
    await harness.reconcileThread(threadId);
    await harness.reconcileThread(threadId, "session-settled");
    expect(reads).toBe(1);
  });

  it("defers a settle that a recent read spaces out to one trailing read", async () => {
    let reads = 0;
    const harness = await createHarness({
      readThreadHistory: () =>
        Effect.sync(() => {
          reads += 1;
          return Option.none();
        }),
    });
    const threadId = asThreadId("thread-1");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      await harness.reconcileThread(threadId);
      // The turn ends 10 s after the thread was opened, and then another one.
      await vi.advanceTimersByTimeAsync(10_000);
      await harness.reconcileThread(threadId, "session-settled");
      await harness.reconcileThread(threadId, "session-settled");
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(HISTORY_RECOVERY_SETTLED_SPACING_MS - 10_000);
      await vi.waitFor(() => expect(reads).toBe(2));
      await vi.advanceTimersByTimeAsync(2 * HISTORY_RECOVERY_SETTLED_SPACING_MS);
      expect(reads).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("backs off the trailing read of a settle when the read in flight then fails", async () => {
    let reads = 0;
    const started = Effect.runSync(Deferred.make<void>());
    const release = Effect.runSync(Deferred.make<void>());
    const harness = await createHarness({
      readThreadHistory: () =>
        Effect.suspend(() => {
          reads += 1;
          return reads === 1
            ? Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(
                  Effect.fail(
                    new ProviderAdapterRequestError({
                      provider: "codex",
                      method: "thread/read",
                      detail: "codex app-server could not start",
                    }),
                  ),
                ),
              )
            : Effect.succeed(Option.none());
        }),
    });
    const threadId = asThreadId("thread-1");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      const fiber = harness.forkReconcileThread(threadId);
      await Effect.runPromise(Deferred.await(started));
      // The turn ends while the open's read is running: one trailing read is deferred.
      await harness.reconcileThread(threadId, "session-settled");
      await vi.advanceTimersByTimeAsync(5_000);
      await Effect.runPromise(Deferred.succeed(release, undefined));
      await Effect.runPromise(Fiber.join(fiber));
      // The trailing read is due before the failure's backoff has passed.
      await vi.advanceTimersByTimeAsync(HISTORY_RECOVERY_SETTLED_SPACING_MS);
      await harness.drain();
      expect(reads).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("spaces the next read after a read its subscription interrupted", async () => {
    let reads = 0;
    const started = Effect.runSync(Deferred.make<void>());
    const harness = await createHarness({
      readThreadHistory: () =>
        Effect.sync(() => {
          reads += 1;
        }).pipe(Effect.andThen(Deferred.succeed(started, undefined)), Effect.andThen(Effect.never)),
    });
    const threadId = asThreadId("thread-1");
    const fiber = harness.forkReconcileThread(threadId);
    await Effect.runPromise(Deferred.await(started));
    await Effect.runPromise(Fiber.interrupt(fiber));
    await harness.reconcileThread(threadId);
    expect(reads).toBe(1);
  });

  it("settles a running turn the provider says ended when a liveness check reads it", async () => {
    const threadId = asThreadId("thread-1");
    const instanceId = ProviderInstanceId.make("codex");
    const runtimeSessionId = RuntimeSessionId.make("liveness-runtime");
    const turnId = TurnId.make("liveness-turn");
    const harness = await createHarness({
      readThreadHistory: () =>
        Effect.succeed(
          Option.some({
            binding: {
              threadId,
              provider: ProviderDriverKind.make("codex"),
              providerInstanceId: instanceId,
              runtimeSessionId,
              resumeCursor: { threadId: "remote-thread" },
            },
            history: {
              messages: [],
              items: [],
              completedTurnIds: [turnId],
              failedTurnIds: [],
            },
          }),
        ),
    });
    const before = (await harness.readModel()).threads[0]!;
    const at = "2026-10-15T10:00:00.000Z";
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        threadId,
        commandId: CommandId.make("liveness-session"),
        createdAt: at,
        session: {
          ...before.session!,
          providerInstanceId: instanceId,
          runtimeSessionId,
          activeTurnId: turnId,
          status: "running",
          updatedAt: at,
        },
      }),
    );

    await harness.reconcileThread(threadId, "liveness");
    expect((await harness.readModel()).threads[0]?.session?.activeTurnId).toBeNull();
  });

  // After "Turn into project…" the stopped binding still records the moved-away chat folder.
  it("reads provider history where the thread runs now", async () => {
    const reads: Array<string | undefined> = [];
    const harness = await createHarness({
      readThreadHistory: (_threadId, input) =>
        Effect.sync(() => {
          reads.push(input?.cwd);
          return Option.none();
        }),
    });
    const movedRoot = makeTempDir("ryco-provider-promoted-");
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "project.meta.update",
        commandId: CommandId.make("cmd-project-moved"),
        projectId: asProjectId("project-1"),
        workspaceRoot: movedRoot,
      }),
    );
    await harness.reconcileThread(asThreadId("thread-1"));
    expect(reads).toEqual([movedRoot]);
  });

  it("expires previous-turn requests on turn start while retaining current requests", async () => {
    const harness = await createHarness({ callbackRuntime: true });
    const threadId = asThreadId("thread-1");
    for (const [requestId, turnId] of [
      ["old-input", "old-turn"],
      ["current-input", "new-turn"],
    ]) {
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.activity.append",
          commandId: CommandId.make(`seed-${requestId}`),
          threadId,
          activity: {
            id: asEventId(`seed-${requestId}`),
            kind: "user-input.requested",
            turnId: asTurnId(turnId!),
            payload: { requestId, runtimeSessionId: "test-runtime" },
            tone: "info",
            summary: "Question",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          createdAt: "2026-01-01T00:00:00.000Z",
        }),
      );
    }
    harness.emit({
      type: "turn.started",
      eventId: asEventId("superseding-turn"),
      provider: ProviderDriverKind.make("codex"),
      threadId,
      turnId: asTurnId("new-turn"),
      createdAt: "2026-01-01T00:00:01.000Z",
    });
    await harness.drain();
    const thread = (await harness.readModel()).threads.find((entry) => entry.id === threadId)!;
    const resolutions = thread.activities.filter(
      (activity) => activity.kind === "provider.user-input.respond.failed",
    );
    expect(resolutions.map((activity) => activity.payload)).toMatchObject([
      { requestId: "old-input", responseState: "invalidated" },
    ]);
    expect(derivePendingThreadRequestState(thread.activities).pendingUserInputCount).toBe(1);
  });

  it("maps turn started/completed events into thread session updates", async () => {
    const harness = await createHarness({ callbackRuntime: true });
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: now,
      turnId: asTurnId("turn-1"),
    });

    await waitForThread(
      harness.readModel,
      (thread) => thread.session?.status === "running" && thread.session?.activeTurnId === "turn-1",
    );

    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: new Date().toISOString(),
      turnId: asTurnId("turn-1"),
      payload: {
        state: "failed",
        errorMessage: "turn failed",
      },
    });

    const thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.session?.status === "error" &&
        entry.session?.activeTurnId === null &&
        entry.session?.lastError === "turn failed",
    );
    expect(thread.session?.status).toBe("error");
    expect(thread.session?.lastError).toBe("turn failed");
  });

  it.each(["turn.completed", "turn.aborted"] as const)(
    "clears abandoned requests on %s and allows settlement",
    async (type) => {
      const harness = await createHarness({ callbackRuntime: true });
      const threadId = ThreadId.make("thread-1");
      const turnId = TurnId.make("turn-pending");
      harness.emit({
        type: "turn.started",
        eventId: asEventId("pending-start"),
        provider: ProviderDriverKind.make("codex"),
        threadId,
        turnId,
        createdAt: "2026-01-01T00:00:01.000Z",
      });
      await harness.drain();
      for (const kind of ["approval", "user-input"]) {
        await Effect.runPromise(
          harness.engine.dispatch({
            type: "thread.activity.append",
            commandId: CommandId.make(`pending-${kind}`),
            threadId,
            activity: {
              id: asEventId(`pending-${kind}`),
              kind: `${kind}.requested`,
              payload: {
                requestId: `request-${kind}`,
                requestKind: "command",
                runtimeSessionId: "test-runtime",
              },
              tone: "info",
              summary: "Input needed",
              turnId,
              createdAt: "2026-01-01T00:00:02.000Z",
            },
            createdAt: "2026-01-01T00:00:02.000Z",
          }),
        );
      }
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.approval.respond",
          commandId: CommandId.make("pending-approval-attempt"),
          threadId,
          requestId: ApprovalRequestId.make("request-approval"),
          decision: "accept",
          approvalIdentity: {
            requestEventId: asEventId("pending-approval"),
            runtimeSessionId: RuntimeSessionId.make("test-runtime"),
          },
          createdAt: "2026-01-01T00:00:02.500Z",
        }),
      );
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.user-input.respond",
          commandId: CommandId.make("pending-question-attempt"),
          threadId,
          requestId: ApprovalRequestId.make("request-user-input"),
          answers: { answer: "Yes" },
          userInputIdentity: {
            requestEventId: asEventId("pending-user-input"),
            runtimeSessionId: RuntimeSessionId.make("test-runtime"),
          },
          createdAt: "2026-01-01T00:00:02.500Z",
        }),
      );
      harness.emit({
        type,
        eventId: asEventId("pending-complete"),
        provider: ProviderDriverKind.make("codex"),
        threadId,
        turnId,
        createdAt: "2026-01-01T00:00:03.000Z",
        payload: type === "turn.completed" ? { state: "completed" } : { reason: "interrupted" },
      });
      await harness.drain();
      const thread = (await harness.readModel()).threads.find((entry) => entry.id === threadId)!;
      expect(thread.activities.some((activity) => activity.kind === "approval.resolved")).toBe(
        false,
      );
      expect(
        thread.activities.find((activity) => activity.kind === "provider.approval.respond.failed")
          ?.payload,
      ).toMatchObject({
        requestId: "request-approval",
        responseState: "invalidated",
        approvalIdentity: { requestEventId: "pending-approval", runtimeSessionId: "test-runtime" },
        responseAttemptId: "pending-approval-attempt",
      });
      expect(thread.activities.some((activity) => activity.kind === "user-input.resolved")).toBe(
        false,
      );
      expect(
        thread.activities.find((activity) => activity.kind === "provider.user-input.respond.failed")
          ?.payload,
      ).toMatchObject({
        requestId: "request-user-input",
        responseState: "invalidated",
        userInputIdentity: {
          requestEventId: "pending-user-input",
          runtimeSessionId: "test-runtime",
        },
        responseAttemptId: "pending-question-attempt",
      });
      expect(thread.session?.status).toBe("ready");
      // The releasing session-set finalizes the turn; settlement no longer waits for a
      // checkpoint capture (CheckpointReactor is not part of this harness).
      expect(thread.latestTurn).toMatchObject({
        turnId,
        state: type === "turn.completed" ? "completed" : "interrupted",
      });
      expect(derivePendingThreadRequestState(thread.activities)).toMatchObject({
        hasPendingApprovals: false,
        hasPendingUserInput: false,
      });
      expect(
        (await harness.readShell()).threads.find((entry) => entry.id === threadId),
      ).toMatchObject({
        hasPendingApprovals: false,
        hasPendingUserInput: false,
      });
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.settle",
          commandId: CommandId.make("settle-after-abandoned-input"),
          threadId,
        }),
      );
      expect(
        (await harness.readModel()).threads.find((entry) => entry.id === threadId)?.settledOverride,
      ).toBe("settled");
    },
  );

  it("rejects an untargeted turn completion when no turn is active", async () => {
    const harness = await createHarness();
    const seededAt = "2026-01-01T00:00:00.000Z";
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-seed-untargeted-completion"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "starting",
          providerName: "claudeAgent",
          runtimeMode: "approval-required",
          activeTurnId: null,
          updatedAt: seededAt,
          lastError: null,
        },
        createdAt: seededAt,
      }),
    );

    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed-untargeted"),
      provider: ProviderDriverKind.make("claudeAgent"),
      createdAt: seededAt,
      threadId: asThreadId("thread-1"),
      payload: { state: "completed" },
    });

    await harness.drain();
    const readModel = await harness.readModel();
    const thread = readModel.threads.find((entry) => entry.id === ThreadId.make("thread-1"));
    expect(thread?.session?.status).toBe("starting");
    expect(thread?.session?.activeTurnId).toBeNull();
  });

  it("accepts a targeted turn completion when no turn is active", async () => {
    const harness = await createHarness();
    const seededAt = "2026-01-01T00:00:00.000Z";
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-seed-targeted-completion"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "starting",
          providerName: "claudeAgent",
          runtimeMode: "approval-required",
          activeTurnId: null,
          updatedAt: seededAt,
          lastError: null,
        },
        createdAt: seededAt,
      }),
    );

    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed-targeted-late"),
      provider: ProviderDriverKind.make("claudeAgent"),
      createdAt: seededAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-late"),
      payload: { state: "completed" },
    });

    await waitForThread(harness.readModel, (thread) => thread.session?.status === "ready");
  });

  it.each([
    ["session.exited", { reason: "restarted for a model switch" }],
    ["runtime.error", { message: "old runtime failed while shutting down" }],
  ] as const)(
    "fences a replaced runtime's %s that reaches the engine after the restart bound its successor",
    async (staleType, stalePayload) => {
      // Thread c8d50937: an in-session Claude model switch restarts the session. The old
      // runtime's `session.exited` passes ingestion's pre-check while the thread still names
      // it, but the restart's bind of the new runtime commits before that session-set does.
      const threadId = asThreadId("thread-1");
      const instance = ProviderInstanceId.make("claudeAgent");
      const oldRuntime = RuntimeSessionId.make("runtime-a0e7016f");
      const newRuntime = RuntimeSessionId.make("runtime-3f8cad48");
      const session = (runtimeSessionId: RuntimeSessionId, updatedAt: string) => ({
        threadId,
        status: "ready" as const,
        providerName: "claudeAgent",
        providerInstanceId: instance,
        runtimeSessionId,
        runtimeMode: "full-access" as const,
        activeTurnId: null,
        lastError: null,
        updatedAt,
      });
      let bindInterleaved = false;
      const harness = await createHarness({
        interceptDispatch: (command, dispatch) =>
          Effect.gen(function* () {
            if (
              !bindInterleaved &&
              command.type === "thread.session.set" &&
              command.commandId.startsWith("provider:evt-old-runtime:")
            ) {
              bindInterleaved = true;
              const boundAt = new Date().toISOString();
              yield* dispatch({
                type: "thread.session.set",
                commandId: CommandId.make("server:provider-session-set:restart"),
                threadId,
                session: session(newRuntime, boundAt),
                createdAt: boundAt,
              });
            }
            return yield* dispatch(command);
          }),
      });
      const seededAt = new Date().toISOString();
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.session.set",
          commandId: CommandId.make("cmd-session-old-runtime"),
          threadId,
          session: session(oldRuntime, seededAt),
          createdAt: seededAt,
        }),
      );

      harness.emit({
        type: staleType,
        eventId: asEventId("evt-old-runtime"),
        provider: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: instance,
        runtimeSessionId: oldRuntime,
        threadId,
        createdAt: new Date().toISOString(),
        payload: stalePayload,
      });
      await harness.drain();
      expect(bindInterleaved).toBe(true);
      let thread = (await harness.readModel()).threads.find((entry) => entry.id === threadId);
      expect(thread?.session).toMatchObject({ status: "ready", runtimeSessionId: newRuntime });
      // Nothing else of the stale event applied either.
      expect(thread?.activities.some((entry) => entry.id === "evt-old-runtime")).toBe(false);

      // The new runtime's turn is ingested instead of being dropped as a runtime mismatch.
      harness.emit({
        type: "turn.started",
        eventId: asEventId("evt-new-turn-started"),
        provider: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: instance,
        runtimeSessionId: newRuntime,
        threadId,
        turnId: asTurnId("turn-notes"),
        createdAt: new Date().toISOString(),
        payload: {},
      });
      await harness.drain();
      thread = (await harness.readModel()).threads.find((entry) => entry.id === threadId);
      expect(thread?.session).toMatchObject({
        status: "running",
        runtimeSessionId: newRuntime,
        activeTurnId: "turn-notes",
      });
    },
  );

  it("fences late A1 lifecycle events after A1 -> B -> A2", async () => {
    const harness = await createHarness({ callbackRuntime: true });
    const threadId = asThreadId("thread-1");
    const codexInstanceId = ProviderInstanceId.make("codex");
    const runtimeA1 = RuntimeSessionId.make("runtime-a1");
    const runtimeB = RuntimeSessionId.make("runtime-b");
    const runtimeA2 = RuntimeSessionId.make("runtime-a2");

    for (const [commandId, providerName, providerInstanceId, runtimeSessionId] of [
      ["cmd-session-a1", "codex", codexInstanceId, runtimeA1],
      ["cmd-session-b", "claudeAgent", ProviderInstanceId.make("claudeAgent"), runtimeB],
      ["cmd-session-a2", "codex", codexInstanceId, runtimeA2],
    ] as const) {
      const createdAt = new Date().toISOString();
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.session.set",
          commandId: CommandId.make(commandId),
          threadId,
          session: {
            threadId,
            status: "ready",
            providerName,
            providerInstanceId,
            runtimeSessionId,
            runtimeMode: "approval-required",
            activeTurnId: null,
            updatedAt: createdAt,
            lastError: null,
          },
          createdAt,
        }),
      );
    }
    harness.setProviderSession({
      provider: ProviderDriverKind.make("codex"),
      providerInstanceId: codexInstanceId,
      runtimeSessionId: runtimeA2,
      status: "ready",
      runtimeMode: "approval-required",
      threadId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    harness.emit({
      type: "session.exited",
      eventId: asEventId("evt-late-a1-session-exited"),
      provider: ProviderDriverKind.make("codex"),
      providerInstanceId: codexInstanceId,
      runtimeSessionId: runtimeA1,
      threadId,
      createdAt: new Date().toISOString(),
      payload: { reason: "late source shutdown" },
    });
    for (const [type, eventId] of [
      ["content.delta", "evt-late-a1-assistant-delta"],
      ["item.started", "evt-late-a1-tool-started"],
      ["request.opened", "evt-late-a1-request-opened"],
      ["turn.plan.updated", "evt-late-a1-plan-updated"],
      ["subagent.started", "evt-late-a1-subagent-started"],
      ["runtime.error", "evt-late-a1-runtime-error"],
    ] as const) {
      // Deliberately minimal payloads prove the epoch guard runs before any
      // event-specific decoding, buffering, or mutation.
      harness.emit({
        type,
        eventId: asEventId(eventId),
        provider: ProviderDriverKind.make("codex"),
        providerInstanceId: codexInstanceId,
        runtimeSessionId: runtimeA1,
        threadId,
        turnId: asTurnId("turn-a1-late"),
        createdAt: new Date().toISOString(),
        payload: {},
      });
    }
    await harness.drain();

    let readModel = await harness.readModel();
    let thread = readModel.threads.find((entry) => entry.id === threadId);
    expect(thread?.session?.status).toBe("ready");
    expect(thread?.session?.providerInstanceId).toBe(codexInstanceId);
    expect(thread?.session?.runtimeSessionId).toBe(runtimeA2);
    expect(thread?.activities.some((entry) => entry.id === "evt-late-a1-session-exited")).toBe(
      false,
    );
    expect(thread?.messages).toHaveLength(0);
    expect(thread?.activities).toHaveLength(0);
    expect(thread?.proposedPlans).toHaveLength(0);

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-current-a2-turn-started"),
      provider: ProviderDriverKind.make("codex"),
      providerInstanceId: codexInstanceId,
      runtimeSessionId: runtimeA2,
      threadId,
      turnId: asTurnId("turn-a2"),
      createdAt: new Date().toISOString(),
    });
    thread = await waitForThread(
      harness.readModel,
      (entry) => entry.session?.activeTurnId === "turn-a2",
    );
    expect(thread.session?.status).toBe("running");
    expect(thread.session?.runtimeSessionId).toBe(runtimeA2);

    readModel = await harness.readModel();
    expect(
      readModel.threads.find((entry) => entry.id === threadId)?.session?.runtimeSessionId,
    ).toBe(runtimeA2);
  });

  it("deduplicates replayed provider turn.started events and does not reopen closed turns", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();
    const turnId = asTurnId("turn-provider-replay");
    const startEvent = {
      type: "turn.started",
      eventId: asEventId("evt-turn-started-provider-replay"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: now,
      turnId,
    } satisfies LegacyProviderRuntimeEvent;

    harness.emit(startEvent);
    harness.emit(startEvent);
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-provider-replay",
    );
    await harness.drain();

    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed-provider-replay"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: new Date().toISOString(),
      turnId,
      payload: {
        state: "completed",
      },
    });

    await waitForThread(
      harness.readModel,
      (thread) => thread.session?.status === "ready" && thread.session?.activeTurnId === null,
    );

    harness.emit(startEvent);
    harness.emit({
      ...startEvent,
      eventId: asEventId("evt-turn-started-provider-replay-fresh-id"),
      createdAt: new Date().toISOString(),
    });
    await harness.drain();

    const readModel = await harness.readModel();
    const thread = readModel.threads.find((entry) => entry.id === asThreadId("thread-1"));
    expect(thread?.session?.status).toBe("ready");
    expect(thread?.session?.activeTurnId).toBeNull();

    const events = await Effect.runPromise(
      Stream.runCollect(harness.engine.readEvents(0)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );
    const runningSessionSets = events.filter(
      (event) =>
        event.type === "thread.session-set" &&
        event.payload.session.status === "running" &&
        event.payload.session.activeTurnId === turnId,
    );
    expect(runningSessionSets).toHaveLength(1);
  });

  it("maps turn.aborted into a terminal interrupted turn and clears the active session turn", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();
    const turnId = asTurnId("turn-provider-aborted");

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-provider-aborted"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: now,
      turnId,
    });

    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-provider-aborted",
    );

    harness.emit({
      type: "turn.aborted",
      eventId: asEventId("evt-turn-aborted-provider-aborted"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: new Date().toISOString(),
      turnId,
      payload: {
        reason: "user interrupted",
      },
    });

    const thread = await waitForThread(
      harness.readModel,
      (entry) => entry.session?.status === "ready" && entry.session?.activeTurnId === null,
    );
    expect(thread.session?.lastError).toBeNull();
    expect(thread.latestTurn).toMatchObject({ turnId, state: "interrupted" });

    await harness.drain();

    const events = await Effect.runPromise(
      Stream.runCollect(harness.engine.readEvents(0)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );
    // The releasing session-set carries the interrupted outcome atomically.
    const releasingSessionSet = events.find(
      (event) =>
        event.type === "thread.session-set" && event.payload.releasedTurn?.turnId === turnId,
    );
    expect(
      releasingSessionSet?.type === "thread.session-set"
        ? releasingSessionSet.payload.releasedTurn
        : undefined,
    ).toMatchObject({ turnId, state: "interrupted", reason: "provider-turn-aborted" });
    expect(events.some((event) => event.type === "thread.turn-interrupt-requested")).toBe(false);
  });

  it("applies provider session.state.changed transitions directly", async () => {
    const harness = await createHarness();
    let thread: ProviderRuntimeTestThread;

    harness.emit({
      type: "session.state.changed",
      eventId: asEventId("evt-session-state-error"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: new Date().toISOString(),
      payload: {
        state: "error",
        reason: "provider crashed",
      },
    });

    thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.session?.status === "error" &&
        entry.session?.activeTurnId === null &&
        entry.session?.lastError === "provider crashed",
    );
    expect(thread.session?.status).toBe("error");
    expect(thread.session?.lastError).toBe("provider crashed");

    harness.emit({
      type: "session.state.changed",
      eventId: asEventId("evt-session-state-stopped"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: new Date().toISOString(),
      payload: {
        state: "stopped",
      },
    });

    thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.session?.status === "stopped" &&
        entry.session?.activeTurnId === null &&
        entry.session?.lastError === "provider crashed",
    );
    expect(thread.session?.status).toBe("stopped");
    expect(thread.session?.lastError).toBe("provider crashed");

    harness.emit({
      type: "session.state.changed",
      eventId: asEventId("evt-session-state-ready"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: new Date().toISOString(),
      payload: {
        state: "ready",
      },
    });

    thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.session?.status === "ready" &&
        entry.session?.activeTurnId === null &&
        entry.session?.lastError === null,
    );
    expect(thread.session?.status).toBe("ready");
    expect(thread.session?.lastError).toBeNull();
  });

  it("runs a session only for a turn, never for a status report between turns", async () => {
    const harness = await createHarness();
    const turnId = asTurnId("turn-status-report");
    // What the Claude adapter emits for a `system/status` frame: a permission mode change
    // reads `running`, a compaction `waiting`, whether or not a turn is open.
    const statusReport = (id: string, state: "running" | "waiting") =>
      harness.emit({
        type: "session.state.changed",
        eventId: asEventId(id),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        createdAt: new Date().toISOString(),
        payload: { state, reason: "status:active" },
      });
    const idleSession = async () => {
      await harness.drain();
      const thread = (await harness.readModel()).threads.find((entry) => entry.id === "thread-1");
      return { status: thread?.session?.status, activeTurnId: thread?.session?.activeTurnId };
    };

    statusReport("evt-status-before-turn", "running");
    statusReport("evt-compacting-before-turn", "waiting");
    expect(await idleSession()).toEqual({ status: "ready", activeTurnId: null });

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-status-turn-started"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      turnId,
      createdAt: new Date().toISOString(),
    });
    statusReport("evt-compacting-in-turn", "waiting");
    expect(await idleSession()).toEqual({ status: "running", activeTurnId: turnId });

    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-status-turn-completed"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      turnId,
      createdAt: new Date().toISOString(),
      payload: { state: "completed" },
    });
    statusReport("evt-status-after-turn", "running");
    expect(await idleSession()).toEqual({ status: "ready", activeTurnId: null });
    // An idle session left `running` would read as cut off at the next restart.
    const thread = (await harness.readModel()).threads.find((entry) => entry.id === "thread-1")!;
    expect(isOrphanedProviderSession(thread, new Set())).toBe(false);
  });

  it("settles a stale projected turn when a recovered provider is already idle", async () => {
    const harness = await createHarness();
    const turnId = asTurnId("turn-recovered-provider-idle");

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-recovered-provider-idle"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      turnId,
      createdAt: new Date().toISOString(),
    });
    await waitForThread(
      harness.readModel,
      (thread) => thread.session?.status === "running" && thread.session.activeTurnId === turnId,
    );

    // The provider session has no active turn after recovery, so a matching
    // turn.aborted event can no longer arrive for the stale projection.
    harness.emit({
      type: "session.state.changed",
      eventId: asEventId("evt-session-ready-recovered-provider-idle"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: new Date().toISOString(),
      payload: { state: "ready" },
    });

    const thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.session?.status === "ready" &&
        entry.session.activeTurnId === null &&
        entry.latestTurn?.state === "interrupted",
    );
    expect(thread.session?.lastError).toBeNull();
    expect(thread.latestTurn).toMatchObject({ turnId, state: "interrupted" });

    const events = await Effect.runPromise(
      Stream.runCollect(harness.engine.readEvents(0)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );
    // One event releases the session and settles the turn, so there is no ordering gap.
    const releasingSessionSet = events.find(
      (event) =>
        event.type === "thread.session-set" &&
        event.payload.session.activeTurnId === null &&
        event.payload.releasedTurn?.turnId === turnId,
    );
    expect(
      releasingSessionSet?.type === "thread.session-set"
        ? releasingSessionSet.payload.releasedTurn
        : undefined,
    ).toMatchObject({ turnId, state: "interrupted", reason: "provider-session-idle" });
    expect(events.some((event) => event.type === "thread.turn-interrupt-requested")).toBe(false);
  });

  const readStoredEvents = (harness: Awaited<ReturnType<typeof createHarness>>) =>
    Effect.runPromise(
      Stream.runCollect(harness.engine.readEvents(0)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );

  const startProviderTurn = async (
    harness: Awaited<ReturnType<typeof createHarness>>,
    turnId: TurnId,
  ) => {
    harness.emit({
      type: "turn.started",
      eventId: asEventId(`evt-turn-started-${turnId}`),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      turnId,
      createdAt: new Date().toISOString(),
    });
    await waitForThread(
      harness.readModel,
      (thread) => thread.session?.status === "running" && thread.session.activeTurnId === turnId,
    );
  };

  it.each([
    ["turn.completed completed", { type: "turn.completed", state: "completed" }, "completed"],
    ["turn.completed failed", { type: "turn.completed", state: "failed" }, "error"],
    ["turn.completed interrupted", { type: "turn.completed", state: "interrupted" }, "interrupted"],
    ["turn.completed cancelled", { type: "turn.completed", state: "cancelled" }, "interrupted"],
    ["turn.aborted", { type: "turn.aborted" }, "interrupted"],
  ] as const)(
    "finalizes a %s turn without assistant text or checkpoint",
    async (name, terminal, expectedState) => {
      const harness = await createHarness();
      const turnId = asTurnId(`turn-finalize-${name.replaceAll(" ", "-")}`);
      await startProviderTurn(harness, turnId);

      const base = {
        eventId: asEventId(`evt-terminal-${turnId}`),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        turnId,
        createdAt: new Date().toISOString(),
      } as const;
      harness.emit(
        terminal.type === "turn.aborted"
          ? { ...base, type: "turn.aborted", payload: { reason: "stopped" } }
          : { ...base, type: "turn.completed", payload: { state: terminal.state } },
      );
      await waitForThread(
        harness.readModel,
        (thread) => thread.session?.status !== "running" && thread.session?.activeTurnId === null,
      );
      await harness.drain();

      const thread = (await harness.readModel()).threads[0]!;
      expect(thread.latestTurn).toMatchObject({ turnId, state: expectedState });
      expect(thread.latestTurn?.completedAt).not.toBeNull();

      const events = await readStoredEvents(harness);
      const released = events.flatMap((event) =>
        event.type === "thread.session-set" && event.payload.releasedTurn
          ? [event.payload.releasedTurn]
          : [],
      );
      expect(released).toEqual([
        expect.objectContaining({
          turnId,
          state: expectedState,
          reason:
            terminal.type === "turn.aborted" ? "provider-turn-aborted" : "provider-turn-completed",
        }),
      ]);
      expect(events.some((event) => event.type === "thread.turn-interrupt-requested")).toBe(false);
    },
  );

  it.each([
    [
      "session.exited",
      {
        type: "session.exited",
        payload: { exitKind: "error", reason: "process exited" },
      },
      "provider-session-exited",
    ],
    [
      "session.state.changed stopped",
      { type: "session.state.changed", payload: { state: "stopped" } },
      "provider-session-idle",
    ],
  ] as const)("finalizes a running turn as interrupted on %s", async (_name, event, reason) => {
    const harness = await createHarness();
    const turnId = asTurnId(`turn-finalize-${event.type}`);
    await startProviderTurn(harness, turnId);

    harness.emit({
      ...event,
      eventId: asEventId(`evt-${event.type}-${turnId}`),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: new Date().toISOString(),
    } as LegacyProviderRuntimeEvent);
    const thread = await waitForThread(
      harness.readModel,
      (entry) => entry.session?.activeTurnId === null && entry.latestTurn?.state !== "running",
    );
    expect(thread.latestTurn).toMatchObject({ turnId, state: "interrupted" });
    expect(thread.latestTurn?.completedAt).not.toBeNull();
    await harness.drain();
    const events = await readStoredEvents(harness);
    expect(
      events.flatMap((entry) =>
        entry.type === "thread.session-set" && entry.payload.releasedTurn
          ? [entry.payload.releasedTurn]
          : [],
      ),
    ).toEqual([expect.objectContaining({ turnId, state: "interrupted", reason })]);
  });

  it.each(["turn.completed", "turn.aborted"] as const)(
    "ignores a late %s for an older turn without moving the latest turn",
    async (terminalType) => {
      const harness = await createHarness();
      const turnY = asTurnId("turn-latest-y");
      const turnX = asTurnId("turn-older-x");
      await startProviderTurn(harness, turnY);
      harness.emit({
        type: "turn.completed",
        eventId: asEventId("evt-turn-completed-y"),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        turnId: turnY,
        createdAt: new Date().toISOString(),
        payload: { state: "completed" },
      });
      await waitForThread(
        harness.readModel,
        (thread) => thread.latestTurn?.turnId === turnY && thread.latestTurn.state === "completed",
      );

      const base = {
        eventId: asEventId(`evt-late-${terminalType}-x`),
        provider: ProviderDriverKind.make("codex"),
        threadId: asThreadId("thread-1"),
        turnId: turnX,
        createdAt: new Date().toISOString(),
      } as const;
      harness.emit(
        terminalType === "turn.aborted"
          ? { ...base, type: "turn.aborted", payload: { reason: "late" } }
          : { ...base, type: "turn.completed", payload: { state: "interrupted" } },
      );
      await harness.drain();

      const thread = (await harness.readModel()).threads[0]!;
      expect(thread.latestTurn).toMatchObject({ turnId: turnY, state: "completed" });
      const sql = await runtime!.runPromise(Effect.service(SqlClient.SqlClient));
      const rows = await runtime!.runPromise(
        sql<{ readonly turnId: string }>`
          SELECT turn_id AS "turnId" FROM projection_turns WHERE turn_id = ${turnX}
        `,
      );
      expect(rows).toEqual([]);
    },
  );

  it("finalizes a turn that started after the reactor already released the session", async () => {
    // ACP/Cursor race: the reactor's turn-start failure released the session before
    // ingestion projected turn.started; the adapter's own terminal still closes the turn.
    const harness = await createHarness();
    const turnId = asTurnId("turn-acp-race");
    await startProviderTurn(harness, turnId);
    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed-acp-race"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      turnId,
      createdAt: new Date().toISOString(),
      payload: { state: "failed", errorMessage: "prompt failed" },
    });
    const thread = await waitForThread(
      harness.readModel,
      (entry) => entry.session?.status !== "running" && entry.latestTurn?.state !== "running",
    );
    expect(thread.latestTurn).toMatchObject({ turnId, state: "error" });
    expect(thread.session).toMatchObject({ status: "error", activeTurnId: null });
  });

  it("finalizes a failed turn as error after a final assistant message", async () => {
    const harness = await createHarness();
    const turnId = asTurnId("turn-failed-after-commentary");
    await startProviderTurn(harness, turnId);
    const now = new Date().toISOString();
    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-commentary-delta"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId,
      itemId: asItemId("item-commentary"),
      payload: { streamKind: "assistant_text", delta: "Working on it" },
    });
    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-commentary-completed"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId,
      itemId: asItemId("item-commentary"),
      payload: { itemType: "assistant_message", status: "completed" },
    });
    await waitForThread(
      harness.readModel,
      (entry) => entry.latestTurn?.turnId === turnId && entry.latestTurn.state === "completed",
    );

    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-failed-after-commentary"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      turnId,
      createdAt: new Date().toISOString(),
      payload: { state: "failed", errorMessage: "provider failed" },
    });
    const thread = await waitForThread(
      harness.readModel,
      (entry) => entry.session?.status === "error" && entry.session.activeTurnId === null,
    );
    await harness.drain();
    expect((await harness.readModel()).threads[0]?.latestTurn).toMatchObject({
      turnId,
      state: "error",
    });
    expect(thread.session?.lastError).toBe("provider failed");
    const shell = await harness.readShell();
    expect(shell.threads.find((entry) => entry.id === "thread-1")?.latestTurn).toMatchObject({
      turnId,
      state: "error",
    });
  });

  it("preserves an active turn across incidental provider ready notifications", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();
    const turnId = asTurnId("turn-provider-still-active");

    harness.setProviderSession({
      provider: ProviderDriverKind.make("codex"),
      status: "running",
      runtimeMode: "approval-required",
      threadId: asThreadId("thread-1"),
      activeTurnId: turnId,
      createdAt: now,
      updatedAt: now,
    });
    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-provider-still-active"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      turnId,
      createdAt: now,
    });
    await waitForThread(
      harness.readModel,
      (thread) => thread.session?.status === "running" && thread.session.activeTurnId === turnId,
    );

    harness.emit({
      type: "session.state.changed",
      eventId: asEventId("evt-session-ready-provider-still-active"),
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      createdAt: new Date().toISOString(),
      payload: { state: "ready" },
    });
    await harness.drain();

    const readModel = await harness.readModel();
    const thread = readModel.threads.find((entry) => entry.id === asThreadId("thread-1"));
    expect(thread?.session?.status).toBe("running");
    expect(thread?.session?.activeTurnId).toBe(turnId);
  });

  it("does not clear active turn when session/thread started arrives mid-turn", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-midturn-lifecycle"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-midturn-lifecycle"),
    });

    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-midturn-lifecycle",
    );

    harness.emit({
      type: "thread.started",
      eventId: asEventId("evt-thread-started-midturn-lifecycle"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
    });
    harness.emit({
      type: "session.started",
      eventId: asEventId("evt-session-started-midturn-lifecycle"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
    });

    await harness.drain();
    const midReadModel = await harness.readModel();
    const midThread = midReadModel.threads.find((entry) => entry.id === ThreadId.make("thread-1"));
    expect(midThread?.session?.status).toBe("running");
    expect(midThread?.session?.activeTurnId).toBe("turn-midturn-lifecycle");

    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed-midturn-lifecycle"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-midturn-lifecycle"),
      status: "completed",
    });

    await waitForThread(
      harness.readModel,
      (thread) => thread.session?.status === "ready" && thread.session?.activeTurnId === null,
    );
  });

  it("accepts claude turn lifecycle when seeded thread id is a synthetic placeholder", async () => {
    const harness = await createHarness();
    const seededAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-seed-claude-placeholder"),
        threadId: ThreadId.make("thread-1"),
        session: {
          threadId: ThreadId.make("thread-1"),
          status: "ready",
          providerName: "claudeAgent",
          runtimeMode: "approval-required",
          activeTurnId: null,
          updatedAt: seededAt,
          lastError: null,
        },
        createdAt: seededAt,
      }),
    );

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-claude-placeholder"),
      provider: ProviderDriverKind.make("claudeAgent"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-claude-placeholder"),
    });

    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-claude-placeholder",
    );

    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed-claude-placeholder"),
      provider: ProviderDriverKind.make("claudeAgent"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-claude-placeholder"),
      status: "completed",
    });

    await waitForThread(
      harness.readModel,
      (thread) => thread.session?.status === "ready" && thread.session?.activeTurnId === null,
    );
  });

  it("ignores auxiliary turn completions from a different provider thread", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-primary"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-primary"),
    });

    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" && thread.session?.activeTurnId === "turn-primary",
    );

    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed-aux"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-aux"),
      status: "completed",
    });

    await harness.drain();
    const midReadModel = await harness.readModel();
    const midThread = midReadModel.threads.find((entry) => entry.id === ThreadId.make("thread-1"));
    expect(midThread?.session?.status).toBe("running");
    expect(midThread?.session?.activeTurnId).toBe("turn-primary");

    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed-primary"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-primary"),
      status: "completed",
    });

    await waitForThread(
      harness.readModel,
      (thread) => thread.session?.status === "ready" && thread.session?.activeTurnId === null,
    );
  });

  it("ignores non-active turn completion when runtime omits thread id", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-guarded"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-guarded-main"),
    });

    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-guarded-main",
    );

    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed-guarded-other"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-guarded-other"),
      status: "completed",
    });

    await harness.drain();
    const midReadModel = await harness.readModel();
    const midThread = midReadModel.threads.find((entry) => entry.id === ThreadId.make("thread-1"));
    expect(midThread?.session?.status).toBe("running");
    expect(midThread?.session?.activeTurnId).toBe("turn-guarded-main");

    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed-guarded-main"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-guarded-main"),
      status: "completed",
    });

    await waitForThread(
      harness.readModel,
      (thread) => thread.session?.status === "ready" && thread.session?.activeTurnId === null,
    );
  });

  it("maps canonical content delta/item completed into finalized assistant messages", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-1"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-2"),
      itemId: asItemId("item-1"),
      payload: {
        streamKind: "assistant_text",
        delta: "hello",
      },
    });
    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-2"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-2"),
      itemId: asItemId("item-1"),
      payload: {
        streamKind: "assistant_text",
        delta: " world",
      },
    });
    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-message-completed"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-2"),
      itemId: asItemId("item-1"),
      payload: {
        itemType: "assistant_message",
        status: "completed",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-1" && !message.streaming,
      ),
    );
    const message = thread.messages.find(
      (entry: ProviderRuntimeTestMessage) => entry.id === "assistant:item-1",
    );
    expect(message?.text).toBe("hello world");
    expect(message?.streaming).toBe(false);
  });

  it("shows a tool's MCP app as its own assistant message, once, and only the thread's own", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();
    const app = {
      server: "weather",
      tool: "show_weather",
      resourceUri: "ui://weather/card.html",
      toolCallId: "toolu_app",
    };
    const completed = (eventId: string, attachmentId: string) =>
      harness.emit({
        type: "item.completed",
        eventId: asEventId(eventId),
        provider: ProviderDriverKind.make("claudeAgent"),
        createdAt: now,
        threadId: asThreadId("thread-1"),
        turnId: asTurnId("turn-app"),
        itemId: asItemId("toolu_app"),
        payload: {
          itemType: "mcp_tool_call",
          status: "completed",
          title: "MCP tool call",
          mcpApp: { attachmentId, sizeBytes: 120, app },
        },
      });
    // Another thread's snapshot id is never shown here.
    completed("evt-app-foreign", "thread-2-00000000-0000-0000-0000-000000000000-json");
    completed("evt-app", "thread-1-00000000-0000-0000-0000-000000000001-json");
    completed("evt-app-replayed", "thread-1-00000000-0000-0000-0000-000000000001-json");

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) => message.id === "assistant:toolu_app:mcp-app",
      ),
    );
    const messages = thread.messages.filter(
      (entry: ProviderRuntimeTestMessage) => entry.id === "assistant:toolu_app:mcp-app",
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe("assistant");
    expect(messages[0]?.attachments).toEqual([
      {
        type: "file",
        id: "thread-1-00000000-0000-0000-0000-000000000001-json",
        name: "show_weather.mcp-app.json",
        mimeType: "application/vnd.ryco.mcp-app+json",
        sizeBytes: 120,
        mcpApp: app,
      },
    ]);
  });

  it("shows an image a provider generated as its own assistant message, once", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();
    const completed = (eventId: string, attachmentId: string) =>
      harness.emit({
        type: "item.completed",
        eventId: asEventId(eventId),
        provider: ProviderDriverKind.make("codex"),
        createdAt: now,
        threadId: asThreadId("thread-1"),
        turnId: asTurnId("turn-image"),
        itemId: asItemId("ig_1"),
        payload: {
          itemType: "image_view",
          status: "completed",
          title: "Image generation",
          detail: "A red fox",
          generatedImage: {
            attachmentId,
            name: "A red fox.png",
            mimeType: "image/png",
            sizeBytes: 70,
            width: 1,
            height: 1,
          },
        },
      });
    // Another thread's image is never shown here.
    completed("evt-image-foreign", "thread-2-00000000-0000-0000-0000-000000000000");
    completed("evt-image", "thread-1-00000000-0000-0000-0000-000000000001");
    completed("evt-image-replayed", "thread-1-00000000-0000-0000-0000-000000000001");

    const id = "assistant:ig_1:generated-image";
    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some((message: ProviderRuntimeTestMessage) => message.id === id),
    );
    const messages = thread.messages.filter((entry: ProviderRuntimeTestMessage) => entry.id === id);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: "assistant", streaming: false });
    expect(messages[0]?.attachments).toEqual([
      {
        type: "image",
        id: "thread-1-00000000-0000-0000-0000-000000000001",
        name: "A red fox.png",
        mimeType: "image/png",
        sizeBytes: 70,
        width: 1,
        height: 1,
      },
    ]);
  });

  it.each(["turn", "paragraph", "token"] as const)(
    "delivers generated files from %s-streamed replies into persistent history",
    async (responseStreamingMode) => {
      const harness = await createHarness({ serverSettings: { responseStreamingMode } });
      fs.writeFileSync(path.join(harness.workspaceRoot, "voice.mp3"), "ID3voice");
      const now = new Date().toISOString();
      const turnId = asTurnId("turn-delivery");
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("start-delivery"),
          threadId: asThreadId("thread-1"),
          message: {
            messageId: MessageId.make("user-delivery"),
            role: "user",
            text: "Make a voice file",
            attachments: [],
          },
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "approval-required",
          createdAt: now,
        }),
      );
      const reply =
        'Your narration.\n\n```ryco-attachments\n{"files":[{"path":"voice.mp3"},{"path":"missing.pdf"}]}\n```';
      for (const [index, delta] of [reply.slice(0, 30), reply.slice(30)].entries()) {
        harness.emit({
          type: "content.delta",
          eventId: asEventId(`delivery-delta-${index}`),
          provider: ProviderDriverKind.make("codex"),
          createdAt: now,
          threadId: asThreadId("thread-1"),
          turnId,
          itemId: asItemId("delivery"),
          payload: { streamKind: "assistant_text", delta },
        });
      }
      harness.emit({
        type: "item.completed",
        eventId: asEventId("delivery-complete"),
        provider: ProviderDriverKind.make("codex"),
        createdAt: now,
        threadId: asThreadId("thread-1"),
        turnId,
        itemId: asItemId("delivery"),
        payload: { itemType: "assistant_message", status: "completed" },
      });
      const thread = await waitForThread(harness.readModel, (entry) =>
        entry.messages.some((message) => message.id === "assistant:delivery" && !message.streaming),
      );
      const message = thread.messages.find((message) => message.id === "assistant:delivery")!;
      expect(message.text).toContain("Your narration.");
      expect(message.text).toContain("Attachment 2 could not be delivered");
      expect(message.text).not.toContain("ryco-attachments");
      expect(message.attachments).toHaveLength(1);
      expect(message.attachments?.[0]).toMatchObject({ name: "voice.mp3", mimeType: "audio/mpeg" });
      fs.rmSync(path.join(harness.workspaceRoot, "voice.mp3"));
      expect(
        fs.readFileSync(
          resolveAttachmentPath({
            attachmentsDir: harness.attachmentsDir,
            attachment: message.attachments![0]!,
          })!,
          "utf8",
        ),
      ).toBe("ID3voice");
    },
  );

  it("uses assistant item completion detail when no assistant deltas were streamed", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-assistant-item-completed-no-delta"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-no-delta"),
      itemId: asItemId("item-no-delta"),
      payload: {
        itemType: "assistant_message",
        status: "completed",
        detail: "assistant-only final text",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-no-delta" && !message.streaming,
      ),
    );
    const message = thread.messages.find(
      (entry: ProviderRuntimeTestMessage) => entry.id === "assistant:item-no-delta",
    );
    expect(message?.text).toBe("assistant-only final text");
    expect(message?.streaming).toBe(false);
  });

  it("projects a Codex reasoning item into one upserted activity that keeps its start time", async () => {
    const harness = await createHarness();
    const startedAt = "2026-01-01T00:00:01.000Z";
    const completedAt = "2026-01-01T00:00:07.000Z";
    const base = {
      provider: ProviderDriverKind.make("codex"),
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-reasoning"),
      itemId: asItemId("rs-1"),
    } as const;

    harness.emit({
      ...base,
      type: "item.started",
      eventId: asEventId("evt-reasoning-started"),
      createdAt: startedAt,
      payload: { itemType: "reasoning", status: "inProgress", title: "Reasoning" },
    });
    harness.emit({
      ...base,
      type: "content.delta",
      eventId: asEventId("evt-reasoning-delta"),
      createdAt: "2026-01-01T00:00:02.000Z",
      payload: {
        streamKind: "reasoning_summary_text",
        delta: "**Tracing reconnects**\n\nThe timer never resets.",
        summaryIndex: 0,
      },
    });
    harness.emit({
      ...base,
      type: "item.completed",
      eventId: asEventId("evt-reasoning-completed"),
      createdAt: completedAt,
      payload: {
        itemType: "reasoning",
        status: "completed",
        data: {
          item: {
            id: "rs-1",
            summary: ["**Tracing reconnects**\n\nThe timer never resets after a handshake."],
            content: [],
          },
        },
      },
    });

    const expectedActivityId = "reasoning:thread-1:turn-reasoning:item:rs-1";
    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) =>
          activity.id === expectedActivityId &&
          (activity.payload as Record<string, unknown> | null)?.streaming === false,
      ),
    );
    const activities = thread.activities.filter(
      (entry: ProviderRuntimeTestActivity) => entry.id === expectedActivityId,
    );
    expect(activities).toHaveLength(1);
    expect(activities[0]?.kind).toBe("reasoning");
    expect(activities[0]?.createdAt).toBe(startedAt);
    expect(activities[0]?.payload).toMatchObject({
      itemType: "reasoning",
      providerItemId: "rs-1",
      text: "**Tracing reconnects**\n\nThe timer never resets after a handshake.",
      headline: "Tracing reconnects",
      startedAt,
      completedAt,
      streaming: false,
    });
  });

  it("closes an itemless reasoning block when the agent starts writing", async () => {
    const harness = await createHarness();
    const base = {
      provider: ProviderDriverKind.make("cursor"),
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-thoughts"),
    } as const;

    harness.emit({
      ...base,
      type: "content.delta",
      eventId: asEventId("evt-thought-1"),
      createdAt: "2026-01-01T00:00:01.000Z",
      payload: { streamKind: "reasoning_text", delta: "Look at the fixture " },
    });
    harness.emit({
      ...base,
      type: "content.delta",
      eventId: asEventId("evt-thought-2"),
      createdAt: "2026-01-01T00:00:02.000Z",
      payload: { streamKind: "reasoning_text", delta: "before the handler." },
    });
    harness.emit({
      ...base,
      type: "content.delta",
      eventId: asEventId("evt-thought-answer"),
      createdAt: "2026-01-01T00:00:03.000Z",
      itemId: asItemId("answer-1"),
      payload: { streamKind: "assistant_text", delta: "The fixture is missing a snapshot." },
    });

    const expectedActivityId = "reasoning:thread-1:turn-thoughts:block:1";
    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) =>
          activity.id === expectedActivityId &&
          (activity.payload as Record<string, unknown> | null)?.streaming === false,
      ),
    );
    const activity = thread.activities.find(
      (entry: ProviderRuntimeTestActivity) => entry.id === expectedActivityId,
    );
    expect(activity?.payload).toMatchObject({
      text: "Look at the fixture before the handler.",
      startedAt: "2026-01-01T00:00:01.000Z",
      completedAt: "2026-01-01T00:00:03.000Z",
    });
  });

  it("routes child assistant streams to subagent activities without main-chat messages", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "item.started",
      eventId: asEventId("evt-collab-started"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child"),
      itemId: asItemId("collab-1"),
      payload: {
        itemType: "collab_agent_tool_call",
        status: "inProgress",
        title: "Subagent task",
        detail: "You are a researcher. Inspect the retry flow.",
        receiverThreadIds: ["child-thread-1"],
        data: {
          item: {
            type: "collabAgentToolCall",
            id: "collab-1",
            tool: "spawnAgent",
            prompt: "You are a researcher. Inspect the retry flow.",
            receiverThreadIds: ["child-thread-1"],
            senderThreadId: "parent-thread",
            status: "inProgress",
            agentsStates: {
              "child-thread-1": {
                status: "running",
              },
            },
          },
        },
      },
    });
    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-child-assistant-delta"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child"),
      itemId: asItemId("child-message-1"),
      raw: {
        source: "codex.app-server.notification",
        method: "item/agentMessage/delta",
        payload: {
          threadId: "child-thread-1",
        },
      },
      payload: {
        streamKind: "assistant_text",
        delta: "checking retry paths",
      },
    });
    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-child-assistant-completed"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child"),
      itemId: asItemId("child-message-1"),
      providerRefs: {
        providerItemId: "child-message-1",
        providerTurnId: "child-turn-1",
      },
      raw: {
        source: "codex.app-server.notification",
        method: "item/completed",
        payload: {
          threadId: "child-thread-1",
        },
      },
      payload: {
        itemType: "assistant_message",
        status: "completed",
        detail: "checking retry paths and reporting findings",
      },
    });

    const expectedActivityId = "agent-message:thread-1:child-thread-1:child-message-1";
    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) =>
          activity.id === expectedActivityId &&
          typeof activity.payload === "object" &&
          activity.payload !== null &&
          (activity.payload as Record<string, unknown>).streaming === false,
      ),
    );
    const activity = thread.activities.find(
      (entry: ProviderRuntimeTestActivity) => entry.id === expectedActivityId,
    );
    const payload =
      activity?.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : undefined;

    expect(activity?.kind).toBe("agent.message");
    expect(payload?.text).toBe("checking retry paths and reporting findings");
    expect(payload?.providerThreadId).toBe("child-thread-1");
    expect(payload?.providerItemId).toBe("child-message-1");
    expect(
      thread.messages.some((message: ProviderRuntimeTestMessage) =>
        message.text.includes("checking retry paths"),
      ),
    ).toBe(false);
  });

  it("caps child assistant buffers before choosing completion fallback text", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();
    const longDelta = "stream ".repeat(4_100);
    const fallbackText = `final ${"x".repeat(24_010)}`;

    harness.emit({
      type: "item.started",
      eventId: asEventId("evt-collab-started-for-cap"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child-cap"),
      itemId: asItemId("collab-cap"),
      payload: {
        itemType: "collab_agent_tool_call",
        status: "inProgress",
        receiverThreadIds: ["child-thread-cap"],
        data: {
          item: {
            type: "collabAgentToolCall",
            id: "collab-cap",
            tool: "spawnAgent",
            prompt: "You are a researcher. Inspect large output.",
            receiverThreadIds: ["child-thread-cap"],
            senderThreadId: "parent-thread",
            status: "inProgress",
            agentsStates: {
              "child-thread-cap": {
                status: "running",
              },
            },
          },
        },
      },
    });
    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-child-assistant-delta-cap"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child-cap"),
      itemId: asItemId("child-message-cap"),
      raw: {
        source: "codex.app-server.notification",
        method: "item/agentMessage/delta",
        payload: {
          threadId: "child-thread-cap",
        },
      },
      payload: {
        streamKind: "assistant_text",
        delta: longDelta,
      },
    });
    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-child-assistant-completed-cap"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child-cap"),
      itemId: asItemId("child-message-cap"),
      raw: {
        source: "codex.app-server.notification",
        method: "item/completed",
        payload: {
          threadId: "child-thread-cap",
        },
      },
      payload: {
        itemType: "assistant_message",
        status: "completed",
        detail: fallbackText,
      },
    });

    const expectedActivityId = "agent-message:thread-1:child-thread-cap:child-message-cap";
    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) =>
          activity.id === expectedActivityId &&
          typeof activity.payload === "object" &&
          activity.payload !== null &&
          (activity.payload as Record<string, unknown>).streaming === false,
      ),
    );
    const activity = thread.activities.find(
      (entry: ProviderRuntimeTestActivity) => entry.id === expectedActivityId,
    );
    const payload =
      activity?.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : undefined;

    expect(payload?.text).toEqual(expect.stringMatching(/^final /));
    expect(typeof payload?.text === "string" ? payload.text.length : 0).toBeLessThanOrEqual(24_000);
  });

  it("clears incomplete child assistant buffers on runtime errors", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "item.started",
      eventId: asEventId("evt-collab-started-for-error-cleanup"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child-error-cleanup"),
      itemId: asItemId("collab-error-cleanup"),
      payload: {
        itemType: "collab_agent_tool_call",
        status: "inProgress",
        receiverThreadIds: ["child-thread-error-cleanup"],
        data: {
          item: {
            type: "collabAgentToolCall",
            id: "collab-error-cleanup",
            tool: "spawnAgent",
            prompt: "You are a researcher. Inspect error cleanup.",
            receiverThreadIds: ["child-thread-error-cleanup"],
            senderThreadId: "parent-thread",
            status: "inProgress",
            agentsStates: {
              "child-thread-error-cleanup": {
                status: "running",
              },
            },
          },
        },
      },
    });
    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-child-assistant-delta-error-cleanup"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child-error-cleanup"),
      itemId: asItemId("child-message-error-cleanup"),
      raw: {
        source: "codex.app-server.notification",
        method: "item/agentMessage/delta",
        payload: {
          threadId: "child-thread-error-cleanup",
        },
      },
      payload: {
        streamKind: "assistant_text",
        delta: "stale child text",
      },
    });
    harness.emit({
      type: "runtime.error",
      eventId: asEventId("evt-runtime-error-subagent-cleanup"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child-error-cleanup"),
      payload: {
        message: "Provider session failed",
        class: "provider_error",
      },
    });
    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-child-assistant-completed-error-cleanup"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child-error-cleanup"),
      itemId: asItemId("child-message-error-cleanup"),
      raw: {
        source: "codex.app-server.notification",
        method: "item/completed",
        payload: {
          threadId: "child-thread-error-cleanup",
        },
      },
      payload: {
        itemType: "assistant_message",
        status: "completed",
      },
    });
    await harness.drain();

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) => activity.kind === "runtime.error",
      ),
    );
    const activity = thread.activities.find(
      (entry: ProviderRuntimeTestActivity) =>
        entry.id ===
        "agent-message:thread-1:child-thread-error-cleanup:child-message-error-cleanup",
    );
    const payload =
      activity?.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : undefined;

    expect(payload?.text).toBe("stale child text");
    expect(payload?.streaming).toBe(true);
  });

  it("forgets subagent provider threads when the session exits", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "item.started",
      eventId: asEventId("evt-collab-started-for-exit"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child-exit"),
      itemId: asItemId("collab-exit"),
      payload: {
        itemType: "collab_agent_tool_call",
        status: "inProgress",
        receiverThreadIds: ["child-thread-exit"],
        data: {
          item: {
            type: "collabAgentToolCall",
            id: "collab-exit",
            tool: "spawnAgent",
            prompt: "You are a researcher. Inspect session exit.",
            receiverThreadIds: ["child-thread-exit"],
            senderThreadId: "parent-thread",
            status: "inProgress",
            agentsStates: {
              "child-thread-exit": {
                status: "running",
              },
            },
          },
        },
      },
    });
    harness.emit({
      type: "session.exited",
      eventId: asEventId("evt-session-exited-subagent"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      payload: { reason: "subagent cleanup" },
    });
    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-child-assistant-delta-exit"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child-exit"),
      itemId: asItemId("child-message-exit"),
      raw: {
        source: "codex.app-server.notification",
        method: "item/agentMessage/delta",
        payload: {
          threadId: "child-thread-exit",
        },
      },
      payload: {
        streamKind: "assistant_text",
        delta: "text after the session ended",
      },
    });
    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-child-assistant-completed-exit"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-child-exit"),
      itemId: asItemId("child-message-exit"),
      raw: {
        source: "codex.app-server.notification",
        method: "item/completed",
        payload: {
          threadId: "child-thread-exit",
        },
      },
      payload: {
        itemType: "assistant_message",
        status: "completed",
      },
    });
    await harness.drain();

    // Everything is drained: the thread only needs reading.
    const thread = await waitForThread(harness.readModel, () => true);
    expect(
      thread.activities.some((activity: ProviderRuntimeTestActivity) =>
        String(activity.id).startsWith("agent-message:thread-1:child-thread-exit:"),
      ),
    ).toBe(false);
  });

  it("preserves completed tool metadata on projected tool activities", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-tool-completed-with-data"),
      provider: ProviderDriverKind.make("cursor"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-tool-completed"),
      itemId: asItemId("item-tool-completed"),
      payload: {
        itemType: "dynamic_tool_call",
        status: "completed",
        title: "Read file",
        data: {
          toolCallId: "tool-read-1",
          kind: "read",
          rawOutput: {
            content: 'import * as Effect from "effect/Effect"\n',
          },
        },
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) => activity.id === "evt-tool-completed-with-data",
      ),
    );
    const activity = thread.activities.find(
      (entry: ProviderRuntimeTestActivity) => entry.id === "evt-tool-completed-with-data",
    );
    const payload =
      activity?.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : undefined;
    const data =
      payload?.data && typeof payload.data === "object"
        ? (payload.data as Record<string, unknown>)
        : undefined;
    const rawOutput =
      data?.rawOutput && typeof data.rawOutput === "object"
        ? (data.rawOutput as Record<string, unknown>)
        : undefined;

    expect(activity?.kind).toBe("tool.completed");
    expect(activity?.summary).toBe("Read file");
    expect(payload?.itemType).toBe("dynamic_tool_call");
    expect(payload?.detail).toBeUndefined();
    expect(data?.toolCallId).toBe("tool-read-1");
    expect(data?.kind).toBe("read");
    expect(rawOutput?.content).toBe('import * as Effect from "effect/Effect"\n');
  });

  it("persists credential-named tool parameters redacted and leaves the provider's input alone", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();
    const input = {
      url: "https://api.example.com/deploy",
      headers: { Authorization: "Bearer live-secret", Accept: "application/json" },
    };
    Object.freeze(input.headers);
    Object.freeze(input);

    harness.emit({
      type: "item.started",
      eventId: asEventId("evt-tool-started-with-credentials"),
      provider: ProviderDriverKind.make("claudeAgent"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-tool-credentials"),
      itemId: asItemId("item-tool-credentials"),
      payload: {
        itemType: "mcp_tool_call",
        status: "inProgress",
        title: "MCP tool call",
        data: { toolName: "mcp__http__fetch", input },
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) =>
          activity.id === "evt-tool-started-with-credentials",
      ),
    );
    const activity = thread.activities.find(
      (entry: ProviderRuntimeTestActivity) => entry.id === "evt-tool-started-with-credentials",
    );
    expect(activity?.payload).toMatchObject({
      data: {
        toolName: "mcp__http__fetch",
        input: {
          url: "https://api.example.com/deploy",
          headers: { Authorization: "[redacted]", Accept: "application/json" },
        },
      },
    });
    const events = await Effect.runPromise(
      Stream.runCollect(harness.engine.readEvents(0)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );
    const appended = events.filter(
      (event) =>
        event.type === "thread.activity-appended" &&
        event.payload.activity.id === "evt-tool-started-with-credentials",
    );
    expect(appended).toHaveLength(1);
    expect(JSON.stringify(activity)).not.toContain("live-secret");
    expect(JSON.stringify(appended)).not.toContain("live-secret");
    expect(input.headers.Authorization).toBe("Bearer live-secret");
  });

  it("normalizes command execution activities to ran-command summaries", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-command-completed"),
      provider: ProviderDriverKind.make("cursor"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-command-completed"),
      itemId: asItemId("item-command-completed"),
      payload: {
        itemType: "command_execution",
        status: "completed",
        title: "Ran command",
        detail: "bun run lint",
        data: {
          toolCallId: "tool-command-1",
          kind: "execute",
          command: "bun run lint",
        },
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) => activity.id === "evt-command-completed",
      ),
    );
    const activity = thread.activities.find(
      (entry: ProviderRuntimeTestActivity) => entry.id === "evt-command-completed",
    );
    const payload =
      activity?.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : undefined;

    expect(activity?.summary).toBe("Ran command");
    expect(payload?.detail).toBe("bun run lint");
  });

  it("uses structured read-file paths when available", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-read-path-completed"),
      provider: ProviderDriverKind.make("cursor"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-read-path"),
      itemId: asItemId("item-read-path"),
      payload: {
        itemType: "dynamic_tool_call",
        status: "completed",
        title: "Read file",
        detail: "/tmp/app.ts",
        data: {
          toolCallId: "tool-read-path-1",
          kind: "read",
          locations: [{ path: "/tmp/app.ts" }],
        },
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) => activity.id === "evt-read-path-completed",
      ),
    );
    const activity = thread.activities.find(
      (entry: ProviderRuntimeTestActivity) => entry.id === "evt-read-path-completed",
    );
    const payload =
      activity?.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : undefined;

    expect(activity?.summary).toBe("Read file");
    expect(payload?.detail).toBe("/tmp/app.ts");
  });

  it("projects completed plan items into first-class proposed plans", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.proposed.completed",
      eventId: asEventId("evt-plan-item-completed"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-plan-final"),
      payload: {
        planMarkdown: "## Ship plan\n\n- wire projection\n- render follow-up",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.proposedPlans.some(
        (proposedPlan: ProviderRuntimeTestProposedPlan) =>
          proposedPlan.id === "plan:thread-1:turn:turn-plan-final",
      ),
    );
    const proposedPlan = thread.proposedPlans.find(
      (entry: ProviderRuntimeTestProposedPlan) => entry.id === "plan:thread-1:turn:turn-plan-final",
    );
    expect(proposedPlan?.planMarkdown).toBe(
      "## Ship plan\n\n- wire projection\n- render follow-up",
    );
  });

  it("marks the source proposed plan implemented only after the target turn starts", async () => {
    const harness = await createHarness();
    const sourceThreadId = asThreadId("thread-plan");
    const targetThreadId = asThreadId("thread-implement");
    const sourceTurnId = asTurnId("turn-plan-source");
    const targetTurnId = asTurnId("turn-plan-implement");
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-create-plan-source"),
        threadId: sourceThreadId,
        projectId: asProjectId("project-1"),
        title: "Plan Source",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: "plan",
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-plan-source"),
        threadId: sourceThreadId,
        session: {
          threadId: sourceThreadId,
          status: "ready",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: null,
          updatedAt: createdAt,
          lastError: null,
        },
        createdAt,
      }),
    );
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-create-plan-target"),
        threadId: targetThreadId,
        projectId: asProjectId("project-1"),
        title: "Plan Target",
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
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-plan-target"),
        threadId: targetThreadId,
        session: {
          threadId: targetThreadId,
          status: "ready",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: null,
          updatedAt: createdAt,
          lastError: null,
        },
        createdAt,
      }),
    );
    harness.setProviderSession({
      provider: ProviderDriverKind.make("codex"),
      status: "ready",
      runtimeMode: "approval-required",
      threadId: targetThreadId,
      createdAt,
      updatedAt: createdAt,
      activeTurnId: targetTurnId,
    });

    harness.emit({
      type: "turn.proposed.completed",
      eventId: asEventId("evt-plan-source-completed"),
      provider: ProviderDriverKind.make("codex"),
      createdAt,
      threadId: sourceThreadId,
      turnId: sourceTurnId,
      payload: {
        planMarkdown: "# Source plan",
      },
    });

    const sourceThreadWithPlan = await waitForThread(
      harness.readModel,
      (thread) =>
        thread.proposedPlans.some(
          (proposedPlan: ProviderRuntimeTestProposedPlan) =>
            proposedPlan.id === "plan:thread-plan:turn:turn-plan-source" &&
            proposedPlan.implementedAt === null,
        ),
      2_000,
      sourceThreadId,
    );
    const sourcePlan = sourceThreadWithPlan.proposedPlans.find(
      (entry: ProviderRuntimeTestProposedPlan) =>
        entry.id === "plan:thread-plan:turn:turn-plan-source",
    );
    expect(sourcePlan).toBeDefined();
    if (!sourcePlan) {
      throw new Error("Expected source plan to exist.");
    }

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-turn-start-plan-target"),
        threadId: targetThreadId,
        message: {
          messageId: asMessageId("msg-plan-target"),
          role: "user",
          text: "PLEASE IMPLEMENT THIS PLAN:\n# Source plan",
          attachments: [],
        },
        sourceProposedPlan: {
          threadId: sourceThreadId,
          planId: sourcePlan.id,
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        createdAt: new Date().toISOString(),
      }),
    );

    const sourceThreadBeforeStart = await waitForThread(
      harness.readModel,
      (thread) =>
        thread.proposedPlans.some(
          (proposedPlan: ProviderRuntimeTestProposedPlan) =>
            proposedPlan.id === sourcePlan.id && proposedPlan.implementedAt === null,
        ),
      2_000,
      sourceThreadId,
    );
    expect(
      sourceThreadBeforeStart.proposedPlans.find((entry) => entry.id === sourcePlan.id),
    ).toMatchObject({
      implementedAt: null,
      implementationThreadId: null,
    });

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-plan-target-started"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: targetThreadId,
      turnId: targetTurnId,
    });

    const sourceThreadAfterStart = await waitForThread(
      harness.readModel,
      (thread) =>
        thread.proposedPlans.some(
          (proposedPlan: ProviderRuntimeTestProposedPlan) =>
            proposedPlan.id === sourcePlan.id &&
            proposedPlan.implementedAt !== null &&
            proposedPlan.implementationThreadId === targetThreadId,
        ),
      2_000,
      sourceThreadId,
    );
    expect(
      sourceThreadAfterStart.proposedPlans.find((entry) => entry.id === sourcePlan.id),
    ).toMatchObject({
      implementationThreadId: "thread-implement",
    });
  });

  it("does not mark the source proposed plan implemented for a rejected turn.started event", async () => {
    const harness = await createHarness();
    const sourceThreadId = asThreadId("thread-plan");
    const targetThreadId = asThreadId("thread-1");
    const sourceTurnId = asTurnId("turn-plan-source");
    const activeTurnId = asTurnId("turn-already-running");
    const staleTurnId = asTurnId("turn-stale-start");
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-create-plan-source-guarded"),
        threadId: sourceThreadId,
        projectId: asProjectId("project-1"),
        title: "Plan Source",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: "plan",
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-plan-source-guarded"),
        threadId: sourceThreadId,
        session: {
          threadId: sourceThreadId,
          status: "ready",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: null,
          updatedAt: createdAt,
          lastError: null,
        },
        createdAt,
      }),
    );
    harness.setProviderSession({
      provider: ProviderDriverKind.make("codex"),
      status: "running",
      runtimeMode: "approval-required",
      threadId: targetThreadId,
      createdAt,
      updatedAt: createdAt,
      activeTurnId,
    });

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-already-running"),
      provider: ProviderDriverKind.make("codex"),
      createdAt,
      threadId: targetThreadId,
      turnId: activeTurnId,
    });

    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" && thread.session?.activeTurnId === activeTurnId,
      2_000,
      targetThreadId,
    );

    harness.emit({
      type: "turn.proposed.completed",
      eventId: asEventId("evt-plan-source-completed-guarded"),
      provider: ProviderDriverKind.make("codex"),
      createdAt,
      threadId: sourceThreadId,
      turnId: sourceTurnId,
      payload: {
        planMarkdown: "# Source plan",
      },
    });

    const sourceThreadWithPlan = await waitForThread(
      harness.readModel,
      (thread) =>
        thread.proposedPlans.some(
          (proposedPlan: ProviderRuntimeTestProposedPlan) =>
            proposedPlan.id === "plan:thread-plan:turn:turn-plan-source" &&
            proposedPlan.implementedAt === null,
        ),
      2_000,
      sourceThreadId,
    );
    const sourcePlan = sourceThreadWithPlan.proposedPlans.find(
      (entry: ProviderRuntimeTestProposedPlan) =>
        entry.id === "plan:thread-plan:turn:turn-plan-source",
    );
    expect(sourcePlan).toBeDefined();
    if (!sourcePlan) {
      throw new Error("Expected source plan to exist.");
    }

    await expect(
      Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("cmd-turn-start-plan-target-guarded"),
          threadId: targetThreadId,
          message: {
            messageId: asMessageId("msg-plan-target-guarded"),
            role: "user",
            text: "PLEASE IMPLEMENT THIS PLAN:\n# Source plan",
            attachments: [],
          },
          sourceProposedPlan: {
            threadId: sourceThreadId,
            planId: sourcePlan.id,
          },
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          runtimeMode: "approval-required",
          createdAt: new Date().toISOString(),
        }),
      ),
    ).rejects.toThrow("already has active turn 'turn-already-running'");

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-stale-plan-implementation"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: targetThreadId,
      turnId: staleTurnId,
    });

    await harness.drain();

    const readModel = await harness.readModel();
    const sourceThreadAfterRejectedStart = readModel.threads.find(
      (entry) => entry.id === sourceThreadId,
    );
    expect(
      sourceThreadAfterRejectedStart?.proposedPlans.find((entry) => entry.id === sourcePlan.id),
    ).toMatchObject({
      implementedAt: null,
      implementationThreadId: null,
    });

    const targetThreadAfterRejectedStart = readModel.threads.find(
      (entry) => entry.id === targetThreadId,
    );
    expect(targetThreadAfterRejectedStart?.session?.status).toBe("running");
    expect(targetThreadAfterRejectedStart?.session?.activeTurnId).toBe(activeTurnId);
  });

  it("does not mark the source proposed plan implemented for an unrelated turn.started when no thread active turn is tracked", async () => {
    const harness = await createHarness();
    const sourceThreadId = asThreadId("thread-plan");
    const targetThreadId = asThreadId("thread-implement");
    const sourceTurnId = asTurnId("turn-plan-source");
    const expectedTurnId = asTurnId("turn-plan-implement");
    const replayedTurnId = asTurnId("turn-replayed");
    const createdAt = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-create-plan-source-unrelated"),
        threadId: sourceThreadId,
        projectId: asProjectId("project-1"),
        title: "Plan Source",
        modelSelection: {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5-codex",
        },
        interactionMode: "plan",
        runtimeMode: "approval-required",
        branch: null,
        worktreePath: null,
        createdAt,
      }),
    );
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-plan-source-unrelated"),
        threadId: sourceThreadId,
        session: {
          threadId: sourceThreadId,
          status: "ready",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: null,
          updatedAt: createdAt,
          lastError: null,
        },
        createdAt,
      }),
    );
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.create",
        commandId: CommandId.make("cmd-thread-create-plan-target-unrelated"),
        threadId: targetThreadId,
        projectId: asProjectId("project-1"),
        title: "Plan Target",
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
    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make("cmd-session-set-plan-target-unrelated"),
        threadId: targetThreadId,
        session: {
          threadId: targetThreadId,
          status: "ready",
          providerName: "codex",
          runtimeMode: "approval-required",
          activeTurnId: null,
          updatedAt: createdAt,
          lastError: null,
        },
        createdAt,
      }),
    );

    harness.emit({
      type: "turn.proposed.completed",
      eventId: asEventId("evt-plan-source-completed-unrelated"),
      provider: ProviderDriverKind.make("codex"),
      createdAt,
      threadId: sourceThreadId,
      turnId: sourceTurnId,
      payload: {
        planMarkdown: "# Source plan",
      },
    });

    const sourceThreadWithPlan = await waitForThread(
      harness.readModel,
      (thread) =>
        thread.proposedPlans.some(
          (proposedPlan: ProviderRuntimeTestProposedPlan) =>
            proposedPlan.id === "plan:thread-plan:turn:turn-plan-source" &&
            proposedPlan.implementedAt === null,
        ),
      2_000,
      sourceThreadId,
    );
    const sourcePlan = sourceThreadWithPlan.proposedPlans.find(
      (entry: ProviderRuntimeTestProposedPlan) =>
        entry.id === "plan:thread-plan:turn:turn-plan-source",
    );
    expect(sourcePlan).toBeDefined();
    if (!sourcePlan) {
      throw new Error("Expected source plan to exist.");
    }

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-turn-start-plan-target-unrelated"),
        threadId: targetThreadId,
        message: {
          messageId: asMessageId("msg-plan-target-unrelated"),
          role: "user",
          text: "PLEASE IMPLEMENT THIS PLAN:\n# Source plan",
          attachments: [],
        },
        sourceProposedPlan: {
          threadId: sourceThreadId,
          planId: sourcePlan.id,
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        createdAt: new Date().toISOString(),
      }),
    );

    harness.setProviderSession({
      provider: ProviderDriverKind.make("codex"),
      status: "running",
      runtimeMode: "approval-required",
      threadId: targetThreadId,
      createdAt,
      updatedAt: createdAt,
      activeTurnId: expectedTurnId,
    });

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-unrelated-plan-implementation"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: targetThreadId,
      turnId: replayedTurnId,
    });

    await harness.drain();

    const readModel = await harness.readModel();
    const sourceThreadAfterUnrelatedStart = readModel.threads.find(
      (entry) => entry.id === sourceThreadId,
    );
    expect(
      sourceThreadAfterUnrelatedStart?.proposedPlans.find((entry) => entry.id === sourcePlan.id),
    ).toMatchObject({
      implementedAt: null,
      implementationThreadId: null,
    });
  });

  it("finalizes buffered proposed-plan deltas into a first-class proposed plan on turn completion", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-plan-buffer"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-plan-buffer"),
    });

    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" && thread.session?.activeTurnId === "turn-plan-buffer",
    );

    harness.emit({
      type: "turn.proposed.delta",
      eventId: asEventId("evt-plan-delta-1"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-plan-buffer"),
      payload: {
        delta: "## Buffered plan\n\n- first",
      },
    });
    harness.emit({
      type: "turn.proposed.delta",
      eventId: asEventId("evt-plan-delta-2"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-plan-buffer"),
      payload: {
        delta: "\n- second",
      },
    });
    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed-plan-buffer"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-plan-buffer"),
      payload: {
        state: "completed",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.proposedPlans.some(
        (proposedPlan: ProviderRuntimeTestProposedPlan) =>
          proposedPlan.id === "plan:thread-1:turn:turn-plan-buffer",
      ),
    );
    const proposedPlan = thread.proposedPlans.find(
      (entry: ProviderRuntimeTestProposedPlan) =>
        entry.id === "plan:thread-1:turn:turn-plan-buffer",
    );
    expect(proposedPlan?.planMarkdown).toBe("## Buffered plan\n\n- first\n- second");
  });

  it("holds the whole message until completion in turn mode", async () => {
    const harness = await createHarness({ serverSettings: { responseStreamingMode: "turn" } });
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-buffered"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered"),
    });
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" && thread.session?.activeTurnId === "turn-buffered",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-buffered"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered"),
      itemId: asItemId("item-buffered"),
      payload: {
        streamKind: "assistant_text",
        delta: "buffer me\n\nand me",
      },
    });

    await harness.drain();
    const midReadModel = await harness.readModel();
    const midThread = midReadModel.threads.find((entry) => entry.id === ThreadId.make("thread-1"));
    expect(
      midThread?.messages.some(
        (message: ProviderRuntimeTestMessage) => message.id === "assistant:item-buffered",
      ),
    ).toBe(false);

    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-message-completed-buffered"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered"),
      itemId: asItemId("item-buffered"),
      payload: {
        itemType: "assistant_message",
        status: "completed",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-buffered" && !message.streaming,
      ),
    );
    const message = thread.messages.find(
      (entry: ProviderRuntimeTestMessage) => entry.id === "assistant:item-buffered",
    );
    expect(message?.text).toBe("buffer me\n\nand me");
    expect(message?.streaming).toBe(false);
  });

  describe("paragraph streaming", () => {
    const provider = ProviderDriverKind.make("codex");
    const threadId = asThreadId("thread-1");
    const messageId = "assistant:item-paragraphs";

    afterEach(() => {
      vi.useRealTimers();
    });

    /** Records the text and server-clock time of every delta the engine persists. */
    function recordAssistantDeltas() {
      const deltas: Array<{ readonly text: string; readonly atMs: number }> = [];
      const activityIds: string[] = [];
      return {
        deltas,
        activityIds,
        interceptDispatch: (
          command: OrchestrationCommand,
          dispatch: OrchestrationEngineShape["dispatch"],
        ) => {
          if (
            command.type === "thread.message.assistant.delta" &&
            command.messageId === messageId
          ) {
            deltas.push({ text: command.delta, atMs: Date.now() });
          }
          if (command.type === "thread.activity.append") activityIds.push(command.activity.id);
          return dispatch(command);
        },
      };
    }

    /**
     * Resolves once every event emitted before it has been handled: ingestion handles
     * events in order, and `drain` alone can run before an emitted event is even queued.
     */
    async function processedThrough(
      harness: Awaited<ReturnType<typeof createHarness>>,
      recorder: ReturnType<typeof recordAssistantDeltas>,
      marker: string,
    ) {
      harness.emit({
        type: "runtime.warning",
        eventId: asEventId(`evt-${marker}`),
        provider,
        createdAt: new Date().toISOString(),
        threadId,
        payload: { message: marker },
      });
      await untilReal(() => recorder.activityIds.includes(`evt-${marker}`));
    }

    async function startTurn(harness: Awaited<ReturnType<typeof createHarness>>, turnId: TurnId) {
      harness.emit({
        type: "turn.started",
        eventId: asEventId(`evt-${turnId}-started`),
        provider,
        createdAt: new Date().toISOString(),
        threadId,
        turnId,
      });
      await waitForThread(harness.readModel, (thread) => thread.session?.activeTurnId === turnId);
    }

    function emitDelta(
      harness: Awaited<ReturnType<typeof createHarness>>,
      turnId: TurnId,
      index: number,
      delta: string,
    ) {
      harness.emit({
        type: "content.delta",
        eventId: asEventId(`evt-${turnId}-delta-${index}`),
        provider,
        createdAt: new Date().toISOString(),
        threadId,
        turnId,
        itemId: asItemId("item-paragraphs"),
        payload: { streamKind: "assistant_text", delta },
      });
    }

    function emitCompleted(harness: Awaited<ReturnType<typeof createHarness>>, turnId: TurnId) {
      harness.emit({
        type: "item.completed",
        eventId: asEventId(`evt-${turnId}-completed`),
        provider,
        createdAt: new Date().toISOString(),
        threadId,
        turnId,
        itemId: asItemId("item-paragraphs"),
        payload: { itemType: "assistant_message", status: "completed" },
      });
    }

    const streamedText = async (harness: Awaited<ReturnType<typeof createHarness>>) =>
      (await harness.readModel()).threads
        .find((thread) => thread.id === threadId)
        ?.messages.find((message) => message.id === messageId);

    it("releases finished paragraphs by default and holds open code fences", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.parse("2026-10-22T10:00:00.000Z"));
      const recorder = recordAssistantDeltas();
      const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
      const turnId = asTurnId("turn-paragraphs");
      await startTurn(harness, turnId);

      emitDelta(harness, turnId, 0, "First paragraph.\n\nSecond");
      await harness.drain();
      expect(await streamedText(harness)).toMatchObject({
        text: "First paragraph.\n\n",
        streaming: true,
      });

      // A second paragraph that ends within the interval waits for the interval to pass.
      emitDelta(harness, turnId, 1, " paragraph.\n\n```ts\nconst a = 1;\n\nconst b");
      await harness.drain();
      expect((await streamedText(harness))?.text).toBe("First paragraph.\n\n");

      vi.setSystemTime(Date.now() + 400);
      emitDelta(harness, turnId, 2, " = 2;\n\n");
      await harness.drain();
      // The open fence and the blank lines inside it stay buffered.
      expect((await streamedText(harness))?.text).toBe("First paragraph.\n\nSecond paragraph.\n\n");

      vi.setSystemTime(Date.now() + 400);
      emitDelta(harness, turnId, 3, "```\nAfter the code");
      await harness.drain();
      expect((await streamedText(harness))?.text).toBe(
        "First paragraph.\n\nSecond paragraph.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n\n```\n",
      );

      emitCompleted(harness, turnId);
      const thread = await waitForThread(harness.readModel, (entry) =>
        entry.messages.some((message) => message.id === messageId && !message.streaming),
      );
      expect(thread.messages.find((message) => message.id === messageId)?.text).toBe(
        "First paragraph.\n\nSecond paragraph.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n\n```\nAfter the code",
      );
      expect(recorder.deltas.map((delta) => delta.text)).toEqual([
        "First paragraph.\n\n",
        "Second paragraph.\n\n",
        "```ts\nconst a = 1;\n\nconst b = 2;\n\n```\n",
        "After the code",
      ]);
    });

    it("bounds the persisted deltas of a long, fast answer by the pacing interval", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const startedAtMs = Date.parse("2026-10-22T10:00:00.000Z");
      vi.setSystemTime(startedAtMs);
      const recorder = recordAssistantDeltas();
      const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
      const turnId = asTurnId("turn-long-answer");
      await startTurn(harness, turnId);

      // 240 short paragraphs and 8 fenced blocks with blank lines inside: ~21k characters,
      // streamed 20 characters every 10 ms (2,000 characters a second, a fast model).
      const blocks: string[] = [];
      for (let index = 0; index < 240; index += 1) {
        blocks.push(
          `Paragraph ${index} explains one more detail of the change in plain words for the reader.`,
        );
        if (index % 30 === 29) blocks.push("```ts\nconst first = 1;\n\nconst second = 2;\n```");
      }
      const answer = `${blocks.join("\n\n")}\n\nDone.`;
      const fences: Array<readonly [number, number]> = [];
      for (let start = answer.indexOf("```ts"); start !== -1;) {
        const end = answer.indexOf("\n```", start) + 5;
        fences.push([start, end]);
        start = answer.indexOf("```ts", end);
      }

      const deltaChars = 20;
      const deltaIntervalMs = 10;
      for (let offset = 0; offset < answer.length; offset += deltaChars) {
        vi.setSystemTime(startedAtMs + (offset / deltaChars) * deltaIntervalMs);
        emitDelta(harness, turnId, offset, answer.slice(offset, offset + deltaChars));
        await harness.drain();
      }
      const streamingMs = Date.now() - startedAtMs;
      const early = recorder.deltas.slice();
      emitCompleted(harness, turnId);
      const thread = await waitForThread(harness.readModel, (entry) =>
        entry.messages.some((message) => message.id === messageId && !message.streaming),
      );

      expect(thread.messages.find((message) => message.id === messageId)?.text).toBe(answer);
      // About 10 s of streaming: at most one release per 400 ms, then the remainder on
      // completion. Token mode would persist one delta per 32 ms flush (~320), turn mode one.
      expect(streamingMs).toBeGreaterThan(9_000);
      expect(early.length).toBeLessThanOrEqual(Math.floor(streamingMs / 400) + 1);
      expect(early.length).toBeGreaterThanOrEqual(20);
      expect(recorder.deltas.length).toBe(early.length + 1);
      let released = 0;
      for (const [index, delta] of early.entries()) {
        if (index > 0) {
          expect(delta.atMs - early[index - 1]!.atMs).toBeGreaterThanOrEqual(400);
        }
        released += delta.text.length;
        expect(fences.some(([start, end]) => released > start && released < end)).toBe(false);
        expect(answer.slice(0, released)).toMatch(/(?:\n\n|```\n)$/);
      }
    });
    async function completedText(harness: Awaited<ReturnType<typeof createHarness>>) {
      const thread = await waitForThread(harness.readModel, (entry) =>
        entry.messages.some((message) => message.id === messageId && !message.streaming),
      );
      return thread.messages.find((message) => message.id === messageId)!;
    }

    it("releases a block held by the interval once it passes, without a later delta", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const startedAtMs = Date.parse("2026-10-22T10:00:00.000Z");
      vi.setSystemTime(startedAtMs);
      const recorder = recordAssistantDeltas();
      const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
      const turnId = asTurnId("turn-trailing");
      await startTurn(harness, turnId);

      emitDelta(harness, turnId, 0, "First.\n\n");
      emitDelta(harness, turnId, 1, "Second.\n\nThird");
      await processedThrough(harness, recorder, "trailing-burst");
      expect(recorder.deltas.map((delta) => delta.text)).toEqual(["First.\n\n"]);

      // The provider goes quiet; the finished paragraph still goes out once the interval
      // has passed on the server clock.
      vi.setSystemTime(startedAtMs + 400);
      await untilReal(() => recorder.deltas.length === 2);
      expect(recorder.deltas[1]).toEqual({ text: "Second.\n\n", atMs: startedAtMs + 400 });
    });

    it("keeps held text when a release fails to persist", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.parse("2026-10-22T10:00:00.000Z"));
      const recorder = recordAssistantDeltas();
      let failures = 0;
      const harness = await createHarness({
        interceptDispatch: (command, dispatch) => {
          if (
            failures === 0 &&
            command.type === "thread.message.assistant.delta" &&
            command.delta.startsWith("Second")
          ) {
            failures += 1;
            return Effect.die(new Error("database is locked"));
          }
          return recorder.interceptDispatch(command, dispatch);
        },
      });
      const turnId = asTurnId("turn-release-failure");
      await startTurn(harness, turnId);

      emitDelta(harness, turnId, 0, "First.\n\n");
      await processedThrough(harness, recorder, "failure-0");
      vi.setSystemTime(Date.now() + 400);
      emitDelta(harness, turnId, 1, "Second.\n\n");
      await processedThrough(harness, recorder, "failure-1");
      expect(failures).toBe(1);
      vi.setSystemTime(Date.now() + 400);
      emitDelta(harness, turnId, 2, "Third.\n\n");
      await processedThrough(harness, recorder, "failure-2");
      expect((await streamedText(harness))?.text).toBe("First.\n\nSecond.\n\nThird.\n\n");

      emitCompleted(harness, turnId);
      expect((await completedText(harness)).text).toBe("First.\n\nSecond.\n\nThird.\n\n");
    });

    it("sends held text once when completing the message fails and the turn end retries", async () => {
      const recorder = recordAssistantDeltas();
      let failures = 0;
      const harness = await createHarness({
        interceptDispatch: (command, dispatch) => {
          if (failures === 0 && command.type === "thread.message.assistant.complete") {
            failures += 1;
            return Effect.die(new Error("database is locked"));
          }
          return recorder.interceptDispatch(command, dispatch);
        },
      });
      const turnId = asTurnId("turn-complete-failure");
      await startTurn(harness, turnId);

      emitDelta(harness, turnId, 0, "First.\n\nSecond");
      emitCompleted(harness, turnId);
      await processedThrough(harness, recorder, "complete-failure");
      expect(failures).toBe(1);
      expect((await streamedText(harness))?.text).toBe("First.\n\nSecond");

      harness.emit({
        type: "turn.completed",
        eventId: asEventId(`evt-${turnId}-turn-completed`),
        provider,
        createdAt: new Date().toISOString(),
        threadId,
        turnId,
        payload: { state: "completed" },
      });
      expect((await completedText(harness)).text).toBe("First.\n\nSecond");
      expect(recorder.deltas.map((delta) => delta.text)).toEqual(["First.\n\n", "Second"]);
    });

    it("sends held text first when the node switches to token streaming mid-message", async () => {
      const recorder = recordAssistantDeltas();
      const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
      const turnId = asTurnId("turn-to-token");
      await startTurn(harness, turnId);

      emitDelta(harness, turnId, 0, "First.\n\nSecond");
      await processedThrough(harness, recorder, "to-token-0");
      expect((await streamedText(harness))?.text).toBe("First.\n\n");

      await harness.updateServerSettings({ responseStreamingMode: "token" });
      emitDelta(harness, turnId, 1, " half.\n\n```ts\nx");
      await processedThrough(harness, recorder, "to-token-1");
      await harness.drain();
      expect((await streamedText(harness))?.text).toBe("First.\n\nSecond half.\n\n```ts\nx");

      emitCompleted(harness, turnId);
      expect((await completedText(harness)).text).toBe("First.\n\nSecond half.\n\n```ts\nx");
      expect(recorder.deltas.map((delta) => delta.text).join("")).toBe(
        "First.\n\nSecond half.\n\n```ts\nx",
      );
    });

    it("continues a fence opened by token streaming after a switch to paragraphs", async () => {
      const recorder = recordAssistantDeltas();
      const harness = await createHarness({
        interceptDispatch: recorder.interceptDispatch,
        serverSettings: { responseStreamingMode: "token" },
      });
      const turnId = asTurnId("turn-from-token");
      await startTurn(harness, turnId);

      emitDelta(harness, turnId, 0, "Intro\n\n```ts\nconst a = 1;\n\n");
      await processedThrough(harness, recorder, "from-token-0");
      await harness.updateServerSettings({ responseStreamingMode: "paragraph" });
      // The token text went out with the marker event above. The blank line inside the
      // fence it opened ends no block.
      emitDelta(harness, turnId, 1, "const b = 2;\n\n");
      await processedThrough(harness, recorder, "from-token-1");
      expect((await streamedText(harness))?.text).toBe("Intro\n\n```ts\nconst a = 1;\n\n");

      emitDelta(harness, turnId, 2, "```\n\nAfter.\n\n");
      await processedThrough(harness, recorder, "from-token-2");
      expect(recorder.deltas.map((delta) => delta.text)).toEqual([
        "Intro\n\n```ts\nconst a = 1;\n\n",
        "const b = 2;\n\n```\n\nAfter.\n\n",
      ]);
      emitCompleted(harness, turnId);
      expect((await completedText(harness)).text).toBe(
        "Intro\n\n```ts\nconst a = 1;\n\nconst b = 2;\n\n```\n\nAfter.\n\n",
      );
    });

    it("keeps its place in the Markdown after a spill inside a code block", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.parse("2026-10-22T10:00:00.000Z"));
      const recorder = recordAssistantDeltas();
      const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
      const turnId = asTurnId("turn-spill-in-fence");
      await startTurn(harness, turnId);

      let code = "";
      for (let index = 0; code.length < 26_000; index += 1) {
        code += `const value${index} = ${index};\n${index % 50 === 49 ? "\n" : ""}`;
      }
      const chunks = ["Intro.\n\n```ts\n"];
      for (let offset = 0; offset < code.length; offset += 1_000) {
        chunks.push(code.slice(offset, offset + 1_000));
      }
      chunks.push(
        "```\n\nExplanation one.\n\n",
        "Explanation two.\n\n```\nbare\n\nblock\n\n",
        "```\n\nEnd.\n\n",
      );
      for (const [index, chunk] of chunks.entries()) {
        vi.setSystemTime(Date.now() + 400);
        emitDelta(harness, turnId, index, chunk);
        await processedThrough(harness, recorder, `spill-${index}`);
      }

      const texts = recorder.deltas.map((delta) => delta.text);
      expect(texts[0]).toBe("Intro.\n\n");
      // The spill ends inside the code block; its closer still ends a block afterwards.
      expect(texts[1]!.length).toBeGreaterThan(24_000);
      expect(texts[1]!.startsWith("```ts\n")).toBe(true);
      expect(texts[2]!.endsWith("```\n\nExplanation one.\n\n")).toBe(true);
      expect(texts.slice(3)).toEqual([
        "Explanation two.\n\n",
        "```\nbare\n\nblock\n\n```\n\nEnd.\n\n",
      ]);
      emitCompleted(harness, turnId);
      expect((await completedText(harness)).text).toBe(chunks.join(""));
    });

    it("holds a file delivery manifest until the reply completes", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.parse("2026-10-22T10:00:00.000Z"));
      const recorder = recordAssistantDeltas();
      const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
      fs.writeFileSync(path.join(harness.workspaceRoot, "voice.mp3"), "ID3voice");
      const turnId = asTurnId("turn-delivery-held");
      await startTurn(harness, turnId);

      emitDelta(
        harness,
        turnId,
        0,
        'Your narration.\n\n```ryco-attachments\n{"files":[{"path":"voice.mp3"}]}\n```\n\nEnjoy.\n\n',
      );
      await processedThrough(harness, recorder, "delivery-0");
      vi.setSystemTime(Date.now() + 400);
      emitDelta(harness, turnId, 1, "Anything else?\n\n");
      await processedThrough(harness, recorder, "delivery-1");
      expect(recorder.deltas.map((delta) => delta.text)).toEqual(["Your narration.\n\n"]);

      emitCompleted(harness, turnId);
      const message = await completedText(harness);
      expect(message.text).toContain("Enjoy.");
      expect(message.text).not.toContain("ryco-attachments");
      expect(message.attachments).toHaveLength(1);
    });
  });

  it("flushes and completes buffered assistant text when an approval request opens", async () => {
    const harness = await createHarness({ callbackRuntime: true });
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-buffered-request-flush"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-request-flush"),
    });
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-buffered-request-flush",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-buffered-request-flush"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-request-flush"),
      itemId: asItemId("item-buffered-request-flush"),
      payload: {
        streamKind: "assistant_text",
        delta: "visible before approval",
      },
    });
    harness.emit({
      type: "request.opened",
      eventId: asEventId("evt-request-opened-buffered-request-flush"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-request-flush"),
      requestId: ApprovalRequestId.make("req-buffered-request-flush"),
      payload: {
        requestType: "command_execution_approval",
        detail: "pwd",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-buffered-request-flush" &&
          !message.streaming &&
          message.text === "visible before approval",
      ),
    );
    const message = thread.messages.find(
      (entry: ProviderRuntimeTestMessage) => entry.id === "assistant:item-buffered-request-flush",
    );
    expect(message?.streaming).toBe(false);
  });

  it("keeps optional questions out of turn completion and open after their turn ends", async () => {
    const harness = await createHarness({ callbackRuntime: true });
    const base = {
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("optional-turn"),
    };
    harness.emit({ ...base, type: "turn.started", eventId: asEventId("optional-start") });
    await waitForThread(
      harness.readModel,
      (thread) => thread.session?.activeTurnId === base.turnId,
    );
    harness.emit({
      ...base,
      type: "content.delta",
      eventId: asEventId("optional-before"),
      itemId: asItemId("independent"),
      payload: { streamKind: "assistant_text", delta: "Still working" },
    });
    harness.emit({
      ...base,
      type: "user-input.requested",
      eventId: asEventId("optional-question"),
      requestId: ApprovalRequestId.make("optional:request"),
      payload: {
        nonBlocking: true,
        questions: [{ id: "0", header: "Audience", question: "Audience?", options: [] }],
      },
    });
    const pending = await waitForThread(harness.readModel, (thread) =>
      thread.activities.some((activity) => activity.id === "optional-question"),
    );
    expect(pending.session?.status).toBe("running");
    expect(
      pending.messages.some((message) => !message.streaming && message.text === "Still working"),
    ).toBe(false);
    harness.emit({
      ...base,
      type: "content.delta",
      eventId: asEventId("optional-after"),
      itemId: asItemId("independent"),
      payload: { streamKind: "assistant_text", delta: " independently" },
    });
    harness.emit({
      ...base,
      type: "turn.completed",
      eventId: asEventId("optional-end"),
      payload: { state: "completed" },
    });
    const completed = await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.activeTurnId === null &&
        thread.messages.some(
          (message) => message.text === "Still working independently" && !message.streaming,
        ),
    );
    // Its answer can still come: it then starts the next turn. Nothing clears it.
    expect(
      completed.activities.some(
        (activity) => activity.kind === "provider.user-input.respond.failed",
      ),
    ).toBe(false);
    expect(
      derivePendingThreadRequests(completed.activities).map((request) => request.requestId),
    ).toEqual(["optional:request"]);
  });

  it("flushes and completes buffered assistant text when user input is requested", async () => {
    const harness = await createHarness({ callbackRuntime: true });
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-buffered-user-input-flush"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-user-input-flush"),
    });
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-buffered-user-input-flush",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-buffered-user-input-flush"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-user-input-flush"),
      itemId: asItemId("item-buffered-user-input-flush"),
      payload: {
        streamKind: "assistant_text",
        delta: "visible before user input",
      },
    });
    harness.emit({
      type: "user-input.requested",
      eventId: asEventId("evt-user-input-requested-buffered-user-input-flush"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-user-input-flush"),
      requestId: ApprovalRequestId.make("req-buffered-user-input-flush"),
      payload: {
        questions: [
          {
            id: "choice",
            header: "Choice",
            question: "Pick one",
            options: [{ label: "A", description: "Option A" }],
          },
        ],
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-buffered-user-input-flush" &&
          !message.streaming &&
          message.text === "visible before user input",
      ),
    );
    const message = thread.messages.find(
      (entry: ProviderRuntimeTestMessage) =>
        entry.id === "assistant:item-buffered-user-input-flush",
    );
    expect(message?.streaming).toBe(false);
  });

  it("does not create assistant segments for whitespace-only buffered text at approval boundaries", async () => {
    const harness = await createHarness({ callbackRuntime: true });
    const startedAt = "2026-03-28T06:28:00.000Z";
    const pausedAt = "2026-03-28T06:28:01.000Z";

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-buffered-whitespace-request"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: startedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-whitespace-request"),
    });
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-buffered-whitespace-request",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-buffered-whitespace-request"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: startedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-whitespace-request"),
      itemId: asItemId("item-buffered-whitespace-request"),
      payload: {
        streamKind: "assistant_text",
        delta: "\n\n\n",
      },
    });
    harness.emit({
      type: "request.opened",
      eventId: asEventId("evt-request-opened-buffered-whitespace-request"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: pausedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-whitespace-request"),
      requestId: ApprovalRequestId.make("req-buffered-whitespace-request"),
      payload: {
        requestType: "command_execution_approval",
        detail: "pwd",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) => activity.kind === "approval.requested",
      ),
    );
    expect(
      thread.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-buffered-whitespace-request",
      ),
    ).toBe(false);
  });

  it("starts a new buffered assistant message segment after approval and completes without duplication", async () => {
    const harness = await createHarness({ callbackRuntime: true });
    const startedAt = "2026-03-28T06:07:00.000Z";
    const pausedAt = "2026-03-28T06:07:01.000Z";
    const resumedAt = "2026-03-28T06:07:02.000Z";
    const completedAt = "2026-03-28T06:07:03.000Z";

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-buffered-request-append"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: startedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-request-append"),
    });
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-buffered-request-append",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-buffered-request-append-initial"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: startedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-request-append"),
      itemId: asItemId("item-buffered-request-append"),
      payload: {
        streamKind: "assistant_text",
        delta: "first half",
      },
    });
    harness.emit({
      type: "request.opened",
      eventId: asEventId("evt-request-opened-buffered-request-append"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: pausedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-request-append"),
      requestId: ApprovalRequestId.make("req-buffered-request-append"),
      payload: {
        requestType: "command_execution_approval",
        detail: "pwd",
      },
    });

    await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-buffered-request-append" &&
          !message.streaming &&
          message.text === "first half",
      ),
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-buffered-request-append-followup"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: resumedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-request-append"),
      itemId: asItemId("item-buffered-request-append"),
      payload: {
        streamKind: "assistant_text",
        delta: " second half",
      },
    });
    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-message-completed-buffered-request-append"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: completedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffered-request-append"),
      itemId: asItemId("item-buffered-request-append"),
      payload: {
        itemType: "assistant_message",
        status: "completed",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-buffered-request-append:segment:1" &&
          !message.streaming &&
          message.text === " second half",
      ),
    );
    const firstMessage = thread.messages.find(
      (entry: ProviderRuntimeTestMessage) => entry.id === "assistant:item-buffered-request-append",
    );
    const resumedMessage = thread.messages.find(
      (entry: ProviderRuntimeTestMessage) =>
        entry.id === "assistant:item-buffered-request-append:segment:1",
    );
    expect(firstMessage?.text).toBe("first half");
    expect(firstMessage?.streaming).toBe(false);
    expect(resumedMessage?.text).toBe(" second half");
    expect(resumedMessage?.streaming).toBe(false);

    const events = await Effect.runPromise(
      Stream.runCollect(harness.engine.readEvents(0)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );
    const assistantEvents = events.filter(
      (event): event is Extract<(typeof events)[number], { type: "thread.message-sent" }> =>
        event.type === "thread.message-sent" &&
        event.payload.messageId.startsWith("assistant:item-buffered-request-append"),
    );
    expect(assistantEvents).toHaveLength(4);
    expect(assistantEvents[0]?.payload.streaming).toBe(true);
    expect(assistantEvents[0]?.payload.text).toBe("first half");
    expect(assistantEvents[1]?.payload.streaming).toBe(false);
    expect(assistantEvents[1]?.payload.text).toBe("");
    expect(assistantEvents[2]?.payload.messageId).toBe(
      "assistant:item-buffered-request-append:segment:1",
    );
    expect(assistantEvents[2]?.payload.streaming).toBe(true);
    expect(assistantEvents[2]?.payload.text).toBe(" second half");
    expect(assistantEvents[3]?.payload.messageId).toBe(
      "assistant:item-buffered-request-append:segment:1",
    );
    expect(assistantEvents[3]?.payload.streaming).toBe(false);
    expect(assistantEvents[3]?.payload.text).toBe("");
  });

  it("starts a new streaming assistant message segment after approval", async () => {
    const harness = await createHarness({
      callbackRuntime: true,
      serverSettings: { responseStreamingMode: "token" },
    });
    const startedAt = "2026-03-28T07:00:00.000Z";
    const pausedAt = "2026-03-28T07:00:01.000Z";
    const resumedAt = "2026-03-28T07:00:02.000Z";
    const completedAt = "2026-03-28T07:00:03.000Z";

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-streaming-request-segment"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: startedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-streaming-request-segment"),
    });
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-streaming-request-segment",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-streaming-request-segment-initial"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: startedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-streaming-request-segment"),
      itemId: asItemId("item-streaming-request-segment"),
      payload: {
        streamKind: "assistant_text",
        delta: "before approval",
      },
    });
    harness.emit({
      type: "request.opened",
      eventId: asEventId("evt-request-opened-streaming-request-segment"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: pausedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-streaming-request-segment"),
      requestId: ApprovalRequestId.make("req-streaming-request-segment"),
      payload: {
        requestType: "command_execution_approval",
        detail: "pwd",
      },
    });

    await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-streaming-request-segment" &&
          !message.streaming &&
          message.text === "before approval",
      ),
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-streaming-request-segment-followup"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: resumedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-streaming-request-segment"),
      itemId: asItemId("item-streaming-request-segment"),
      payload: {
        streamKind: "assistant_text",
        delta: " after approval",
      },
    });
    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-message-completed-streaming-request-segment"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: completedAt,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-streaming-request-segment"),
      itemId: asItemId("item-streaming-request-segment"),
      payload: {
        itemType: "assistant_message",
        status: "completed",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-streaming-request-segment:segment:1" &&
          !message.streaming &&
          message.text === " after approval",
      ),
    );
    expect(
      thread.messages.find(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-streaming-request-segment",
      )?.text,
    ).toBe("before approval");
    expect(
      thread.messages.find(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-streaming-request-segment:segment:1",
      )?.text,
    ).toBe(" after approval");
  });

  it("streams assistant deltas when thread.turn.start requests streaming mode", async () => {
    const harness = await createHarness({ serverSettings: { responseStreamingMode: "token" } });
    const now = new Date().toISOString();

    await Effect.runPromise(
      harness.engine.dispatch({
        type: "thread.turn.start",
        commandId: CommandId.make("cmd-turn-start-streaming-mode"),
        threadId: ThreadId.make("thread-1"),
        message: {
          messageId: asMessageId("message-streaming-mode"),
          role: "user",
          text: "stream please",
          attachments: [],
        },
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        runtimeMode: "approval-required",
        createdAt: now,
      }),
    );
    await harness.drain();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-streaming-mode"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-streaming-mode"),
    });
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-streaming-mode",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-streaming-mode"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-streaming-mode"),
      itemId: asItemId("item-streaming-mode"),
      payload: {
        streamKind: "assistant_text",
        delta: "hello live",
      },
    });

    const liveThread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-streaming-mode" &&
          message.streaming &&
          message.text === "hello live",
      ),
    );
    const liveMessage = liveThread.messages.find(
      (entry: ProviderRuntimeTestMessage) => entry.id === "assistant:item-streaming-mode",
    );
    expect(liveMessage?.streaming).toBe(true);

    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-message-completed-streaming-mode"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-streaming-mode"),
      itemId: asItemId("item-streaming-mode"),
      payload: {
        itemType: "assistant_message",
        status: "completed",
        detail: "hello live",
      },
    });

    const finalThread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-streaming-mode" && !message.streaming,
      ),
    );
    const finalMessage = finalThread.messages.find(
      (entry: ProviderRuntimeTestMessage) => entry.id === "assistant:item-streaming-mode",
    );
    expect(finalMessage?.text).toBe("hello live");
    expect(finalMessage?.streaming).toBe(false);
  });

  it("coalesces live assistant deltas until completion while preserving final text", async () => {
    const harness = await createHarness({ serverSettings: { responseStreamingMode: "token" } });
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-live-coalesce-complete"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-live-coalesce-complete"),
    });
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-live-coalesce-complete",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-live-coalesce-1"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-live-coalesce-complete"),
      itemId: asItemId("item-live-coalesce-complete"),
      payload: {
        streamKind: "assistant_text",
        delta: "hello",
      },
    });
    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-live-coalesce-2"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-live-coalesce-complete"),
      itemId: asItemId("item-live-coalesce-complete"),
      payload: {
        streamKind: "assistant_text",
        delta: " world",
      },
    });
    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-message-completed-live-coalesce"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-live-coalesce-complete"),
      itemId: asItemId("item-live-coalesce-complete"),
      payload: {
        itemType: "assistant_message",
        status: "completed",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-live-coalesce-complete" && !message.streaming,
      ),
    );
    const message = thread.messages.find(
      (entry: ProviderRuntimeTestMessage) => entry.id === "assistant:item-live-coalesce-complete",
    );
    expect(message?.text).toBe("hello world");

    const events = await Effect.runPromise(
      Stream.runCollect(harness.engine.readEvents(0)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );
    const assistantEvents = events.filter(
      (event): event is Extract<(typeof events)[number], { type: "thread.message-sent" }> =>
        event.type === "thread.message-sent" &&
        event.payload.messageId === "assistant:item-live-coalesce-complete",
    );
    expect(assistantEvents.map((event) => event.payload.streaming)).toEqual([true, false]);
    expect(assistantEvents.map((event) => event.payload.text)).toEqual(["hello world", ""]);
  });

  it("flushes coalesced live assistant deltas on the interval before completion", async () => {
    const harness = await createHarness({ serverSettings: { responseStreamingMode: "token" } });
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-live-coalesce-interval"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-live-coalesce-interval"),
    });
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-live-coalesce-interval",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-live-coalesce-interval-1"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-live-coalesce-interval"),
      itemId: asItemId("item-live-coalesce-interval"),
      payload: {
        streamKind: "assistant_text",
        delta: "tick",
      },
    });
    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-live-coalesce-interval-2"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-live-coalesce-interval"),
      itemId: asItemId("item-live-coalesce-interval"),
      payload: {
        streamKind: "assistant_text",
        delta: " tock",
      },
    });

    await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-live-coalesce-interval" &&
          message.streaming &&
          message.text === "tick tock",
      ),
    );

    const events = await Effect.runPromise(
      Stream.runCollect(harness.engine.readEvents(0)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );
    const liveDeltaEvents = events.filter(
      (event): event is Extract<(typeof events)[number], { type: "thread.message-sent" }> =>
        event.type === "thread.message-sent" &&
        event.payload.messageId === "assistant:item-live-coalesce-interval" &&
        event.payload.streaming,
    );
    expect(liveDeltaEvents).toHaveLength(1);
    expect(liveDeltaEvents[0]?.payload.text).toBe("tick tock");
  });

  it("flushes live assistant deltas before runtime errors", async () => {
    const harness = await createHarness({ serverSettings: { responseStreamingMode: "token" } });
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-live-error-flush"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-live-error-flush"),
    });
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-live-error-flush",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-live-error-flush"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-live-error-flush"),
      itemId: asItemId("item-live-error-flush"),
      payload: {
        streamKind: "assistant_text",
        delta: "partial before error",
      },
    });
    harness.emit({
      type: "runtime.error",
      eventId: asEventId("evt-runtime-error-live-error-flush"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-live-error-flush"),
      payload: {
        message: "provider failed",
      },
    });

    await waitForThread(
      harness.readModel,
      (entry) =>
        entry.session?.status === "error" &&
        entry.messages.some(
          (message: ProviderRuntimeTestMessage) =>
            message.id === "assistant:item-live-error-flush" &&
            message.text === "partial before error",
        ),
    );

    const events = await Effect.runPromise(
      Stream.runCollect(harness.engine.readEvents(0)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );
    const deltaIndex = events.findIndex(
      (event) =>
        event.type === "thread.message-sent" &&
        event.payload.messageId === "assistant:item-live-error-flush" &&
        event.payload.text === "partial before error",
    );
    const errorSessionIndex = events.findIndex(
      (event) => event.type === "thread.session-set" && event.payload.session.status === "error",
    );
    expect(deltaIndex).toBeGreaterThanOrEqual(0);
    expect(errorSessionIndex).toBeGreaterThanOrEqual(0);
    expect(deltaIndex).toBeLessThan(errorSessionIndex);
  });

  it.each([1, 2, 8])(
    "coalesces each thread's token stream on its own while %i threads stream at once",
    async (threadCount) => {
      const sentDeltas: Array<{ readonly threadId: string; readonly text: string }> = [];
      const harness = await createHarness({
        serverSettings: { responseStreamingMode: "token" },
        interceptDispatch: (command, dispatch) => {
          if (command.type === "thread.message.assistant.delta") {
            sentDeltas.push({ threadId: command.threadId, text: command.delta });
          }
          return dispatch(command);
        },
      });
      const now = new Date().toISOString();
      const threads = Array.from({ length: threadCount }, (_, index) => ({
        threadId: asThreadId(`thread-${index + 1}`),
        turnId: asTurnId(`turn-interleaved-${index + 1}`),
        itemId: asItemId(`item-interleaved-${index + 1}`),
      }));
      for (const { threadId } of threads.slice(1)) {
        await Effect.runPromise(
          harness.engine.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`cmd-create-${threadId}`),
            threadId,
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
            createdAt: now,
          }),
        );
        await Effect.runPromise(
          harness.engine.dispatch({
            type: "thread.session.set",
            commandId: CommandId.make(`cmd-session-${threadId}`),
            threadId,
            session: {
              threadId,
              status: "ready",
              providerName: "codex",
              runtimeMode: "approval-required",
              activeTurnId: null,
              updatedAt: now,
              lastError: null,
            },
            createdAt: now,
          }),
        );
      }
      let nextEvent = 0;
      const base = (thread: (typeof threads)[number]) => ({
        eventId: asEventId(`evt-interleaved-${(nextEvent += 1)}`),
        provider: ProviderDriverKind.make("codex"),
        createdAt: now,
        threadId: thread.threadId,
        turnId: thread.turnId,
      });
      const expected = new Map<string, string>();
      const streamRounds = (from: number, to: number) => {
        for (let round = from; round < to; round += 1) {
          for (const thread of threads) {
            const delta = `${thread.threadId}:${round} `;
            expected.set(thread.threadId, `${expected.get(thread.threadId) ?? ""}${delta}`);
            harness.emit({
              type: "content.delta",
              ...base(thread),
              itemId: thread.itemId,
              payload: { streamKind: "assistant_text", delta },
            });
          }
        }
      };
      const streamedTexts = async () => {
        const { threads: read } = await harness.readModel();
        return new Map(
          threads.map(({ threadId, itemId }) => [
            threadId as string,
            read
              .find((entry) => entry.id === threadId)
              ?.messages.find((message) => message.id === `assistant:${itemId}`)?.text,
          ]),
        );
      };
      const deltaCounts = () =>
        threads.map(
          ({ threadId }) => sentDeltas.filter((delta) => delta.threadId === threadId).length,
        );
      for (const thread of threads) harness.emit({ type: "turn.started", ...base(thread) });
      await harness.drain();

      // The flush interval never passes: only the events below and the drain write text.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        streamRounds(0, 20);
        // A tool call writes its own thread's text before it, and no other thread's.
        harness.emit({
          type: "item.started",
          ...base(threads[0]!),
          itemId: asItemId("item-interleaved-tool"),
          payload: { itemType: "command_execution", status: "inProgress", title: "Ran command" },
        });
        streamRounds(20, 40);
        await harness.drain();
        expect(await streamedTexts()).toEqual(expected);
        expect(deltaCounts()).toEqual([2, ...threads.slice(1).map(() => 1)]);

        // A cancelled turn writes its text before it ends; the drain writes everyone else's.
        streamRounds(40, 41);
        const cancelled = threads.at(-1)!;
        harness.emit({
          type: "turn.completed",
          ...base(cancelled),
          payload: { state: "interrupted" },
        });
        await harness.drain();
        expect(await streamedTexts()).toEqual(expected);
        expect(sentDeltas).toHaveLength(2 * threadCount + 1);
        const events = await Effect.runPromise(Stream.runCollect(harness.engine.readEvents(0)));
        const ofCancelled = Array.from(events).filter(
          (event) => event.aggregateId === cancelled.threadId,
        );
        const lastText = ofCancelled.findLastIndex(
          (event) => event.type === "thread.message-sent" && event.payload.text.length > 0,
        );
        const settled = ofCancelled.findLastIndex(
          (event) =>
            event.type === "thread.session-set" && event.payload.session.activeTurnId === null,
        );
        expect(lastText).toBeGreaterThan(0);
        expect(settled).toBeGreaterThan(lastText);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("flushes live assistant deltas when the coalesced buffer crosses the size threshold", async () => {
    const harness = await createHarness({ serverSettings: { responseStreamingMode: "token" } });
    const now = new Date().toISOString();
    const oversizedText = "x".repeat(5_000);

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-live-threshold"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-live-threshold"),
    });
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-live-threshold",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-live-threshold"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-live-threshold"),
      itemId: asItemId("item-live-threshold"),
      payload: {
        streamKind: "assistant_text",
        delta: oversizedText,
      },
    });
    await harness.drain();

    const events = await Effect.runPromise(
      Stream.runCollect(harness.engine.readEvents(0)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );
    const thresholdEvent = events.find(
      (event): event is Extract<(typeof events)[number], { type: "thread.message-sent" }> =>
        event.type === "thread.message-sent" &&
        event.payload.messageId === "assistant:item-live-threshold",
    );
    expect(thresholdEvent?.payload.text).toBe(oversizedText);
    expect(String(thresholdEvent?.commandId)).toContain("assistant-delta-coalesced-threshold");
  });

  it("spills oversized buffered deltas and still finalizes full assistant text", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();
    const oversizedText = "x".repeat(40_000);

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-buffer-spill"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffer-spill"),
    });
    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-buffer-spill",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-buffer-spill"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffer-spill"),
      itemId: asItemId("item-buffer-spill"),
      payload: {
        streamKind: "assistant_text",
        delta: oversizedText,
      },
    });
    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-message-completed-buffer-spill"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-buffer-spill"),
      itemId: asItemId("item-buffer-spill"),
      payload: {
        itemType: "assistant_message",
        status: "completed",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.messages.some(
        (message: ProviderRuntimeTestMessage) =>
          message.id === "assistant:item-buffer-spill" && !message.streaming,
      ),
    );
    const message = thread.messages.find(
      (entry: ProviderRuntimeTestMessage) => entry.id === "assistant:item-buffer-spill",
    );
    expect(message?.text.length).toBe(oversizedText.length);
    expect(message?.text).toBe(oversizedText);
    expect(message?.streaming).toBe(false);
  });

  it("does not duplicate assistant completion when item.completed is followed by turn.completed", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-turn-started-for-complete-dedup"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-complete-dedup"),
    });

    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "running" &&
        thread.session?.activeTurnId === "turn-complete-dedup",
    );

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-message-delta-for-complete-dedup"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-complete-dedup"),
      itemId: asItemId("item-complete-dedup"),
      payload: {
        streamKind: "assistant_text",
        delta: "done",
      },
    });
    harness.emit({
      type: "item.completed",
      eventId: asEventId("evt-message-completed-for-complete-dedup"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-complete-dedup"),
      itemId: asItemId("item-complete-dedup"),
      payload: {
        itemType: "assistant_message",
        status: "completed",
      },
    });
    harness.emit({
      type: "turn.completed",
      eventId: asEventId("evt-turn-completed-for-complete-dedup"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-complete-dedup"),
      payload: {
        state: "completed",
      },
    });

    await waitForThread(
      harness.readModel,
      (thread) =>
        thread.session?.status === "ready" &&
        thread.session?.activeTurnId === null &&
        thread.messages.some(
          (message: ProviderRuntimeTestMessage) =>
            message.id === "assistant:item-complete-dedup" && !message.streaming,
        ),
    );

    const events = await Effect.runPromise(
      Stream.runCollect(harness.engine.readEvents(0)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );
    const completionEvents = events.filter((event) => {
      if (event.type !== "thread.message-sent") {
        return false;
      }
      return (
        event.payload.messageId === "assistant:item-complete-dedup" &&
        event.payload.streaming === false
      );
    });
    expect(completionEvents).toHaveLength(1);
  });

  it("maps canonical request events into approval activities with requestKind", async () => {
    const harness = await createHarness({ callbackRuntime: true });
    const now = new Date().toISOString();

    harness.emit({
      type: "request.opened",
      eventId: asEventId("evt-request-opened"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      requestId: ApprovalRequestId.make("req-open"),
      payload: {
        requestType: "command_execution_approval",
        detail: "pwd",
        reason: "pwd runs outside the allowed directories",
        acceptForSessionOffered: false,
        origin: { server: "weather", tool: "show_weather" },
      },
    });

    harness.emit({
      type: "request.resolved",
      eventId: asEventId("evt-request-resolved"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      requestId: ApprovalRequestId.make("req-open"),
      payload: {
        requestType: "command_execution_approval",
        decision: "accept",
      },
    });

    await waitForThread(
      harness.readModel,
      (entry) =>
        entry.activities.some(
          (activity: ProviderRuntimeTestActivity) => activity.kind === "approval.requested",
        ) &&
        entry.activities.some(
          (activity: ProviderRuntimeTestActivity) => activity.kind === "approval.resolved",
        ),
    );

    const readModel = await harness.readModel();
    const thread = readModel.threads.find((entry) => entry.id === ThreadId.make("thread-1"));
    expect(thread).toBeDefined();

    const requested = thread?.activities.find(
      (activity: ProviderRuntimeTestActivity) => activity.id === "evt-request-opened",
    );
    const requestedPayload =
      requested?.payload && typeof requested.payload === "object"
        ? (requested.payload as Record<string, unknown>)
        : undefined;
    expect(requestedPayload?.runtimeSessionId).toBe("test-runtime");
    expect(requestedPayload?.approvalIdentity).toEqual({
      requestEventId: "evt-request-opened",
      runtimeSessionId: "test-runtime",
    });
    expect(requestedPayload?.requestKind).toBe("command");
    expect(requestedPayload?.requestType).toBe("command_execution_approval");
    expect(requestedPayload?.reason).toBe("pwd runs outside the allowed directories");
    expect(requestedPayload?.acceptForSessionOffered).toBe(false);
    expect(requestedPayload?.originAppServer).toBe("weather");
    expect(requestedPayload?.originAppTool).toBe("show_weather");

    const resolved = thread?.activities.find(
      (activity: ProviderRuntimeTestActivity) => activity.id === "evt-request-resolved",
    );
    const resolvedPayload =
      resolved?.payload && typeof resolved.payload === "object"
        ? (resolved.payload as Record<string, unknown>)
        : undefined;
    expect(resolvedPayload?.runtimeSessionId).toBe("test-runtime");
    expect(resolvedPayload?.requestKind).toBe("command");
    expect(resolvedPayload?.requestType).toBe("command_execution_approval");
  });

  it("maps runtime.error into errored session state", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "runtime.error",
      eventId: asEventId("evt-runtime-error"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-3"),
      payload: {
        message: "runtime exploded",
      },
    });

    const thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.session?.status === "error" &&
        entry.session?.activeTurnId === "turn-3" &&
        entry.session?.lastError === "runtime exploded",
    );
    expect(thread.session?.status).toBe("error");
    expect(thread.session?.lastError).toBe("runtime exploded");
  });

  it("records runtime.error activities from the typed payload message", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "runtime.error",
      eventId: asEventId("evt-runtime-error-activity"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-runtime-error-activity"),
      payload: {
        message: "runtime activity exploded",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some((activity) => activity.id === "evt-runtime-error-activity"),
    );
    const activity = thread.activities.find(
      (entry: ProviderRuntimeTestActivity) => entry.id === "evt-runtime-error-activity",
    );
    const activityPayload =
      activity?.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : undefined;

    expect(activity?.kind).toBe("runtime.error");
    expect(activityPayload?.message).toBe("runtime activity exploded");
  });

  it("maps tool.denied into an error-toned thread activity", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "tool.denied",
      eventId: asEventId("evt-tool-denied-activity"),
      provider: ProviderDriverKind.make("claudeAgent"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-tool-denied-activity"),
      payload: {
        toolName: "Bash",
        toolUseId: "tool-denied-activity-1",
        reason: "User denied command execution.",
        agentId: "agent-1",
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some((activity) => activity.id === "evt-tool-denied-activity"),
    );
    const activity = thread.activities.find(
      (entry: ProviderRuntimeTestActivity) => entry.id === "evt-tool-denied-activity",
    );
    const activityPayload =
      activity?.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : undefined;

    expect(activity?.kind).toBe("tool.denied");
    expect(activity?.tone).toBe("error");
    expect(activity?.summary).toBe("Tool denied: Bash");
    expect(activityPayload?.toolName).toBe("Bash");
    expect(activityPayload?.detail).toBe("User denied command execution.");
  });

  it("keeps the session running when a runtime.warning arrives during an active turn", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "turn.started",
      eventId: asEventId("evt-warning-turn-started"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-warning"),
      payload: {},
    });

    harness.emit({
      type: "runtime.warning",
      eventId: asEventId("evt-warning-runtime"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-warning"),
      payload: {
        message: "Reconnecting... 2/5",
        detail: {
          willRetry: true,
        },
      },
    });

    const thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.session?.status === "running" &&
        entry.session?.activeTurnId === "turn-warning" &&
        entry.activities.some(
          (activity: ProviderRuntimeTestActivity) =>
            activity.id === "evt-warning-runtime" && activity.kind === "runtime.warning",
        ),
    );
    expect(thread.session?.status).toBe("running");
    expect(thread.session?.activeTurnId).toBe("turn-warning");
    expect(thread.session?.lastError).toBeNull();
  });

  it("maps session/thread lifecycle and item.started into session/activity projections", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "session.started",
      eventId: asEventId("evt-session-started"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      message: "session started",
    });
    harness.emit({
      type: "thread.started",
      eventId: asEventId("evt-thread-started"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
    });
    harness.emit({
      type: "item.started",
      eventId: asEventId("evt-tool-started"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-9"),
      payload: {
        itemType: "command_execution",
        status: "in_progress",
        title: "Read file",
        detail: "/tmp/file.ts",
      },
    });

    const thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.session?.status === "ready" &&
        entry.session?.activeTurnId === null &&
        entry.activities.some(
          (activity: ProviderRuntimeTestActivity) => activity.kind === "tool.started",
        ),
    );

    expect(thread.session?.status).toBe("ready");
    expect(
      thread.activities.some(
        (activity: ProviderRuntimeTestActivity) => activity.kind === "tool.started",
      ),
    ).toBe(true);
  });

  it("consumes P1 runtime events into thread metadata, diff checkpoints, and activities", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "thread.metadata.updated",
      eventId: asEventId("evt-thread-metadata-updated"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      payload: {
        name: "Renamed by provider",
        metadata: { source: "provider" },
      },
    });

    harness.emit({
      type: "turn.plan.updated",
      eventId: asEventId("evt-turn-plan-updated"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-p1"),
      payload: {
        explanation: "Working through the plan",
        plan: [
          { step: "Inspect files", status: "completed" },
          { step: "Apply patch", status: "in_progress" },
        ],
      },
    });

    harness.emit({
      type: "item.updated",
      eventId: asEventId("evt-item-updated"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-p1"),
      itemId: asItemId("item-p1-tool"),
      payload: {
        itemType: "command_execution",
        status: "in_progress",
        title: "Run tests",
        detail: "bun test",
        data: { pid: 123 },
      },
    });

    harness.emit({
      type: "runtime.warning",
      eventId: asEventId("evt-runtime-warning"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-p1"),
      payload: {
        message: "Provider got slow",
        detail: { latencyMs: 1500 },
      },
    });

    harness.emit({
      type: "turn.diff.updated",
      eventId: asEventId("evt-turn-diff-updated"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-p1"),
      itemId: asItemId("item-p1-assistant"),
      payload: {
        unifiedDiff: "diff --git a/file.txt b/file.txt\n+hello\n",
      },
    });

    const thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.title === "Renamed by provider" &&
        entry.activities.some(
          (activity: ProviderRuntimeTestActivity) => activity.kind === "turn.plan.updated",
        ) &&
        entry.activities.some(
          (activity: ProviderRuntimeTestActivity) => activity.kind === "tool.updated",
        ) &&
        entry.activities.some(
          (activity: ProviderRuntimeTestActivity) => activity.kind === "runtime.warning",
        ) &&
        entry.checkpoints.some(
          (checkpoint: ProviderRuntimeTestCheckpoint) => checkpoint.turnId === "turn-p1",
        ),
    );

    expect(thread.title).toBe("Renamed by provider");

    const planActivity = thread.activities.find(
      (activity: ProviderRuntimeTestActivity) => activity.id === "evt-turn-plan-updated",
    );
    const planPayload =
      planActivity?.payload && typeof planActivity.payload === "object"
        ? (planActivity.payload as Record<string, unknown>)
        : undefined;
    expect(planActivity?.kind).toBe("turn.plan.updated");
    expect(Array.isArray(planPayload?.plan)).toBe(true);

    const toolUpdate = thread.activities.find(
      (activity: ProviderRuntimeTestActivity) => activity.id === "evt-item-updated",
    );
    const toolUpdatePayload =
      toolUpdate?.payload && typeof toolUpdate.payload === "object"
        ? (toolUpdate.payload as Record<string, unknown>)
        : undefined;
    expect(toolUpdate?.kind).toBe("tool.updated");
    expect(toolUpdatePayload?.itemType).toBe("command_execution");
    expect(toolUpdatePayload?.status).toBe("in_progress");

    const warning = thread.activities.find(
      (activity: ProviderRuntimeTestActivity) => activity.id === "evt-runtime-warning",
    );
    const warningPayload =
      warning?.payload && typeof warning.payload === "object"
        ? (warning.payload as Record<string, unknown>)
        : undefined;
    expect(warning?.kind).toBe("runtime.warning");
    expect(warningPayload?.message).toBe("Provider got slow");

    const checkpoint = thread.checkpoints.find(
      (entry: ProviderRuntimeTestCheckpoint) => entry.turnId === "turn-p1",
    );
    expect(checkpoint?.status).toBe("missing");
    expect(checkpoint?.assistantMessageId).toBe("assistant:item-p1-assistant");
    expect(checkpoint?.checkpointRef).toBe("provider-diff:evt-turn-diff-updated");
  });

  it("projects an explicit zero context reset", async () => {
    const harness = await createHarness();
    const eventId = asEventId("evt-context-reset");
    harness.emit({
      type: "thread.token-usage.updated",
      eventId,
      provider: ProviderDriverKind.make("copilot"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
      payload: { usage: { usedTokens: 0, maxTokens: 128_000 } },
    });
    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some((activity: ProviderRuntimeTestActivity) => activity.id === eventId),
    );
    expect(
      thread.activities.find((activity: ProviderRuntimeTestActivity) => activity.id === eventId)
        ?.payload,
    ).toMatchObject({ usedTokens: 0, maxTokens: 128_000 });
  });

  it("projects context window updates into normalized thread activities", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "thread.token-usage.updated",
      eventId: asEventId("evt-thread-token-usage-updated"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      payload: {
        usage: {
          usedTokens: 1075,
          totalProcessedTokens: 10_200,
          maxTokens: 128_000,
          inputTokens: 1000,
          cachedInputTokens: 500,
          outputTokens: 50,
          reasoningOutputTokens: 25,
          lastUsedTokens: 1075,
          lastInputTokens: 1000,
          lastCachedInputTokens: 500,
          lastOutputTokens: 50,
          lastReasoningOutputTokens: 25,
          compactsAutomatically: true,
        },
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) => activity.kind === "context-window.updated",
      ),
    );

    const usageActivity = thread.activities.find(
      (activity: ProviderRuntimeTestActivity) => activity.kind === "context-window.updated",
    );
    expect(usageActivity).toBeDefined();
    expect(usageActivity?.payload).toMatchObject({
      statisticsProvider: "codex",
      usedTokens: 1075,
      totalProcessedTokens: 10_200,
      maxTokens: 128_000,
      inputTokens: 1000,
      cachedInputTokens: 500,
      outputTokens: 50,
      reasoningOutputTokens: 25,
      lastUsedTokens: 1075,
      compactsAutomatically: true,
    });
  });

  it("projects Codex camelCase token usage payloads into normalized thread activities", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "thread.token-usage.updated",
      eventId: asEventId("evt-thread-token-usage-updated-camel"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      payload: {
        usage: {
          usedTokens: 126,
          totalProcessedTokens: 11_839,
          maxTokens: 258_400,
          inputTokens: 120,
          cachedInputTokens: 0,
          outputTokens: 6,
          reasoningOutputTokens: 0,
          lastUsedTokens: 126,
          lastInputTokens: 120,
          lastCachedInputTokens: 0,
          lastOutputTokens: 6,
          lastReasoningOutputTokens: 0,
          compactsAutomatically: true,
        },
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) => activity.kind === "context-window.updated",
      ),
    );

    const usageActivity = thread.activities.find(
      (activity: ProviderRuntimeTestActivity) => activity.kind === "context-window.updated",
    );
    expect(usageActivity?.payload).toMatchObject({
      usedTokens: 126,
      totalProcessedTokens: 11_839,
      maxTokens: 258_400,
      inputTokens: 120,
      cachedInputTokens: 0,
      outputTokens: 6,
      reasoningOutputTokens: 0,
      lastUsedTokens: 126,
      lastInputTokens: 120,
      lastOutputTokens: 6,
      compactsAutomatically: true,
    });
  });

  it("projects Claude usage snapshots with context window into normalized thread activities", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "thread.token-usage.updated",
      eventId: asEventId("evt-thread-token-usage-updated-claude-window"),
      provider: ProviderDriverKind.make("claudeAgent"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      payload: {
        usage: {
          usedTokens: 31_251,
          lastUsedTokens: 31_251,
          maxTokens: 200_000,
          toolUses: 25,
          durationMs: 43_567,
        },
      },
      raw: {
        source: "claude.sdk.message",
        method: "claude/result/success",
        payload: {},
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) => activity.kind === "context-window.updated",
      ),
    );

    const usageActivity = thread.activities.find(
      (activity: ProviderRuntimeTestActivity) => activity.kind === "context-window.updated",
    );
    expect(usageActivity?.payload).toMatchObject({
      usedTokens: 31_251,
      lastUsedTokens: 31_251,
      maxTokens: 200_000,
      toolUses: 25,
      durationMs: 43_567,
    });
  });

  it("keeps one projected Claude cache observation and its original source timestamp across snapshot reads", async () => {
    const harness = await createHarness();
    const observedAt = "2026-01-01T00:00:00.000Z";
    const claudeCache = {
      source: "assistant-usage" as const,
      observedAt,
      runtimeSessionId: RuntimeSessionId.make("cache-runtime"),
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      model: "sonnet",
      messageId: "request-1",
      directInputTokens: 10,
      cacheReadInputTokens: 40_000,
      cacheWriteInputTokens: 1_000,
    };
    for (let index = 0; index < 2; index++) {
      harness.emit({
        type: "thread.token-usage.updated",
        eventId: asEventId(`cache-observation-${index}`),
        provider: ProviderDriverKind.make("claudeAgent"),
        createdAt: new Date(Date.now() + index).toISOString(),
        threadId: asThreadId("thread-1"),
        payload: { usage: { usedTokens: 41_010, durationMs: index, claudeCache } },
      });
    }
    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity) =>
          activity.kind === "context-window.updated" &&
          (activity.payload as { durationMs?: number }).durationMs === 1,
      ),
    );
    expect(
      thread.activities.filter((activity) => activity.kind === "context-window.updated"),
    ).toHaveLength(1);
    for (let index = 0; index < 2; index++) {
      const snapshot = await harness.readModel();
      expect(
        snapshot.threads[0]?.activities.find(
          (activity) => activity.kind === "context-window.updated",
        )?.payload,
      ).toMatchObject({ claudeCache });
    }
  });

  it("projects compacted thread state into context compaction activities", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "thread.state.changed",
      eventId: asEventId("evt-thread-compacted"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-1"),
      payload: {
        state: "compacted",
        detail: { source: "provider" },
      },
    });

    const thread = await waitForThread(harness.readModel, (entry) =>
      entry.activities.some(
        (activity: ProviderRuntimeTestActivity) => activity.kind === "context-compaction",
      ),
    );

    const activity = thread.activities.find(
      (candidate: ProviderRuntimeTestActivity) => candidate.kind === "context-compaction",
    );
    expect(activity?.summary).toBe("Context compacted");
    expect(activity?.tone).toBe("info");
  });

  it("replaces one compaction's activity as it runs, ends and gains details", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();
    const report = (
      eventId: string,
      state: "compacting" | "compacted" | "compaction-failed",
      compaction: { id: string; tokensBefore?: number; summary?: string },
    ) =>
      harness.emit({
        type: "thread.state.changed",
        eventId: asEventId(eventId),
        provider: ProviderDriverKind.make("claudeAgent"),
        createdAt: now,
        threadId: asThreadId("thread-1"),
        turnId: asTurnId("turn-1"),
        payload: { state, compaction },
      });
    const compactions = async (count: number, summary: string) => {
      const thread = await waitForThread(harness.readModel, (entry) => {
        const found = entry.activities.filter(isContextCompactionActivity);
        return found.length === count && found.at(-1)?.summary === summary;
      });
      return thread.activities.filter(isContextCompactionActivity);
    };

    report("evt-c1", "compacting", { id: "c1" });
    expect(await compactions(1, "Compacting context")).toMatchObject([
      {
        id: "context-compaction:thread-1:c1",
        // Older clients call every "context-compaction" row done.
        kind: "context-compaction.unfinished",
        payload: { state: "compacting", compaction: { id: "c1" } },
      },
    ]);
    report("evt-c2", "compacted", { id: "c1", tokensBefore: 9 });
    await compactions(1, "Context compacted");
    report("evt-c3", "compacted", { id: "c1", tokensBefore: 9, summary: "Goal" });
    report("evt-c4", "compaction-failed", { id: "c2" });
    expect(await compactions(2, "Context not compacted")).toMatchObject([
      {
        id: "context-compaction:thread-1:c1",
        kind: "context-compaction",
        payload: {
          state: "compacted",
          compaction: { id: "c1", tokensBefore: 9, summary: "Goal" },
        },
      },
      {
        id: "context-compaction:thread-1:c2",
        kind: "context-compaction.unfinished",
        payload: { state: "failed" },
      },
    ]);
  });

  it("projects Codex task lifecycle chunks into thread activities", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "task.started",
      eventId: asEventId("evt-task-started"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-task-1"),
      payload: {
        taskId: "turn-task-1",
        taskType: "plan",
      },
    });

    harness.emit({
      type: "task.progress",
      eventId: asEventId("evt-task-progress"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-task-1"),
      payload: {
        taskId: "turn-task-1",
        description: "Comparing the desktop rollout chunks to the app-server stream.",
        summary: "Code reviewer is validating the desktop rollout chunks.",
      },
    });

    harness.emit({
      type: "task.completed",
      eventId: asEventId("evt-task-completed"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-task-1"),
      payload: {
        taskId: "turn-task-1",
        status: "completed",
        summary: "<proposed_plan>\n# Plan title\n</proposed_plan>",
      },
    });
    harness.emit({
      type: "turn.proposed.completed",
      eventId: asEventId("evt-task-proposed-plan-completed"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-task-1"),
      payload: {
        planMarkdown: "# Plan title",
      },
    });

    const thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.activities.some(
          (activity: ProviderRuntimeTestActivity) => activity.kind === "task.completed",
        ) &&
        entry.proposedPlans.some(
          (proposedPlan: ProviderRuntimeTestProposedPlan) =>
            proposedPlan.id === "plan:thread-1:turn:turn-task-1",
        ),
    );

    const started = thread.activities.find(
      (activity: ProviderRuntimeTestActivity) => activity.id === "evt-task-started",
    );
    const progress = thread.activities.find(
      (activity: ProviderRuntimeTestActivity) =>
        activity.id === "task-progress:thread-1:turn-task-1",
    );
    const completed = thread.activities.find(
      (activity: ProviderRuntimeTestActivity) => activity.id === "evt-task-completed",
    );

    const progressPayload =
      progress?.payload && typeof progress.payload === "object"
        ? (progress.payload as Record<string, unknown>)
        : undefined;
    const completedPayload =
      completed?.payload && typeof completed.payload === "object"
        ? (completed.payload as Record<string, unknown>)
        : undefined;

    expect(started?.kind).toBe("task.started");
    expect(started?.summary).toBe("Plan task started");
    expect(progress?.kind).toBe("task.progress");
    expect(progressPayload?.detail).toBe("Code reviewer is validating the desktop rollout chunks.");
    expect(progressPayload?.summary).toBe(
      "Code reviewer is validating the desktop rollout chunks.",
    );
    expect(completed?.kind).toBe("task.completed");
    expect(completedPayload?.detail).toBe("<proposed_plan>\n# Plan title\n</proposed_plan>");
    expect(
      thread.proposedPlans.find(
        (entry: ProviderRuntimeTestProposedPlan) => entry.id === "plan:thread-1:turn:turn-task-1",
      )?.planMarkdown,
    ).toBe("# Plan title");
  });

  it("projects structured user input request and resolution as thread activities", async () => {
    const harness = await createHarness({ callbackRuntime: true });
    const now = new Date().toISOString();

    harness.emit({
      type: "user-input.requested",
      eventId: asEventId("evt-user-input-requested"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-user-input"),
      requestId: ApprovalRequestId.make("req-user-input-1"),
      payload: {
        questions: [
          {
            id: "sandbox_mode",
            header: "Sandbox",
            question: "Which mode should be used?",
            options: [
              {
                label: "workspace-write",
                description: "Allow workspace writes only",
              },
            ],
          },
        ],
      },
    });

    harness.emit({
      type: "user-input.resolved",
      eventId: asEventId("evt-user-input-resolved"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-user-input"),
      requestId: ApprovalRequestId.make("req-user-input-1"),
      payload: {
        answers: {
          sandbox_mode: "workspace-write",
        },
      },
    });

    const thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.activities.some(
          (activity: ProviderRuntimeTestActivity) => activity.kind === "user-input.requested",
        ) &&
        entry.activities.some(
          (activity: ProviderRuntimeTestActivity) => activity.kind === "user-input.resolved",
        ),
    );

    const requested = thread.activities.find(
      (activity: ProviderRuntimeTestActivity) => activity.id === "evt-user-input-requested",
    );
    expect(requested?.kind).toBe("user-input.requested");

    const resolved = thread.activities.find(
      (activity: ProviderRuntimeTestActivity) => activity.id === "evt-user-input-resolved",
    );
    const resolvedPayload =
      resolved?.payload && typeof resolved.payload === "object"
        ? (resolved.payload as Record<string, unknown>)
        : undefined;
    expect(resolved?.kind).toBe("user-input.resolved");
    expect(resolvedPayload?.answers).toEqual({
      sandbox_mode: "workspace-write",
    });
  });

  it("continues processing runtime events after a single event handler failure", async () => {
    const harness = await createHarness();
    const now = new Date().toISOString();

    harness.emit({
      type: "content.delta",
      eventId: asEventId("evt-invalid-delta"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: now,
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-invalid"),
      itemId: asItemId("item-invalid"),
      payload: {
        streamKind: "assistant_text",
        delta: undefined,
      },
    } as unknown as ProviderRuntimeEvent);

    harness.emit({
      type: "runtime.error",
      eventId: asEventId("evt-runtime-error-after-failure"),
      provider: ProviderDriverKind.make("codex"),
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
      turnId: asTurnId("turn-after-failure"),
      payload: {
        message: "runtime still processed",
      },
    });

    const thread = await waitForThread(
      harness.readModel,
      (entry) =>
        entry.session?.status === "error" &&
        entry.session?.activeTurnId === "turn-after-failure" &&
        entry.session?.lastError === "runtime still processed",
    );
    expect(thread.session?.status).toBe("error");
    expect(thread.session?.lastError).toBe("runtime still processed");
  });

  describe("thread lookup for provider events", () => {
    function countShellReads() {
      const counter = { reads: 0 };
      return {
        counter,
        wrapSnapshotQuery: (query: ProjectionSnapshotQueryShape): ProjectionSnapshotQueryShape => ({
          ...query,
          getThreadShellById: (threadId) => {
            counter.reads += 1;
            return query.getThreadShellById(threadId);
          },
        }),
      };
    }

    const emitWarning = (
      harness: Awaited<ReturnType<typeof createHarness>>,
      name: string,
      overrides: Record<string, unknown> = {},
    ) =>
      harness.emit({
        type: "runtime.warning",
        eventId: asEventId(`evt-${name}`),
        provider: ProviderDriverKind.make("codex"),
        createdAt: new Date().toISOString(),
        threadId: asThreadId("thread-1"),
        payload: { message: name },
        ...overrides,
      });

    it("resolves each event's thread from the engine's in-memory model", async () => {
      const shellReads = countShellReads();
      const harness = await createHarness({ wrapSnapshotQuery: shellReads.wrapSnapshotQuery });

      for (let index = 0; index < 5; index += 1) {
        emitWarning(harness, `warning-${index}`);
      }
      await harness.drain();

      const thread = (await harness.readModel()).threads.find((entry) => entry.id === "thread-1");
      expect(
        thread?.activities.filter((activity) => activity.kind === "runtime.warning"),
      ).toHaveLength(5);
      expect(shellReads.counter.reads).toBe(0);
    });

    it("falls back to the projection when the engine has no in-memory model", async () => {
      const shellReads = countShellReads();
      const harness = await createHarness({
        wrapSnapshotQuery: shellReads.wrapSnapshotQuery,
        omitReadModel: true,
      });

      for (let index = 0; index < 3; index += 1) {
        emitWarning(harness, `warning-${index}`);
      }
      await harness.drain();

      const thread = (await harness.readModel()).threads.find((entry) => entry.id === "thread-1");
      expect(
        thread?.activities.filter((activity) => activity.kind === "runtime.warning"),
      ).toHaveLength(3);
      expect(shellReads.counter.reads).toBeGreaterThanOrEqual(3);
    });

    it.each([
      { name: "in-memory model", omitReadModel: false },
      { name: "projection fallback", omitReadModel: true },
    ])("rejects an event of a replaced runtime through the $name", async ({ omitReadModel }) => {
      const recorder = recordActivityUpserts();
      const harness = await createHarness({
        callbackRuntime: true,
        omitReadModel,
        interceptDispatch: recorder.interceptDispatch,
      });

      emitWarning(harness, "stale", {
        runtimeSessionId: RuntimeSessionId.make("replaced-runtime"),
      });
      emitWarning(harness, "current");
      await harness.drain();

      const ids = recorder.upserts.map((upsert) => upsert.id);
      expect(ids).toContain("evt-current");
      expect(ids).not.toContain("evt-stale");
    });

    it.each(["trashed", "deleted"] as const)(
      "treats a %s thread as not found without reading the projection",
      async (state) => {
        const recorder = recordActivityUpserts();
        const shellReads = countShellReads();
        const harness = await createHarness({
          wrapSnapshotQuery: shellReads.wrapSnapshotQuery,
          interceptDispatch: recorder.interceptDispatch,
        });
        const threadId = asThreadId("thread-1");
        await Effect.runPromise(
          harness.engine.dispatch({
            type: "thread.trash",
            commandId: CommandId.make("cmd-thread-trash"),
            threadId,
          }),
        );
        if (state === "deleted") {
          await Effect.runPromise(
            harness.engine.dispatch({
              type: "thread.delete",
              commandId: CommandId.make("cmd-thread-delete"),
              threadId,
            }),
          );
        }

        emitWarning(harness, "after-removal");
        await harness.drain();

        expect(recorder.upserts.map((upsert) => upsert.id)).not.toContain("evt-after-removal");
        expect(shellReads.counter.reads).toBe(0);
      },
    );
  });

  describe("coalesced activity writes", () => {
    type Harness = Awaited<ReturnType<typeof createHarness>>;
    const provider = ProviderDriverKind.make("codex");
    const threadId = asThreadId("thread-1");

    afterEach(() => {
      vi.useRealTimers();
    });

    /** Holds time still, so a burst is "within the interval" however slowly it is processed. */
    const freezeTime = () => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });

    /** Resolves once every event emitted before it has been handled. */
    async function processedThrough(
      harness: Harness,
      recorder: ReturnType<typeof recordActivityUpserts>,
      marker: string,
    ) {
      harness.emit({
        type: "runtime.warning",
        eventId: asEventId(`evt-${marker}`),
        provider,
        createdAt: new Date().toISOString(),
        threadId,
        payload: { message: marker },
      });
      await untilReal(() => recorder.upserts.some((upsert) => upsert.id === `evt-${marker}`));
    }

    describe("child messages", () => {
      const childThreadId = "child-thread-coalesce";
      const childItemId = "child-message-coalesce";
      const childActivityId = `agent-message:thread-1:${childThreadId}:${childItemId}`;
      const childTurnId = asTurnId("turn-child-coalesce");

      const startChild = (harness: Harness) =>
        harness.emit({
          type: "item.started",
          eventId: asEventId("evt-child-collab-started"),
          provider,
          createdAt: new Date().toISOString(),
          threadId,
          turnId: childTurnId,
          itemId: asItemId("collab-coalesce"),
          payload: {
            itemType: "collab_agent_tool_call",
            status: "inProgress",
            receiverThreadIds: [childThreadId],
            data: {
              item: {
                type: "collabAgentToolCall",
                id: "collab-coalesce",
                tool: "spawnAgent",
                prompt: "You are a researcher.",
                receiverThreadIds: [childThreadId],
                senderThreadId: "parent-thread",
                status: "inProgress",
                agentsStates: { [childThreadId]: { status: "running" } },
              },
            },
          },
        });

      const emitChildDelta = (harness: Harness, delta: string, index: number) =>
        harness.emit({
          type: "content.delta",
          eventId: asEventId(`evt-child-delta-${index}`),
          provider,
          createdAt: new Date().toISOString(),
          threadId,
          turnId: childTurnId,
          itemId: asItemId(childItemId),
          raw: {
            source: "codex.app-server.notification",
            method: "item/agentMessage/delta",
            payload: { threadId: childThreadId },
          },
          payload: { streamKind: "assistant_text", delta },
        });

      const childWrites = (recorder: ReturnType<typeof recordActivityUpserts>) =>
        recorder.upserts.filter((upsert) => upsert.id === childActivityId);

      it("persists a streamed message at most once per interval and completes it with the whole text", async () => {
        const recorder = recordActivityUpserts();
        const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
        freezeTime();

        startChild(harness);
        const words = Array.from({ length: 60 }, (_, index) => `w${index} `);
        words.forEach((word, index) => emitChildDelta(harness, word, index));
        await processedThrough(harness, recorder, "after-first-burst");

        // Only the first delta was persisted at once.
        expect(childWrites(recorder).map((write) => write.payload.text)).toEqual(["w0 "]);

        await vi.advanceTimersByTimeAsync(300);
        await untilReal(() => childWrites(recorder).length === 2);
        expect(childWrites(recorder)[1]?.payload).toMatchObject({
          text: words.join(""),
          streaming: true,
        });

        const moreWords = Array.from({ length: 20 }, (_, index) => `x${index} `);
        moreWords.forEach((word, index) => emitChildDelta(harness, word, 60 + index));
        await processedThrough(harness, recorder, "after-second-burst");
        expect(childWrites(recorder)).toHaveLength(2);

        harness.emit({
          type: "item.completed",
          eventId: asEventId("evt-child-completed"),
          provider,
          createdAt: new Date().toISOString(),
          threadId,
          turnId: childTurnId,
          itemId: asItemId(childItemId),
          raw: {
            source: "codex.app-server.notification",
            method: "item/completed",
            payload: { threadId: childThreadId },
          },
          payload: { itemType: "assistant_message", status: "completed" },
        });
        await untilReal(() => childWrites(recorder).length === 3);
        expect(childWrites(recorder)[2]?.payload).toMatchObject({
          text: [...words, ...moreWords].join(""),
          streaming: false,
        });

        // The completed message is final: the timer left over from streaming adds nothing.
        await vi.advanceTimersByTimeAsync(1_000);
        await harness.drain();
        expect(childWrites(recorder)).toHaveLength(3);
        const thread = (await harness.readModel()).threads.find((entry) => entry.id === threadId);
        expect(
          thread?.activities.find((activity) => activity.id === childActivityId)?.payload,
        ).toMatchObject({ text: [...words, ...moreWords].join(""), streaming: false });
      });

      it("persists a delta that follows a quiet interval at once", async () => {
        const recorder = recordActivityUpserts();
        const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
        freezeTime();

        startChild(harness);
        emitChildDelta(harness, "first ", 0);
        await processedThrough(harness, recorder, "after-first");
        await vi.advanceTimersByTimeAsync(300);
        emitChildDelta(harness, "second", 1);
        await untilReal(() => childWrites(recorder).length === 2);

        expect(childWrites(recorder)[1]?.payload.text).toBe("first second");
      });

      it.each([
        ["turn.completed", { state: "completed" }],
        ["turn.aborted", { reason: "user interrupted" }],
        ["session.exited", { reason: "stopped" }],
        ["runtime.error", { message: "provider failed", class: "provider_error" }],
      ] as const)("persists the pending text when %s arrives", async (boundary, payload) => {
        const recorder = recordActivityUpserts();
        const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
        freezeTime();

        startChild(harness);
        ["alpha ", "beta ", "gamma"].forEach((word, index) => emitChildDelta(harness, word, index));
        await processedThrough(harness, recorder, "before-boundary");
        expect(childWrites(recorder).map((write) => write.payload.text)).toEqual(["alpha "]);

        harness.emit({
          type: boundary,
          eventId: asEventId("evt-boundary"),
          provider,
          createdAt: new Date().toISOString(),
          threadId,
          ...(boundary === "session.exited" ? {} : { turnId: childTurnId }),
          payload,
        });
        await untilReal(() => childWrites(recorder).length === 2);

        expect(childWrites(recorder)[1]?.payload).toMatchObject({
          text: "alpha beta gamma",
          streaming: true,
        });
        // The interval timer finds nothing left to write.
        await vi.advanceTimersByTimeAsync(1_000);
        await harness.drain();
        expect(childWrites(recorder)).toHaveLength(2);
      });

      it("persists pending text when the ingestion drains", async () => {
        const recorder = recordActivityUpserts();
        const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
        freezeTime();

        startChild(harness);
        emitChildDelta(harness, "one ", 0);
        emitChildDelta(harness, "two", 1);
        await processedThrough(harness, recorder, "before-drain");
        expect(childWrites(recorder)).toHaveLength(1);

        await harness.drain();

        expect(childWrites(recorder)).toHaveLength(2);
        expect(childWrites(recorder)[1]?.payload.text).toBe("one two");
      });
    });

    describe("task progress", () => {
      const taskProgressId = "task-progress:thread-1:task-coalesce";
      const taskUsageId = "task-usage:thread-1:task-coalesce";
      const taskTurnId = asTurnId("turn-task-coalesce");

      const emitTaskProgress = (harness: Harness, index: number, payload: object) =>
        harness.emit({
          type: "task.progress",
          eventId: asEventId(`evt-task-tick-${index}`),
          provider,
          createdAt: new Date().toISOString(),
          threadId,
          turnId: taskTurnId,
          payload: { taskId: "task-coalesce", description: "Agent one", ...payload },
        });

      const writesOf = (recorder: ReturnType<typeof recordActivityUpserts>, id: string) =>
        recorder.upserts.filter((upsert) => upsert.id === id);

      it("persists meaningful progress at once and paces usage-only ticks to one write per interval", async () => {
        const recorder = recordActivityUpserts();
        const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
        freezeTime();

        emitTaskProgress(harness, 0, {
          summary: "Running tests",
          typedUsage: { totalTokens: 1 },
        });
        for (let tick = 1; tick < 30; tick += 1) {
          emitTaskProgress(harness, tick, { typedUsage: { totalTokens: tick + 1 } });
        }
        await processedThrough(harness, recorder, "after-usage-ticks");
        expect(writesOf(recorder, taskProgressId)).toHaveLength(1);
        expect(writesOf(recorder, taskUsageId)).toHaveLength(1);

        // A different summary is not held back, and its usage waits like any other.
        emitTaskProgress(harness, 30, {
          summary: "Reading files",
          typedUsage: { totalTokens: 31 },
        });
        await processedThrough(harness, recorder, "after-summary-change");
        expect(writesOf(recorder, taskProgressId).map((write) => write.payload.summary)).toEqual([
          "Running tests",
          "Reading files",
        ]);
        expect(writesOf(recorder, taskUsageId)).toHaveLength(1);

        // Same summary, only the usage figures moved: paced.
        emitTaskProgress(harness, 31, { summary: "Reading files", usage: { total_tokens: 32 } });
        await processedThrough(harness, recorder, "after-usage-change");
        expect(writesOf(recorder, taskProgressId)).toHaveLength(2);

        // One trailing write per activity carries the latest figures.
        await vi.advanceTimersByTimeAsync(5_000);
        await untilReal(
          () =>
            writesOf(recorder, taskUsageId).length === 2 &&
            writesOf(recorder, taskProgressId).length === 3,
        );
        expect(writesOf(recorder, taskUsageId)[1]?.payload.typedUsage).toEqual({
          totalTokens: 31,
        });
        expect(writesOf(recorder, taskProgressId)[2]?.payload.usage).toEqual({ total_tokens: 32 });

        // After a quiet interval the next tick goes straight through.
        await vi.advanceTimersByTimeAsync(5_000);
        emitTaskProgress(harness, 32, { typedUsage: { totalTokens: 40 } });
        await untilReal(() => writesOf(recorder, taskUsageId).length === 3);
        expect(writesOf(recorder, taskUsageId)[2]?.payload.typedUsage).toEqual({
          totalTokens: 40,
        });

        // Nothing is left to write once the trailing writes are done.
        await vi.advanceTimersByTimeAsync(10_000);
        await harness.drain();
        expect(writesOf(recorder, taskUsageId)).toHaveLength(3);
        expect(writesOf(recorder, taskProgressId)).toHaveLength(3);
      });

      it("persists the latest usage before the task completion", async () => {
        const recorder = recordActivityUpserts();
        const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
        freezeTime();

        emitTaskProgress(harness, 0, { typedUsage: { totalTokens: 1 } });
        emitTaskProgress(harness, 1, { typedUsage: { totalTokens: 2 } });
        emitTaskProgress(harness, 2, { typedUsage: { totalTokens: 3 } });
        await processedThrough(harness, recorder, "before-completion");
        expect(writesOf(recorder, taskUsageId)).toHaveLength(1);

        harness.emit({
          type: "task.completed",
          eventId: asEventId("evt-task-coalesce-completed"),
          provider,
          createdAt: new Date().toISOString(),
          threadId,
          turnId: taskTurnId,
          payload: { taskId: "task-coalesce", status: "completed" },
        });
        await untilReal(() =>
          recorder.upserts.some((upsert) => upsert.id === "evt-task-coalesce-completed"),
        );

        const usageWrites = writesOf(recorder, taskUsageId);
        expect(usageWrites).toHaveLength(2);
        expect(usageWrites[1]?.payload.typedUsage).toEqual({ totalTokens: 3 });
        const order = recorder.upserts.map((upsert) => upsert.id);
        expect(order.lastIndexOf(taskUsageId)).toBeLessThan(
          order.indexOf("evt-task-coalesce-completed"),
        );

        // A finished task has nothing pending.
        await vi.advanceTimersByTimeAsync(10_000);
        await harness.drain();
        expect(writesOf(recorder, taskUsageId)).toHaveLength(2);
      });

      it.each([
        ["turn.completed", { state: "completed" }],
        ["session.exited", { reason: "stopped" }],
      ] as const)("persists the latest usage when %s arrives", async (boundary, payload) => {
        const recorder = recordActivityUpserts();
        const harness = await createHarness({ interceptDispatch: recorder.interceptDispatch });
        freezeTime();

        emitTaskProgress(harness, 0, { typedUsage: { totalTokens: 1 } });
        emitTaskProgress(harness, 1, { typedUsage: { totalTokens: 2 } });
        await processedThrough(harness, recorder, "before-boundary");
        expect(writesOf(recorder, taskUsageId)).toHaveLength(1);

        harness.emit({
          type: boundary,
          eventId: asEventId("evt-task-boundary"),
          provider,
          createdAt: new Date().toISOString(),
          threadId,
          ...(boundary === "session.exited" ? {} : { turnId: taskTurnId }),
          payload,
        });
        await untilReal(() => writesOf(recorder, taskUsageId).length === 2);

        expect(writesOf(recorder, taskUsageId)[1]?.payload.typedUsage).toEqual({
          totalTokens: 2,
        });
      });
    });
  });

  describe("usage limits", () => {
    const codexInstance = ProviderInstanceId.make("codex");
    const limitTurn = asTurnId("turn-usage-limit");
    const limitId = `usage-limit:thread-1:${limitTurn}`;
    const resetAt = new Date(Date.now() + 5 * 3_600_000).toISOString();

    async function runningOnCodex(harness: Awaited<ReturnType<typeof createHarness>>) {
      const now = new Date().toISOString();
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.session.set",
          commandId: CommandId.make("cmd-session-running-limit"),
          threadId: ThreadId.make("thread-1"),
          session: {
            threadId: ThreadId.make("thread-1"),
            status: "running",
            providerName: "codex",
            providerInstanceId: codexInstance,
            runtimeMode: "approval-required",
            activeTurnId: limitTurn,
            updatedAt: now,
            lastError: null,
          },
          createdAt: now,
        }),
      );
    }

    const usageLimitError = (eventId: string, overrides: Record<string, unknown> = {}) => ({
      type: "runtime.error" as const,
      eventId: asEventId(eventId),
      provider: ProviderDriverKind.make("codex"),
      providerInstanceId: codexInstance,
      createdAt: new Date().toISOString(),
      threadId: asThreadId("thread-1"),
      turnId: limitTurn,
      payload: {
        message: "You've hit your usage limit.",
        class: "usage_limit" as const,
        resetAt,
      },
      ...overrides,
    });

    it("records exactly one limit, finalizes the turn and dedupes a duplicate error", async () => {
      const harness = await createHarness();
      await runningOnCodex(harness);
      harness.emit(usageLimitError("evt-usage-limit-1"));
      harness.emit(usageLimitError("evt-usage-limit-2"));
      await harness.drain();

      const thread = await waitForThread(
        harness.readModel,
        (entry) => entry.usageLimit?.limitId === limitId,
      );
      expect(thread.usageLimit).toMatchObject({
        limitId,
        providerInstanceId: codexInstance,
        turnId: limitTurn,
        resetAt,
        autoResume: null,
      });
      expect(thread.session?.status).toBe("error");
      expect(thread.session?.activeTurnId).toBeNull();
      expect(thread.session?.lastError).toBe("You've hit your usage limit.");
      expect(thread.latestTurn).toMatchObject({ turnId: limitTurn, state: "error" });
      expect(await harness.countEvents("thread.usage-limit-set")).toBe(1);
      const activity = thread.activities.find((entry) => entry.id === "evt-usage-limit-1");
      expect(activity?.summary).toBe("Usage limit reached");
      expect(activity?.payload).toEqual({
        message: "You've hit your usage limit.",
        class: "usage_limit",
        resetAt,
      });
    });

    it("keeps the session error when the record is rejected", async () => {
      const harness = await createHarness();
      const now = new Date().toISOString();
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make("cmd-turn-before-archive"),
          threadId: ThreadId.make("thread-1"),
          message: {
            messageId: asMessageId("message-before-archive"),
            role: "user",
            text: "Work",
            attachments: [],
          },
          runtimeMode: "approval-required",
          interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
          createdAt: now,
        }),
      );
      await runningOnCodex(harness);
      await Effect.runPromise(
        harness.engine.dispatch({
          type: "thread.archive",
          commandId: CommandId.make("cmd-archive-before-limit"),
          threadId: ThreadId.make("thread-1"),
        }),
      );
      harness.emit(usageLimitError("evt-usage-limit-archived"));
      await harness.drain();

      const thread = await waitForThread(
        harness.readModel,
        (entry) => entry.session?.status === "error",
      );
      expect(thread.session?.lastError).toBe("You've hit your usage limit.");
      expect(thread.usageLimit ?? null).toBeNull();
      expect(await harness.countEvents("thread.usage-limit-set")).toBe(0);
    });

    it("records nothing for a provider_error", async () => {
      const harness = await createHarness();
      await runningOnCodex(harness);
      harness.emit(
        usageLimitError("evt-provider-error", {
          payload: { message: "boom", class: "provider_error" },
        }),
      );
      await harness.drain();
      await waitForThread(harness.readModel, (entry) => entry.session?.lastError === "boom");
      expect(await harness.countEvents("thread.usage-limit-set")).toBe(0);
    });

    it("fills an unknown reset once from a rate-limit update and ignores other instances", async () => {
      const harness = await createHarness();
      await runningOnCodex(harness);
      harness.emit(
        usageLimitError("evt-usage-limit-unknown", {
          payload: { message: "Limited", class: "usage_limit", resetAt: null },
        }),
      );
      await harness.drain();
      await waitForThread(harness.readModel, (entry) => entry.usageLimit?.limitId === limitId);

      const rateLimits = (eventId: string, providerInstanceId: string, at: string) => ({
        type: "account.rate-limits.updated" as const,
        eventId: asEventId(eventId),
        provider: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make(providerInstanceId),
        createdAt: new Date().toISOString(),
        threadId: asThreadId("thread-1"),
        payload: { rateLimits: {}, usageLimitState: { exhausted: true, resetAt: at } },
      });
      // Another instance's event never reaches this session (stale-instance guard), and
      // a fill for it would be ignored anyway.
      harness.emit(rateLimits("evt-rate-other", "codex_other", resetAt));
      harness.emit(rateLimits("evt-rate-fill", "codex", resetAt));
      const later = new Date(Date.parse(resetAt) + 3_600_000).toISOString();
      harness.emit(rateLimits("evt-rate-refill", "codex", later));
      await harness.drain();

      const thread = await waitForThread(
        harness.readModel,
        (entry) => entry.usageLimit?.resetAt === resetAt,
      );
      expect(thread.usageLimit?.resetAt).toBe(resetAt);
      expect(await harness.countEvents("thread.usage-limit-set")).toBe(2);
    });
  });

  describe("long thread reads at turn boundaries", () => {
    interface ReadStat {
      calls: number;
      rows: number;
    }
    const rowsOf = (result: unknown): number => {
      if (Option.isOption(result)) return Option.isSome(result) ? rowsOf(result.value) : 0;
      if (Array.isArray(result)) return result.length;
      if (result && typeof result === "object") {
        const value = result as Record<string, unknown>;
        let rows = 0;
        let found = false;
        for (const key of [
          "messages",
          "activities",
          "proposedPlans",
          "checkpoints",
          "activityKeys",
          "requestActivities",
        ]) {
          if (Array.isArray(value[key])) {
            rows += (value[key] as Array<unknown>).length;
            found = true;
          }
        }
        return found ? rows : 1;
      }
      return 1;
    };
    const countReads =
      (stats: Map<string, ReadStat>) =>
      (query: ProjectionSnapshotQueryShape): ProjectionSnapshotQueryShape => {
        const wrapped: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(query)) {
          wrapped[key] =
            typeof value === "function"
              ? (...args: Array<unknown>) =>
                  (value as (...a: Array<unknown>) => Effect.Effect<unknown>)(...args).pipe(
                    Effect.tap((result) =>
                      Effect.sync(() => {
                        const stat = stats.get(key) ?? { calls: 0, rows: 0 };
                        stat.calls += 1;
                        stat.rows += rowsOf(result);
                        stats.set(key, stat);
                      }),
                    ),
                  )
              : value;
        }
        return wrapped as unknown as ProjectionSnapshotQueryShape;
      };

    async function seedLongThread(
      sql: SqlClient.SqlClient,
      input: { messages: number; activities: number },
    ) {
      const base = Date.parse("2026-01-01T00:00:00.000Z");
      const at = (index: number) => new Date(base + index * 1000).toISOString();
      const body = "x".repeat(400);
      await Effect.runPromise(
        sql.withTransaction(
          Effect.gen(function* () {
            for (let index = 0; index < input.messages; index += 1) {
              yield* sql`
                INSERT INTO projection_thread_messages
                  (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
                VALUES (${`seed-message-${index}`}, 'thread-1', ${`seed-turn-${Math.floor(index / 2)}`},
                  ${index % 2 === 0 ? "user" : "assistant"}, ${body}, 0, ${at(index)}, ${at(index)})
              `;
            }
            for (let index = 0; index < input.activities; index += 1) {
              yield* sql`
                INSERT INTO projection_thread_activities
                  (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
                VALUES (${`seed-activity-${index}`}, 'thread-1',
                  ${`seed-turn-${Math.floor(index / 10)}`}, 'tool', 'tool.completed', 'Ran a tool',
                  ${JSON.stringify({ itemType: "command_execution", detail: body })},
                  ${index + 1}, ${at(index)})
              `;
            }
          }),
        ),
      );
    }

    it("measures reads per message end, approval and turn end on a long thread", async () => {
      const stats = new Map<string, ReadStat>();
      const harness = await createHarness({
        callbackRuntime: true,
        wrapSnapshotQuery: countReads(stats),
      });
      await seedLongThread(harness.sql, { messages: 240, activities: 1200 });
      const phases: Record<
        string,
        { calls: number; rows: number; fullThreadReads: number; ms: number[] }
      > = {};
      const measure = async (phase: string, event: Parameters<typeof harness.emit>[0]) => {
        await harness.drain();
        stats.clear();
        const started = performance.now();
        harness.emit(event);
        await harness.drain();
        const ms = performance.now() - started;
        const entry = (phases[phase] ??= { calls: 0, rows: 0, fullThreadReads: 0, ms: [] });
        for (const stat of stats.values()) {
          entry.calls += stat.calls;
          entry.rows += stat.rows;
        }
        entry.fullThreadReads += stats.get("getThreadDetailById")?.calls ?? 0;
        entry.ms.push(ms);
      };
      const turns = 5;
      for (let turn = 0; turn < turns; turn += 1) {
        const base = {
          provider: ProviderDriverKind.make("codex"),
          createdAt: new Date().toISOString(),
          threadId: asThreadId("thread-1"),
          turnId: asTurnId(`long-turn-${turn}`),
        };
        await measure("turn start", {
          ...base,
          type: "turn.started",
          eventId: asEventId(`long-start-${turn}`),
        });
        harness.emit({
          ...base,
          type: "content.delta",
          eventId: asEventId(`long-delta-${turn}`),
          itemId: asItemId(`long-answer-${turn}`),
          payload: { streamKind: "assistant_text", delta: "An answer." },
        });
        await measure("message end", {
          ...base,
          type: "item.completed",
          eventId: asEventId(`long-item-done-${turn}`),
          itemId: asItemId(`long-answer-${turn}`),
          payload: { itemType: "assistant_message", status: "completed" },
        });
        await measure("approval", {
          ...base,
          type: "request.opened",
          eventId: asEventId(`long-request-${turn}`),
          requestId: ApprovalRequestId.make(`long-request-${turn}`),
          payload: { requestType: "command_execution_approval", detail: "pwd" },
        });
        await measure("turn end", {
          ...base,
          type: "turn.completed",
          eventId: asEventId(`long-end-${turn}`),
          payload: { state: "completed" },
        });
      }
      const report = Object.entries(phases).map(([phase, entry]) => {
        const sorted = entry.ms.toSorted((left, right) => left - right);
        return {
          phase,
          readsPerEvent: entry.calls / turns,
          rowsPerEvent: entry.rows / turns,
          fullThreadReads: entry.fullThreadReads,
          medianMs: Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(2)),
        };
      });
      if (process.env.RYCO_MEASURE_INTAKE_READS) {
        console.log(`LONG_THREAD_READS ${JSON.stringify(report)}`);
      }
      expect(report.map((entry) => entry.phase)).toEqual([
        "turn start",
        "message end",
        "approval",
        "turn end",
      ]);
      for (const entry of report) {
        // The thread holds 1,440 seeded rows; a boundary reads a handful of them.
        expect(entry.fullThreadReads).toBe(0);
        expect(entry.rowsPerEvent).toBeLessThanOrEqual(10);
      }
    });

    const boundaryOutcomes: Partial<Record<"narrow" | "full", unknown>> = {};
    const NARROW_READS = [
      "getThreadMessageById",
      "hasThreadAssistantMessageForTurn",
      "getThreadProposedPlanById",
      "listThreadPendingRequestActivities",
      "listThreadTaskActivities",
    ] as const;

    it.each(["narrow", "full"] as const)(
      "ends messages, approvals, plans, tasks and turns the same way through %s reads",
      async (mode) => {
        const stats = new Map<string, ReadStat>();
        const harness = await createHarness({
          callbackRuntime: true,
          wrapSnapshotQuery: (query) => {
            const counted = countReads(stats)(query) as unknown as Record<string, unknown>;
            if (mode === "full") for (const key of NARROW_READS) delete counted[key];
            return counted as unknown as ProjectionSnapshotQueryShape;
          },
        });
        await seedLongThread(harness.sql, { messages: 20, activities: 40 });
        // A task whose title only the stored activity still knows (no in-memory description).
        await Effect.runPromise(harness.sql`
          INSERT INTO projection_thread_activities
            (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
          VALUES ('seeded-task-started', 'thread-1', 'seed-turn-0', 'info', 'task.started',
            'Task started', ${JSON.stringify({ taskId: "seeded-task", detail: "Seeded task title" })},
            1000, '2026-01-01T00:10:00.000Z')
        `);
        let second = 0;
        const at = () => new Date(Date.parse("2026-03-01T00:00:00.000Z") + ++second * 1000);
        const base = (turn: string) => ({
          provider: ProviderDriverKind.make("codex"),
          createdAt: at().toISOString(),
          threadId: asThreadId("thread-1"),
          turnId: asTurnId(turn),
        });
        const send = async (event: Parameters<typeof harness.emit>[0]) => {
          harness.emit(event);
          await harness.drain();
        };
        await send({
          ...base("eq-turn-1"),
          type: "turn.started",
          eventId: asEventId("eq-start-1"),
        });
        await send({
          ...base("eq-turn-1"),
          type: "content.delta",
          eventId: asEventId("eq-delta-1"),
          itemId: asItemId("eq-answer-1"),
          payload: { streamKind: "assistant_text", delta: "First answer." },
        });
        await send({
          ...base("eq-turn-1"),
          type: "item.completed",
          eventId: asEventId("eq-done-1"),
          itemId: asItemId("eq-answer-1"),
          payload: { itemType: "assistant_message", status: "completed" },
        });
        // No segment and no text: redundant, as the turn already has an assistant message.
        await send({
          ...base("eq-turn-1"),
          type: "item.completed",
          eventId: asEventId("eq-done-empty"),
          itemId: asItemId("eq-answer-empty"),
          payload: { itemType: "assistant_message", status: "completed" },
        });
        // Completion text for a message never streamed.
        await send({
          ...base("eq-turn-1"),
          type: "item.completed",
          eventId: asEventId("eq-done-fallback"),
          itemId: asItemId("eq-answer-fallback"),
          payload: {
            itemType: "assistant_message",
            status: "completed",
            detail: "Only the completion text.",
          },
        });
        await send({
          ...base("eq-turn-1"),
          type: "content.delta",
          eventId: asEventId("eq-delta-2"),
          itemId: asItemId("eq-answer-2"),
          payload: { streamKind: "assistant_text", delta: "Before the approval." },
        });
        await send({
          ...base("eq-turn-1"),
          type: "request.opened",
          eventId: asEventId("eq-request-1"),
          requestId: ApprovalRequestId.make("eq-request-1"),
          payload: { requestType: "command_execution_approval", detail: "pwd" },
        });
        await send({
          ...base("eq-turn-1"),
          type: "content.delta",
          eventId: asEventId("eq-delta-3"),
          itemId: asItemId("eq-answer-3"),
          payload: { streamKind: "assistant_text", delta: "Left open at the end." },
        });
        await send({
          ...base("eq-turn-1"),
          type: "turn.proposed.completed",
          eventId: asEventId("eq-plan-1"),
          payload: { planMarkdown: "# Plan\n\n- first" },
        });
        await send({
          ...base("eq-turn-1"),
          type: "turn.proposed.completed",
          eventId: asEventId("eq-plan-2"),
          payload: { planMarkdown: "# Plan\n\n- first\n- second" },
        });
        await send({
          ...base("eq-turn-1"),
          type: "task.completed",
          eventId: asEventId("eq-task-done"),
          payload: { taskId: "seeded-task", status: "completed" },
        });
        await send({
          ...base("eq-turn-1"),
          type: "turn.completed",
          eventId: asEventId("eq-end-1"),
          payload: { state: "completed" },
        });
        await send({
          ...base("eq-turn-2"),
          type: "turn.started",
          eventId: asEventId("eq-start-2"),
        });
        await send({
          ...base("eq-turn-2"),
          type: "request.opened",
          eventId: asEventId("eq-request-2"),
          requestId: ApprovalRequestId.make("eq-request-2"),
          payload: { requestType: "command_execution_approval", detail: "ls" },
        });
        await send({
          ...base("eq-turn-2"),
          type: "turn.aborted",
          eventId: asEventId("eq-abort-2"),
          payload: { reason: "interrupted" },
        });

        const thread = (await harness.readModel()).threads.find(
          (entry) => entry.id === "thread-1",
        )!;
        const fullThreadReads = stats.get("getThreadDetailById")?.calls ?? 0;
        if (mode === "narrow") expect(fullThreadReads).toBe(0);
        else expect(fullThreadReads).toBeGreaterThan(0);
        const outcome = {
          messages: thread.messages
            .filter((message) => !message.id.startsWith("seed-"))
            .map(({ id, role, text, turnId, streaming }) => ({
              id,
              role,
              text,
              turnId,
              streaming,
            })),
          activities: thread.activities
            .filter((activity) => !activity.id.startsWith("seed-activity-"))
            .map(({ id, kind, summary, payload, turnId }) => ({
              id,
              kind,
              summary,
              payload,
              turnId,
            })),
          proposedPlans: thread.proposedPlans,
        };
        // Every path the narrow reads replace left its mark.
        expect(outcome.messages.map((message) => [message.id, message.text])).toEqual(
          expect.arrayContaining([
            ["assistant:eq-answer-1", "First answer."],
            ["assistant:eq-answer-fallback", "Only the completion text."],
            ["assistant:eq-answer-2", "Before the approval."],
            ["assistant:eq-answer-3", "Left open at the end."],
          ]),
        );
        expect(outcome.messages.some((message) => message.id === "assistant:eq-answer-empty")).toBe(
          false,
        );
        expect(outcome.messages.every((message) => !message.streaming)).toBe(true);
        expect(
          outcome.activities
            .filter((activity) => activity.kind === "provider.approval.respond.failed")
            .map((activity) => (activity.payload as { requestId: string }).requestId),
        ).toEqual(["eq-request-1", "eq-request-2"]);
        expect(
          outcome.activities.find((activity) => activity.kind === "task.completed")?.payload,
        ).toMatchObject({ title: "Seeded task title" });
        expect(outcome.proposedPlans).toHaveLength(1);
        if (process.env.RYCO_MEASURE_INTAKE_READS) {
          console.log(`TURN_BOUNDARY_OUTCOME ${JSON.stringify(outcome)}`);
        }
        // The full-thread reads are the reference; the narrow run goes first.
        boundaryOutcomes[mode] = outcome;
        if (mode === "full") expect(boundaryOutcomes.narrow).toEqual(outcome);
      },
    );
  });
});
