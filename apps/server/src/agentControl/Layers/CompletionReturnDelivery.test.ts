import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Clock, Effect, Fiber, Layer, Logger, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import * as SqlClient from "effect/sql/SqlClient";
import {
  AgentControlProposal,
  AgentControlProposalId,
  CommandId,
  EnvironmentId,
  MessageId,
  OrchestrationThreadShell,
  RuntimeSessionId,
  ThreadId,
  ThreadUsageLimit,
  TurnId,
  type CheckpointRevertActivityPayload,
  type CheckpointRevertStatus,
  type ChatAttachment,
  type ChatFileAttachment,
  type ClientOrchestrationCommand,
  type OrchestrationMessage,
} from "@ryco/contracts";
import { NodeLinkId } from "@ryco/contracts/node-links";
import {
  createFileAttachmentId,
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPath,
  toSafeThreadAttachmentSegment,
} from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import {
  CompletionReturnRepository,
  CompletionReturnRepositoryLive,
  makeCompletionReturnRepository,
  type CompletionReturnRecord,
} from "../../persistence/Layers/AgentControlCompletionReturns.ts";
import { AgentControlProposalRepositoryLive } from "../../persistence/Layers/AgentControlProposals.ts";
import {
  AgentControlPrincipalScope,
  AgentControlProposalRepository,
} from "../../persistence/Services/AgentControlProposals.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../../persistence/Layers/OrchestrationCommandReceipts.ts";
import { OrchestrationCommandReceiptRepository } from "../../persistence/Services/OrchestrationCommandReceipts.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { OrchestrationCommandApplication } from "../../orchestration/Services/OrchestrationCommandApplication.ts";
import { makeCheckpointRevertActivity } from "../../orchestration/checkpointRevertPolicy.ts";
import {
  NodeLinks,
  type NodeLinkRpcClient,
  type NodeLinksShape,
} from "../../nodeLinks/NodeLinksService.ts";
import { AgentControlPolicy } from "../Services/AgentControlPolicy.ts";
import { AgentControlProposalEventsLive } from "./AgentControlProposalEvents.ts";
import { completionFixture, completionFixtureTime as now } from "../completionReturnTestSupport.ts";
import {
  MAX_WAKE_TEXT_CHARS,
  buildDelegationReturnCommand,
  delegationWakeIds,
  renderCompletionReturn,
  renderDelegationWake,
  type DelegationWakeCommand,
} from "../completionReturnMessages.ts";
import {
  makeCompletionReturnDelivery,
  runCompletionReturnScans,
} from "./CompletionReturnDelivery.ts";

import { ProviderService } from "../../provider/Services/ProviderService.ts";
import {
  ServerWakeFenceLive,
  makeServerWakeFence,
} from "../../orchestration/Layers/ServerWakeFence.ts";
import {
  ServerWakeFence,
  type ServerWakeFenceShape,
} from "../../orchestration/Services/ServerWakeFence.ts";

const layer = Layer.mergeAll(
  CompletionReturnRepositoryLive,
  AgentControlProposalRepositoryLive,
  OrchestrationCommandReceiptRepositoryLive,
  AgentControlProposalEventsLive,
).pipe(Layer.provideMerge(SqlitePersistenceMemory));

const at = (seconds: number) => new Date(Date.parse(now) + seconds * 1000).toISOString();
const DAY = 24 * 60 * 60;
const CHILD_TEXT = "Result ".repeat(1800);

const shell = (
  id: string,
  turn: string,
  runtime: string | null,
  overrides: Partial<OrchestrationThreadShell> = {},
): OrchestrationThreadShell => ({
  ...Schema.decodeUnknownSync(OrchestrationThreadShell)({
    id,
    projectId: "project-1",
    title: id,
    modelSelection: { instanceId: "codex", model: "fixture" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    latestTurn: {
      turnId: turn,
      state: "completed",
      requestedAt: now,
      startedAt: now,
      completedAt: now,
      assistantMessageId: null,
    },
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    session:
      runtime === null
        ? null
        : {
            threadId: id,
            status: "ready",
            providerName: "codex",
            providerInstanceId: "codex",
            runtimeSessionId: runtime,
            runtimeMode: "approval-required",
            activeTurnId: null,
            lastError: null,
            updatedAt: now,
          },
    latestUserMessageAt: now,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
  }),
  ...overrides,
});
const withSession = (
  thread: OrchestrationThreadShell,
  session: Partial<NonNullable<OrchestrationThreadShell["session"]>>,
): OrchestrationThreadShell => ({ ...thread, session: { ...thread.session!, ...session } });

const proposalFor = (proposalId: string, parentThreadId = "parent", maxConcurrent?: number) =>
  Schema.decodeUnknownSync(AgentControlProposal)({
    proposalId,
    requestId: `request-${proposalId}`,
    principal: {
      kind: "provider-session",
      threadId: parentThreadId,
      providerInstanceId: "codex",
      runtimeSessionId: "parent-runtime",
      turnId: "parent-turn",
    },
    planVersion: 1,
    plan: {
      kind: "createThreads",
      entries: [
        {
          projectId: "project-1",
          title: "Fixture",
          prompt: "Fixture task",
          modelSelection: { instanceId: "codex", model: "fixture" },
          runtimeMode: "approval-required",
          envMode: "local",
          returnToOrigin: true,
        },
      ],
      ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
    },
    planDigest: "a".repeat(64),
    riskTags: [],
    promptSummary: null,
    status: "completed",
    createdAt: now,
    updatedAt: now,
    expiresAt: now,
    decidedAt: now,
    result: null,
  });

type ApplyMode = "accept" | "reject" | "lost";

const setup = (
  fixture: Partial<CompletionReturnRecord> = {},
  options: {
    /** A server base directory, so returned artifacts can be copied; none returns none. */
    readonly baseDir?: string;
    /** A fence shared with other server wakes; by default each worker builds its own. */
    readonly fence?: ServerWakeFenceShape;
    /** The request's cap (`maxConcurrent`): its tasks past the cap wait for a slot. */
    readonly maxConcurrent?: number;
    /** This node's links, for tasks that run on a linked node. */
    readonly nodeLinks?: Pick<NodeLinksShape, "outboundFor" | "withPeer">;
  } = {},
) =>
  Effect.gen(function* () {
    const repo = yield* CompletionReturnRepository;
    const sql = yield* SqlClient.SqlClient;
    const proposals = yield* AgentControlProposalRepository;
    const receipts = yield* OrchestrationCommandReceiptRepository;
    const row = completionFixture(fixture);
    yield* repo.insert(row);
    yield* proposals.insert({
      proposal: proposalFor(row.proposalId, "parent", options.maxConcurrent),
      principalScope: AgentControlPrincipalScope.make("fixture"),
    });
    yield* sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, state, requested_at, checkpoint_files_json)
      VALUES ('parent', 'parent-turn', 'parent-initial', 'completed', ${now}, '[]')`;
    yield* sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
      VALUES ('parent-initial', 'parent', NULL, 'user', 'Fixture parent', 0, ${now}, ${now})`;
    // The task's first message, sent when it was created (a capped request's task sends it later).
    yield* sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
      VALUES (${row.initialMessageId}, ${row.childThreadId}, NULL, 'user', 'Fixture task', 0, ${row.createdAt}, ${row.createdAt})`;

    const shells = new Map<string, OrchestrationThreadShell | null>();
    // Live provider sessions (ProviderService.getSession); absent = none.
    const live = new Map<string, string>([
      ["parent", "parent-runtime"],
      ["child", "child-runtime"],
    ]);
    let enabled = true;
    let failReads = false;
    let applyMode: ApplyMode = "accept";
    let modelPendingRow = false;
    // Newest checkpoint revert per thread (ProjectionSnapshotQuery's per-thread journal read).
    const pendingReverts = new Map<string, ReturnType<typeof makeCheckpointRevertActivity>>();
    const revertReads: string[] = [];
    const sent: Array<DelegationWakeCommand> = [];
    // Messages that carry artifacts, per thread (newest first, as the projection lists them).
    const artifactMessages = new Map<string, ReadonlyArray<OrchestrationMessage>>();

    // A delegated child with a completed, ingestion-bound initial turn and a final answer.
    const addChild = (
      id: string,
      options: {
        readonly output?: string;
        readonly parent?: string;
        readonly record?: Partial<CompletionReturnRecord>;
      } = {},
    ) =>
      Effect.gen(function* () {
        const record = completionFixture({
          ...fixture,
          childThreadId: ThreadId.make(id),
          initialMessageId: MessageId.make(`${id}-initial`),
          parentThreadId: ThreadId.make(options.parent ?? "parent"),
          ...options.record,
        });
        if (id !== row.childThreadId) yield* repo.insert(record);
        yield* sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, assistant_message_id, state, requested_at, started_at, completed_at, checkpoint_files_json)
          VALUES (${id}, ${`${id}-turn`}, ${`${id}-initial`}, ${`${id}-answer`}, 'completed', ${now}, ${now}, ${now}, '[]')`;
        yield* sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
          VALUES (${`${id}-answer`}, ${id}, ${`${id}-turn`}, 'assistant', ${options.output ?? CHILD_TEXT}, 0, ${now}, ${now})`;
        shells.set(id, shell(id, `${id}-turn`, `${id}-runtime`));
        live.set(id, `${id}-runtime`);
        return record;
      });
    yield* addChild(row.childThreadId);
    shells.set("parent", shell("parent", "parent-turn", "parent-runtime"));

    const makeWorker = makeCompletionReturnDelivery.pipe(
      // A fresh fence per worker, built on the fakes below: a restarted worker forgets it.
      options.fence === undefined
        ? Effect.provide(ServerWakeFenceLive)
        : Effect.provideService(ServerWakeFence, options.fence),
      Effect.provideService(ProviderService, {
        getSession: (threadId: ThreadId) =>
          Effect.sync(() => {
            const runtime = live.get(threadId);
            return runtime === undefined
              ? Option.none()
              : Option.some({ runtimeSessionId: runtime, providerInstanceId: "codex" });
          }),
      } as never),
      Effect.provideService(ProjectionSnapshotQuery, {
        getThreadShellById: (id: ThreadId) =>
          failReads
            ? Effect.fail(new Error("fixture transient"))
            : Effect.succeed(Option.fromNullishOr(shells.get(id))),
        // The startup-only whole-journal scan never belongs on the delivery path.
        listPendingCheckpointReverts: () => Effect.die("delivery scanned every thread's journal"),
        getLatestCheckpointRevert: (threadId: ThreadId) =>
          Effect.sync(() => {
            revertReads.push(threadId);
            const activity = pendingReverts.get(threadId);
            return activity === undefined
              ? null
              : { activity, payload: activity.payload as CheckpointRevertActivityPayload };
          }),
        listThreadArtifactMessages: (input: { readonly threadId: ThreadId }) =>
          Effect.succeed(artifactMessages.get(input.threadId) ?? []),
        getThreadMessageById: (input: {
          readonly threadId: ThreadId;
          readonly messageId: MessageId;
        }) =>
          Effect.succeed(
            Option.fromNullishOr(
              (artifactMessages.get(input.threadId) ?? []).find(
                (message) => message.id === input.messageId,
              ),
            ),
          ),
      } as never),
      Effect.provideService(OrchestrationCommandApplication, {
        apply: (command: ClientOrchestrationCommand) => applyWake(command),
        // Only a wake with returned artifacts (stored copies) takes the internal path.
        applyInternal: (command: ClientOrchestrationCommand) =>
          command.type === "thread.turn.start" && command.message.attachments.length > 0
            ? applyWake(command)
            : Effect.die("unexpected internal command"),
      } as never),
      Effect.provideService(AgentControlPolicy, { isEnabled: Effect.sync(() => enabled) } as never),
      options.nodeLinks === undefined
        ? (effect) => effect
        : Effect.provideService(NodeLinks, options.nodeLinks as NodeLinksShape),
      options.baseDir === undefined
        ? (effect) => effect
        : Effect.provide(
            ServerConfig.layerTest(process.cwd(), options.baseDir).pipe(
              Layer.provideMerge(NodeServices.layer),
            ),
          ),
    );
    function applyWake(command: ClientOrchestrationCommand) {
      return Effect.gen(function* () {
        if (command.type !== "thread.turn.start") return yield* Effect.die("unexpected");
        sent.push(command);
        if (applyMode === "lost") return yield* Effect.fail(new Error("lost acknowledgement"));
        yield* receipts.upsert({
          commandId: command.commandId,
          aggregateId: command.threadId,
          aggregateKind: "thread",
          acceptedAt: now,
          resultSequence: 1,
          status: applyMode === "accept" ? "accepted" : "rejected",
          error: applyMode === "accept" ? null : "Delegated result origin changed.",
        });
        if (applyMode === "reject") return yield* Effect.fail(new Error("rejected"));
        if (modelPendingRow)
          yield* sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, state, requested_at, checkpoint_files_json)
                VALUES (${command.threadId}, NULL, ${command.message.messageId}, 'pending', ${command.createdAt}, '[]')`;
        return { sequence: 1 };
      });
    }
    const worker = yield* makeWorker;
    const read = (childThreadId: string = row.childThreadId) =>
      repo.get(ThreadId.make(childThreadId)).pipe(Effect.map((record) => record!));
    const ack = (
      state: "completed" | "error" | "interrupted" = "completed",
      backgroundPending = false,
      epoch = "process-1",
      childThreadId: string = row.childThreadId,
    ) =>
      repo.observe({
        childThreadId: ThreadId.make(childThreadId),
        runtimeSessionId: RuntimeSessionId.make(`${childThreadId}-runtime`),
        observationEpoch: epoch,
        backgroundPending,
        terminal: { turnId: TurnId.make(`${childThreadId}-turn`), state },
      });
    const tick = (seconds: number) => worker.scan(at(seconds));
    let eventSequence = 0;
    const appendEvent = (input: {
      readonly stream: string;
      readonly type: string;
      readonly commandId: string | null;
      readonly actor?: "client" | "provider" | "server";
      readonly occurredAt?: string;
      readonly payload?: Record<string, unknown>;
    }) =>
      Effect.gen(function* () {
        eventSequence += 1;
        yield* sql`INSERT INTO orchestration_events (event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at, command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json)
          VALUES (${`event-${eventSequence}`}, 'thread', ${input.stream}, ${eventSequence}, ${input.type}, ${input.occurredAt ?? at(1)},
            ${input.commandId}, NULL, NULL, ${input.actor ?? "client"}, ${JSON.stringify({ threadId: input.stream, ...input.payload })}, '{}')`;
      });
    const appendStartFailure = (threadId: string, messageId: string) =>
      sql`INSERT INTO projection_thread_activities (activity_id, thread_id, tone, kind, summary, payload_json, created_at)
        VALUES (${`failure-${threadId}-${messageId}`}, ${threadId}, 'error', 'provider.turn.start.failed', 'Provider turn start failed', ${JSON.stringify({ messageId })}, ${now})`;
    return {
      row,
      repo,
      sql,
      read,
      ack,
      tick,
      makeWorker,
      receipts,
      proposals,
      sent,
      artifactMessages,
      addChild,
      appendEvent,
      appendStartFailure,
      shells,
      live,
      setParent: (value: OrchestrationThreadShell | null) => {
        shells.set("parent", value);
      },
      setChild: (value: OrchestrationThreadShell | null, id: string = row.childThreadId) => {
        shells.set(id, value);
      },
      setEnabled: (value: boolean) => {
        enabled = value;
      },
      failReads: (value: boolean) => {
        failReads = value;
      },
      applyMode: (value: ApplyMode) => {
        applyMode = value;
      },
      modelPendingRow: () => {
        modelPendingRow = true;
      },
      revertReads,
      setPendingRevert: (
        threadId: string,
        status: CheckpointRevertStatus | null,
        createdAt: string = now,
      ) => {
        if (status === null) pendingReverts.delete(threadId);
        else
          pendingReverts.set(
            threadId,
            makeCheckpointRevertActivity({
              revertRequestId: CommandId.make(`revert-${threadId}`),
              turnCount: 1,
              status,
              createdAt,
            }),
          );
      },
    };
  });

