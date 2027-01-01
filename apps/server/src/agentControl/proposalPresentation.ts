/**
 * Approval-card risk tags and prompt summaries for Agent Control plans.
 * Shared by every MCP ingress so a plan is presented identically to the
 * approving user regardless of which principal requested it.
 *
 * @module agentControl/proposalPresentation
 */
import {
  AGENT_CONTROL_RISK_TAGS,
  type AgentControlActionPlan,
  type AgentControlMcpServerChange,
  type AgentControlRiskTag,
  type RuntimeMode,
} from "@ryco/contracts";
import { agentMcpServerSummary } from "@ryco/shared/agentTools";

/** The whole server, so the owner approves exactly the command or address and the names. */
const mcpServerChangeSummary = (change: AgentControlMcpServerChange): string => {
  if (change.server === null) return `Remove MCP server ${change.name}`;
  const transport = change.server.transport;
  const variables = (transport.type === "stdio" ? transport.env : transport.headers)
    .map((variable) => `${variable.name}=${variable.value}`)
    .join(", ");
  return [
    `${change.replaces ? "Replace" : "Add"} MCP server ${change.name}: ${transport.type === "stdio" ? "runs" : "calls"} ${agentMcpServerSummary(transport)}`,
    variables.length > 0
      ? `${transport.type === "stdio" ? "environment" : "headers"} ${variables}`
      : undefined,
    change.server.enabled ? "on for every thread on this node" : undefined,
    change.projectId !== undefined ? `on for project ${change.projectId}` : undefined,
  ]
    .filter((part) => part !== undefined)
    .join("; ");
};

/** The setup command and follow-up thread an `importProject` or `copyProjectToNode` plan runs. */
const projectSetupRiskTags = (plan: {
  readonly setup: unknown;
  readonly followUpThread: { readonly runtimeMode: RuntimeMode } | null;
}): Array<AgentControlRiskTag> => [
  ...(plan.setup !== null || plan.followUpThread !== null
    ? [AGENT_CONTROL_RISK_TAGS.runsCommands]
    : []),
  ...(plan.followUpThread === null
    ? []
    : [
        AGENT_CONTROL_RISK_TAGS.createsThreads,
        AGENT_CONTROL_RISK_TAGS.startsProviderTurn,
        ...(plan.followUpThread.runtimeMode === "approval-required"
          ? []
          : [AGENT_CONTROL_RISK_TAGS.elevatedRuntimeMode]),
      ]),
];

/** Where a thread plan acts, named on the card: nothing for this node. */
const onLinkedNode = (node: { readonly label: string } | undefined): string =>
  node === undefined ? "" : ` on ${node.label}`;

