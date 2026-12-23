import { assert, describe, it } from "@effect/vitest";
import {
  AGENT_CONTROL_CAPABILITIES,
  AGENT_CONTROL_RISK_TAGS,
  AgentControlOperationId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RuntimeSessionId,
  ThreadId,
  TurnId,
  type AgentControlActionPlan,
  type AgentControlCapability,
  type AgentControlLinkedNodeTarget,
  AgentControlOperationState,
  type AgentControlPrincipal,
  type ClientOrchestrationCommand,
  OrchestrationThreadShell,
  OrchestrationGetMessageTextError,
  type OrchestrationGetMessageTextInput,
  type OrchestrationGetMessageTextResult,
} from "@ryco/contracts";
import { NodeLinkId, type NodeLinkOutbound } from "@ryco/contracts/node-links";
import { Effect, Option, Schema, Stream } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";

import type { NodeLinkRpcClient, NodeLinksShape } from "../nodeLinks/NodeLinksService.ts";
import { AgentControlCapabilityDeniedError } from "./Errors.ts";
import { completionFixture } from "./completionReturnTestSupport.ts";
import { renderCompletionReturn } from "./completionReturnMessages.ts";
import { makeDelegatedTaskControl, type DelegatedTaskControlDeps } from "./delegatedTaskControl.ts";
import { judgeLinkedChild, observeLinkedChild } from "./linkedChildReturns.ts";
import {
  linkedNodeIds,
  MissingLinkedTurnApprovalError,
  runLinkedNodeAction,
} from "./linkedNodeExecution.ts";
import type { LinkedNodeOrigin } from "./linkedNodeValidation.ts";
import {
  isLinkedNodeCall,
  linkedNodeTargetOf,
  linkedNodeTargetProblem,
  resolveLinkedNode,
  withoutLinkedNodeArgument,
} from "./linkedNodes.ts";
import { makeLinkedNodeToolCall } from "./Mcp/linkedNodeTools.ts";
import { ToolFailure } from "./Mcp/toolFailure.ts";
import {
  agentControlPromptSummaryForPlan,
  agentControlRiskTagsForPlan,
} from "./proposalPresentation.ts";
import { isRoutineAgentControlAction } from "./routineActions.ts";
import type { AgentControlSessionRecord } from "./Services/AgentControlSessionRegistry.ts";

const now = "2026-12-12T08:00:00.000Z";

const link = (overrides: Partial<NodeLinkOutbound> = {}): NodeLinkOutbound => ({
  linkId: NodeLinkId.make("link-0123456789abcdef"),
  peerEnvironmentId: EnvironmentId.make("env-mac-mini"),
  peerLabel: "Mac mini",
  role: "operator",
  agentWrites: "ask",
  createdAt: now,
  ...overrides,
});

const target = (overrides: Partial<NodeLinkOutbound> = {}): AgentControlLinkedNodeTarget =>
  linkedNodeTargetOf(link(overrides));