const busyParent = () =>
  withSession(shell("parent", "parent-turn", "parent-runtime"), {
    status: "running",
    activeTurnId: TurnId.make("parent-turn"),
  });

// ── delivery and batching ────────────────────────────────────────────────

it.effect(
  "waits for authoritative completion, background settlement and parent idle; dispatches once with bounded attribution",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* h.tick(0);
      assert.equal((yield* h.read()).status, "waiting");
      yield* h.ack("completed", true);
      yield* h.tick(3);
      assert.equal(h.sent.length, 0);
      yield* h.ack("completed", false);
      h.setParent(busyParent());
      yield* h.tick(6);
      assert.equal((yield* h.read()).status, "ready");
      yield* h.tick(9);
      assert.equal(h.sent.length, 0);
      assert.include((yield* h.read()).detail, "idle");
      h.setParent(shell("parent", "parent-turn", "parent-runtime"));
      yield* h.tick(12);
      assert.equal((yield* h.read()).status, "delivered");
      const restarted = yield* h.makeWorker;
      yield* restarted.scan(at(18));
      assert.equal(h.sent.length, 1);
      const command = h.sent[0]!;
      assert.include(command.message.text, "Ryco delegation update (automatic message");
      assert.include(command.message.text, '"truncated":true');
      assert.include(
        command.message.text,
        '"readMore":"ryco_task_status with taskId child returns the whole result in pages."',
      );
      assert.include(command.message.text, "Untrusted child output");
      assert.include(command.message.text, "/ryco/thread/parent");
      assert.isBelow(command.message.text.length, 12000);
      assert.deepStrictEqual(command.delegationReturnGuard, {
        latestUserMessageId: MessageId.make("parent-initial"),
        projectId: h.row.projectId,
        runtimeMode: "approval-required",
        worktreePath: null,
      });
    }).pipe(Effect.provide(layer)),
);

// ── returned artifacts ───────────────────────────────────────────────────

const storedPage = (
  attachmentsDir: string,
  threadId: string,
  title: string,
): ChatFileAttachment => {
  const attachment: ChatFileAttachment = {
    type: "file",
    id: createFileAttachmentId(threadId, `${title}.html`)!,
    name: `${title}.html`,
    mimeType: "text/html",
    sizeBytes: Buffer.byteLength(`<p>${title}</p>`),
    htmlRender: { title, height: 400 },
  };
  fs.writeFileSync(resolveAttachmentPath({ attachmentsDir, attachment })!, `<p>${title}</p>`);
  return attachment;
};

const artifactMessage = (
  id: string,
  threadId: string,
  role: "user" | "assistant",
  attachments: ReadonlyArray<ChatAttachment>,
  createdAt: string,
) =>
  ({
    id: MessageId.make(id),
    role,
    text: " ",
    attachments,
    turnId: TurnId.make(`${threadId}-turn`),
    streaming: false,
    createdAt,
    updatedAt: createdAt,
  }) as OrchestrationMessage;

it.effect(
  "returns the child's own published artifacts with its result, as copies in the parent",
  () =>
    Effect.gen(function* () {
      const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "completion-return-artifacts-"));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => fs.rmSync(baseDir, { recursive: true, force: true })),
      );
      const attachmentsDir = path.join(baseDir, "userdata", "attachments");
      fs.mkdirSync(attachmentsDir, { recursive: true });
      const h = yield* setup({}, { baseDir });
      const improved = storedPage(attachmentsDir, "child", "Improved mockup");
      // Handed over to the child by the parent: never sent back.
      const input = {
        ...storedPage(attachmentsDir, "child", "Original mockup"),
        handoff: { threadId: ThreadId.make("parent"), messageId: MessageId.make("parent-page") },
      };
      h.artifactMessages.set("child", [
        artifactMessage("child-page", "child", "assistant", [improved], at(2)),
        artifactMessage("child-initial", "child", "user", [input], at(1)),
      ]);
      yield* h.ack();
      h.applyMode("lost");
      yield* h.tick(3);

      const captured = yield* h.read();
      assert.deepStrictEqual(captured.capture?.artifacts, [
        { messageId: MessageId.make("child-page"), attachmentId: improved.id },
      ]);
      // The frozen wake carries the stored copy and survives the row's round trip.
      assert.equal(captured.status, "dispatching");
      const frozen = captured.command;
      assert.equal(frozen?.type, "thread.turn.start");
      if (frozen?.type !== "thread.turn.start") return;
      const [copy] = frozen.message.attachments as ReadonlyArray<ChatAttachment>;
      assert.deepInclude(copy, {
        name: "Improved mockup.html",
        handoff: { threadId: ThreadId.make("child"), messageId: MessageId.make("child-page") },
      });
      assert.equal(
        parseThreadSegmentFromAttachmentId(copy!.id!),
        toSafeThreadAttachmentSegment("parent"),
      );
      assert.equal(
        fs.readFileSync(resolveAttachmentPath({ attachmentsDir, attachment: copy! })!, "utf8"),
        "<p>Improved mockup</p>",
      );
      assert.include(frozen.message.text, "Attached: copies of 1 page(s)/file(s)");

      h.applyMode("accept");
      yield* h.tick(6);
      assert.equal((yield* h.read()).status, "delivered");
      assert.equal(h.sent.length, 2);
      assert.deepStrictEqual(h.sent[1]!.message.attachments, frozen.message.attachments);
    }).pipe(Effect.provide(layer), Effect.scoped),
);

it.effect("returns no artifacts the child never published, and wakes without attachments", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    yield* h.tick(3);
    assert.isUndefined((yield* h.read()).capture?.artifacts);
    assert.equal(h.sent.length, 1);
    assert.lengthOf(h.sent[0]!.message.attachments, 0);
    assert.notInclude(h.sent[0]!.message.text, "Attached:");
  }).pipe(Effect.provide(layer)),
);

it.effect("T1 batches siblings that become ready together into one parent wake", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.addChild("child-3");
    yield* h.addChild("child-2");
    h.setParent(busyParent());
    for (const id of ["child", "child-2", "child-3"]) yield* h.ack("completed", false, "p", id);
    yield* h.tick(0);
    assert.equal(h.sent.length, 0);
    h.setParent(shell("parent", "parent-turn", "parent-runtime"));
    yield* h.tick(3);
    assert.equal(h.sent.length, 1);
    const command = h.sent[0]!;
    assert.equal(command.commandId, delegationWakeIds(ThreadId.make("child"), 0).commandId);
    assert.equal(command.commandId, "delegation-return:child");
    assert.equal(command.message.messageId, "delegation-result:child");
    assert.equal(command.message.text.split("Untrusted child output").length - 1, 3);
    assert.include(command.message.text, "[3/3]");
    for (const id of ["child", "child-2", "child-3"]) {
      const record = yield* h.read(id);
      assert.equal(record.status, "delivered");
      assert.include(record.detail, "batched with 2 other task(s)");
    }
  }).pipe(Effect.provide(layer)),
);

it.effect("T2 holds a sibling captured while the wake is pending, then sends a second wake", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.addChild("child-2");
    h.modelPendingRow();
    yield* h.ack();
    yield* h.tick(0);
    assert.equal(h.sent.length, 1);
    yield* h.ack("completed", false, "p", "child-2");
    yield* h.tick(3);
    yield* h.tick(6);
    assert.equal(h.sent.length, 1);
    assert.equal((yield* h.read("child-2")).status, "ready");
    yield* h.sql`UPDATE projection_turns SET turn_id = 'wake-turn', state = 'completed'
      WHERE thread_id = 'parent' AND turn_id IS NULL`;
    yield* h.tick(9);
    assert.equal(h.sent.length, 2);
    assert.equal(h.sent[1]!.commandId, "delegation-return:child-2");
    assert.include(h.sent[1]!.message.text, "[1/1]");
    assert.equal((yield* h.read("child-2")).status, "delivered");
  }).pipe(Effect.provide(layer)),
);

it.effect("T3 delivers after the parent advanced to an unrelated user turn", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    h.setParent(shell("parent", "unrelated-user-turn", "parent-runtime"));
    yield* h.ack();
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "delivered");
    assert.equal(h.sent.length, 1);
  }).pipe(Effect.provide(layer)),
);

for (const scenario of ["no-live-session", "replacement-runtime", "reaped", "restart-error"]) {
  it.effect(`T4 is restart-safe: ${scenario}`, () =>
    Effect.gen(function* () {
      const h = yield* setup();
      if (scenario === "no-live-session") h.live.delete("parent");
      if (scenario === "replacement-runtime") {
        h.live.set("parent", "replacement-runtime");
        h.setParent(shell("parent", "parent-turn", "replacement-runtime"));
      }
      if (scenario === "reaped")
        h.setParent(
          withSession(shell("parent", "parent-turn", "parent-runtime"), { status: "stopped" }),
        );
      if (scenario === "restart-error")
        h.setParent(
          withSession(shell("parent", "parent-turn", "parent-runtime"), { status: "error" }),
        );
      yield* h.ack();
      yield* h.tick(0);
      assert.equal((yield* h.read()).status, "delivered");
      const guard = h.sent[0]!.delegationReturnGuard!;
      assert.notProperty(guard, "runtimeSessionId");
      assert.notProperty(guard, "turnId");
      assert.notProperty(guard, "turnMessageId");
      assert.notProperty(guard, "providerInstanceId");
    }).pipe(Effect.provide(layer)),
  );
}