export const agentControlRiskTagsForPlan = (
  plan: AgentControlActionPlan,
): Array<AgentControlRiskTag> => {
  switch (plan.kind) {
    case "deleteLocalTask":
      return [AGENT_CONTROL_RISK_TAGS.removesLocalTask];
    case "pullRequestWatch":
      // Reads only; its wakes go through the same idle, scope and permission fences as any.
      return [];
    case "worktreeHandoff":
      // Its continuation is the chat's own next turn, queued like any of its follow-ups.
      return [AGENT_CONTROL_RISK_TAGS.modifiesThreadMetadata];
    case "pullRequestAction":
      return plan.action.kind === "merge" || plan.action.kind === "mergeChain"
        ? [AGENT_CONTROL_RISK_TAGS.forgeWrite, AGENT_CONTROL_RISK_TAGS.mergesPullRequest]
        : [AGENT_CONTROL_RISK_TAGS.forgeWrite];
    case "createThreads": {
      const tags = [
        AGENT_CONTROL_RISK_TAGS.createsThreads,
        AGENT_CONTROL_RISK_TAGS.startsProviderTurn,
      ];
      if (plan.entries.some((entry) => entry.envMode === "local")) {
        tags.push(AGENT_CONTROL_RISK_TAGS.sharedLocalCheckout);
      }
      if (plan.entries.some((entry) => entry.runtimeMode === "full-access")) {
        tags.push(AGENT_CONTROL_RISK_TAGS.elevatedRuntimeMode);
      }
      if (plan.node !== undefined) tags.push(AGENT_CONTROL_RISK_TAGS.crossNode);
      return tags;
    }
    case "sendMessage":
      return plan.node === undefined
        ? [AGENT_CONTROL_RISK_TAGS.startsProviderTurn]
        : [AGENT_CONTROL_RISK_TAGS.startsProviderTurn, AGENT_CONTROL_RISK_TAGS.crossNode];
    case "interruptThread":
      return plan.node === undefined
        ? [AGENT_CONTROL_RISK_TAGS.interruptsThread]
        : [AGENT_CONTROL_RISK_TAGS.interruptsThread, AGENT_CONTROL_RISK_TAGS.crossNode];
    case "updateThread":
    case "linkedQueueChange":
      return plan.node === undefined
        ? [AGENT_CONTROL_RISK_TAGS.modifiesThreadMetadata]
        : [AGENT_CONTROL_RISK_TAGS.modifiesThreadMetadata, AGENT_CONTROL_RISK_TAGS.crossNode];
    case "removeQueuedMessages":
      return [AGENT_CONTROL_RISK_TAGS.modifiesThreadMetadata];
    case "runCommand":
      return [AGENT_CONTROL_RISK_TAGS.runsCommands];
    case "createWorktree":
    case "workspaceLifecycle":
      return [AGENT_CONTROL_RISK_TAGS.workspaceLifecycle];
    case "createProject":
      return [AGENT_CONTROL_RISK_TAGS.createsProject];
    case "updateProject":
      return [AGENT_CONTROL_RISK_TAGS.modifiesProjectMetadata];
    case "removeProject":
      return [
        AGENT_CONTROL_RISK_TAGS.removesProject,
        ...(plan.expectedThreadIds.length > 0 ? [AGENT_CONTROL_RISK_TAGS.removesThreads] : []),
      ];
    case "changeSettings":
      return plan.change.kind === "mcpServer" && plan.change.server !== null
        ? [AGENT_CONTROL_RISK_TAGS.changesSettings, AGENT_CONTROL_RISK_TAGS.runsCommands]
        : [AGENT_CONTROL_RISK_TAGS.changesSettings];
    case "createAutomation":
      return [AGENT_CONTROL_RISK_TAGS.createsAutomation];
    case "updateAutomation":
      return [AGENT_CONTROL_RISK_TAGS.modifiesAutomation];
    case "cancelAutomation":
      return [AGENT_CONTROL_RISK_TAGS.cancelsAutomation];
    case "automationRun":
      // A heartbeat queues into an existing chat; any other run creates one.
      return plan.execution.target === undefined
        ? [
            AGENT_CONTROL_RISK_TAGS.scheduledRun,
            AGENT_CONTROL_RISK_TAGS.createsThreads,
            AGENT_CONTROL_RISK_TAGS.startsProviderTurn,
          ]
        : [AGENT_CONTROL_RISK_TAGS.scheduledRun, AGENT_CONTROL_RISK_TAGS.startsProviderTurn];
    case "deviceOpenUrl":
      return [AGENT_CONTROL_RISK_TAGS.deviceMutation, AGENT_CONTROL_RISK_TAGS.deviceOpenWorld];
    case "deviceBoot":
    case "deviceAttach":
    case "deviceDetach":
    case "deviceStartRecording":
    case "deviceStopRecording":
    case "deviceShutdown":
      return [AGENT_CONTROL_RISK_TAGS.deviceMutation, AGENT_CONTROL_RISK_TAGS.deviceLifecycle];
    case "deviceInstall":
    case "deviceLaunch":
    case "deviceTap":
    case "deviceSwipe":
    case "devicePressButton":
    case "deviceControlConsent":
      return [AGENT_CONTROL_RISK_TAGS.deviceMutation];
    case "terminalControlConsent":
      return [AGENT_CONTROL_RISK_TAGS.terminalInput, AGENT_CONTROL_RISK_TAGS.runsCommands];
    case "importProject":
      return [AGENT_CONTROL_RISK_TAGS.createsProject, ...projectSetupRiskTags(plan)];
    case "copyProjectToNode":
      return [
        AGENT_CONTROL_RISK_TAGS.createsProject,
        AGENT_CONTROL_RISK_TAGS.crossNode,
        ...(plan.bringCommits || plan.bringChanges
          ? [AGENT_CONTROL_RISK_TAGS.copiesWorkspaceContent]
          : []),
        ...projectSetupRiskTags(plan),
      ];
  }
};

/** Where a heartbeat's runs go: the queue of an existing thread. */
const automationTargetSummary = (execution: {
  readonly target?: { readonly threadId: string } | undefined;
}) => (execution.target === undefined ? "" : `, queued in thread ${execution.target.threadId}`);

