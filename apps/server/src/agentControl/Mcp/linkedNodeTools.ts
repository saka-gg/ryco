/**
 * The private Agent Control tools called with `node`: the same reads and writes on a linked node
 * (`docs/plans/2026-12-12-linked-nodes.md`, "Agent tools").
 *
 * `node` names one of this node's outbound links (`resolveLinkedNode`). Reads go straight over
 * the link (`NodeLinks.withPeer`) and answer like the tools do here, with this node's own
 * formatting (`threadReads.ts`); they never ask. Writes go through the proposal pipeline with the
 * link in the plan, so they are audited, show the node on the approval card, and run without
 * asking only when the owner set the link's agent writes to `auto`. Execution dispatches them over
 * the link (`linkedNodeExecution.ts`).
 *
 * Loaded on the first call that names a node (`agentControlToolset.ts`); a call without `node`
 * never reaches this module.
 *
 * @module agentControl/Mcp/linkedNodeTools
 */
import {
  AGENT_CONTROL_CAPABILITIES,
  AGENT_CONTROL_MCP_TOOLS,
  AGENT_CONTROL_QUEUE_MCP_TOOLS,
  AgentControlInspectThreadInput,
  AgentControlReadProjectInput,
  AgentControlSearchThreadsInput,
  AgentControlReadDiffInput,
  AgentControlMcpUpdateThreadInput,
  AgentControlQueueEditInput,
  AgentControlQueueRemoveInput,
  AgentControlRequestId,
  ORCHESTRATION_WS_METHODS,
  AgentControlMcpNodeReference,
  AgentControlMcpCreateThreadsInput,
  AgentControlMcpInterruptThreadInput,
  AgentControlMcpListProjectsInput,
  AgentControlMcpListThreadsInput,
  AgentControlMcpReadThreadInput,
  AgentControlMcpSendMessageInput,
  AgentControlQueueListInput,
  AgentControlReadThreadFileInput,
  AgentControlWaitThreadsInput,
  WS_METHODS,
  type AgentControlActionPlan,
  type AgentControlCapability,
  type ThreadFollowUpQueue,
} from "@ryco/contracts";
import type { NodeLinkOutbound } from "@ryco/contracts/node-links";
import { Effect, Option } from "effect";

import type { NodeLinkRpcClient, NodeLinksShape } from "../../nodeLinks/NodeLinksService.ts";
import type { AgentControlPolicyShape } from "../Services/AgentControlPolicy.ts";
import type {
  AgentControlSessionRecord,
  AgentControlSessionRegistryShape,
  AgentControlTurnAuthority,
} from "../Services/AgentControlSessionRegistry.ts";
import {
  describeLinkedNodeFailure,
  linkedShell,
  linkedThreadReadSource,
  linkedThreadShell,
} from "../linkedNodeReads.ts";
import {
  LINKED_NODE_READ_TOOLS,
  LINKED_NODE_WRITE_TOOLS,
  linkedNodeTargetOf,
  resolveLinkedNode,
} from "../linkedNodes.ts";
import {
  createThreadEntries,
  interruptThreadPlan,
  sendMessagePlan,
  updateThreadPlan,
} from "./controlPlans.ts";
import {
  allThreadsVisible,
  inspectThread,
  projectsPage,
  readThreadPage,
  sanitizeInspection,
  threadsPage,
  toProjectPreferences,
  waitThreads,
} from "./threadReads.ts";
import { toMcpFollowUpQueue } from "./threadTranscript.ts";
import { ToolFailure, decodeToolArgs, failTool } from "./toolFailure.ts";
import {
  toInstanceSummary,
  type AgentControlMcpToolResult,
  type submitAgentControlMutation,
} from "./tools.ts";

/** How often `ryco_wait_threads` re-reads a linked node's threads (it hears no events there). */
export const LINKED_NODE_WAIT_RECHECK_MS = 2_000;

export interface LinkedNodeToolDeps {
  readonly policy: Pick<AgentControlPolicyShape, "authorize" | "requireEnabled">;
  readonly registry: Pick<AgentControlSessionRegistryShape, "getTurnAuthority">;
  readonly nodeLinks: Pick<NodeLinksShape, "list" | "withPeer">;
  /** `submitAgentControlMutation` with this listener's proposals and validator. */
  readonly submit: (
    input: Parameters<typeof submitAgentControlMutation>[1],
  ) => Effect.Effect<unknown, ToolFailure>;
}

export type LinkedNodeToolCall = (
  session: AgentControlSessionRecord,
  name: string,
  args: unknown,
  expectedLinkId?: string,
) => Effect.Effect<AgentControlMcpToolResult>;

