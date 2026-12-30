import { AgentControlProposalId, TurnId, type OrchestrationThreadShell } from "@ryco/contracts";
import type { HubAppThreadRun } from "@ryco/contracts/hub-app-calls";
import { isAttachmentOnlyMessage } from "@ryco/shared/turnReply";
import { Effect, Option } from "effect";

import { messageIdFrom } from "../agentControl/integrationMessages.ts";
import { operationSlug } from "../agentControl/operationSlug.ts";
import { targetThreadId } from "./hubAppChanges.ts";
import type { HubAppRequestContext } from "./hubAppRequest.ts";
import { toHubAppMessage } from "./hubAppViews.ts";

/**
 * Resolve a start or send from its immutable receipt, scoped to this integration. The proposal
 * id guards against request id reuse. Keep the actual message id (which embeds the app name)
 * local to the node.
 */
const resolveRun = (context: HubAppRequestContext, thread: OrchestrationThreadShell, id: string) =>
  Effect.gen(function* () {
    const scope = { threadId: thread.id, projectId: thread.projectId };
    if (!id.startsWith("message:")) {
      const turnId = id.startsWith("turn:") ? id.slice(5) : id;
      return turnId ? { ...scope, turnId: TurnId.make(turnId) } : null;
    }
    const proposalId = id.slice("message:".length);
    const find = context.deps.proposals.findCompletedRequest;
    if (!find || !/^[0-9a-f-]{36}$/u.test(proposalId)) return null;
    const proposal = Option.getOrNull(
      yield* find(context.integration.integrationId, AgentControlProposalId.make(proposalId)),
    );
    if (
      !proposal ||
      proposal.proposalId !== proposalId ||
      proposal.status !== "completed" ||
      proposal.principal.kind !== "external-integration" ||
      proposal.principal.integrationId !== context.integration.integrationId ||
      targetThreadId(proposal) !== thread.id ||
      (proposal.plan.kind !== "createThreads" && proposal.plan.kind !== "sendMessage")
    )
      return null;
    const execution = proposal.result?.execution;
    if (!execution) return null;
    const messageId = messageIdFrom(
      proposal.principal,
      operationSlug(execution.operationId),
      proposal.plan.kind === "createThreads" ? "create-0" : "send-message",
    );
    return { ...scope, messageId };
  });

export const readRun = (
  context: HubAppRequestContext,
  thread: OrchestrationThreadShell,
  turnId: string,
  includeReply: boolean,
) =>
  Effect.gen(function* () {
    const { getThreadRun, getThreadMessageById } = context.deps.projections;
    const target = yield* resolveRun(context, thread, turnId);
    const unknown: HubAppThreadRun = { turnId, status: "unknown", reply: null };
    if (!target || !getThreadRun) return unknown;
    const run = yield* getThreadRun(target);
    const status: HubAppThreadRun = {
      turnId,
      status: run.status,
      ...(run.timestamp === undefined ? {} : { timestamp: run.timestamp }),
      reply: null,
    };
    if (!includeReply || run.status !== "completed" || !run.replyId || !getThreadMessageById)
      return status;
    const message = Option.getOrNull(
      yield* getThreadMessageById({
        threadId: thread.id,
        messageId: run.replyId,
      }),
    );
    if (
      !message ||
      message.role !== "assistant" ||
      message.turnId !== run.turnId ||
      message.streaming ||
      isAttachmentOnlyMessage(message)
    )
      return status;
    return { ...status, reply: toHubAppMessage(message, 8_000) };
  });
