/**
 * Agent Control on linked nodes (`docs/plans/2026-12-12-linked-nodes.md`): which outbound link a
 * tool's `node` names, and what a thread plan with a linked node means for authorization.
 *
 * Only this node's outbound links are candidates: a node an app published to the node directory
 * but never linked cannot be acted on. Pure, so the tools, the validator and execution share it.
 *
 * @module agentControl/linkedNodes
 */
import type {
  AgentControlActionPlan,
  AgentControlLinkedNodeTarget,
  AgentControlPrincipal,
} from "@ryco/contracts";
import type { NodeLinkOutbound } from "@ryco/contracts/node-links";

/**
 * `node` on the tools that act on a linked node (`Mcp/linkedNodeTools.ts`): an outbound link's
 * environment id or label, as `ryco_list_nodes` shows. The external endpoint never offers it.
 * About seventeen tools repeat it, so it stays a few words; the contract
 * (`AgentControlMcpNodeReference`) checks its length.
 */
export const linkedNodeSchemaProperty = {
  type: "string",
  description: "Linked node to act on: id or label from ryco_list_nodes.",
} as const;

/** The private tools that take `node`; the reads and writes `Mcp/linkedNodeTools.ts` serves. */
export const LINKED_NODE_READ_TOOLS = [
  "ryco_capabilities",
  "ryco_list_projects",
  "ryco_read_project",
  "ryco_search_threads",
  "ryco_read_thread_diff",
  "ryco_list_threads",
  "ryco_read_thread",
  "ryco_inspect_thread",
  "ryco_read_thread_file",
  "ryco_wait_threads",
  "ryco_queue_list",
] as const;
export const LINKED_NODE_WRITE_TOOLS = [
  "ryco_create_threads",
  "ryco_send_message",
  "ryco_interrupt_thread",
  "ryco_update_thread",
  "ryco_queue_edit",
  "ryco_queue_remove",
] as const;
export const LINKED_NODE_TOOLS: ReadonlyArray<string> = [
  ...LINKED_NODE_READ_TOOLS,
  ...LINKED_NODE_WRITE_TOOLS,
];

/** Whether a private tool call names a linked node (an explicit `node`, even an empty one). */
export const isLinkedNodeCall = (name: string, args: unknown): boolean =>
  LINKED_NODE_TOOLS.includes(name) &&
  typeof args === "object" &&
  args !== null &&
  "node" in args &&
  (args as { readonly node?: unknown }).node !== undefined;

/** A tool descriptor without `node`, for sessions that may not act on linked nodes. */
export const withoutLinkedNodeArgument = <
  D extends { readonly name: string; readonly inputSchema: Readonly<Record<string, unknown>> },
>(
  descriptor: D,
): D => {
  if (!LINKED_NODE_TOOLS.includes(descriptor.name)) return descriptor;
  const properties = descriptor.inputSchema.properties as Record<string, unknown> | undefined;
  if (properties === undefined || !("node" in properties)) return descriptor;
  const { node: _node, ...rest } = properties;
  return { ...descriptor, inputSchema: { ...descriptor.inputSchema, properties: rest } };
};

/** What `node` names: the outbound link, or why none (the candidates when it is ambiguous). */
export type LinkedNodeResolution =
  | { readonly ok: true; readonly link: NodeLinkOutbound }
  | { readonly ok: false; readonly reason: string };

const describeLink = (link: NodeLinkOutbound) => `"${link.peerLabel}" (${link.peerEnvironmentId})`;

/**
 * The outbound link `reference` names, resolved like `ryco_propose_project_copy`'s `target`: the
 * exact environment id, else a case-insensitive exact label, else a unique partial label. No
 * match or several fail, listing the candidates.
 */