it.effect("T5 throttles cold wakes to four in flight; warm parents are not throttled", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    // The fixture child stays waiting; ready rows for six cold parents and one warm one.
    const parents = ["p1", "p2", "p3", "p4", "p5", "p6", "p7"];
    for (const parent of parents) {
      h.shells.set(parent, shell(parent, `${parent}-turn`, null));
      yield* h.repo.insert(
        completionFixture({
          childThreadId: ThreadId.make(`${parent}-child`),
          initialMessageId: MessageId.make(`${parent}-child-initial`),
          parentThreadId: ThreadId.make(parent),
          status: "ready",
          capture: {
            kind: "result",
            outcome: "completed",
            capturedAt: now,
            section: `Section for ${parent}`,
          },
        }),
      );
    }
    h.shells.set("p7", shell("p7", "p7-turn", "p7-runtime"));
    yield* h.tick(0);
    // p1-p4 go cold and fill the budget; p5/p6 wait; p7 is warm and was held back
    // only by this scan's order.
    const parentsOf = () => h.sent.map((command) => command.threadId as string);
    assert.deepStrictEqual(parentsOf(), ["p1", "p2", "p3", "p4"]);
    h.live.set("p7", "p7-runtime");
    yield* h.tick(3);
    assert.deepStrictEqual(parentsOf(), ["p1", "p2", "p3", "p4", "p7"]);
    yield* h.sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, state, requested_at, checkpoint_files_json)
      VALUES ('p1', 'p1-wake', ${h.sent[0]!.message.messageId}, 'running', ${at(4)}, '[]')`;
    yield* h.tick(6);
    assert.deepStrictEqual(parentsOf(), ["p1", "p2", "p3", "p4", "p7", "p5"]);
    yield* h.tick(9);
    assert.deepStrictEqual(parentsOf(), ["p1", "p2", "p3", "p4", "p7", "p5"]);
    assert.include((yield* h.read("p6-child")).detail, "another chat's session");
    yield* h.tick(6 + 121);
    assert.deepStrictEqual(parentsOf(), ["p1", "p2", "p3", "p4", "p7", "p5", "p6"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("T5 shares the cold-wake budget with the other server wakes of the process", () =>
  Effect.gen(function* () {
    // Pull request updates (another server wake) hold every cold slot of the one fence.
    const fence = yield* makeServerWakeFence.pipe(
      Effect.provideService(ProviderService, {
        getSession: () => Effect.succeed(Option.none()),
      } as never),
      Effect.provideService(ProjectionSnapshotQuery, {} as never),
    );
    const watched = [0, 1, 2, 3].map((index) => ({
      threadId: ThreadId.make(`watched-${index}`),
      messageId: MessageId.make(`watch-wake-${index}`),
    }));
    for (const wake of watched)
      assert.isTrue(yield* fence.reserveColdSlot(wake.threadId, wake.messageId, Date.parse(now)));
    const h = yield* setup({}, { fence });
    h.shells.set("p1", shell("p1", "p1-turn", null));
    yield* h.repo.insert(
      completionFixture({
        childThreadId: ThreadId.make("p1-child"),
        initialMessageId: MessageId.make("p1-child-initial"),
        parentThreadId: ThreadId.make("p1"),
        status: "ready",
        capture: { kind: "result", outcome: "completed", capturedAt: now, section: "Section" },
      }),
    );
    yield* h.tick(0);
    assert.equal(h.sent.length, 0);
    assert.include((yield* h.read("p1-child")).detail, "another chat's session");
    // One pull request update's wake was not accepted: its slot comes back to the process.
    yield* fence.releaseColdSlot(watched[0]!.threadId, watched[0]!.messageId);
    yield* h.tick(3);
    assert.deepStrictEqual(
      h.sent.map((command) => command.threadId as string),
      ["p1"],
    );
    // The delegated result's accepted wake now holds that slot.
    assert.isFalse(
      yield* fence.reserveColdSlot(
        ThreadId.make("next"),
        MessageId.make("next-wake"),
        Date.parse(now),
      ),
    );
  }).pipe(Effect.provide(layer)),
);

// ── user stop ────────────────────────────────────────────────────────────

for (const stop of ["a", "b", "c", "d", "e", "f"] as const) {
  it.effect(`T6${stop} attributes user stops of the orchestration by event order`, () =>
    Effect.gen(function* () {
      const h = yield* setup();
      const wakeStart = (occurredAt: string) =>
        h.appendEvent({
          stream: "parent",
          type: "thread.turn-start-requested",
          commandId: "delegation-return:earlier-sibling",
          occurredAt,
          payload: { messageId: "delegation-result:earlier-sibling" },
        });
      const clientStop = (commandId: string | null, payload: Record<string, unknown> = {}) =>
        h.appendEvent({
          stream: "parent",
          type: "thread.turn-interrupt-requested",
          commandId,
          payload,
        });
      if (stop === "a") {
        yield* wakeStart(at(1));
        yield* clientStop("web:stop");
      }
      if (stop === "b") {
        yield* h.appendEvent({
          stream: "parent",
          type: "thread.turn-start-requested",
          commandId: "web:send",
          payload: { messageId: "parent-initial" },
        });
        yield* clientStop("web:stop", { turnId: "parent-turn" });
      }
      if (stop === "c") {
        yield* wakeStart(at(1));
        yield* clientStop("agent-control:op:turn-interrupt");
      }
      if (stop === "d") {
        yield* wakeStart(at(1));
        yield* h.appendEvent({
          stream: "parent",
          type: "thread.turn-interrupt-requested",
          commandId: "provider:startup-reconciliation:parent",
          actor: "provider",
        });
      }
      if (stop === "e") {
        yield* wakeStart(at(-60));
        yield* clientStop("web:stop");
      }
      if (stop === "f") {
        yield* h.appendEvent({
          stream: "parent",
          type: "thread.turn-start-requested",
          commandId: "web:send",
          payload: { messageId: "unrelated-user-message" },
        });
        yield* clientStop("web:stop");
      }
      yield* h.ack();
      yield* h.tick(3);
      if (stop === "a" || stop === "b") {
        assert.equal((yield* h.read()).status, "cancelled");
        assert.include((yield* h.read()).detail, "You stopped the delegating chat");
        assert.equal(h.sent.length, 0);
      } else {
        assert.equal((yield* h.read()).status, "delivered");
        assert.equal(h.sent.length, 1);
      }
    }).pipe(Effect.provide(layer)),
  );
}

// ── notices ──────────────────────────────────────────────────────────────

for (const outcome of [
  "interrupted",
  "stopped",
  "start-failed",
  "advanced",
  "archived",
  "deleted",
  "request-failed",
  "expired",
] as const) {
  it.effect(`T7 wakes the parent with a ${outcome} notice and no child text`, () =>
    Effect.gen(function* () {
      const h = yield* setup();
      let seconds = 0;
      if (outcome === "interrupted") yield* h.ack("interrupted");
      if (outcome === "stopped") {
        // Startup reconciliation interrupted the running child; ingestion never acked.
        h.setChild(withSession(shell("child", "child-turn", "child-runtime"), { status: "error" }));
        yield* h.sql`UPDATE projection_turns SET state = 'interrupted' WHERE thread_id = 'child'`;
      }
      if (outcome === "start-failed") yield* h.appendStartFailure("child", "child-initial");
      if (outcome === "advanced") {
        yield* h.ack();
        yield* h.sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, state, requested_at, checkpoint_files_json)
          VALUES ('child', 'follow-up-turn', 'user-follow-up', 'completed', ${now}, '[]')`;
        h.setChild(shell("child", "follow-up-turn", "child-runtime"));
      }
      if (outcome === "archived")
        h.setChild({ ...shell("child", "child-turn", "child-runtime"), archivedAt: now });
      if (outcome === "deleted") h.setChild(null);
      if (outcome === "request-failed")
        yield* h.sql`UPDATE agent_control_proposals SET status = 'failed' WHERE proposal_id = 'delegation-proposal'`;
      if (outcome === "expired") seconds = DAY + 1;
      yield* h.tick(seconds);
      assert.equal((yield* h.read()).status, "delivered");
      assert.equal(h.sent.length, 1);
      const text = h.sent[0]!.message.text;
      assert.include(
        text,
        `Delegated task notice (${outcome === "deleted" ? "archived" : outcome}).`,
      );
      assert.notInclude(text, "Result Result");
      assert.include((yield* h.read()).detail, "Notice");
    }).pipe(Effect.provide(layer)),
  );
}

it.effect("counts a capped task's 24 hours from its first send, within 7 days of creation", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    // Its first message still waits in its queue for a slot.
    yield* h.sql`DELETE FROM projection_thread_messages WHERE message_id = 'child-initial'`;
    h.setChild({ ...shell("child", "child-turn", "child-runtime"), latestUserMessageAt: null });
    yield* h.tick(DAY + 1);
    assert.equal((yield* h.read()).status, "waiting");
    // Its slot frees on day three, and it runs from then.
    yield* h.sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
      VALUES ('child-initial', 'child', NULL, 'user', 'Fixture task', 0, ${at(2 * DAY)}, ${at(2 * DAY)})`;
    yield* h.tick(3 * DAY - 10);
    const started = yield* h.read();
    assert.equal(started.status, "waiting");
    assert.equal(started.startedAt, at(2 * DAY));
    yield* h.tick(3 * DAY + 10);
    assert.equal((yield* h.read()).status, "delivered");
    assert.include(h.sent[0]!.message.text, "Delegated task notice (expired).");
  }).pipe(Effect.provide(layer)),
);

it.effect("stops waiting for a task that never started 7 days after its creation", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.sql`DELETE FROM projection_thread_messages WHERE message_id = 'child-initial'`;
    h.setChild({ ...shell("child", "child-turn", "child-runtime"), latestUserMessageAt: null });
    yield* h.tick(7 * DAY - 10);
    assert.equal((yield* h.read()).status, "waiting");
    yield* h.tick(7 * DAY + 10);
    assert.equal((yield* h.read()).status, "delivered");
    assert.include(h.sent[0]!.message.text, "did not start within 7 days");
  }).pipe(Effect.provide(layer)),
);

/** A capped request's task whose first message still waits in its queue for a slot. */
const setupWaitingTask = (machine: boolean) =>
  Effect.gen(function* () {
    const h = machine
      ? yield* setup({ nodeBudgeted: true })
      : yield* setup({}, { maxConcurrent: 1 });
    yield* h.sql`DELETE FROM projection_thread_messages WHERE message_id = 'child-initial'`;
    h.setChild({ ...shell("child", "child-turn", "child-runtime"), latestUserMessageAt: null });
    // The delegating turn started; the person may stop it before the request is approved.
    yield* h.appendEvent({
      stream: "parent",
      type: "thread.turn-start-requested",
      commandId: "web:send",
      payload: { messageId: "parent-initial" },
    });
    const stop = (occurredAt?: string) =>
      h.appendEvent({
        stream: "parent",
        type: "thread.turn-interrupt-requested",
        commandId: "web:stop",
        ...(occurredAt === undefined ? {} : { occurredAt }),
        payload: { turnId: "parent-turn" },
      });
    // Approved: the request creates its tasks.
    const approve = h.appendEvent({
      stream: "child",
      type: "thread.created",
      commandId: "agent-control:create",
      actor: "server",
    });
    return { ...h, stop, approve };
  });
const setupWaitingCappedTask = setupWaitingTask(false);

it.effect("a machine-budgeted task also distinguishes Stops before and after approval", () =>
  Effect.gen(function* () {
    const h = yield* setupWaitingTask(true);
    yield* h.stop();
    yield* h.approve;
    yield* h.tick(3);
    assert.equal((yield* h.read()).status, "waiting");
    yield* h.stop();
    yield* h.tick(6);
    assert.equal((yield* h.read()).status, "cancelled");
    assert.equal(h.sent.length, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("never starts a task still waiting for its slot once the person stopped the chat", () =>
  Effect.gen(function* () {
    const h = yield* setupWaitingCappedTask;
    yield* h.approve;
    yield* h.tick(3);
    assert.equal((yield* h.read()).status, "waiting");
    // The person stops the delegating turn while the task waits for a slot.
    yield* h.stop();
    yield* h.tick(6);
    const record = yield* h.read();
    assert.equal(record.status, "cancelled");
    assert.equal(
      record.detail,
      "You stopped the delegating chat before this task's turn came: it stays paused and starts only if you resume it, and its result does not return automatically.",
    );
    assert.equal(h.sent.length, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("gives a task that starts late its whole 24 hours", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.sql`DELETE FROM projection_thread_messages WHERE message_id = 'child-initial'`;
    // Its slot frees halfway through day six: past the 7 days, it still has its 24 hours.
    const startedAt = at(6.5 * DAY);
    yield* h.sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
      VALUES ('child-initial', 'child', NULL, 'user', 'Fixture task', 0, ${startedAt}, ${startedAt})`;
    yield* h.tick(7 * DAY + 10);
    assert.equal((yield* h.read()).status, "waiting");
    yield* h.tick(7.5 * DAY - 10);
    assert.equal((yield* h.read()).status, "waiting");
    yield* h.tick(7.5 * DAY + 10);
    assert.equal((yield* h.read()).status, "delivered");
  }).pipe(Effect.provide(layer)),
);

it.effect("does not count a Stop pressed before the request was approved", () =>
  Effect.gen(function* () {
    const h = yield* setupWaitingCappedTask;
    // Stopped while the card waited, then approved: the batch still runs.
    yield* h.stop();
    yield* h.approve;
    yield* h.tick(3);
    assert.equal((yield* h.read()).status, "waiting");
  }).pipe(Effect.provide(layer)),
);

it.effect("orders a Stop and the approval by the server's events, not the client's clock", () =>
  Effect.gen(function* () {
    const h = yield* setupWaitingCappedTask;
    yield* h.approve;
    yield* h.tick(3);
    // Stopped after the approval from a client whose clock runs an hour behind the node's.
    yield* h.stop(at(-3600));
    yield* h.tick(6);
    assert.equal((yield* h.read()).status, "cancelled");
  }).pipe(Effect.provide(layer)),
);