const WRITE_CAPABILITIES: Readonly<Record<string, AgentControlCapability>> = {
  [AGENT_CONTROL_MCP_TOOLS.updateThread]: AGENT_CONTROL_CAPABILITIES.updateThread,
  [AGENT_CONTROL_QUEUE_MCP_TOOLS.queueEdit]: AGENT_CONTROL_CAPABILITIES.sendMessage,
  [AGENT_CONTROL_QUEUE_MCP_TOOLS.queueRemove]: AGENT_CONTROL_CAPABILITIES.sendMessage,
  [AGENT_CONTROL_MCP_TOOLS.createThreads]: AGENT_CONTROL_CAPABILITIES.createThreads,
  [AGENT_CONTROL_MCP_TOOLS.sendMessage]: AGENT_CONTROL_CAPABILITIES.sendMessage,
  [AGENT_CONTROL_MCP_TOOLS.interruptThread]: AGENT_CONTROL_CAPABILITIES.interruptThread,
};

const nodeOf = (link: NodeLinkOutbound) => ({
  environmentId: link.peerEnvironmentId,
  label: link.peerLabel,
});

export const makeLinkedNodeToolCall = (deps: LinkedNodeToolDeps): LinkedNodeToolCall => {
  const principalOf = (
    session: AgentControlSessionRecord,
    turnId?: AgentControlTurnAuthority["turnId"],
  ) => ({
    kind: "provider-session" as const,
    threadId: session.threadId,
    providerInstanceId: session.providerInstanceId,
    runtimeSessionId: session.runtimeSessionId,
    ...(turnId === undefined ? {} : { turnId }),
  });

  const requireCapabilities = (
    session: AgentControlSessionRecord,
    name: string,
    capabilities: ReadonlyArray<AgentControlCapability>,
    turnId?: AgentControlTurnAuthority["turnId"],
  ) =>
    Effect.forEach(
      capabilities,
      (requiredCapability) =>
        deps.policy.authorize({
          principal: principalOf(session, turnId),
          grantedCapabilities: session.grantedCapabilities,
          requiredCapability,
          operation: `mcp:${name}:linked-node`,
        }),
      { discard: true },
    ).pipe(
      Effect.mapError((error) =>
        error._tag === "AgentControlDisabledError"
          ? new ToolFailure("Agent Control is disabled.")
          : new ToolFailure("Capability denied."),
      ),
    );

  const resolveLink = (reference: string) =>
    Effect.gen(function* () {
      const links = yield* deps.nodeLinks.list;
      const resolved = resolveLinkedNode(links.outbound, reference);
      if (!resolved.ok) return yield* failTool(resolved.reason);
      return resolved.link;
    });

  /**
   * Runs `use` with the link's client. A read the link itself failed answers with why (the
   * connection, or the target refusing the call), not with a generic read failure.
   */
  const onPeer = <A>(
    link: NodeLinkOutbound,
    use: (
      client: NodeLinkRpcClient,
      onProblem: (detail: string) => void,
    ) => Effect.Effect<A, ToolFailure>,
  ) => {
    let problem: string | undefined;
    return deps.nodeLinks
      .withPeer(link.linkId, (client) =>
        use(client, (detail) => {
          problem ??= detail;
        }),
      )
      .pipe(
        Effect.mapError((error) =>
          error._tag === "NodeLinkRpcError"
            ? new ToolFailure(`${link.peerLabel} could not be reached: ${error.message}`)
            : problem !== undefined
              ? new ToolFailure(`${link.peerLabel} did not answer the read: ${problem}`)
              : error,
        ),
      );
  };

  const remoteCall = <A, E>(effect: Effect.Effect<A, E>, onProblem: (detail: string) => void) =>
    effect.pipe(
      Effect.mapError((error) => {
        const detail = describeLinkedNodeFailure(error);
        onProblem(detail);
        return new ToolFailure(detail);
      }),
    );

  const read = (session: AgentControlSessionRecord, name: string, args: unknown) =>
    Effect.gen(function* () {
      yield* requireCapabilities(session, name, [
        AGENT_CONTROL_CAPABILITIES.read,
        AGENT_CONTROL_CAPABILITIES.readNodes,
      ]);
      const reference = (args as { readonly node: string }).node;
      switch (name) {
        case AGENT_CONTROL_MCP_TOOLS.capabilities: {
          const link = yield* resolveLink(
            yield* decodeToolArgs(AgentControlMcpNodeReference, reference),
          );
          const config = yield* onPeer(link, (client, onProblem) =>
            remoteCall(client[WS_METHODS.serverGetConfig]({}), onProblem),
          );
          const writeTools =
            link.role === "viewer" ||
            !session.grantedCapabilities.includes(AGENT_CONTROL_CAPABILITIES.controlNodes)
              ? []
              : LINKED_NODE_WRITE_TOOLS.filter((tool) =>
                  session.grantedCapabilities.includes(WRITE_CAPABILITIES[tool]!),
                );
          return {
            node: nodeOf(link),
            role: link.role,
            agentWrites: link.agentWrites,
            readOnly: writeTools.length === 0,
            tools: [
              ...LINKED_NODE_READ_TOOLS.filter(
                (tool) => link.role !== "viewer" || tool !== "ryco_read_thread_file",
              ),
              ...writeTools,
            ],
            providerInstances: config.providers.map(toInstanceSummary),
          };
        }
        case AGENT_CONTROL_MCP_TOOLS.listProjects: {
          const input = yield* decodeToolArgs(AgentControlMcpListProjectsInput, args);
          const link = yield* resolveLink(reference);
          const shell = yield* onPeer(link, (client, onProblem) =>
            remoteCall(linkedShell(client, { threads: false, archived: false }), onProblem),
          );
          return { ...(yield* projectsPage(shell.projects, input)), node: nodeOf(link) };
        }
        case "ryco_read_project": {
          const input = yield* decodeToolArgs(AgentControlReadProjectInput, args);
          const link = yield* resolveLink(reference);
          const shell = yield* onPeer(link, (client, onProblem) =>
            remoteCall(linkedShell(client, { threads: false, archived: false }), onProblem),
          );
          const project = shell.projects.find((item) => item.id === input.projectId);
          if (!project) return yield* failTool("Project not found.");
          return sanitizeInspection({ ...toProjectPreferences(project), node: nodeOf(link) });
        }
        case "ryco_search_threads": {
          const { node, ...input } = yield* decodeToolArgs(AgentControlSearchThreadsInput, args);
          const link = yield* resolveLink(node!);
          const hits = yield* onPeer(link, (client, onProblem) =>
            remoteCall(
              client[ORCHESTRATION_WS_METHODS.searchThreadMessages]({
                ...input,
                limit: input.limit ?? 20,
              }),
              onProblem,
            ),
          );
          return sanitizeInspection(hits.map((hit) => ({ ...hit, node: nodeOf(link) })));
        }
        case "ryco_read_thread_diff": {
          const { node, ...input } = yield* decodeToolArgs(AgentControlReadDiffInput, args);
          const link = yield* resolveLink(node!);
          const diff = yield* onPeer(link, (client, onProblem) =>
            remoteCall(client[ORCHESTRATION_WS_METHODS.getFullThreadDiff](input), onProblem),
          );
          return sanitizeInspection({ ...diff, node: nodeOf(link) });
        }
        case AGENT_CONTROL_MCP_TOOLS.listThreads: {
          const input = yield* decodeToolArgs(AgentControlMcpListThreadsInput, args);
          const link = yield* resolveLink(reference);
          const shell = yield* onPeer(link, (client, onProblem) =>
            remoteCall(
              linkedShell(client, { threads: true, archived: input.includeArchived === true }),
              onProblem,
            ),
          );
          // Temporary chats stay out, as in this node's own list.
          const threads = shell.threads.filter((thread) => thread.temporary === undefined);
          return { ...(yield* threadsPage(threads, input)), node: nodeOf(link) };
        }
        case AGENT_CONTROL_MCP_TOOLS.readThread: {
          const input = yield* decodeToolArgs(AgentControlMcpReadThreadInput, args);
          const link = yield* resolveLink(reference);
          const page = yield* onPeer(link, (client, onProblem) =>
            readThreadPage(linkedThreadReadSource(client, onProblem), input),
          );
          return { ...page, node: nodeOf(link) };
        }
        case "ryco_inspect_thread": {
          const input = yield* decodeToolArgs(AgentControlInspectThreadInput, args);
          const link = yield* resolveLink(reference);
          if (input.section === "terminals") {
            if (link.role === "viewer")
              return yield* failTool("Terminal output requires an operator link.");
            const output = yield* onPeer(link, (client, onProblem) =>
              Effect.gen(function* () {
                const thread = yield* remoteCall(
                  linkedThreadShell(client, input.threadId),
                  onProblem,
                );
                if (Option.isNone(thread)) return yield* failTool("Thread not found.");
                return yield* remoteCall(
                  client[WS_METHODS.inspectThreadTerminals]({ threadId: input.threadId }),
                  onProblem,
                );
              }),
            );
            return sanitizeInspection({ ...output, node: nodeOf(link) });
          }
          const result = yield* onPeer(link, (client, onProblem) =>
            inspectThread({ projections: linkedThreadReadSource(client, onProblem) }, input).pipe(
              Effect.mapError((error) =>
                error instanceof ToolFailure
                  ? error
                  : new ToolFailure(
                      "Inspection failed: check the identifier, arguments and history cursor.",
                    ),
              ),
            ),
          );
          return sanitizeInspection({ ...result, node: nodeOf(link) });
        }
        case "ryco_read_thread_file": {
          const input = yield* decodeToolArgs(AgentControlReadThreadFileInput, args);
          const link = yield* resolveLink(reference);
          const file = yield* onPeer(link, (client, onProblem) =>
            Effect.gen(function* () {
              const thread = yield* remoteCall(
                linkedThreadShell(client, input.threadId),
                onProblem,
              );
              if (Option.isNone(thread)) return yield* failTool("Thread not found.");
              const shell = yield* remoteCall(
                linkedShell(client, { threads: false, archived: false }),
                onProblem,
              );
              const project = shell.projects.find(
                (candidate) => candidate.id === thread.value.projectId,
              );
              if (project === undefined) return yield* failTool("Project not found.");
              // The target checks the path against its own workspace roots, at the link's role
              // (file reads need an operator link).
              return yield* client[WS_METHODS.projectsReadFile]({
                cwd: thread.value.worktreePath ?? project.workspaceRoot,
                relativePath: input.relativePath,
              }).pipe(
                Effect.mapError(
                  (error) =>
                    new ToolFailure(
                      `${link.peerLabel} refused the file read: ${describeLinkedNodeFailure(error)}`,
                    ),
                ),
              );
            }),
          );
          return sanitizeInspection({ ...file, node: nodeOf(link) });
        }
        case "ryco_wait_threads": {
          const input = yield* decodeToolArgs(AgentControlWaitThreadsInput, args);
          const link = yield* resolveLink(reference);
          const result = yield* onPeer(link, (client, onProblem) =>
            waitThreads(
              linkedThreadReadSource(client, onProblem),
              input,
              deps.policy.requireEnabled(`mcp:${name}:linked-node`).pipe(
                Effect.as(allThreadsVisible),
                Effect.mapError(() => new ToolFailure("Agent Control is disabled.")),
              ),
              { recheckMs: LINKED_NODE_WAIT_RECHECK_MS },
            ).pipe(
              Effect.mapError((error) =>
                error instanceof ToolFailure ? error : new ToolFailure("Thread read failed."),
              ),
            ),
          );
          return sanitizeInspection({ ...result, node: nodeOf(link) });
        }
        case AGENT_CONTROL_QUEUE_MCP_TOOLS.queueList: {
          const input = yield* decodeToolArgs(AgentControlQueueListInput, args);
          const link = yield* resolveLink(reference);
          const queue = yield* onPeer(link, (client, onProblem) =>
            linkedThreadReadSource(client, onProblem).getThreadWindow!({
              threadId: input.threadId,
              limits: { messages: 1, proposedPlans: 1, activities: 1, checkpoints: 1 },
            }).pipe(
              Effect.map(
                (window): ThreadFollowUpQueue =>
                  window.thread.followUpQueue ?? { entries: [], hold: null },
              ),
              Effect.mapError((error) =>
                error._tag === "OrchestrationThreadHistoryError" &&
                error.reason === "thread-not-found"
                  ? new ToolFailure("Thread not found.")
                  : new ToolFailure("Thread read failed."),
              ),
            ),
          );
          return {
            threadId: input.threadId,
            followUpQueue: toMcpFollowUpQueue(queue, {
              threadId: session.threadId,
              linkId: link.linkId,
            }),
            node: nodeOf(link),
          };
        }
        default:
          return yield* failTool("Unknown tool.");
      }
    });

  const write = (
    session: AgentControlSessionRecord,
    name: string,
    args: unknown,
    expectedLinkId?: string,
  ) =>
    Effect.gen(function* () {
      const authority = Option.filter(
        yield* deps.registry.getTurnAuthority(session.sessionId),
        (value) => value.sessionId === session.sessionId && value.threadId === session.threadId,
      );
      if (Option.isNone(authority)) {
        return yield* failTool("Exact active-turn write authority is unavailable.");
      }
      const turnId = authority.value.turnId;
      yield* requireCapabilities(
        session,
        name,
        [
          WRITE_CAPABILITIES[name]!,
          AGENT_CONTROL_CAPABILITIES.readNodes,
          AGENT_CONTROL_CAPABILITIES.controlNodes,
        ],
        turnId,
      );
      const submit = (
        link: NodeLinkOutbound,
        requestId: Parameters<typeof submitAgentControlMutation>[1]["requestId"],
        plan: AgentControlActionPlan,
      ) =>
        expectedLinkId !== undefined && link.linkId !== expectedLinkId
          ? failTool("The delegated task's link has been replaced.")
          : link.role === "viewer"
            ? failTool(
                `The link to ${link.peerLabel} only lets this node read. The owner can make it an operator link in Settings → Devices & connections → Linked devices.`,
              )
            : deps.submit({ session, authority: authority.value, requestId, plan });
      switch (name) {
        case AGENT_CONTROL_MCP_TOOLS.createThreads: {
          const input = yield* decodeToolArgs(AgentControlMcpCreateThreadsInput, args);
          if (input.entries.some((entry) => (entry.artifacts?.length ?? 0) > 0)) {
            return yield* failTool(
              "Artifacts are not handed over to threads on linked nodes. Leave out artifacts, or create the thread on this node.",
            );
          }
          if (input.entries.some((entry) => entry.localTaskId !== undefined)) {
            return yield* failTool(
              "Tasks are this node's own list: a thread on a linked node cannot start as a Task's chat.",
            );
          }
          if (input.maxConcurrent !== undefined) {
            return yield* failTool(
              "maxConcurrent does not apply on a linked node: its threads start at once there. Leave it out.",
            );
          }
          const link = yield* resolveLink(input.node!);
          return yield* submit(link, input.requestId, {
            kind: "createThreads",
            node: linkedNodeTargetOf(link),
            entries: yield* createThreadEntries(input),
          });
        }
        case AGENT_CONTROL_MCP_TOOLS.sendMessage: {
          const input = yield* decodeToolArgs(AgentControlMcpSendMessageInput, args);
          const link = yield* resolveLink(input.node!);
          return yield* submit(link, input.requestId, {
            ...sendMessagePlan(input),
            node: linkedNodeTargetOf(link),
          });
        }
        case AGENT_CONTROL_QUEUE_MCP_TOOLS.queueEdit:
        case AGENT_CONTROL_QUEUE_MCP_TOOLS.queueRemove: {
          const input =
            name === AGENT_CONTROL_QUEUE_MCP_TOOLS.queueEdit
              ? yield* decodeToolArgs(AgentControlQueueEditInput, args)
              : yield* decodeToolArgs(AgentControlQueueRemoveInput, args);
          const link = yield* resolveLink(input.node!);
          return yield* submit(link, AgentControlRequestId.make(crypto.randomUUID()), {
            kind: "linkedQueueChange",
            node: linkedNodeTargetOf(link),
            threadId: input.threadId,
            change:
              "messageIds" in input
                ? { kind: "remove", messageIds: [...new Set(input.messageIds)] }
                : {
                    kind: "edit",
                    messageId: input.messageId,
                    expectedRevision: input.expectedRevision,
                    text: input.text,
                  },
          });
        }
        case AGENT_CONTROL_MCP_TOOLS.updateThread: {
          const input = yield* decodeToolArgs(AgentControlMcpUpdateThreadInput, args);
          const link = yield* resolveLink(input.node!);
          return yield* submit(link, input.requestId, {
            ...updateThreadPlan(input),
            node: linkedNodeTargetOf(link),
          });
        }
        case AGENT_CONTROL_MCP_TOOLS.interruptThread: {
          const input = yield* decodeToolArgs(AgentControlMcpInterruptThreadInput, args);
          const link = yield* resolveLink(input.node!);
          return yield* submit(link, input.requestId, {
            ...interruptThreadPlan(input),
            node: linkedNodeTargetOf(link),
          });
        }
        default:
          return yield* failTool("Unknown tool.");
      }
    });

  return (session, name, args, expectedLinkId) =>
    (LINKED_NODE_WRITE_TOOLS.some((tool) => tool === name)
      ? write(session, name, args, expectedLinkId)
      : read(session, name, args)
    ).pipe(
      Effect.map((result): AgentControlMcpToolResult => ({
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: result,
      })),
      Effect.catch((failure) =>
        Effect.succeed<AgentControlMcpToolResult>({
          content: [{ type: "text", text: failure.reason }],
          isError: true,
        }),
      ),
      Effect.catchDefect(() =>
        Effect.succeed<AgentControlMcpToolResult>({
          content: [{ type: "text", text: "Tool execution failed." }],
          isError: true,
        }),
      ),
    );
};
