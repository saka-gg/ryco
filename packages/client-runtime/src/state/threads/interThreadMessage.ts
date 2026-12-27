/**
 * How a chat shows a message another chat, or an integration, sent it: who sent it, how that chat
 * relates to this one, and what happened. A delegated task reporting back is not the task taking charge of its
 * parent, so the copy names the sender and its relation and never a manager.
 */
import type { ThreadId, EnvironmentId, ScopedThreadRef } from "@ryco/contracts";
import type { ThreadLineage } from "@ryco/contracts/orchestration";
import {
  agentSentMessageSenderThreadId,
  isAgentSentMessageId,
  isDelegationResultMessageId,
  parseDelegationReturnSections,
  type DelegationReturnSection,
} from "@ryco/shared/interThreadMessage";
import { messageIntegrationOf, type MessageIntegration } from "@ryco/shared/messageIntegration";

import { scopeThreadRef } from "../../scoped.ts";
import { isDelegatedThreadLineage } from "./threadLineage.ts";

export type { DelegationReturnSection } from "@ryco/shared/interThreadMessage";
export type { MessageIntegration } from "@ryco/shared/messageIntegration";

export type InterThreadMessage =
  /** An agent's `ryco_send_message`. No sender when the node predates it. */
  | { readonly kind: "agent-message"; readonly senderThreadId: ThreadId | null }
  /** A connected app's or a paired MCP client's message. */
  | { readonly kind: "integration-message"; readonly integration: MessageIntegration }
  /** Results of tasks this chat delegated. Empty sections when the text has none known. */
  | {
      readonly kind: "delegation-result";
      readonly sections: ReadonlyArray<DelegationReturnSection>;
    };

/** A message from another chat, from its node-minted id; null for any other message. */
export function interThreadMessageOf(message: {
  readonly id?: string;
  readonly role: string;
  readonly text: string;
}): InterThreadMessage | null {
  const id = message.id;
  if (message.role !== "user" || id === undefined) return null;
  if (isAgentSentMessageId(id)) {
    const integration = messageIntegrationOf(id);
    if (integration !== null) return { kind: "integration-message", integration };
    return {
      kind: "agent-message",
      senderThreadId: agentSentMessageSenderThreadId(id) as ThreadId | null,
    };
  }
  if (isDelegationResultMessageId(id)) {
    return { kind: "delegation-result", sections: parseDelegationReturnSections(message.text) };
  }
  return null;
}

/** The integration that started this chat, from its first message; null for any other message. */
export function startingIntegrationOf(message: {
  readonly id?: string;
  readonly role: string;
}): MessageIntegration | null {
  if (message.role !== "user" || message.id === undefined) return null;
  const integration = messageIntegrationOf(message.id);
  return integration?.action === "started" ? integration : null;
}

/**
 * How the sending chat relates to this one: a task this chat delegated, the chat that delegated
 * this one, or neither.
 */
export type InterThreadRelation = "delegated-task" | "delegating-parent" | "unlinked";

export function interThreadRelationOf(input: {
  readonly threadId: ThreadId;
  readonly threadLineage: ThreadLineage | null | undefined;
  readonly senderThreadId: ThreadId | null;
  readonly senderLineage: ThreadLineage | null | undefined;
}): InterThreadRelation {
  if (input.senderThreadId === null) return "unlinked";
  if (
    isDelegatedThreadLineage(input.senderLineage) &&
    input.senderLineage.parentThreadId === input.threadId
  ) {
    return "delegated-task";
  }
  if (
    isDelegatedThreadLineage(input.threadLineage) &&
    input.threadLineage.parentThreadId === input.senderThreadId
  ) {
    return "delegating-parent";
  }
  return "unlinked";
}

export const INTER_THREAD_COPY = {
  /** What the sender did, after its name. */
  verb: {
    "delegated-task": "reported back",
    "delegating-parent": "sent a follow-up",
    unlinked: "sent a message",
  } satisfies Record<InterThreadRelation, string>,
  /** The relation line under it. */
  relation: {
    "delegated-task": "your delegated task",
    "delegating-parent": "delegated this chat",
    unlinked: "not linked to this chat",
  } satisfies Record<InterThreadRelation, string>,
  delegatedTasks: "your delegated tasks",
  /** Under an integration's name: how it reaches this chat. */
  integration: {
    app: "connected app",
    mcp: "MCP integration",
  } satisfies Record<MessageIntegration["via"], string>,
  /** Above the first message, before the name of the integration that started the chat. */
  startedBy: "Started by",
  /** A message whose id names nobody (an older node). */
  unknownSender: "Another agent",
  /** A chat this client does not know (yet). */
  unknownThread: "Another chat",
  /** A returned task this client does not know (yet). */
  unknownTask: "A delegated task",
  /** A returned task with no summary. */
  noSummary: "It returned no summary.",
} as const;

const RETURN_VERBS: Readonly<Record<string, string>> = {
  completed: "finished and returned its result",
  error: "failed",
  interrupted: "was interrupted",
  stopped: "stopped without finishing",
  "start-failed": "failed to start",
  advanced: "got a follow-up before its result",
  archived: "was archived",
  "request-failed": "was never created",
  expired: "ran out of time",
};

/** What a returned task did, after its name ("finished and returned its result"). */
export function delegationReturnVerb(section: Pick<DelegationReturnSection, "state">): string {
  return RETURN_VERBS[section.state] ?? "returned";
}

export type DelegationReturnTone = "success" | "danger" | "muted";

export function delegationReturnTone(
  section: Pick<DelegationReturnSection, "state">,
): DelegationReturnTone {
  if (section.state === "completed") return "success";
  if (section.state === "error" || section.state === "start-failed") return "danger";
  return "muted";
}

/** The heading of a result with several tasks ("3 delegated tasks reported back"). */
export function delegationReturnsHeadline(count: number): string {
  return `${count} delegated tasks reported back`;
}

/** A task run on another node can have the same thread id as a local chat. */
export function delegationReturnTarget(
  environmentId: EnvironmentId,
  section: DelegationReturnSection,
): ScopedThreadRef | null {
  if (!section.childThreadId || section.linkedEnvironmentId === null) return null;
  return scopeThreadRef(
    (section.linkedEnvironmentId as EnvironmentId | undefined) ?? environmentId,
    section.childThreadId as ThreadId,
  );
}

/** Only an intact, node-authored report in its own coordinator accepts a reply. */
export function canReplyToDelegation(
  threadId: ThreadId | undefined,
  sections: readonly DelegationReturnSection[],
): boolean {
  return (
    !!threadId &&
    sections.length > 0 &&
    sections.every((section) => section.originThreadId === threadId)
  );
}

/** The reply references the report, never copying untrusted worker output into a user message. */
export function appendDelegationReply(current: string, reportTime: string): string {
  const ms = Date.parse(reportTime);
  const when = Number.isFinite(ms) ? " from " + new Date(ms).toISOString() : "";
  const draft = "Following up on the delegation report" + when + ", ";
  if (current.endsWith(draft)) return current;
  return current + (current.length === 0 ? "" : "\n\n") + draft;
}