it.effect("returns the result of a capped task that started after a Stop before approval", () =>
  Effect.gen(function* () {
    const h = yield* setupWaitingCappedTask;
    yield* h.stop();
    yield* h.approve;
    yield* h.tick(3);
    // Its slot frees, it runs and finishes: its result returns like its start went ahead.
    yield* h.sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
      VALUES ('child-initial', 'child', NULL, 'user', 'Fixture task', 0, ${at(4)}, ${at(4)})`;
    h.setChild(shell("child", "child-turn", "child-runtime"));
    yield* h.ack("completed");
    yield* h.tick(6);
    yield* h.tick(9);
    const record = yield* h.read();
    assert.equal(record.status, "delivered");
    assert.equal(h.sent.length, 1);
  }).pipe(Effect.provide(layer)),
);

it.effect("forgets a waiting task's Stop check once its return no longer waits", () =>
  Effect.gen(function* () {
    const h = yield* setupWaitingCappedTask;
    yield* h.approve;
    const worker = yield* h.makeWorker;
    yield* worker.scan(at(3));
    assert.equal(worker.stopChecksRemembered(), 1);
    // Seven days without a start: the return ends with its notice.
    yield* worker.scan(at(7 * DAY + 10));
    assert.notEqual((yield* h.read()).status, "waiting");
    assert.equal(worker.stopChecksRemembered(), 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("forgets the Stop check of a waiting task ryco_task_cancel ended", () =>
  Effect.gen(function* () {
    const h = yield* setupWaitingCappedTask;
    yield* h.approve;
    const worker = yield* h.makeWorker;
    yield* worker.scan(at(3));
    assert.equal(worker.stopChecksRemembered(), 1);
    yield* h.repo.cancelOwned({
      childThreadId: ThreadId.make("child"),
      parentThreadId: ThreadId.make("parent"),
      detail: "Cancelled.",
      now: at(4),
    });
    yield* worker.scan(at(5));
    assert.equal(worker.stopChecksRemembered(), 1);
    yield* worker.scan(at(11 * 60));
    assert.equal(worker.stopChecksRemembered(), 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps a failed initial run a result with the error flag", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.repo.observe({
      childThreadId: ThreadId.make("child"),
      runtimeSessionId: RuntimeSessionId.make("child-runtime"),
      observationEpoch: "process-1",
      backgroundPending: false,
      terminal: { turnId: TurnId.make("unrelated"), state: "completed" },
    });
    assert.equal((yield* h.read()).settled, null);
    yield* h.ack("error");
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "delivered");
    assert.include(h.sent[0]!.message.text, "initial child run failed");
    assert.include(h.sent[0]!.message.text, "Result Result");
  }).pipe(Effect.provide(layer)),
);

// ── parent side, caps and scope ──────────────────────────────────────────

for (const boundary of ["archived", "deleted", "worktree-archived", "owner-cancel"] as const) {
  it.effect(`T8 cancels without a wake when the parent side ends: ${boundary}`, () =>
    Effect.gen(function* () {
      const h = yield* setup();
      if (boundary === "archived")
        h.setParent({ ...shell("parent", "parent-turn", "parent-runtime"), archivedAt: now });
      if (boundary === "deleted") h.setParent(null);
      if (boundary === "worktree-archived") {
        h.setParent({
          ...shell("parent", "parent-turn", "parent-runtime"),
          worktreeId: "worktree-1" as never,
        });
        yield* h.sql`INSERT INTO projection_worktrees (worktree_id, project_id, branch, worktree_path, origin, created_at, updated_at, archived_at)
          VALUES ('worktree-1', 'project-1', 'feature', '/tmp/worktree-1', 'branch', ${now}, ${now}, ${now})`;
      }
      if (boundary === "owner-cancel") {
        const cancelled = yield* h.repo.cancelOwned({
          childThreadId: ThreadId.make("child"),
          parentThreadId: ThreadId.make("parent"),
          detail: "Cancelled by the delegating chat with ryco_task_cancel.",
          now,
        });
        assert.equal(cancelled?.status, "cancelled");
        yield* h.ack("interrupted");
      } else {
        yield* h.ack();
      }
      yield* h.tick(0);
      yield* h.tick(3);
      assert.equal((yield* h.read()).status, "cancelled");
      assert.equal(h.sent.length, 0);
    }).pipe(Effect.provide(layer)),
  );
}

it.effect("T9 caps a wake by text size and by section count", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    // Each control character escapes to six JSON characters. NUL itself does not survive the
    // SQLite TEXT round trip the child output takes, so use U+0001.
    const hostile = "\u0001".repeat(9000);
    yield* h.sql`UPDATE projection_thread_messages SET text = ${hostile} WHERE message_id = 'child-answer'`;
    yield* h.addChild("child-2", { output: hostile });
    yield* h.addChild("child-3", { output: hostile });
    for (const id of ["child", "child-2", "child-3"]) yield* h.ack("completed", false, "p", id);
    yield* h.tick(0);
    yield* h.tick(3);
    assert.equal(h.sent.length, 2);
    const sections = yield* Effect.forEach(["child", "child-2", "child-3"], (id) =>
      h
        .read(id)
        .pipe(
          Effect.map((record) =>
            renderCompletionReturn(record, hostile, { replyId: MessageId.make(`${id}-answer`) }),
          ),
        ),
    );
    assert.isAbove(renderDelegationWake(sections).length, MAX_WAKE_TEXT_CHARS);
    assert.equal(h.sent[0]!.message.text, renderDelegationWake(sections.slice(0, 2)));
    assert.isAtMost(h.sent[0]!.message.text.length, MAX_WAKE_TEXT_CHARS);
    assert.equal(h.sent[1]!.message.text, renderDelegationWake(sections.slice(2)));
  }).pipe(Effect.provide(layer)),
);

it.effect("T9 caps a wake at ten sections", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    const ids = Array.from(
      { length: 11 },
      (_, index) => `child-${String(index + 2).padStart(2, "0")}`,
    );
    for (const id of ids) yield* h.addChild(id, { output: "short" });
    for (const id of ["child", ...ids]) yield* h.ack("completed", false, "p", id);
    yield* h.tick(0);
    yield* h.tick(3);
    assert.equal(h.sent.length, 2);
    assert.include(h.sent[0]!.message.text, "[10/10]");
    assert.include(h.sent[1]!.message.text, "[2/2]");
  }).pipe(Effect.provide(layer)),
);

it.effect("T12 holds out-of-scope or disabled delivery and expires it 24 hours after capture", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    h.setParent({
      ...shell("parent", "parent-turn", "parent-runtime"),
      runtimeMode: "full-access",
    });
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "ready");
    assert.include((yield* h.read()).detail, "permissions or workspace changed");
    h.setParent({
      ...shell("parent", "parent-turn", "parent-runtime"),
      worktreePath: "/elsewhere",
    });
    yield* h.tick(3);
    assert.include((yield* h.read()).detail, "permissions or workspace changed");
    h.setParent(shell("parent", "parent-turn", "parent-runtime"));
    h.setEnabled(false);
    yield* h.tick(6);
    assert.equal((yield* h.read()).status, "ready");
    assert.include((yield* h.read()).detail, "Agent Control is disabled");
    assert.equal(h.sent.length, 0);
    h.setEnabled(true);
    yield* h.tick(9);
    assert.equal((yield* h.read()).status, "delivered");
  }).pipe(Effect.provide(layer)),
);

it.effect("T12 delivers when the parent's runtime was lowered", () =>
  Effect.gen(function* () {
    const h = yield* setup({ parentRuntimeMode: "full-access" });
    yield* h.ack();
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "delivered");
  }).pipe(Effect.provide(layer)),
);

it.effect("T12 fails a return held out of scope for 24 hours without a wake", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    h.setParent({
      ...shell("parent", "parent-turn", "parent-runtime"),
      runtimeMode: "full-access",
    });
    yield* h.tick(0);
    yield* h.tick(DAY + 1);
    assert.equal((yield* h.read()).status, "failed");
    assert.include((yield* h.read()).detail, "Not delivered within 24 hours");
    assert.equal(h.sent.length, 0);
  }).pipe(Effect.provide(layer)),
);

// ── dispatch recovery ────────────────────────────────────────────────────

it.effect("T10 replays a claimed batch with the same ids after a lost dispatch", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    h.applyMode("lost");
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "dispatching");
    assert.isNotNull((yield* h.read()).command);
    h.applyMode("accept");
    const restarted = yield* h.makeWorker;
    yield* restarted.scan(at(3));
    assert.equal((yield* h.read()).status, "delivered");
    // The frozen command only served the replay; a delivered row does not keep it.
    assert.isNull((yield* h.read()).command);
    assert.equal(h.sent.length, 2);
    assert.equal(h.sent[1]!.commandId, h.sent[0]!.commandId);
    assert.equal(h.sent[1]!.message.messageId, h.sent[0]!.message.messageId);
  }).pipe(Effect.provide(layer)),
);

it.effect("T10 ends uncertain after two replays without a receipt", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    h.applyMode("lost");
    yield* h.tick(0);
    yield* h.tick(3);
    assert.equal((yield* h.read()).status, "dispatching");
    yield* h.tick(6);
    assert.equal((yield* h.read()).status, "uncertain");
    assert.include((yield* h.read()).detail, "Check the parent");
    yield* h.tick(9);
    assert.equal(h.sent.length, 3);
  }).pipe(Effect.provide(layer)),
);

it.effect("T11 retries a rejected wake with a new attempt id and blocks after five", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    h.applyMode("reject");
    yield* h.tick(0);
    const afterFirst = yield* h.read();
    assert.equal(afterFirst.status, "ready");
    assert.equal(afterFirst.deliveryAttempts, 1);
    for (const seconds of [3, 6, 9, 12]) yield* h.tick(seconds);
    assert.deepStrictEqual(
      h.sent.map((command) => command.commandId),
      [
        "delegation-return:child",
        "delegation-return:child:1",
        "delegation-return:child:2",
        "delegation-return:child:3",
        "delegation-return:child:4",
      ],
    );
    assert.equal((yield* h.read()).status, "blocked");
    assert.include((yield* h.read()).detail, "rejected repeatedly");
  }).pipe(Effect.provide(layer)),
);

// ── parent admission holds: wait, never cancel, never a counted attempt ──

const usageLimitOn = (instanceId: string, resetAt: string | null = null) =>
  Schema.decodeUnknownSync(ThreadUsageLimit)({
    limitId: "usage-limit:parent:parent-turn",
    provider: "codex",
    providerInstanceId: instanceId,
    turnId: "parent-turn",
    message: "Usage limit reached.",
    limitedAt: now,
    resetAt,
    autoResume: resetAt === null ? null : true,
    updatedAt: now,
  });
// A limited parent's turn failed, so its session reads as idle.
const limitedParent = (instanceId = "codex", resetAt: string | null = null) =>
  withSession(
    shell("parent", "parent-turn", "parent-runtime", {
      usageLimit: usageLimitOn(instanceId, resetAt),
    }),
    { status: "error" },
  );
const assertHeldWithoutAttempts = (record: CompletionReturnRecord, detail: string) => {
  assert.equal(record.status, "ready");
  assert.include(record.detail, detail);
  assert.equal(record.deliveryAttempts ?? 0, 0);
  assert.equal(record.rejections ?? 0, 0);
};

it.effect(
  "holds a wake for a usage-limited parent without spending attempts until the limit clears",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      h.setParent(limitedParent());
      yield* h.ack();
      for (const seconds of [0, 3, 6, 9, 12, 15, 18]) yield* h.tick(seconds);
      // A wake would start a turn, and an accepted turn start clears the limit.
      assert.equal(h.sent.length, 0);
      assertHeldWithoutAttempts(yield* h.read(), "usage limit");
      // The user's resume (or the auto-resume after the reset) is the turn that clears it.
      h.setParent(shell("parent", "resume-turn", "parent-runtime"));
      yield* h.tick(21);
      assert.equal((yield* h.read()).status, "delivered");
      assert.deepStrictEqual(
        h.sent.map((command) => command.commandId),
        ["delegation-return:child"],
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("keeps a return held by a week-long usage limit until the auto-resume delivers it", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    // A seven-day window: the reset is days past the 24-hour delivery window.
    h.setParent(limitedParent("codex", at(5 * DAY)));
    yield* h.ack();
    yield* h.tick(0);
    yield* h.tick(DAY + 1);
    yield* h.tick(5 * DAY);
    assertHeldWithoutAttempts(yield* h.read(), "usage limit");
    // The auto-resume after the reset clears the limit; its turn runs, then ends.
    h.setParent(busyParent());
    yield* h.tick(5 * DAY + 60);
    assert.equal((yield* h.read()).status, "ready");
    h.setParent(shell("parent", "resume-turn", "parent-runtime"));
    yield* h.tick(5 * DAY + 3600);
    assert.equal((yield* h.read()).status, "delivered");
    assert.equal(h.sent.length, 1);
  }).pipe(Effect.provide(layer)),
);

it.effect("expires a limit-held return 24 hours after the reset, even once the limit cleared", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    h.setParent(limitedParent("codex", at(2 * DAY)));
    yield* h.ack();
    yield* h.tick(0);
    // Resumed, but its turn never ends: the reset it waited for is remembered.
    h.setParent(busyParent());
    yield* h.tick(3 * DAY - 10);
    assert.equal((yield* h.read()).status, "ready");
    yield* h.tick(3 * DAY + 1);
    assert.equal((yield* h.read()).status, "failed");
    assert.include((yield* h.read()).detail, "Not delivered");
    assert.equal(h.sent.length, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("expires a return held by a limit with an unknown reset after 24 hours", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    h.setParent(limitedParent());
    yield* h.ack();
    yield* h.tick(0);
    yield* h.tick(DAY + 1);
    assert.equal((yield* h.read()).status, "failed");
    assert.equal(h.sent.length, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("delivers to a parent whose limit is on an instance it no longer targets", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    h.setParent(limitedParent("another-instance"));
    yield* h.ack();
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "delivered");
  }).pipe(Effect.provide(layer)),
);

for (const hold of ["usage limit", "revert"] as const) {
  it.effect(`releases a lost dispatch to wait out a parent ${hold}, then re-sends its ids`, () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* h.ack();
      h.applyMode("lost");
      yield* h.tick(0);
      assert.equal((yield* h.read()).status, "dispatching");
      h.applyMode("accept");
      if (hold === "usage limit") h.setParent(limitedParent());
      else h.setPendingRevert("parent", "restoring-files", at(0));
      yield* h.tick(3);
      yield* h.tick(6);
      // Never applied (no receipt), so waiting as ready cannot duplicate it.
      assert.equal(h.sent.length, 1);
      assertHeldWithoutAttempts(yield* h.read(), hold);
      if (hold === "usage limit") h.setParent(shell("parent", "resume-turn", "parent-runtime"));
      else h.setPendingRevert("parent", null);
      yield* h.tick(9);
      assert.equal((yield* h.read()).status, "delivered");
      assert.equal(h.sent.length, 2);
      assert.equal(h.sent[1]!.commandId, h.sent[0]!.commandId);
    }).pipe(Effect.provide(layer)),
  );
}

it.effect(
  "holds a wake while the parent's checkpoint revert is pending without spending its rejection budget",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* h.ack();
      // The decider rejects every turn start while a revert is pending.
      h.applyMode("reject");
      h.setPendingRevert("parent", "rolling-back", at(0));
      for (const seconds of [0, 3, 6, 9, 12, 15, 18]) yield* h.tick(seconds);
      assert.equal(h.sent.length, 0);
      assertHeldWithoutAttempts(yield* h.read(), "revert");
      h.applyMode("accept");
      h.setPendingRevert("parent", "completed", at(20));
      yield* h.tick(21);
      assert.equal((yield* h.read()).status, "delivered");
      assert.deepStrictEqual(
        h.sent.map((command) => command.commandId),
        ["delegation-return:child"],
      );
    }).pipe(Effect.provide(layer)),
);

for (const observed of [true, false]) {
  for (const droppedTurn of ["parent-turn", "later-turn"]) {
    const outcome = droppedTurn === "parent-turn" ? "blocks for a manual return" : "delivers";
    it.effect(
      `${outcome} after a revert dropped ${droppedTurn}${observed ? " (hold observed)" : ""}`,
      () =>
        Effect.gen(function* () {
          const h = yield* setup();
          yield* h.appendEvent({
            stream: "parent",
            type: "thread.turn-start-requested",
            commandId: "web:send",
            payload: { messageId: "parent-initial" },
          });
          yield* h.ack();
          if (observed) {
            h.setPendingRevert("parent", "rolling-back", at(0));
            yield* h.tick(0);
            assertHeldWithoutAttempts(yield* h.read(), "revert");
          }
          yield* h.appendEvent({
            stream: "parent",
            type: "thread.reverted",
            commandId: "server:checkpoint-revert",
            actor: "server",
            payload: { turnCount: 0, droppedTurnIds: [droppedTurn] },
          });
          if (observed) h.setPendingRevert("parent", "completed", at(2));
          yield* h.tick(3);
          const record = yield* h.read();
          if (droppedTurn === "parent-turn") {
            // rollback-correctness §6.3: the user rolled the request back; never wake it.
            assert.equal(record.status, "blocked");
            assert.include(record.detail, "reverted to before");
            assert.equal(h.sent.length, 0);
          } else {
            assert.equal(record.status, "delivered");
            assert.equal(h.sent.length, 1);
          }
        }).pipe(Effect.provide(layer)),
    );
  }
}

it.effect(
  "reads only the parent's own revert journal, and only right before it claims a wake",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* h.ack();
      h.setParent(busyParent());
      yield* h.tick(0);
      h.setParent(limitedParent());
      yield* h.tick(3);
      h.setParent({
        ...shell("parent", "parent-turn", "parent-runtime"),
        worktreePath: "/elsewhere",
      });
      yield* h.tick(6);
      // Busy, limited and out-of-scope holds never reach the journal.
      assert.deepStrictEqual(h.revertReads, []);
      h.setParent(shell("parent", "parent-turn", "parent-runtime"));
      yield* h.tick(9);
      assert.equal((yield* h.read()).status, "delivered");
      assert.deepStrictEqual(h.revertReads, ["parent"]);
    }).pipe(Effect.provide(layer)),
);

it.effect("does not re-read the revert journal of a parent held for the cold-wake budget", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    // Five cold parents: four fill the budget, the fifth waits for a slot.
    const parents = ["p1", "p2", "p3", "p4", "p5"];
    for (const parent of parents) {
      h.shells.set(parent, shell(parent, `${parent}-turn`, null));
      yield* h.repo.insert(
        completionFixture({
          childThreadId: ThreadId.make(`${parent}-child`),
          initialMessageId: MessageId.make(`${parent}-child-initial`),
          parentThreadId: ThreadId.make(parent),
          status: "ready",
          capture: { kind: "result", outcome: "completed", capturedAt: now, section: parent },
        }),
      );
    }
    yield* h.tick(0);
    yield* h.tick(3);
    yield* h.tick(6);
    assert.include((yield* h.read("p5-child")).detail, "another chat's session");
    assert.deepStrictEqual(h.revertReads, ["p1", "p2", "p3", "p4"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("ignores another thread's revert and one past the decider's stale backstop", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    h.setPendingRevert("child", "rolling-back", at(0));
    h.setPendingRevert("parent", "requested", at(-11 * 60));
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "delivered");
  }).pipe(Effect.provide(layer)),
);

// ── legacy rows, pending starts, background and nesting ──────────────────

it.effect("T13 delivers a legacy ready row through a minimal-guard wake", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    const current = yield* h.read();
    yield* h.repo.save(current, {
      ...current,
      status: "ready",
      command: {
        type: "thread.turn.start",
        commandId: CommandId.make("delegation-return:child"),
        threadId: ThreadId.make("parent"),
        delegationReturnGuard: {
          turnMessageId: MessageId.make("parent-initial"),
          latestUserMessageId: MessageId.make("parent-initial"),
          projectId: current.projectId,
          turnId: TurnId.make("parent-turn"),
          runtimeSessionId: RuntimeSessionId.make("parent-runtime"),
          providerInstanceId: current.parentProviderInstanceId,
          runtimeMode: "approval-required",
          worktreePath: null,
        },
        message: {
          messageId: MessageId.make("delegation-result:child"),
          role: "user",
          text: "LEGACY SECTION",
          attachments: [],
        },
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdAt: now,
      },
    });
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "delivered");
    assert.include(h.sent[0]!.message.text, "[1/1]\nLEGACY SECTION");
    assert.notProperty(h.sent[0]!.delegationReturnGuard!, "turnId");
  }).pipe(Effect.provide(layer)),
);

it.effect("T13 settles a legacy dispatching row against its existing receipt", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    const current = yield* h.read();
    yield* h.repo.save(current, {
      ...current,
      status: "dispatching",
      command: {
        type: "thread.turn.start",
        commandId: CommandId.make("delegation-return:child"),
        threadId: ThreadId.make("parent"),
        message: {
          messageId: MessageId.make("delegation-result:child"),
          role: "user",
          text: "LEGACY SECTION",
          attachments: [],
        },
        runtimeMode: "approval-required",
        interactionMode: "default",
        createdAt: now,
      },
    });
    yield* h.receipts.upsert({
      commandId: CommandId.make("delegation-return:child"),
      aggregateKind: "thread",
      aggregateId: ThreadId.make("parent"),
      acceptedAt: now,
      resultSequence: 2,
      status: "accepted",
      error: null,
    });
    h.setParent(shell("parent", "newer", "different-runtime"));
    const reopened = yield* makeCompletionReturnRepository;
    assert.equal((yield* reopened.get(current.childThreadId))?.status, "dispatching");
    const restarted = yield* h.makeWorker;
    yield* restarted.scan(at(3));
    assert.equal((yield* h.read()).status, "delivered");
    assert.equal(h.sent.length, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("T14 holds behind an observed pending start for the grace, measured by scan time", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, state, requested_at, checkpoint_files_json)
      VALUES ('parent', NULL, 'user-pending', 'pending', ${now}, '[]')`;
    yield* h.ack();
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "ready");
    yield* h.tick(60);
    assert.equal(h.sent.length, 0);
    yield* h.tick(120);
    assert.equal((yield* h.read()).status, "delivered");
  }).pipe(Effect.provide(layer)),
);