export const agentControlPromptSummaryForPlan = (plan: AgentControlActionPlan): string => {
  switch (plan.kind) {
    case "deleteLocalTask":
      return `Delete task "${plan.title.slice(0, 200)}" with its files; its chats are kept`;
    case "pullRequestWatch": {
      const pullRequest =
        plan.number !== undefined
          ? `pull request #${plan.number}`
          : plan.url !== undefined
            ? `pull request ${plan.url.slice(0, 200)}`
            : "the pull request";
      return plan.watching
        ? `Watch ${pullRequest} for thread ${plan.threadId}`
        : `Stop watching ${pullRequest} for thread ${plan.threadId}`;
    }
    case "worktreeHandoff":
      return `Move thread ${plan.threadId} into a new worktree on branch ${plan.branch.slice(0, 200)}`;
    case "pullRequestAction":
      return agentControlPullRequestActionSummary(plan);
    case "createThreads": {
      const tasks = plan.entries.filter((entry) => entry.localTaskId !== undefined).length;
      const threads = `Create ${plan.entries.length} thread${plan.entries.length === 1 ? "" : "s"}`;
      const located = plan.node === undefined ? threads : `${threads} on ${plan.node.label}`;
      const created = tasks === 0 ? located : `${located}, ${tasks} started from a task`;
      return plan.maxConcurrent === undefined || plan.node !== undefined
        ? created
        : `${created}. At most ${plan.maxConcurrent} run at once`;
    }
    case "sendMessage":
      return `Send a message to thread ${plan.threadId}${onLinkedNode(plan.node)}`;
    case "interruptThread":
      return `Interrupt thread ${plan.threadId}${onLinkedNode(plan.node)}`;
    case "updateThread":
      return `Update thread ${plan.threadId}${onLinkedNode(plan.node)}`;
    case "linkedQueueChange":
      return `${plan.change.kind === "edit" ? "Edit" : "Remove"} queued messages in thread ${plan.threadId}${onLinkedNode(plan.node)}`;
    case "removeQueuedMessages":
      return `Remove ${plan.messages.length} queued message${plan.messages.length === 1 ? "" : "s"} in thread ${plan.threadId}`;
    case "runCommand":
      return `Run a command in the folder of thread ${plan.threadId}`;
    case "createWorktree":
      return `Create worktree on ${plan.branch} from ${plan.baseRef}`;
    case "workspaceLifecycle":
      return `${plan.action} workspace ${plan.expected.workspaceId}; ${plan.checkoutMode}; ${plan.sessions} sessions; ${plan.deleteBranch ? "delete" : "retain"} branch`;
    case "createProject":
      return `Create project ${plan.title}`;
    case "updateProject":
      return `Update project ${plan.projectId}`;
    case "removeProject":
      return `Unlink project ${plan.expected.title}; workspace files will be retained`;
    case "changeSettings":
      if (plan.change.kind === "mcpServer") return mcpServerChangeSummary(plan.change);
      return plan.change.kind === "providerUpdateChecks" && plan.change.startsAutomaticUpdates
        ? "Turn on provider update checks; this node's automatic updates would start installing CLI updates (and, on a CLI service node, Ryco's own releases)"
        : `Change ${plan.change.kind}`;
    case "createAutomation":
      return `Create automation ${plan.automationId}${automationTargetSummary(plan.definition.execution)}; each run requires separate approval`;
    case "updateAutomation":
      return `Update automation ${plan.automationId} from revision ${plan.before.revision}${automationTargetSummary(plan.after.execution)}`;
    case "cancelAutomation":
      return `Cancel future runs for automation ${plan.automationId}`;
    case "automationRun":
      return `Approve scheduled run ${plan.runId}${automationTargetSummary(plan.execution)}`;
    case "deviceBoot":
    case "deviceAttach":
    case "deviceDetach":
    case "deviceInstall":
    case "deviceLaunch":
    case "deviceOpenUrl":
    case "deviceTap":
    case "deviceSwipe":
    case "devicePressButton":
    case "deviceStartRecording":
    case "deviceStopRecording":
    case "deviceShutdown":
      return plan.executionSummary;
    case "deviceControlConsent":
      return `Allow routine input on device ${plan.udid} for this task`;
    case "terminalControlConsent":
      return `Allow the agent to type in terminal ${plan.terminalId} for this task`;
    // Titles only: repository URLs, paths and node labels stay out of audit rows.
    case "importProject":
      return `Set up project ${plan.title.slice(0, 200)} from a repository on this node`;
    case "copyProjectToNode":
      return `Copy project ${plan.source.title.slice(0, 200)} to another node`;
  }
};

/** One line for a pull request action: what happens to which pull request (no bodies). */
export const agentControlPullRequestActionSummary = (
  plan: Extract<AgentControlActionPlan, { kind: "pullRequestAction" }>,
): string => {
  const pr = `pull request #${plan.pullRequest.number}`;
  const action = plan.action;
  switch (action.kind) {
    case "comment":
      return `Comment on ${pr}`;
    case "reply":
      return [
        action.body === undefined ? null : `Reply in a review thread of ${pr}`,
        action.resolved === undefined
          ? null
          : `${action.resolved ? "Resolve" : "Reopen"} the review thread${action.body === undefined ? ` on ${pr}` : ""}`,
      ]
        .filter((part) => part !== null)
        .join(" and ");
    case "update": {
      const changes = [
        action.title === undefined ? null : "title",
        action.body === undefined ? null : "description",
        action.draft === undefined ? null : action.draft ? "back to draft" : "ready for review",
        action.state === undefined ? null : action.state === "closed" ? "close" : "reopen",
      ].filter((part) => part !== null);
      return `Update ${pr}: ${changes.join(", ")}`;
    }
    case "rerunChecks":
      return `Re-run the failed CI jobs of ${action.runs.length} run${action.runs.length === 1 ? "" : "s"} on ${pr}`;
    case "merge":
      return action.stackLayersBelow.length === 0
        ? `Merge ${pr} (${action.method})`
        : `Merge ${pr} with ${action.stackLayersBelow.length} stack layer${action.stackLayersBelow.length === 1 ? "" : "s"} below it (${action.method})`;
    case "mergeChain":
      return `Merge a chain of ${action.pullRequests.length} pull requests (${action.method})`;
  }
};