const principal: AgentControlPrincipal = {
  kind: "provider-session",
  threadId: ThreadId.make("thread-caller"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  runtimeSessionId: RuntimeSessionId.make("runtime-caller"),
  turnId: TurnId.make("turn-caller"),
  originProjectId: ProjectId.make("project-here"),
  originRuntimeMode: "full-access",
  originEnvMode: "local",
  targetSnapshots: [],
} as AgentControlPrincipal;

const entry: Extract<AgentControlActionPlan, { kind: "createThreads" }>["entries"][number] = {
  projectId: ProjectId.make("project-there"),
  title: "Run the suite",
  prompt: "Run the tests and report.",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  runtimeMode: "auto-accept-edits",
  envMode: "worktree",
  returnToOrigin: true,
};

const decodeShell = Schema.decodeUnknownSync(OrchestrationThreadShell);
const baseSession = {
  threadId: "thread-there",
  status: "idle",
  providerName: "codex",
  providerInstanceId: "codex",
  runtimeMode: "approval-required",
  activeTurnId: null,
  lastError: null,
  updatedAt: now,
};
/** The target's thread; `session` overrides merge into an idle session. */
const shell = (
  overrides: { readonly session?: Record<string, unknown> | null } & Record<string, unknown> = {},
) =>
  decodeShell({
    id: "thread-there",
    projectId: "project-there",
    title: "There",
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    tokenMode: "balanced",
    branch: null,
    worktreeId: "worktree-1",
    worktreePath: "/work/there",
    latestTurn: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    latestUserMessageAt: now,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...overrides,
    session: overrides.session === null ? null : { ...baseSession, ...overrides.session },
  });

const project = {
  id: "project-there",
  title: "There",
  workspaceRoot: "/work/there",
  createdAt: now,
  updatedAt: now,
};

const reply = {
  id: "message-reply",
  role: "assistant",
  text: "All 12 tests pass.",
  turnId: "turn-there",
  streaming: false,
  attachments: [],
};

/**
 * A fake of the target's RPC client: the reads answer from `threads` (and `messages`,
 * `checkpoints`, `projectKind` when given), dispatches are kept.
 */
const fakeClient = (input: {
  readonly threads: () => ReadonlyArray<OrchestrationThreadShell>;
  readonly onDispatch?: () => void;
  readonly steer?: "rejected" | "uncertain";
  readonly messages?: ReadonlyArray<Record<string, unknown>>;
  readonly checkpoints?: ReadonlyArray<Record<string, unknown>>;
  readonly projectKind?: "chat";
  readonly readMessageText?: (
    request: OrchestrationGetMessageTextInput,
  ) => Effect.Effect<OrchestrationGetMessageTextResult, OrchestrationGetMessageTextError>;
}) => {
  const messages = input.messages ?? [reply];
  const dispatched: ClientOrchestrationCommand[] = [];
  const client = {
    "orchestration.dispatchCommand": (command: ClientOrchestrationCommand) =>
      Effect.sync(() => {
        dispatched.push(command);
        input.onDispatch?.();
        return { sequence: dispatched.length };
      }),
    "orchestration.getThreadShells": (request: { readonly threadIds: ReadonlyArray<string> }) =>
      Effect.sync(() => ({
        snapshotSequence: 1,
        threads: input.threads().filter((thread) => request.threadIds.includes(thread.id)),
        remainingThreadIds: [],
      })),
    "orchestration.subscribeShell": () =>
      Stream.fromIterable([
        {
          kind: "snapshot-begin",
          snapshotSequence: 1,
          updatedAt: now,
          projects: [
            input.projectKind === undefined ? project : { ...project, kind: input.projectKind },
          ],
          threadCount: 0,
          archivedThreadCount: 0,
        },
        { kind: "snapshot-end" },
      ]),
    "orchestration.getFullThreadDiff": () => Effect.succeed({ diff: "changed" }),
    "orchestration.searchThreadMessages": () =>
      Effect.succeed([{ messageId: "message-reply", threadId: "thread-there", snippet: "tests" }]),
    "threads.inspectTerminals": () =>
      Effect.succeed({ terminals: [{ terminalId: "terminal-1", history: "output" }] }),
    "threads.linkedQueueMutation": ({ command }: { command: ClientOrchestrationCommand }) =>
      Effect.sync(() => {
        dispatched.push(command);
        return { sequence: dispatched.length };
      }),
    "orchestration.getActivityPayload": () =>
      Effect.succeed({
        payload: {
          messageId: "message-linked-op-1-send",
          reason: "failed",
          deliveryUncertain: input.steer === "uncertain",
        },
      }),
    "orchestration.getThreadWindow": () =>
      Effect.succeed({
        thread: {
          messages,
          checkpoints: input.checkpoints ?? [],
          followUpQueue: {
            entries: [
              {
                author: "agent",
                queuedBy: "thread-caller",
                queuedByLinkId: link().linkId,
                messageId: "queued",
                revision: 2,
                text: "hello",
                status: "queued",
                attachments: [],
                modelSelection: entry.modelSelection,
                interactionMode: "default",
                runtimeMode: "approval-required",
                createdAt: now,
              },
            ],
            hold: null,
          },
        },
      }),
    "orchestration.getThreadHistoryPage": (request: {
      readonly mode: { readonly kind: string; readonly anchorId?: string };
    }) =>
      Effect.sync(() => {
        const anchor = messages.findIndex((message) => message.id === request.mode.anchorId);
        return {
          collection: "messages",
          items: anchor < 0 ? [] : messages,
          page: { oldestCursor: null, newestCursor: null, hasMoreBefore: false },
        };
      }),
    "orchestration.getMessageText": (request: OrchestrationGetMessageTextInput) =>
      input.readMessageText !== undefined
        ? input.readMessageText(request)
        : input.steer
          ? Effect.fail({ reason: "not-found" })
          : Effect.sync(() => {
              const text = String(
                messages.find((message) => message.id === request.messageId)?.text ?? "",
              );
              return {
                messageId: request.messageId,
                text,
                fullLength: text.length,
                truncated: false,
              };
            }),
    "server.getConfig": () => Effect.succeed({ providers: [] }),
    "server.getSettings": () => Effect.succeed({ defaultAgentTokenMode: "balanced" }),
    "server.getProjectPreferences": () =>
      Effect.succeed({ worktreeBranchPrefix: { value: "ryco", source: "default" } }),
  };
  return { client: client as unknown as NodeLinkRpcClient, dispatched };
};

const nodeLinksWith = (
  client: NodeLinkRpcClient,
  links: ReadonlyArray<NodeLinkOutbound> = [link()],
): Pick<NodeLinksShape, "list" | "withPeer" | "outboundFor"> => ({
  list: Effect.succeed({ outbound: links, inbound: [] }),
  outboundFor: (environmentId) =>
    Effect.succeed(
      links.find((candidate) => candidate.peerEnvironmentId === environmentId) ?? null,
    ),
  withPeer: (_linkId, use) => use(client),
});

describe("resolveLinkedNode", () => {
  const links = [
    link(),
    link({
      linkId: NodeLinkId.make("link-fedcba9876543210"),
      peerEnvironmentId: EnvironmentId.make("env-mini-pc"),
      peerLabel: "Mini PC",
    }),
    link({
      linkId: NodeLinkId.make("link-aaaaaaaaaaaaaaaa"),
      peerEnvironmentId: EnvironmentId.make("env-laptop"),
      peerLabel: "Laptop",
    }),
  ];

  it("takes the environment id, then the exact label, then a unique partial label", () => {
    const byId = resolveLinkedNode(links, "env-mini-pc");
    assert.isTrue(byId.ok && byId.link.peerLabel === "Mini PC");
    const byLabel = resolveLinkedNode(links, "mac MINI");
    assert.isTrue(byLabel.ok && byLabel.link.peerEnvironmentId === "env-mac-mini");
    const partial = resolveLinkedNode(links, "lap");
    assert.isTrue(partial.ok && partial.link.peerLabel === "Laptop");
  });

  it("refuses an ambiguous or unknown reference, naming the candidates", () => {
    const ambiguous = resolveLinkedNode(links, "mini");
    assert.isFalse(ambiguous.ok);
    if (!ambiguous.ok) {
      assert.include(ambiguous.reason, "matches 2 linked nodes");
      assert.include(ambiguous.reason, '"Mac mini" (env-mac-mini)');
      assert.include(ambiguous.reason, '"Mini PC" (env-mini-pc)');
    }
    const unknown = resolveLinkedNode(links, "Studio");
    assert.isFalse(unknown.ok);
    if (!unknown.ok) assert.include(unknown.reason, "Linked nodes:");
    const none = resolveLinkedNode([], "Mac mini");
    assert.isFalse(none.ok);
    if (!none.ok) assert.include(none.reason, "not linked to any other node");
  });
});

describe("linked node plans", () => {
  const send = (agentWrites: "ask" | "auto"): AgentControlActionPlan => ({
    kind: "sendMessage",
    node: target({ agentWrites }),
    threadId: ThreadId.make("thread-there"),
    text: "Go on",
    delivery: "queue",
  });

  it("are routine only when the owner set the link's agent writes to auto", () => {
    assert.isTrue(isRoutineAgentControlAction(principal, send("auto")));
    assert.isFalse(isRoutineAgentControlAction(principal, send("ask")));
    assert.isFalse(
      isRoutineAgentControlAction(
        {
          kind: "automation-owner",
          projectId: ProjectId.make("project-here"),
          runtimeMode: "full-access",
          envMode: "local",
        },
        send("auto"),
      ),
    );
  });

  it("name the node on the approval card and carry the cross-node tag", () => {
    const plan = send("ask");
    assert.include(agentControlRiskTagsForPlan(plan), AGENT_CONTROL_RISK_TAGS.crossNode);
    assert.strictEqual(
      agentControlPromptSummaryForPlan(plan),
      "Send a message to thread thread-there on Mac mini",
    );
    const local: AgentControlActionPlan = {
      kind: "interruptThread",
      threadId: ThreadId.make("thread-here"),
    };
    assert.notInclude(agentControlRiskTagsForPlan(local), AGENT_CONTROL_RISK_TAGS.crossNode);
  });

  it("stop standing when the link is removed, replaced, or an auto plan's link turned ask", () => {
    const auto = target({ agentWrites: "auto" });
    assert.isNull(linkedNodeTargetProblem(auto, link({ agentWrites: "auto" })));
    assert.include(linkedNodeTargetProblem(auto, null)!, "no longer linked");
    assert.include(
      linkedNodeTargetProblem(auto, link({ linkId: NodeLinkId.make("link-bbbbbbbbbbbbbbbb") }))!,
      "no longer linked",
    );
    assert.include(linkedNodeTargetProblem(auto, link({ agentWrites: "ask" }))!, "changed");
    // A plan the user approved stands, whatever the setting is now.
    assert.isNull(linkedNodeTargetProblem(target(), link({ agentWrites: "auto" })));
  });

  it("route only calls that name a node, and hide node from sessions that cannot use it", () => {
    assert.isTrue(isLinkedNodeCall("ryco_list_threads", { node: "Mac mini" }));
    assert.isFalse(isLinkedNodeCall("ryco_list_threads", {}));
    assert.isTrue(isLinkedNodeCall("ryco_update_thread", { node: "Mac mini" }));
    const stripped = withoutLinkedNodeArgument({
      name: "ryco_read_thread",
      inputSchema: { type: "object", properties: { node: {}, threadId: {} } },
    });
    assert.deepEqual(Object.keys(stripped.inputSchema.properties as object), ["threadId"]);
  });
});

describe("runLinkedNodeAction", () => {
  const operationId = AgentControlOperationId.make("op-1");
  const harness = (
    threads: () => ReadonlyArray<OrchestrationThreadShell>,
    onDispatch?: () => void,
    options: {
      readonly origin?: LinkedNodeOrigin;
      readonly steer?: "rejected" | "uncertain";
      readonly projectKind?: "chat";
    } = {},
  ) => {
    const fake = fakeClient({
      threads,
      ...(options.steer ? { steer: options.steer } : {}),
      ...(onDispatch === undefined ? {} : { onDispatch }),
      ...(options.projectKind === undefined ? {} : { projectKind: options.projectKind }),
    });
    let state = Schema.decodeUnknownSync(AgentControlOperationState)({});
    const returns: Array<{ childThreadId: ThreadId; initialMessageId: MessageId }> = [];
    const ctx = {
      operationId,
      callerThreadId: ThreadId.make("thread-caller"),
      expectedTurnId: undefined,
      nodeLinks: nodeLinksWith(fake.client),
      state: () => state,
      checkpoint: (next: AgentControlOperationState) => Effect.sync(() => (state = next)),
      revalidate: Effect.void,
      origin: options.origin ?? { runtimeMode: "full-access", envMode: "local" },
      recordReturn: (input: { childThreadId: ThreadId; initialMessageId: MessageId }) =>
        Effect.sync(() => {
          returns.push(input);
        }),
    };
    return { ...fake, ctx, returns, state: () => state };
  };

  it.effect("starts a worktree thread with one turn start that bootstraps it", () =>
    Effect.gen(function* () {
      const run = harness(() => []);
      yield* runLinkedNodeAction(run.ctx, {
        kind: "createThreads",
        node: target(),
        entries: [entry],
      });
      assert.strictEqual(run.dispatched.length, 1);
      const command = run.dispatched[0]!;
      assert.strictEqual(command.type, "thread.turn.start");
      if (command.type !== "thread.turn.start") return;
      const threadId = linkedNodeIds.thread(operationId, 0);
      assert.strictEqual(command.threadId, threadId);
      assert.strictEqual(command.commandId, "linked-node:op-1:turn-start-0");
      assert.strictEqual(command.bootstrap?.createThread?.projectId, "project-there");
      assert.strictEqual(command.bootstrap?.prepareWorktree?.baseBranch, "HEAD");
      assert.isTrue(command.bootstrap?.requireWorktree);
      // Never a server-minted message id: the target refuses those from a client.
      assert.isFalse(command.message.messageId.startsWith("message-agent-control-"));
      // The completion return is recorded before the turn start goes out.
      assert.deepEqual(
        run.returns.map((row) => row.childThreadId),
        [threadId],
      );
      assert.deepEqual(run.state().resources.threadIds, [threadId]);
      // A resumed run sends nothing twice.
      yield* runLinkedNodeAction(run.ctx, {
        kind: "createThreads",
        node: target(),
        entries: [entry],
      });
      assert.strictEqual(run.dispatched.length, 1);
    }),
  );

  it.effect("queues a message in the thread's follow-up queue with its own modes", () =>
    Effect.gen(function* () {
      const run = harness(() => [shell()]);
      yield* runLinkedNodeAction(run.ctx, {
        kind: "sendMessage",
        node: target(),
        threadId: ThreadId.make("thread-there"),
        text: "Also check the linter.",
        delivery: "queue",
      });
      const command = run.dispatched[0]!;
      assert.strictEqual(command.type, "thread.queue.add");
      if (command.type !== "thread.queue.add") return;
      assert.strictEqual(command.linkedAgentThreadId, run.ctx.callerThreadId);
      assert.strictEqual(command.entry.text, "Also check the linter.");
      assert.strictEqual(command.entry.runtimeMode, "approval-required");
      assert.strictEqual(run.state().delivery, "queued");
    }),
  );

  it.effect("refuses legacy approvals without turn evidence before reading or writing a peer", () =>
    Effect.gen(function* () {
      // Neither an absent binding nor a missing prior receipt authorizes a new action.
      const run = harness(() => []);
      const noPeer = {
        ...run.ctx,
        nodeLinks: {
          withPeer: () => {
            throw new Error("Unexpected peer access for unbound approval");
          },
        },
      };
      const steerError = yield* Effect.flip(
        runLinkedNodeAction(noPeer, {
          kind: "sendMessage",
          delivery: "steer",
          node: target(),
          threadId: ThreadId.make("thread-there"),
          text: "Fixture message",
        }),
      );
      assert.instanceOf(steerError, MissingLinkedTurnApprovalError);
      const interruptError = yield* Effect.flip(
        runLinkedNodeAction(noPeer, {
          kind: "interruptThread",
          node: target(),
          threadId: ThreadId.make("thread-there"),
        }),
      );
      assert.instanceOf(interruptError, MissingLinkedTurnApprovalError);
      // An existing receipt is not a reason to infer a different target turn.
      yield* run.ctx.checkpoint({
        ...run.state(),
        completedSteps: ["linked-turn-steer-requested"],
      });
      const recovered = yield* Effect.flip(
        runLinkedNodeAction(noPeer, {
          kind: "sendMessage",
          delivery: "steer",
          node: target(),
          threadId: ThreadId.make("thread-there"),
          text: "Fixture message",
        }),
      );
      assert.instanceOf(recovered, MissingLinkedTurnApprovalError);
      assert.deepEqual(run.state().completedSteps, ["linked-turn-steer-requested"]);
      assert.lengthOf(run.dispatched, 0);
    }),
  );

  it.effect("falls back to the queue when a steer finds no running turn", () =>
    Effect.gen(function* () {
      const run = harness(() => [shell()]);
      yield* runLinkedNodeAction(
        { ...run.ctx, expectedTurnId: null },
        {
          kind: "sendMessage",
          node: target(),
          threadId: ThreadId.make("thread-there"),
          text: "Stop after this file.",
          delivery: "steer",
        },
      );
      assert.deepEqual(
        run.dispatched.map((command) => command.type),
        ["thread.queue.add"],
      );
      assert.strictEqual(run.state().delivery, "queued-after-steer-fallback");
    }),
  );

  it.effect(
    "distinguishes accepted, rejected and uncertain steers and pins the approved turn",
    () =>
      Effect.gen(function* () {
        const running = () => [
          shell({ session: { status: "running", activeTurnId: "turn-there" } }),
        ];
        const steer = {
          kind: "sendMessage" as const,
          delivery: "steer" as const,
          threadId: ThreadId.make("thread-there"),
          node: target(),
          text: "please stop",
        };
        const accepted = harness(running);
        yield* runLinkedNodeAction(
          { ...accepted.ctx, expectedTurnId: TurnId.make("turn-there") },
          steer,
        );
        assert.strictEqual(accepted.state().delivery, "steered");
        const rejected = harness(running, undefined, { steer: "rejected" });
        yield* runLinkedNodeAction(
          { ...rejected.ctx, expectedTurnId: TurnId.make("turn-there") },
          steer,
        );
        yield* runLinkedNodeAction(
          { ...rejected.ctx, expectedTurnId: TurnId.make("turn-there") },
          steer,
        );
        assert.deepEqual(
          rejected.dispatched.map((command) => command.type),
          ["thread.turn.steer", "thread.queue.add"],
        );
        assert.strictEqual(rejected.state().delivery, "queued-after-steer-fallback");
        const uncertain = harness(running, undefined, { steer: "uncertain" });
        assert.include(
          (yield* Effect.flip(
            runLinkedNodeAction(
              { ...uncertain.ctx, expectedTurnId: TurnId.make("turn-there") },
              steer,
            ),
          )).message,
          "uncertain",
        );
        assert.strictEqual(uncertain.dispatched.length, 1);
        const stale = harness(running);
        yield* Effect.flip(
          runLinkedNodeAction({ ...stale.ctx, expectedTurnId: TurnId.make("old") }, steer),
        );
        assert.strictEqual(stale.dispatched.length, 0);
      }),
  );

  it.effect(
    "updates thread preferences with the local steps, observing archive and runtime limits",
    () =>
      Effect.gen(function* () {
        const run = harness(() => [shell()]);
        const update = {
          kind: "updateThread" as const,
          node: target({ agentWrites: "auto" }),
          threadId: ThreadId.make("thread-there"),
          title: "Review",
          persistentGoal: "Finish",
          archived: true,
        };
        assert.isFalse(isRoutineAgentControlAction(principal, update));
        assert.include(agentControlRiskTagsForPlan(update), AGENT_CONTROL_RISK_TAGS.crossNode);
        yield* runLinkedNodeAction(run.ctx, update);
        assert.deepEqual(
          run.dispatched.map((command) => command.type),
          ["thread.meta.update", "thread.goal.set", "thread.archive"],
        );
        const limited = harness(() => [shell()], undefined, {
          origin: { runtimeMode: "approval-required", envMode: "local" },
        });
        yield* Effect.flip(
          runLinkedNodeAction(limited.ctx, { ...update, runtimeMode: "full-access" }),
        );
        assert.isEmpty(limited.dispatched);
      }),
  );

  it.effect("edits its own linked queue entry at the listed revision and refuses stale edits", () =>
    Effect.gen(function* () {
      const run = harness(() => [shell()]);
      const plan = {
        kind: "linkedQueueChange" as const,
        node: target(),
        threadId: ThreadId.make("thread-there"),
        change: {
          kind: "edit" as const,
          messageId: MessageId.make("queued"),
          expectedRevision: 2,
          text: "new text",
        },
      };
      yield* Effect.flip(
        runLinkedNodeAction(run.ctx, { ...plan, change: { ...plan.change, expectedRevision: 1 } }),
      );
      yield* runLinkedNodeAction(run.ctx, plan);
      assert.deepEqual(
        run.dispatched.map((command) => command.type),
        ["thread.queue.edit"],
      );
    }),
  );

  it.effect("interrupts the running turn and records how it settled", () =>
    Effect.gen(function* () {
      let interrupted = false;
      const run = harness(
        () => [
          shell(
            interrupted
              ? { session: { status: "idle", activeTurnId: null } }
              : { session: { status: "running", activeTurnId: "turn-there" } },
          ),
        ],
        () => {
          interrupted = true;
        },
      );
      yield* runLinkedNodeAction(
        { ...run.ctx, expectedTurnId: TurnId.make("turn-there") },
        {
          kind: "interruptThread",
          node: target(),
          threadId: ThreadId.make("thread-there"),
        },
      );
      const command = run.dispatched[0]!;
      assert.strictEqual(command.type, "thread.turn.interrupt");
      if (command.type === "thread.turn.interrupt")
        assert.strictEqual(command.turnId, "turn-there");
      assert.strictEqual(run.state().interrupt?.settledStatus, "idle");
    }),
  );

  it.effect("rechecks the target it read right before each command, as submission did", () =>
    Effect.gen(function* () {
      const send = {
        kind: "sendMessage" as const,
        node: target(),
        threadId: ThreadId.make("thread-there"),
        text: "Go on",
        delivery: "queue" as const,
      };
      // The thread became more privileged than the caller after the request was approved.
      const escalated = harness(() => [shell({ runtimeMode: "full-access" })], undefined, {
        origin: { runtimeMode: "approval-required", envMode: "local" },
      });
      const privileged = yield* Effect.flip(runLinkedNodeAction(escalated.ctx, send));
      assert.include(privileged.message, "more privileged runtime mode");
      assert.strictEqual(escalated.dispatched.length, 0);

      // A worktree-isolated caller never reaches a thread that left its worktree.
      const shared = harness(() => [shell({ worktreeId: null, worktreePath: null })], undefined, {
        origin: { runtimeMode: "full-access", envMode: "worktree" },
      });
      const local = yield* Effect.flip(
        runLinkedNodeAction(
          { ...shared.ctx, expectedTurnId: null },
          { ...send, delivery: "steer" },
        ),
      );
      assert.include(local.message, "shared local checkout");
      assert.strictEqual(shared.dispatched.length, 0);

      const archived = harness(() => [shell({ archivedAt: now })]);
      assert.include(
        (yield* Effect.flip(runLinkedNodeAction(archived.ctx, send))).message,
        "archived",
      );
      assert.strictEqual(archived.dispatched.length, 0);

      const running = harness(
        () => [
          shell({
            runtimeMode: "full-access",
            session: { status: "running", activeTurnId: "turn-there" },
          }),
        ],
        undefined,
        { origin: { runtimeMode: "auto-accept-edits", envMode: "local" } },
      );
      const interrupt = yield* Effect.flip(
        runLinkedNodeAction(
          { ...running.ctx, expectedTurnId: TurnId.make("turn-there") },
          {
            kind: "interruptThread",
            node: target(),
            threadId: ThreadId.make("thread-there"),
          },
        ),
      );
      assert.include(interrupt.message, "more privileged runtime mode");
      assert.strictEqual(running.dispatched.length, 0);

      // A project that became a chat runs in its own folder: no worktree thread starts there.
      const chat = harness(() => [], undefined, { projectKind: "chat" });
      const create = yield* Effect.flip(
        runLinkedNodeAction(chat.ctx, { kind: "createThreads", node: target(), entries: [entry] }),
      );
      assert.include(create.message, "cannot use a worktree");
      assert.strictEqual(chat.dispatched.length, 0);
    }),
  );
});

describe("tasks on linked nodes", () => {
  const binding = {
    initialMessageId: MessageId.make("message-linked-op-1-create-0"),
    childTurnId: null,
  };
  const turn = (state: string, overrides: Record<string, unknown> = {}) => ({
    turnId: "turn-there",
    userMessageId: "message-linked-op-1-create-0",
    state,
    requestedAt: now,
    startedAt: now,
    completedAt: null,
    assistantMessageId: null,
    ...overrides,
  });

  it("are pending until their first turn ends, and say how it ended", () => {
    assert.deepEqual(judgeLinkedChild(shell(), binding), { kind: "pending", turnId: null });
    assert.deepEqual(
      judgeLinkedChild(
        shell({ latestTurn: turn("running"), session: { status: "running" } }),
        binding,
      ),
      { kind: "pending", turnId: TurnId.make("turn-there") },
    );
    assert.deepEqual(judgeLinkedChild(shell({ latestTurn: turn("completed") }), binding), {
      kind: "ended",
      state: "completed",
      turnId: TurnId.make("turn-there"),
    });
    assert.deepEqual(judgeLinkedChild(shell({ latestTurn: turn("interrupted") }), binding), {
      kind: "interrupted",
      turnId: TurnId.make("turn-there"),
    });
    assert.deepEqual(judgeLinkedChild(null, binding), { kind: "archived" });
    assert.deepEqual(
      judgeLinkedChild(
        shell({ latestTurn: turn("completed", { turnId: "turn-later", userMessageId: "m-2" }) }),
        { ...binding, childTurnId: TurnId.make("turn-there") },
      ),
      { kind: "replaced", turnId: TurnId.make("turn-there"), busy: false },
    );
    assert.deepEqual(judgeLinkedChild(shell({ session: { status: "error" } }), binding), {
      kind: "start-failed",
    });
  });

  it.effect("settle with their reply, read over the link", () =>
    Effect.gen(function* () {
      const { client } = fakeClient({
        threads: () => [shell({ latestTurn: turn("completed") })],
      });
      const observed = yield* observeLinkedChild(client, {
        childThreadId: ThreadId.make("thread-there"),
        ...binding,
      });
      assert.deepEqual(observed, {
        kind: "settled",
        state: "completed",
        turnId: TurnId.make("turn-there"),
        replyId: MessageId.make("message-reply"),
        text: "All 12 tests pass.",
      });
    }),
  );

  describe("bounded result evidence", () => {
    const row = completionFixture({
      ...binding,
      childThreadId: ThreadId.make("thread-there"),
      childTurnId: TurnId.make("turn-there"),
      linkedNode: target(),
      status: "delivered",
      capture: { kind: "result", outcome: "completed", section: "stored capture", capturedAt: now },
    });

    for (const kind of ["truncated", "unavailable", "offline", "complete"] as const) {
      it.effect(`does not version a partial result (${kind})`, () =>
        Effect.gen(function* () {
          const expanded = "abc".repeat(5000);
          let reads = 0;
          const remote = fakeClient({
            threads: () => [shell({ latestTurn: turn("completed") })],
            messages: [{ ...reply, text: "abc", textPreview: { fullLength: expanded.length } }],
            readMessageText: ({ messageId, threadId }) => {
              reads++;
              return kind === "unavailable"
                ? Effect.fail(
                    new OrchestrationGetMessageTextError({
                      reason: "unavailable",
                      messageId,
                      threadId,
                    }),
                  )
                : Effect.succeed({
                    messageId: MessageId.make(reply.id),
                    text: kind === "complete" ? expanded : "abc",
                    truncated: kind !== "complete",
                    fullLength: expanded.length,
                  });
            },
          });
          const unexpected = () =>
            Effect.die(new Error("Unexpected bounded-result fixture dependency"));
          const deps: DelegatedTaskControlDeps = {
            repository: {
              get: () => Effect.succeed(row),
              save: unexpected,
              listForParent: unexpected,
              listForProposal: unexpected,
              cancelOwned: unexpected,
              initialTurnId: unexpected,
              turnInfo: unexpected,
              output: unexpected,
            },
            nodeLinks: nodeLinksWith(remote.client),
            proposals: { getById: unexpected },
            events: { publish: unexpected },
            projections: { getThreadShellById: unexpected, getThreadMessageById: unexpected },
            sql: yield* SqlClient.SqlClient,
          };
          const control = makeDelegatedTaskControl(deps);
          const request = {
            callerThreadId: row.parentThreadId,
            taskId: row.childThreadId,
            exactTurn: false,
            readNodes: kind !== "offline",
            now,
          };
          const { tasks } = yield* control.status(request);
          const result = tasks[0]!.result!;
          assert.isTrue(result.truncated);
          assert.equal(reads, kind === "offline" ? 0 : 1);
          if (kind === "complete") {
            assert.equal(result.totalChars, expanded.length);
            assert.isString(result.version);
            const next = yield* control.status({
              ...request,
              result: { version: result.version!, offsetChars: result.nextOffsetChars! },
            });
            assert.equal(next.tasks[0]!.result!.version, result.version);
          } else {
            assert.equal(result.text, "stored capture");
            assert.isUndefined(result.version);
            assert.isUndefined(result.totalChars);
            assert.isUndefined(result.nextOffsetChars);
            const refused = yield* Effect.flip(
              control.status({ ...request, result: { version: "stale", offsetChars: 1 } }),
            );
            assert.equal(refused._tag, "DelegatedTaskResultChanged");
          }
        }).pipe(Effect.provide(SqlitePersistenceMemory)),
      );
    }

    it("labels a preview in the captured return even below the local summary limit", () => {
      const summary = renderCompletionReturn(row, "abc", {
        linkedTurn: { state: "completed", turnId: row.childTurnId! },
        partial: true,
      });
      assert.include(summary, '"truncated":true');
      assert.notInclude(summary, "reads the whole reply");
    });
  });

  describe("whose follow-up started before a check saw their turn end", () => {
    const initial = {
      id: "message-linked-op-1-create-0",
      role: "user",
      text: "Run the tests and report.",
      turnId: null,
      streaming: false,
      attachments: [],
    };
    const followUp = {
      id: "message-follow-up",
      role: "user",
      text: "Also lint.",
      turnId: null,
      streaming: false,
      attachments: [],
    };
    const laterReply = {
      id: "message-later",
      role: "assistant",
      text: "Linting…",
      turnId: "turn-later",
      streaming: true,
      attachments: [],
    };
    const checkpoint = (status: "ready" | "error") => ({
      turnId: "turn-there",
      checkpointTurnCount: 1,
      checkpointRef: "refs/ryco/checkpoints/1",
      status,
      files: [],
      assistantMessageId: "message-reply",
      completedAt: now,
    });
    const later = (busy: boolean) =>
      shell({
        latestTurn: turn(busy ? "running" : "completed", {
          turnId: "turn-later",
          userMessageId: "message-follow-up",
        }),
        ...(busy ? { session: { status: "running", activeTurnId: "turn-later" } } : {}),
      });
    const observe = (
      fake: Omit<Parameters<typeof fakeClient>[0], "threads">,
      threadShell: OrchestrationThreadShell,
      childTurnId: TurnId | null = TurnId.make("turn-there"),
    ) =>
      observeLinkedChild(fakeClient({ ...fake, threads: () => [threadShell] }).client, {
        childThreadId: ThreadId.make("thread-there"),
        initialMessageId: binding.initialMessageId,
        childTurnId,
      });
    const settled = (state: "completed" | "error") => ({
      kind: "settled" as const,
      state,
      turnId: TurnId.make("turn-there"),
      replyId: MessageId.make("message-reply"),
      text: "All 12 tests pass.",
    });

    it.effect("settle with their own turn's reply, read from the thread's history", () =>
      Effect.gen(function* () {
        const messages = [initial, reply, followUp, laterReply];
        // The later turn already answered after the task's own turn: that turn ended.
        assert.deepEqual(yield* observe({ messages }, later(true)), settled("completed"));
        // Never bound: the own turn is the first one that answered the first message.
        assert.deepEqual(yield* observe({ messages }, later(true), null), settled("completed"));
        // The own turn's checkpoint says how it ended, even before the later turn answered.
        assert.deepEqual(
          yield* observe(
            { messages: [initial, reply, followUp], checkpoints: [checkpoint("error")] },
            later(true),
          ),
          settled("error"),
        );
      }),
    );

    it.effect("wait while the later turn may still show it, and only then report it advanced", () =>
      Effect.gen(function* () {
        const messages = [initial, reply, followUp];
        assert.deepEqual(yield* observe({ messages }, later(true)), {
          kind: "pending",
          turnId: TurnId.make("turn-there"),
        });
        assert.deepEqual(yield* observe({ messages }, later(false)), { kind: "advanced" });
        // The first message is gone from the thread: nothing to read.
        assert.deepEqual(yield* observe({ messages: [followUp, laterReply] }, later(false)), {
          kind: "advanced",
        });
      }),
    );
  });
});

describe("linked node tools", () => {
  const session = (
    capabilities: ReadonlyArray<AgentControlCapability> = Object.values(AGENT_CONTROL_CAPABILITIES),
  ): AgentControlSessionRecord => ({
    sessionId: "lease-caller",
    issuedAt: now,
    threadId: ThreadId.make("thread-caller"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    runtimeSessionId: RuntimeSessionId.make("runtime-caller"),
    grantedCapabilities: capabilities,
    injectionMode: "codex-http",
  });
  const tools = (links: ReadonlyArray<NodeLinkOutbound> = [link()]) => {
    const submitted: AgentControlActionPlan[] = [];
    const { client } = fakeClient({ threads: () => [shell()] });
    const call = makeLinkedNodeToolCall({
      policy: {
        authorize: (input) =>
          input.grantedCapabilities.includes(input.requiredCapability)
            ? Effect.void
            : Effect.fail(
                new AgentControlCapabilityDeniedError({
                  operation: input.operation,
                  capability: input.requiredCapability,
                }),
              ),
        requireEnabled: () => Effect.void,
      },
      registry: {
        getTurnAuthority: () =>
          Effect.succeed(
            Option.some({
              sessionId: "lease-caller",
              threadId: ThreadId.make("thread-caller"),
              turnId: TurnId.make("turn-caller"),
              boundAt: now,
            }),
          ),
      },
      nodeLinks: nodeLinksWith(client, links),
      submit: (input) =>
        Effect.sync(() => {
          submitted.push(input.plan);
          return { receipt: { status: "pending-user-approval" } };
        }),
    });
    return { call, submitted };
  };
  const text = (result: { readonly content: ReadonlyArray<{ readonly text?: string }> }) =>
    result.content[0]?.text ?? "";

  it.effect("list a linked node's projects", () =>
    Effect.gen(function* () {
      const result = yield* tools().call(session(), "ryco_list_projects", { node: "Mac mini" });
      assert.isUndefined(result.isError);
      const value = result.structuredContent as {
        projects: ReadonlyArray<{ projectId: string }>;
        node: { label: string };
      };
      assert.deepEqual(
        value.projects.map((entry) => entry.projectId),
        ["project-there"],
      );
      assert.strictEqual(value.node.label, "Mac mini");
    }),
  );

  it.effect("reads search, review, terminal output and queue ownership from the named node", () =>
    Effect.gen(function* () {
      const { call, submitted } = tools();
      const scope = { node: "mac", threadId: "thread-there" };
      for (const [name, args, expected] of [
        ["ryco_capabilities", {}, "providerInstances"],
        ["ryco_search_threads", { query: "tests" }, "message-reply"],
        ["ryco_read_thread_diff", { toTurnCount: 1 }, "changed"],
        ["ryco_inspect_thread", { section: "terminals" }, "terminal-1"],
        ["ryco_queue_list", {}, '"mine":true'],
      ] as const) {
        const result = yield* call(session(), name, { ...scope, ...args });
        assert.include(text(result), expected);
      }
      yield* call(session(), "ryco_update_thread", {
        ...scope,
        requestId: "rename",
        title: "New title",
      });
      yield* call(session(), "ryco_queue_remove", { ...scope, messageIds: ["queued"] });
      assert.deepEqual(
        submitted.map((plan) => plan.kind),
        ["updateThread", "linkedQueueChange"],
      );
    }),
  );
  it.effect("submit a create with the link pinned in the plan", () =>
    Effect.gen(function* () {
      const harness = tools();
      const result = yield* harness.call(session(), "ryco_create_threads", {
        requestId: "request-1",
        node: "mac",
        entries: [entry],
      });
      assert.isUndefined(result.isError, text(result));
      const plan = harness.submitted[0]!;
      assert.strictEqual(plan.kind, "createThreads");
      if (plan.kind === "createThreads") assert.deepEqual(plan.node, target());
    }),
  );

  it.effect("expands the same specialist prompt before linked submission and retries", () =>
    Effect.gen(function* () {
      const harness = tools();
      const request = {
        requestId: "linked-qa",
        node: "mac",
        entries: [{ ...entry, specialist: "qa", focusPaths: ["src/web"], returnToOrigin: true }],
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = yield* harness.call(session(), "ryco_create_threads", request);
        assert.isUndefined(result.isError, text(result));
      }
      const plan = harness.submitted[0]!;
      assert.deepEqual(harness.submitted[1], plan);
      assert.strictEqual(plan.kind, "createThreads");
      if (plan.kind !== "createThreads") return;
      const worker = plan.entries[0]!;
      assert.deepEqual(plan.node, target());
      assert.match(worker.prompt, /^Test the requested behavior/);
      assert.include(worker.prompt, '["src/web"]');
      assert.isTrue(worker.returnToOrigin);
      assert.strictEqual(worker.runtimeMode, entry.runtimeMode);
      assert.notProperty(worker, "specialist");
      const forbidden = yield* harness.call(session(), "ryco_create_threads", {
        ...request,
        entries: [{ ...entry, specialist: "qa", focusPaths: ["../elsewhere"] }],
      });
      assert.isTrue(forbidden.isError);
      assert.lengthOf(harness.submitted, 2);
    }),
  );

  it.effect("refuse what does not cross nodes, view-only links and missing grants", () =>
    Effect.gen(function* () {
      const harness = tools();
      const artifacts = yield* harness.call(session(), "ryco_create_threads", {
        requestId: "request-2",
        node: "Mac mini",
        entries: [{ ...entry, artifacts: ["render-1:thread-caller-page"] }],
      });
      assert.isTrue(artifacts.isError);
      assert.include(text(artifacts), "Artifacts are not handed over");
      const viewer = yield* tools([link({ role: "viewer" })]).call(session(), "ryco_send_message", {
        requestId: "request-3",
        node: "Mac mini",
        threadId: "thread-there",
        text: "hi",
        delivery: "queue",
      });
      assert.include(text(viewer), "only lets this node read");
      const denied = yield* harness.call(
        session(
          Object.values(AGENT_CONTROL_CAPABILITIES).filter(
            (capability) => capability !== AGENT_CONTROL_CAPABILITIES.controlNodes,
          ),
        ),
        "ryco_interrupt_thread",
        { requestId: "request-4", node: "Mac mini", threadId: "thread-there" },
      );
      assert.strictEqual(text(denied), "Capability denied.");
      const withoutNodeReads = yield* harness.call(
        session(
          Object.values(AGENT_CONTROL_CAPABILITIES).filter(
            (capability) =>
              capability !== AGENT_CONTROL_CAPABILITIES.controlNodes &&
              capability !== AGENT_CONTROL_CAPABILITIES.readNodes,
          ),
        ),
        "ryco_interrupt_thread",
        { requestId: "request-5", node: "Mac mini", threadId: "thread-there" },
      );
      assert.strictEqual(text(withoutNodeReads), "Capability denied.");
      assert.strictEqual(harness.submitted.length, 0);
      assert.instanceOf(new ToolFailure("x"), ToolFailure);
    }),
  );
});