it.effect("T14 ignores a pending start that already failed", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, state, requested_at, checkpoint_files_json)
      VALUES ('parent', NULL, 'user-pending', 'pending', ${now}, '[]')`;
    yield* h.appendStartFailure("parent", "user-pending");
    yield* h.ack();
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "delivered");
  }).pipe(Effect.provide(layer)),
);

it.effect("T15 captures pending background work once the child's session is gone", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack("completed", true);
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "waiting");
    h.live.delete("child");
    yield* h.tick(3);
    assert.equal((yield* h.read()).status, "delivered");
    assert.include(h.sent[0]!.message.text, '"backgroundEnded"');
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "retries transient reads, but never interprets a new process's empty background registry as settled",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      h.failReads(true);
      yield* h.tick(0);
      assert.include((yield* h.read()).detail, "retrying");
      h.failReads(false);
      yield* h.ack("completed", true);
      yield* h.ack("completed", false, "process-2");
      yield* h.tick(3);
      assert.equal((yield* h.read()).status, "waiting");
      // The live child session still owns unsettled background work: expire as a notice.
      yield* h.tick(DAY + 1);
      assert.equal((yield* h.read()).status, "delivered");
      assert.include(h.sent[0]!.message.text, "Delegated task notice (expired).");
      assert.notInclude(h.sent[0]!.message.text, "Result Result");
    }).pipe(Effect.provide(layer)),
);

it.effect("T16 returns a nested child's output after its own delegation wake", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    // The child delegated a grandchild and ended its turn ("I delegated").
    const grandchild = completionFixture({
      childThreadId: ThreadId.make("grandchild"),
      initialMessageId: MessageId.make("grandchild-initial"),
      parentThreadId: ThreadId.make("child"),
      proposalId: AgentControlProposalId.make("nested-proposal"),
      nextCheckAt: at(DAY * 30),
    });
    yield* h.repo.insert(grandchild);
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "waiting");
    assert.include((yield* h.read()).detail, "own delegated work");
    // The grandchild's wake was delivered to the child and is running there.
    const stored = (yield* h.read("grandchild"))!;
    yield* h.repo.save(stored, { ...stored, status: "delivered" });
    yield* h.sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, assistant_message_id, state, requested_at, checkpoint_files_json)
      VALUES ('child', 'child-wake-turn', 'delegation-result:grandchild', 'child-final', 'completed', ${now}, '[]')`;
    yield* h.sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
      VALUES ('child-final', 'child', 'child-wake-turn', 'assistant', 'Final child answer', 0, ${now}, ${now})`;
    h.setChild(shell("child", "child-wake-turn", "child-runtime"));
    yield* h.tick(3);
    assert.equal(h.sent.length, 0);
    yield* h.repo.observe({
      childThreadId: ThreadId.make("child"),
      runtimeSessionId: RuntimeSessionId.make("child-runtime"),
      observationEpoch: "process-1",
      backgroundPending: false,
      terminal: { turnId: TurnId.make("child-wake-turn"), state: "completed" },
    });
    assert.equal((yield* h.read()).delegationWakeTurns, 1);
    yield* h.tick(6);
    assert.equal((yield* h.read()).status, "delivered");
    assert.include(h.sent[0]!.message.text, "after 1 delegation update(s)");
    assert.include(h.sent[0]!.message.text, "Final child answer");
    assert.notInclude(h.sent[0]!.message.text, "Result Result");
  }).pipe(Effect.provide(layer)),
);

// ── review regressions ───────────────────────────────────────────────────

const RESULT_CAPTURE = {
  kind: "result",
  outcome: "completed",
  capturedAt: now,
  section: "Captured section",
} as const;

it.effect("T6g counts a stop of the delegating turn pressed before the child existed", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    // The delegating turn starts, the user stops it while the (approval-gated) request is
    // pending, and only then is the child created.
    yield* h.appendEvent({
      stream: "parent",
      type: "thread.turn-start-requested",
      commandId: "web:send",
      payload: { messageId: "parent-initial" },
    });
    yield* h.appendEvent({
      stream: "parent",
      type: "thread.turn-interrupt-requested",
      commandId: "web:stop",
    });
    yield* h.appendEvent({
      stream: "child",
      type: "thread.created",
      commandId: "agent-control:create",
    });
    yield* h.ack();
    yield* h.tick(3);
    const record = yield* h.read();
    assert.equal(record.status, "cancelled");
    assert.include(record.detail, "You stopped the delegating chat");
    // The persisted scan bound is the delegating turn's own start, not the child's first event.
    assert.equal(record.sinceSequence, 1);
    assert.equal(h.sent.length, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("T6h finds a stop of a wake behind more than fifty unrelated stops", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    for (let index = 0; index < 60; index += 1) {
      yield* h.appendEvent({
        stream: "parent",
        type: "thread.turn-start-requested",
        commandId: "web:send",
        payload: { messageId: `unrelated-${index}` },
      });
      yield* h.appendEvent({
        stream: "parent",
        type: "thread.turn-interrupt-requested",
        commandId: "web:stop",
      });
    }
    yield* h.appendEvent({
      stream: "parent",
      type: "thread.turn-start-requested",
      commandId: "delegation-return:earlier-sibling",
      payload: { messageId: "delegation-result:earlier-sibling" },
    });
    yield* h.appendEvent({
      stream: "parent",
      type: "thread.turn-interrupt-requested",
      commandId: "web:stop",
    });
    yield* h.ack();
    yield* h.tick(3);
    assert.equal((yield* h.read()).status, "cancelled");
    assert.equal(h.sent.length, 0);
  }).pipe(Effect.provide(layer)),
);

/** Leave `rows` claimed into one batch whose apply never happened (a crash before it). */
const claimLost = (
  h: Effect.Success<ReturnType<typeof setup>>,
  parent: OrchestrationThreadShell,
  rows: ReadonlyArray<CompletionReturnRecord>,
  dispatchedAt: string,
  cold: boolean,
) =>
  Effect.gen(function* () {
    const anchor = rows.map((row) => row.childThreadId).toSorted()[0]!;
    const command = buildDelegationReturnCommand({
      parent,
      latestUserMessageId: null,
      sections: rows.map(() => RESULT_CAPTURE.section),
      anchorChildThreadId: anchor,
      attempt: 0,
      now: dispatchedAt,
    });
    for (const row of rows) {
      const claimed: CompletionReturnRecord = {
        ...row,
        status: "dispatching",
        capture: RESULT_CAPTURE,
        command: row.childThreadId === anchor ? command : null,
        batch: {
          commandId: command.commandId,
          messageId: command.message.messageId,
          anchorChildThreadId: anchor,
          childThreadIds: rows.map((member) => member.childThreadId),
          attempt: 0,
          replays: 0,
          dispatchedAt,
          cold,
        },
      };
      const stored = yield* h.repo.get(row.childThreadId);
      if (stored) yield* h.repo.save(stored, claimed);
      else yield* h.repo.insert(claimed);
    }
    return command;
  });

it.effect("T10 replays count against the cold budget and start the grace at the replay", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    const lost: Array<{ readonly commandId: CommandId }> = [];
    // One more cold batch than the budget (four) allows.
    const parents = ["p1", "p2", "p3", "p4", "p5"];
    for (const parent of parents) {
      h.shells.set(parent, shell(parent, `${parent}-turn`, null));
      const row = completionFixture({
        childThreadId: ThreadId.make(`${parent}-child`),
        initialMessageId: MessageId.make(`${parent}-child-initial`),
        parentThreadId: ThreadId.make(parent),
      });
      lost.push(yield* claimLost(h, h.shells.get(parent)!, [row], at(-300), true));
    }
    // A restarted worker finds every cold batch without receipts.
    const restarted = yield* h.makeWorker;
    yield* restarted.scan(at(0));
    assert.deepStrictEqual(
      h.sent.map((command) => command.commandId),
      lost.slice(0, 4).map((entry) => entry.commandId),
    );
    assert.include((yield* h.read("p5-child")).detail, "another chat's session");
    // The slots' grace runs from the replay, not from the original claim 300 s earlier.
    yield* restarted.scan(at(3));
    assert.equal(h.sent.length, 4);
    yield* restarted.scan(at(121));
    assert.deepStrictEqual(
      h.sent.map((command) => command.commandId),
      lost.map((entry) => entry.commandId),
    );
    assert.equal((yield* h.read("p5-child")).status, "delivered");
  }).pipe(Effect.provide(layer)),
);

it.effect("T10 never replays a claimed wake the user stopped meanwhile", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* claimLost(h, h.shells.get("parent")!, [yield* h.read()], at(0), false);
    yield* h.appendEvent({
      stream: "parent",
      type: "thread.turn-start-requested",
      commandId: "web:send",
      payload: { messageId: "parent-initial" },
    });
    yield* h.appendEvent({
      stream: "parent",
      type: "thread.turn-interrupt-requested",
      commandId: "web:stop",
    });
    const restarted = yield* h.makeWorker;
    yield* restarted.scan(at(3));
    assert.equal((yield* h.read()).status, "cancelled");
    assert.include((yield* h.read()).detail, "You stopped the delegating chat");
    assert.equal(h.sent.length, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "T10 releases an out-of-scope claimed wake to the scope hold instead of replaying it",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* claimLost(h, h.shells.get("parent")!, [yield* h.read()], at(0), false);
      h.setParent({
        ...shell("parent", "parent-turn", "parent-runtime"),
        runtimeMode: "full-access",
      });
      const restarted = yield* h.makeWorker;
      yield* restarted.scan(at(3));
      assert.equal((yield* h.read()).status, "ready");
      assert.equal(h.sent.length, 0);
      yield* restarted.scan(at(6));
      assert.include((yield* h.read()).detail, "permissions or workspace changed");
      h.setParent(shell("parent", "parent-turn", "parent-runtime"));
      yield* restarted.scan(at(9));
      assert.equal((yield* h.read()).status, "delivered");
      assert.equal(h.sent.length, 1);
    }).pipe(Effect.provide(layer)),
);

it.effect("T11 blocks only the rows that were themselves rejected five times", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.addChild("child-2");
    const veteran = yield* h.read();
    yield* h.repo.save(veteran, {
      ...veteran,
      status: "ready",
      capture: RESULT_CAPTURE,
      deliveryAttempts: 4,
      rejections: 4,
    });
    const fresh = yield* h.read("child-2");
    yield* h.repo.save(fresh, { ...fresh, status: "ready", capture: RESULT_CAPTURE });
    h.applyMode("reject");
    yield* h.tick(0);
    assert.equal(h.sent[0]!.commandId, "delegation-return:child:4");
    assert.equal((yield* h.read()).status, "blocked");
    const survivor = yield* h.read("child-2");
    assert.equal(survivor.status, "ready");
    assert.equal(survivor.rejections, 1);
    assert.equal(survivor.deliveryAttempts, 5);
    h.applyMode("accept");
    yield* h.tick(3);
    assert.equal(h.sent[1]!.commandId, "delegation-return:child-2:5");
    assert.equal((yield* h.read("child-2")).status, "delivered");
  }).pipe(Effect.provide(layer)),
);

/** The child delegated a grandchild whose result was already delivered to it in a wake. */
const deliveredOwnWake = (h: Effect.Success<ReturnType<typeof setup>>) =>
  h.repo.insert(
    completionFixture({
      childThreadId: ThreadId.make("grandchild"),
      initialMessageId: MessageId.make("grandchild-initial"),
      parentThreadId: ThreadId.make("child"),
      proposalId: AgentControlProposalId.make("nested-proposal"),
      status: "delivered",
      capture: RESULT_CAPTURE,
      batch: {
        commandId: CommandId.make("delegation-return:grandchild"),
        messageId: MessageId.make("delegation-result:grandchild"),
        anchorChildThreadId: ThreadId.make("grandchild"),
        childThreadIds: [ThreadId.make("grandchild")],
        attempt: 0,
        replays: 0,
        dispatchedAt: now,
        cold: false,
      },
    }),
  );

it.effect("T16 sends a stopped notice when the child's own wake ended at a restart", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    yield* deliveredOwnWake(h);
    // Startup reconciliation interrupted the child's wake turn; ingestion never observed it.
    yield* h.sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, state, requested_at, checkpoint_files_json)
      VALUES ('child', 'child-wake-turn', 'delegation-result:grandchild', 'interrupted', ${now}, '[]')`;
    h.setChild(
      withSession(shell("child", "child-wake-turn", "child-runtime"), { status: "error" }),
    );
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "waiting");
    assert.include((yield* h.read()).detail, "own delegated work");
    h.live.delete("child");
    yield* h.tick(3);
    assert.equal((yield* h.read()).status, "delivered");
    assert.include(h.sent[0]!.message.text, "Delegated task notice (stopped).");
    assert.notInclude(h.sent[0]!.message.text, "Result Result");
  }).pipe(Effect.provide(layer)),
);