export const resolveLinkedNode = (
  links: ReadonlyArray<NodeLinkOutbound>,
  reference: string,
): LinkedNodeResolution => {
  if (links.length === 0) {
    return {
      ok: false,
      reason:
        "This node is not linked to any other node. The owner links nodes in Settings → Devices & connections → Linked devices.",
    };
  }
  const wanted = reference.trim().toLowerCase();
  const byId = links.filter((link) => link.peerEnvironmentId === reference.trim());
  const byLabel = links.filter((link) => link.peerLabel.trim().toLowerCase() === wanted);
  const byPartialLabel =
    wanted.length === 0
      ? []
      : links.filter((link) => link.peerLabel.toLowerCase().includes(wanted));
  const matches = byId.length > 0 ? byId : byLabel.length > 0 ? byLabel : byPartialLabel;
  if (matches.length === 0) {
    return {
      ok: false,
      reason:
        `No linked node matches "${reference}". Linked nodes: ${links.map(describeLink).join(", ")}.`.slice(
          0,
          1_000,
        ),
    };
  }
  if (matches.length > 1) {
    return {
      ok: false,
      reason:
        `"${reference}" matches ${matches.length} linked nodes: ${matches.map(describeLink).join(", ")}. Pass the environmentId of the one you mean.`.slice(
          0,
          1_000,
        ),
    };
  }
  return { ok: true, link: matches[0]! };
};

/** The plan's record of a link, as the plan pins it when it is built. */
export const linkedNodeTargetOf = (link: NodeLinkOutbound): AgentControlLinkedNodeTarget => ({
  environmentId: link.peerEnvironmentId,
  linkId: link.linkId,
  label: link.peerLabel.slice(0, 120).trim(),
  agentWrites: link.agentWrites,
});

/** A chat that received linked work after an automatic request must resubmit for approval. */
export const LINKED_ORIGIN_WRITE_REFUSAL =
  "This chat received work over a link. Submit again for user approval before changing another node.";

/**
 * The step a linked create records once a task's turn start went out over the link
 * (`linkedNodeExecution.ts`). Each such step is one task on another node, counted toward the
 * delegating tree's task limit (`persistence/delegationTreeQueries.ts`).
 */
export const LINKED_THREAD_STARTED_STEP_PREFIX = "linked-turn-started:";

/** How often a waiting task on a linked node is read (each read is one or two RPCs). */
export const LINKED_CHILD_CHECK_INTERVAL_MS = 5_000;

/** The plans a linked node can carry. */
export type LinkedNodePlan = Extract<
  AgentControlActionPlan,
  {
    readonly kind:
      | "createThreads"
      | "sendMessage"
      | "interruptThread"
      | "updateThread"
      | "linkedQueueChange";
  }
>;

/** The linked node a plan acts on, or undefined for a plan on this node. */
export const linkedNodeOfPlan = (
  plan: AgentControlActionPlan,
): AgentControlLinkedNodeTarget | undefined =>
  plan.kind === "createThreads" ||
  plan.kind === "sendMessage" ||
  plan.kind === "interruptThread" ||
  plan.kind === "updateThread" ||
  plan.kind === "linkedQueueChange"
    ? plan.node
    : undefined;

export const isLinkedNodePlan = (
  plan: AgentControlActionPlan,
): plan is LinkedNodePlan & { readonly node: AgentControlLinkedNodeTarget } =>
  linkedNodeOfPlan(plan) !== undefined;

/**
 * Whether a private session's write on a linked node runs without asking: only when the link's
 * agent writes are `auto` (the owner's per-link choice). `ask` links wait for the user.
 */
export const isRoutineLinkedNodeWrite = (
  principal: AgentControlPrincipal,
  node: AgentControlLinkedNodeTarget,
): boolean =>
  principal.kind === "provider-session" && !principal.linkedOrigin && node.agentWrites === "auto";

/**
 * Why the plan's pinned link no longer stands (removed or replaced, or switched from `auto` to
 * `ask` since a routine plan was built), or null when it does. A plan the user approved stands
 * whatever the setting is now.
 */
export const linkedNodeTargetProblem = (
  target: AgentControlLinkedNodeTarget,
  current: NodeLinkOutbound | null,
): string | null => {
  if (current === null || current.linkId !== target.linkId) {
    return `This node is no longer linked to ${target.label}.`;
  }
  if (target.agentWrites === "auto" && current.agentWrites !== "auto") {
    return `The link to ${target.label} changed since the request was made; ask again.`;
  }
  return null;
};
