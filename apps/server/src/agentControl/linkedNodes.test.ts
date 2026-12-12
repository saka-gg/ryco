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
} from "@ryco/contracts";
import { NodeLinkId, type NodeLinkOutbound } from "@ryco/contracts/node-links";
import { Effect, Option, Schema, Stream } from "effect";

import type { NodeLinkRpcClient, NodeLinksShape } from "../nodeLinks/NodeLinks.ts";
import { AgentControlCapabilityDeniedError } from "./Errors.ts";
import { judgeLinkedChild, observeLinkedChild } from "./linkedChildReturns.ts";
import { linkedNodeIds, runLinkedNodeAction } from "./linkedNodeExecution.ts";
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

/** A fake of the target's RPC client: the reads answer from `threads`, dispatches are kept. */
const fakeClient = (input: {
  readonly threads: () => ReadonlyArray<OrchestrationThreadShell>;
  readonly onDispatch?: () => void;
}) => {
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
          projects: [project],
          threadCount: 0,
          archivedThreadCount: 0,
        },
        { kind: "snapshot-end" },
      ]),
    "orchestration.getThreadWindow": () =>
      Effect.succeed({
        thread: {
          messages: [
            {
              id: "message-reply",
              role: "assistant",
              text: "All 12 tests pass.",
              turnId: "turn-there",
              streaming: false,
              attachments: [],
            },
          ],
          followUpQueue: { entries: [], hold: null },
        },
      }),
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
    assert.isFalse(isLinkedNodeCall("ryco_update_thread", { node: "Mac mini" }));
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
  ) => {
    const fake = fakeClient({ threads, ...(onDispatch === undefined ? {} : { onDispatch }) });
    let state = Schema.decodeUnknownSync(AgentControlOperationState)({});
    const returns: Array<{ childThreadId: ThreadId; initialMessageId: MessageId }> = [];
    const ctx = {
      operationId,
      nodeLinks: nodeLinksWith(fake.client),
      state: () => state,
      checkpoint: (next: AgentControlOperationState) => Effect.sync(() => (state = next)),
      revalidate: Effect.void,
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
      assert.strictEqual(command.entry.text, "Also check the linter.");
      assert.strictEqual(command.entry.runtimeMode, "approval-required");
      assert.strictEqual(run.state().delivery, "queued");
    }),
  );

  it.effect("falls back to the queue when a steer finds no running turn", () =>
    Effect.gen(function* () {
      const run = harness(() => [shell()]);
      yield* runLinkedNodeAction(run.ctx, {
        kind: "sendMessage",
        node: target(),
        threadId: ThreadId.make("thread-there"),
        text: "Stop after this file.",
        delivery: "steer",
      });
      assert.deepEqual(
        run.dispatched.map((command) => command.type),
        ["thread.queue.add"],
      );
      assert.strictEqual(run.state().delivery, "queued-after-steer-fallback");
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
      yield* runLinkedNodeAction(run.ctx, {
        kind: "interruptThread",
        node: target(),
        threadId: ThreadId.make("thread-there"),
      });
      const command = run.dispatched[0]!;
      assert.strictEqual(command.type, "thread.turn.interrupt");
      if (command.type === "thread.turn.interrupt")
        assert.strictEqual(command.turnId, "turn-there");
      assert.strictEqual(run.state().interrupt?.settledStatus, "idle");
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
      { kind: "advanced" },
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
        text: "All 12 tests pass.",
      });
    }),
  );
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
      assert.strictEqual(harness.submitted.length, 0);
      assert.instanceOf(new ToolFailure("x"), ToolFailure);
    }),
  );
});