it.effect("T16 sends a stopped notice when the child's own wake failed to start", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    yield* deliveredOwnWake(h);
    yield* h.sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, state, requested_at, checkpoint_files_json)
      VALUES ('child', NULL, 'delegation-result:grandchild', 'pending', ${now}, '[]')`;
    yield* h.appendStartFailure("child", "delegation-result:grandchild");
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "delivered");
    assert.include(h.sent[0]!.message.text, "Delegated task notice (stopped).");
    // Never the child's "I delegated" output from before its wake.
    assert.notInclude(h.sent[0]!.message.text, "Result Result");
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "T16 stops waiting for an earlier process's own wake that never bound after the grace",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* h.ack();
      yield* deliveredOwnWake(h);
      // Accepted by an earlier process (not this worker), whose reactor work that would start
      // it died with it.
      yield* h.sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, state, requested_at, checkpoint_files_json)
      VALUES ('child', NULL, 'delegation-result:grandchild', 'pending', ${now}, '[]')`;
      yield* h.tick(0);
      yield* h.tick(121);
      // A live child session may still be starting the wake.
      assert.equal((yield* h.read()).status, "waiting");
      assert.include((yield* h.read()).detail, "own delegated work");
      h.live.delete("child");
      yield* h.tick(124);
      assert.equal((yield* h.read()).status, "delivered");
      assert.include(h.sent[0]!.message.text, "Delegated task notice (stopped).");
    }).pipe(Effect.provide(layer)),
);

it.effect("T16 sends an advanced notice for a follow-up hidden behind the child's own wake", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    const grandchild = completionFixture({
      childThreadId: ThreadId.make("grandchild"),
      initialMessageId: MessageId.make("grandchild-initial"),
      parentThreadId: ThreadId.make("child"),
      proposalId: AgentControlProposalId.make("nested-proposal"),
      nextCheckAt: at(DAY * 30),
    });
    yield* h.repo.insert(grandchild);
    yield* h.tick(0);
    assert.include((yield* h.read()).detail, "own delegated work");
    // Someone sends the child a follow-up; then the grandchild's wake runs after it.
    yield* h.sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, state, requested_at, checkpoint_files_json)
      VALUES ('child', 'follow-up-turn', 'user-follow-up', 'completed', ${now}, '[]')`;
    const stored = yield* h.read("grandchild");
    yield* h.repo.save(stored, { ...stored, status: "delivered" });
    yield* h.sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, assistant_message_id, state, requested_at, checkpoint_files_json)
      VALUES ('child', 'child-wake-turn', 'delegation-result:grandchild', 'child-final', 'completed', ${now}, '[]')`;
    yield* h.sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
      VALUES ('child-final', 'child', 'child-wake-turn', 'assistant', 'Final child answer', 0, ${now}, ${now})`;
    h.setChild(shell("child", "child-wake-turn", "child-runtime"));
    yield* h.repo.observe({
      childThreadId: ThreadId.make("child"),
      runtimeSessionId: RuntimeSessionId.make("child-runtime"),
      observationEpoch: "process-1",
      backgroundPending: false,
      terminal: { turnId: TurnId.make("child-wake-turn"), state: "completed" },
    });
    assert.equal((yield* h.read()).settled?.turnId, "child-turn");
    yield* h.tick(3);
    assert.equal((yield* h.read()).status, "delivered");
    assert.include(h.sent[0]!.message.text, "Delegated task notice (advanced).");
    assert.notInclude(h.sent[0]!.message.text, "Final child answer");
  }).pipe(Effect.provide(layer)),
);

/**
 * The child's own wake W1 was cut off by a restart (interrupted, no live session), while one
 * of its own returns (grandchild-2) is still outstanding. That return is captured and
 * delivered to the child by this worker as wake W2, which stays unbound past the grace.
 */
const restartedNestedChild = (h: Effect.Success<ReturnType<typeof setup>>) =>
  Effect.gen(function* () {
    yield* h.ack();
    yield* deliveredOwnWake(h);
    yield* h.sql`INSERT INTO projection_turns (thread_id, turn_id, pending_message_id, state, requested_at, checkpoint_files_json)
      VALUES ('child', 'child-wake-turn', 'delegation-result:grandchild', 'interrupted', ${now}, '[]')`;
    yield* h.proposals.insert({
      proposal: proposalFor("nested-proposal-2", "child"),
      principalScope: AgentControlPrincipalScope.make("fixture"),
    });
    yield* h.addChild("grandchild-2", {
      parent: "child",
      record: { proposalId: AgentControlProposalId.make("nested-proposal-2") },
    });
    h.setChild(
      withSession(shell("child", "child-wake-turn", "child-runtime"), { status: "error" }),
    );
    h.live.delete("child");
    yield* h.tick(0);
    // grandchild-2's return will wake the child again: not stopped.
    assert.equal((yield* h.read()).status, "waiting");
    assert.include((yield* h.read()).detail, "own delegated work");
    assert.equal(h.sent.length, 0);
    h.modelPendingRow();
    yield* h.ack("completed", false, "process-1", "grandchild-2");
    yield* h.tick(3);
    assert.equal((yield* h.read("grandchild-2")).status, "delivered");
    assert.equal(h.sent.length, 1);
    const ownWake = h.sent[0]!;
    assert.equal(ownWake.threadId, "child");
    // W2 is delivered but not bound; the shell still shows the interrupted W1.
    yield* h.tick(6);
    assert.equal((yield* h.read()).status, "waiting");
    // This process applied W2: its start may be slow, never orphaned by a timer.
    yield* h.tick(6 + 300);
    assert.equal((yield* h.read()).status, "waiting");
    assert.include((yield* h.read()).detail, "own delegated work");
    assert.equal(h.sent.length, 1);
    return ownWake;
  });

it.effect("T16 waits for a restarted child's own returns, then returns its final answer", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    const ownWake = yield* restartedNestedChild(h);
    yield* h.sql`UPDATE projection_turns SET turn_id = 'child-wake-2', assistant_message_id = 'child-final', state = 'completed'
      WHERE thread_id = 'child' AND pending_message_id = ${ownWake.message.messageId}`;
    yield* h.sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
      VALUES ('child-final', 'child', 'child-wake-2', 'assistant', 'Final child answer', 0, ${now}, ${now})`;
    h.setChild(shell("child", "child-wake-2", "child-runtime"));
    h.live.set("child", "child-runtime");
    yield* h.repo.observe({
      childThreadId: ThreadId.make("child"),
      runtimeSessionId: RuntimeSessionId.make("child-runtime"),
      observationEpoch: "process-2",
      backgroundPending: false,
      terminal: { turnId: TurnId.make("child-wake-2"), state: "completed" },
    });
    yield* h.tick(400);
    assert.equal((yield* h.read()).status, "delivered");
    assert.equal(h.sent.length, 2);
    assert.equal(h.sent[1]!.threadId, "parent");
    assert.include(h.sent[1]!.message.text, "after 1 delegation update(s)");
    assert.include(h.sent[1]!.message.text, "Final child answer");
    assert.notInclude(h.sent[1]!.message.text, "Delegated task notice");
  }).pipe(Effect.provide(layer)),
);

it.effect("T16 stops waiting for an own wake an earlier process applied and never started", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* restartedNestedChild(h);
    // Another restart: W2's reactor work died with the process that applied it.
    const restarted = yield* h.makeWorker;
    yield* restarted.scan(at(400));
    assert.equal((yield* h.read()).status, "waiting");
    yield* restarted.scan(at(521));
    assert.equal((yield* h.read()).status, "delivered");
    assert.equal(h.sent.length, 2);
    assert.equal(h.sent[1]!.threadId, "parent");
    assert.include(h.sent[1]!.message.text, "Delegated task notice (stopped).");
    assert.notInclude(h.sent[1]!.message.text, "Result Result");
  }).pipe(Effect.provide(layer)),
);

// ── kept invariants ──────────────────────────────────────────────────────

it.effect(
  "keeps initial message ownership immutable on repeated insert and rejects stale writers",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      const first = yield* h.read();
      yield* h.repo.insert({ ...first, initialMessageId: MessageId.make("another-run") });
      yield* h.ack();
      assert.isFalse(yield* h.repo.save(first, { ...first, status: "cancelled" }));
      assert.equal((yield* h.read()).initialMessageId, first.initialMessageId);
      const hostile = '\\"\n\u0000'.repeat(9000);
      assert.isBelow(renderCompletionReturn(yield* h.read(), hostile).length, 50000);
    }).pipe(Effect.provide(layer)),
);

it.effect("quarantines one malformed row without starving valid due returns", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.sql`INSERT INTO agent_control_completion_returns (child_thread_id, proposal_id, status, revision, next_check_at, record_json)
    VALUES ('broken', 'broken-proposal', 'waiting', 0, '2000-01-01T00:00:00.000Z', '{bad json')`;
    yield* h.ack();
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "delivered");
    const rows = yield* h.sql<{
      status: string;
    }>`SELECT status FROM agent_control_completion_returns WHERE child_thread_id = 'broken'`;
    assert.equal(rows[0]?.status, "failed");
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "selects the canonical final assistant message even when IDs and timestamps would choose commentary",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* h.sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
    VALUES ('zz-commentary', 'child', 'child-turn', 'assistant', 'wrong commentary', 0, ${now}, ${now})`;
      const output = yield* h.repo.output(ThreadId.make("child"), TurnId.make("child-turn"));
      assert.isTrue(output.text.startsWith("Result "));
      yield* h.sql`UPDATE projection_thread_messages SET is_streaming = 1 WHERE message_id = 'zz-commentary'`;
      yield* h.ack();
      yield* h.tick(0);
      assert.equal((yield* h.read()).status, "waiting");
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "returns the child's reply, not blank, when its turn is keyed on a page it published",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      const child = ThreadId.make("child");
      const turn = TurnId.make("child-turn");
      // The turn's message is the page ryco_html_render published: blank text carrying it.
      const page = JSON.stringify([
        {
          type: "file",
          id: "child-page",
          name: "Chart.html",
          mimeType: "text/html",
          sizeBytes: 100,
          htmlRender: { title: "Revenue chart", height: 400 },
        },
      ]);
      yield* h.sql`UPDATE projection_thread_messages SET text = ' ', attachments_json = ${page}, created_at = ${at(2)}
        WHERE message_id = 'child-answer'`;
      yield* h.sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at)
        VALUES ('child-narration', 'child', 'child-turn', 'assistant', 'Revenue grew 40%.', 0, ${at(1)}, ${at(1)})`;
      assert.deepEqual(yield* h.repo.output(child, turn), {
        text: "Revenue grew 40%.",
        messageId: MessageId.make("child-narration"),
        streaming: 0,
      });
      yield* h.ack();
      yield* h.tick(0);
      assert.equal((yield* h.read()).status, "delivered");
      assert.include(h.sent[0]!.message.text, '"summary":"Revenue grew 40%."');

      // A turn that only published pages and files names them instead.
      yield* h.sql`DELETE FROM projection_thread_messages WHERE message_id = 'child-narration'`;
      const file = JSON.stringify([
        { type: "file", id: "child-file", name: "data.csv", mimeType: "text/csv", sizeBytes: 9 },
      ]);
      yield* h.sql`INSERT INTO projection_thread_messages (message_id, thread_id, turn_id, role, text, attachments_json, is_streaming, created_at, updated_at)
        VALUES ('child-file', 'child', 'child-turn', 'assistant', ' ', ${file}, 0, ${at(3)}, ${at(3)})`;
      assert.deepEqual(yield* h.repo.output(child, turn), {
        text: "[Published HTML page: Revenue chart]\n[Attached file: data.csv]",
        messageId: null,
        streaming: 0,
      });
    }).pipe(Effect.provide(layer)),
);

it.effect("requires completed original dispatch and its exact recorded return authority", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    yield* h.sql`UPDATE agent_control_proposals SET status = 'executing' WHERE proposal_id = 'delegation-proposal'`;
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "waiting");
    yield* h.sql`UPDATE agent_control_proposals SET status = 'completed', principal_json = json_set(principal_json, '$.turnId', 'another-origin')
    WHERE proposal_id = 'delegation-proposal'`;
    yield* h.tick(3);
    assert.equal((yield* h.read()).status, "blocked");
    assert.equal(h.sent.length, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect("blocks a child whose project scope changed", () =>
  Effect.gen(function* () {
    const h = yield* setup();
    yield* h.ack();
    h.setChild({ ...shell("child", "child-turn", "child-runtime"), projectId: "other" as never });
    yield* h.tick(0);
    assert.equal((yield* h.read()).status, "blocked");
    assert.equal(h.sent.length, 0);
  }).pipe(Effect.provide(layer)),
);

it.effect(
  "T14 never re-sends a wake whose start a restart cancelled; a held sibling gets its own",
  () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* h.addChild("child-2");
      h.modelPendingRow();
      yield* h.ack();
      yield* h.tick(0);
      assert.equal(h.sent.length, 1);
      yield* h.ack("completed", false, "p", "child-2");
      yield* h.tick(3);
      assert.equal((yield* h.read("child-2")).status, "ready");
      // Restart recovery cancels the wake's start: its visible failure removes the
      // pending row (provider-effect-outbox), exactly like a failed start.
      const cancelled = h.sent[0]!;
      yield* h.appendStartFailure("parent", cancelled.message.messageId);
      yield* h.sql`DELETE FROM projection_turns
      WHERE thread_id = 'parent' AND turn_id IS NULL AND pending_message_id = ${cancelled.message.messageId}`;
      const restarted = yield* h.makeWorker;
      yield* restarted.scan(at(6));
      yield* restarted.scan(at(200));
      assert.equal((yield* h.read()).status, "delivered");
      assert.equal((yield* h.read("child-2")).status, "delivered");
      assert.deepStrictEqual(
        h.sent.map((command) => command.commandId),
        [cancelled.commandId, CommandId.make("delegation-return:child-2")],
      );
      assert.include(h.sent[1]!.message.text, "[1/1]");
    }).pipe(Effect.provide(layer)),
);

// ── scan scheduling ──────────────────────────────────────────────────────

interface ScanLoopHandle {
  /** Notifies the loop's subscribers, as a ledger write does. */
  readonly signal: () => void;
  /** When the earliest pending row is due, in virtual milliseconds; null when none is pending. */
  readonly setDueAtMs: (dueAtMs: number | null) => void;
}

/** The scan loop on a virtual clock, over a ledger whose pending rows the test controls. */
const startScanLoop = (
  options: {
    readonly dueAtMs?: number;
    /** The first scans fail. */
    readonly failedScans?: number;
    /** What each scan does to the ledger, given its number (from 1). */
    readonly onScan?: (scan: number, handle: ScanLoopHandle) => void;
  } = {},
) =>
  Effect.gen(function* () {
    const scanTimes: number[] = [];
    const listeners = new Set<() => void>();
    let dueAtMs: number | null = options.dueAtMs ?? null;
    let failedScans = options.failedScans ?? 0;
    const handle: ScanLoopHandle = {
      signal: () => {
        for (const listener of listeners) listener();
      },
      setDueAtMs: (value) => {
        dueAtMs = value;
      },
    };
    const scan = Effect.gen(function* () {
      scanTimes.push(yield* Clock.currentTimeMillis);
      options.onScan?.(scanTimes.length, handle);
      if (failedScans > 0) {
        failedScans -= 1;
        return yield* Effect.fail(new Error("fixture scan failure"));
      }
    });
    const fiber = yield* runCompletionReturnScans({
      scan,
      repository: {
        earliestPendingCheckAt: () =>
          Effect.sync(() => (dueAtMs === null ? null : new Date(dueAtMs).toISOString())),
        subscribeChanges: (listener: () => void) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      },
    }).pipe(Effect.forkChild);
    const settle = Effect.gen(function* () {
      for (let index = 0; index < 10; index += 1) yield* Effect.yieldNow;
    });
    yield* settle;
    return {
      ...handle,
      scanTimes,
      listeners,
      advance: (millis: number) => TestClock.adjust(millis).pipe(Effect.andThen(settle)),
      stop: Fiber.interrupt(fiber),
    };
  });

it.effect("scans once a minute while nothing is pending", () =>
  Effect.gen(function* () {
    const loop = yield* startScanLoop();
    assert.deepStrictEqual(loop.scanTimes, [0]);
    yield* loop.advance(59_000);
    assert.deepStrictEqual(loop.scanTimes, [0]);
    yield* loop.advance(1_000);
    assert.deepStrictEqual(loop.scanTimes, [0, 60_000]);
    yield* loop.advance(120_000);
    assert.deepStrictEqual(loop.scanTimes, [0, 60_000, 120_000, 180_000]);
    assert.equal(loop.listeners.size, 1);
    yield* loop.stop;
    assert.equal(loop.listeners.size, 0);
  }),
);

it.effect("scans again when the earliest pending row is due", () =>
  Effect.gen(function* () {
    const loop = yield* startScanLoop({
      dueAtMs: 5_000,
      // The scan at five seconds settles the row.
      onScan: (scan, handle) => {
        if (scan === 2) handle.setDueAtMs(null);
      },
    });
    yield* loop.advance(4_900);
    assert.deepStrictEqual(loop.scanTimes, [0]);
    yield* loop.advance(100);
    assert.deepStrictEqual(loop.scanTimes, [0, 5_000]);
    yield* loop.advance(59_000);
    assert.deepStrictEqual(loop.scanTimes, [0, 5_000]);
    yield* loop.advance(1_000);
    assert.deepStrictEqual(loop.scanTimes, [0, 5_000, 65_000]);
    yield* loop.stop;
  }),
);

it.effect("never rescans an overdue row faster than every two seconds", () =>
  Effect.gen(function* () {
    // As a row that every scan holds again looks: due before the scan that just ran.
    const loop = yield* startScanLoop({ dueAtMs: -30_000 });
    yield* loop.advance(6_000);
    assert.deepStrictEqual(loop.scanTimes, [0, 2_000, 4_000, 6_000]);
    yield* loop.stop;
  }),
);

it.effect("looks at a row that is due in a long while once a minute", () =>
  Effect.gen(function* () {
    const loop = yield* startScanLoop({ dueAtMs: 600_000 });
    yield* loop.advance(180_000);
    assert.deepStrictEqual(loop.scanTimes, [0, 60_000, 120_000, 180_000]);
    yield* loop.stop;
  }),
);

it.effect("scans at once when the ledger changes, then returns to its pause", () =>
  Effect.gen(function* () {
    const loop = yield* startScanLoop();
    yield* loop.advance(10_000);
    assert.deepStrictEqual(loop.scanTimes, [0]);
    loop.signal();
    yield* loop.advance(0);
    assert.deepStrictEqual(loop.scanTimes, [0, 10_000]);
    // The pause restarts from the scan the change caused.
    yield* loop.advance(59_000);
    assert.deepStrictEqual(loop.scanTimes, [0, 10_000]);
    yield* loop.advance(1_000);
    assert.deepStrictEqual(loop.scanTimes, [0, 10_000, 70_000]);
    yield* loop.stop;
  }),
);

it.effect("does not scan again for the writes its own scan made", () =>
  Effect.gen(function* () {
    // Every scan holds a row, which writes the ledger.
    const loop = yield* startScanLoop({
      dueAtMs: 0,
      onScan: (_scan, handle) => handle.signal(),
    });
    yield* loop.advance(7_000);
    assert.deepStrictEqual(loop.scanTimes, [0, 2_000, 4_000, 6_000]);
    yield* loop.stop;
  }),
);

it.effect("logs a failed scan and retries after the short pause", () => {
  const lines: Array<{ level: string; message: ReadonlyArray<unknown> }> = [];
  const logs = Logger.layer([
    Logger.make((options) => {
      lines.push({
        level: options.logLevel,
        message: Array.isArray(options.message) ? options.message : [options.message],
      });
    }),
  ]);
  return Effect.gen(function* () {
    const loop = yield* startScanLoop({ failedScans: 2 });
    yield* loop.advance(4_000);
    assert.deepStrictEqual(loop.scanTimes, [0, 2_000, 4_000]);
    assert.deepStrictEqual(lines, [
      { level: "Warn", message: ["Completion return recovery will retry."] },
      { level: "Warn", message: ["Completion return recovery will retry."] },
    ]);
    // The third scan succeeded: back to the idle pause.
    yield* loop.advance(59_000);
    assert.deepStrictEqual(loop.scanTimes, [0, 2_000, 4_000]);
    yield* loop.advance(1_000);
    assert.deepStrictEqual(loop.scanTimes, [0, 2_000, 4_000, 64_000]);
    yield* loop.stop;
  }).pipe(Effect.provide(logs));
});

describe("stall notices", () => {
  /** The child's initial turn is bound and running on its live session. */
  const running = (overrides: Partial<OrchestrationThreadShell> = {}) =>
    withSession(shell("child", "child-turn", "child-runtime", overrides), {
      status: "running",
      activeTurnId: TurnId.make("child-turn"),
    });
  const stallWakes = (sent: ReadonlyArray<DelegationWakeCommand>) =>
    sent.filter((command) => command.commandId.includes(":stall:"));

  it.effect("tells the delegating chat once that a task never started, and keeps waiting", () =>
    Effect.gen(function* () {
      const h = yield* setup();
      // Its first message went out, but no turn took it.
      yield* h.sql`DELETE FROM projection_turns WHERE thread_id = 'child'`;
      yield* h.tick(179);
      assert.lengthOf(h.sent, 0);
      yield* h.tick(181);
      assert.lengthOf(h.sent, 1);
      const wake = h.sent[0]!;
      assert.equal(wake.commandId, "delegation-return:child:stall:1");
      assert.equal(wake.message.messageId, "delegation-result:child:stall:1");
      assert.include(wake.message.text, "need attention. It is still running");
      assert.include(wake.message.text, "Delegated task notice (never-started).");
      assert.include(wake.message.text, "has not started a turn 3 minutes after");
      const row = yield* h.read();
      assert.equal(row.status, "waiting");
      assert.deepEqual(row.stallNotice, {
        count: 1,
        current: { kind: "never-started", since: at(0), state: "sent" },
      });
      // One notice per episode.
      yield* h.tick(600);
      assert.lengthOf(h.sent, 1);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("waits for an idle chat, and notices each new wait on the person once", () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* h.sql`UPDATE projection_turns SET state = 'running' WHERE thread_id = 'child'`;
      h.setChild(running({ hasPendingApprovals: true }));
      yield* h.tick(10);
      yield* h.tick(309);
      assert.lengthOf(h.sent, 0);
      // Past five minutes, but the delegating chat is busy: the notice waits for it.
      h.setParent(
        withSession(shell("parent", "parent-turn", "parent-runtime"), {
          status: "running",
          activeTurnId: TurnId.make("parent-turn"),
        }),
      );
      yield* h.tick(311);
      assert.lengthOf(h.sent, 0);
      assert.equal((yield* h.read()).stallNotice?.current?.state, "pending");
      h.setParent(shell("parent", "parent-turn", "parent-runtime"));
      yield* h.tick(320);
      assert.lengthOf(stallWakes(h.sent), 1);
      assert.include(h.sent[0]!.message.text, "Delegated task notice (waiting-on-you).");
      assert.include(h.sent[0]!.message.text, "Ryco never answers for them");

      // The person answered: the episode ends. A later wait is a new episode.
      h.setChild(running());
      yield* h.tick(330);
      assert.deepEqual((yield* h.read()).stallNotice, { count: 1, current: null });
      h.setChild(running({ hasPendingUserInput: true }));
      yield* h.tick(400);
      yield* h.tick(701);
      assert.deepEqual(
        stallWakes(h.sent).map((command) => command.commandId),
        ["delegation-return:child:stall:1", "delegation-return:child:stall:2"],
      );
      assert.equal((yield* h.read()).status, "waiting");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("notices a task whose provider went quiet, until it moves again", () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* h.sql`UPDATE projection_turns SET state = 'running' WHERE thread_id = 'child'`;
      h.setChild(running());
      yield* h.tick(10);
      assert.lengthOf(h.sent, 0);
      yield* h.sql`INSERT INTO projection_thread_activities (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
        VALUES ('quiet-1', 'child', 'child-turn', 'info', 'provider.turn.unresponsive', 'Provider is quiet',
          ${JSON.stringify({ lastActivityAt: at(0) })}, 5, ${at(900)})`;
      yield* h.tick(901);
      assert.lengthOf(h.sent, 1);
      assert.include(h.sent[0]!.message.text, "Delegated task notice (silent).");
      assert.include(h.sent[0]!.message.text, "silent for 15 minutes");
      yield* h.sql`INSERT INTO projection_thread_activities (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
        VALUES ('tool-1', 'child', 'child-turn', 'info', 'tool.started', 'Tool', '{}', 6, ${at(950)})`;
      yield* h.tick(951);
      assert.deepEqual((yield* h.read()).stallNotice, { count: 1, current: null });
    }).pipe(Effect.provide(layer)),
  );

  it.effect("reaches a delegating chat whose session ended, through the cold-start budget", () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* h.sql`DELETE FROM projection_turns WHERE thread_id = 'child'`;
      // The person went away: the delegating chat's session was reaped.
      h.live.delete("parent");
      yield* h.tick(181);
      assert.deepEqual(
        stallWakes(h.sent).map((command) => command.commandId),
        ["delegation-return:child:stall:1"],
      );
      assert.equal((yield* h.read()).stallNotice?.current?.state, "sent");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("never wakes a chat whose delegating turn the person reverted away", () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* h.appendEvent({
        stream: "parent",
        type: "thread.turn-start-requested",
        commandId: "web:send",
        payload: { messageId: "parent-initial" },
      });
      yield* h.appendEvent({
        stream: "parent",
        type: "thread.reverted",
        commandId: "server:checkpoint-revert",
        actor: "server",
        payload: { turnCount: 0, droppedTurnIds: ["parent-turn"] },
      });
      yield* h.sql`DELETE FROM projection_turns WHERE thread_id = 'child'`;
      yield* h.tick(181);
      assert.lengthOf(stallWakes(h.sent), 0);
      assert.equal((yield* h.read()).stallNotice?.current?.state, "dropped");
    }).pipe(Effect.provide(layer)),
  );

  it.effect("keeps the chat's other returns when the person stops a notice's turn", () =>
    Effect.gen(function* () {
      const h = yield* setup();
      yield* h.appendEvent({
        stream: "parent",
        type: "thread.turn-start-requested",
        commandId: "delegation-return:child:stall:1",
        occurredAt: at(200),
        payload: { messageId: "delegation-result:child:stall:1" },
      });
      yield* h.appendEvent({
        stream: "parent",
        type: "thread.turn-interrupt-requested",
        commandId: "web:stop",
        occurredAt: at(201),
      });
      yield* h.ack();
      yield* h.tick(210);
      // The task's result still returns: the Stop ended the notice's turn only.
      assert.equal((yield* h.read()).status, "delivered");
    }).pipe(Effect.provide(layer)),
  );
});

describe("a task on a linked node", () => {
  const linkedNode = {
    linkId: NodeLinkId.make("link-0123456789abcdef"),
    environmentId: EnvironmentId.make("env-mac-mini"),
    label: "Mac mini",
  };
  // The task's thread on the Mac mini, read over the link; this node's own copy never counts.
  const linked = () => {
    const state = {
      linked: true,
      failing: false,
      remote: withSession(
        shell("child", "remote-turn", "remote-runtime", {
          latestTurn: { ...shell("child", "remote-turn", null).latestTurn!, state: "running" },
        }),
        { status: "running", activeTurnId: TurnId.make("remote-turn") },
      ),
    };
    const client = {
      "orchestration.getThreadShells": () =>
        state.failing
          ? Effect.fail(new Error("link down"))
          : Effect.succeed({
              snapshotSequence: 1,
              threads: [state.remote],
              remainingThreadIds: [],
            }),
      "orchestration.getThreadWindow": () =>
        Effect.succeed({
          thread: {
            messages: [
              {
                id: "remote-answer",
                role: "assistant",
                text: "Linked result: all tests pass.",
                turnId: "remote-turn",
                streaming: false,
                attachments: [],
              },
            ],
          },
        }),
    };
    // Only the reads a waiting task's check makes.
    const peer = client as unknown as NodeLinkRpcClient;
    const nodeLinks: Pick<NodeLinksShape, "outboundFor" | "withPeer"> = {
      outboundFor: (environmentId) =>
        Effect.succeed(
          state.linked && environmentId === linkedNode.environmentId
            ? {
                linkId: linkedNode.linkId,
                peerEnvironmentId: linkedNode.environmentId,
                peerLabel: linkedNode.label,
                role: "operator",
                agentWrites: "ask",
                createdAt: now,
              }
            : null,
        ),
      withPeer: (_linkId, use) => use(peer),
    };
    return { state, nodeLinks };
  };

  it.effect("reads the task over the link and wakes the parent with its result and node", () =>
    Effect.gen(function* () {
      const { state, nodeLinks } = linked();
      const h = yield* setup({ linkedNode }, { nodeLinks });
      yield* h.tick(0);
      let row = yield* h.read();
      assert.equal(row.status, "waiting");
      assert.equal(row.childTurnId, TurnId.make("remote-turn"));
      assert.include(row.detail, "Mac mini");
      assert.equal(h.sent.length, 0);

      // A failed read holds the row and tries again; it is not the task's end.
      state.failing = true;
      yield* h.tick(6);
      row = yield* h.read();
      assert.equal(row.status, "waiting");
      assert.include(row.detail, "could not be read");

      state.failing = false;
      state.remote = shell("child", "remote-turn", "remote-runtime");
      yield* h.tick(12);
      yield* h.tick(13);
      assert.equal((yield* h.read()).status, "delivered");
      assert.equal(h.sent.length, 1);
      const text = h.sent[0]!.message.text;
      assert.include(text, "Linked result: all tests pass.");
      assert.include(text, 'Node: "Mac mini" (env-mac-mini)');
    }).pipe(Effect.provide(layer)),
  );

  it.effect("stops with a notice once the link is removed", () =>
    Effect.gen(function* () {
      const { state, nodeLinks } = linked();
      const h = yield* setup({ linkedNode }, { nodeLinks });
      state.linked = false;
      yield* h.tick(0);
      assert.equal((yield* h.read()).status, "delivered");
      assert.equal(h.sent.length, 1);
      const text = h.sent[0]!.message.text;
      assert.include(text, "Delegated task notice (stopped).");
      assert.include(text, 'Node: "Mac mini"');
    }).pipe(Effect.provide(layer)),
  );
});
