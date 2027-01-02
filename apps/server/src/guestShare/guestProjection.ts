/**
 * What a guest sees of a shared thread, decided field by field and event type
 * by event type. Default deny: a guest gets only what these functions build
 * from scratch into the narrow `Guest*` schemas; no owner object is passed
 * through, filtered or spread.
 *
 * - Messages: user and assistant text (redacted by `redactGuestText`) and a
 *   count of attached files. Never the files, system messages or metadata.
 * - Activities: a category and a time for tool completions, approval and
 *   question requests and their resolutions, and runtime errors. Never the
 *   summary, payload, command, path, tool input or output.
 * - The thread's title (redacted) and whether the agent is working.
 * - Nothing of diffs, checkpoints, plans, terminals, the queue, settings,
 *   model, branch, worktree, project or any other thread.
 *
 * @module guestShare/guestProjection
 */
import type {
  OrchestrationEvent,
  OrchestrationMessage,
  OrchestrationThread,
  OrchestrationThreadActivity,
} from "@ryco/contracts";
import type {
  GuestActivity,
  GuestActivityCategory,
  GuestMessage,
  GuestOwnProposal,
  GuestStreamEndReason,
  GuestStreamItem,
  GuestThreadStatus,
  GuestThreadView,
} from "@ryco/contracts/guest-share";

import { type GuestRedactionContext, redactGuestText } from "./guestRedaction.ts";

/** The newest messages and activities a guest's snapshot carries. */
export const GUEST_SNAPSHOT_LIMITS = { messages: 100, activities: 200 } as const;

/**
 * Every orchestration event type and what a guest stream does with it. Typed
 * over the whole union, so a new event type does not compile until it is
 * decided here; at runtime an unknown type is denied.
 *
 * - `project`: `projectEventForGuest` builds guest items from it.
 * - `end`: the shared thread is gone from view; the guest stream ends.
 * - `deny`: nothing reaches the guest.
 */
export const GUEST_EVENT_POLICY = {
  "project.created": "deny",
  "project.meta-updated": "deny",
  "project.deleted": "deny",
  "project.avatar-set": "deny",
  "thread.created": "deny",
  "thread.deleted": "end",
  "thread.trashed": "end",
  "thread.untrashed": "deny",
  "thread.archived": "end",
  "thread.unarchived": "deny",
  "thread.snoozed": "deny",
  "thread.unsnoozed": "deny",
  "thread.settled": "deny",
  "thread.unsettled": "deny",
  "thread.settle-deferred": "deny",
  "thread.hidden": "deny",
  "thread.unhidden": "deny",
  "thread.usage-limit-set": "deny",
  "thread.usage-limit-cleared": "deny",
  // Owner-side organisation and tool switches; a guest sees neither.
  "thread.tags-updated": "deny",
  "thread.work-group-updated": "deny",
  "thread.temporary-updated": "deny",
  "thread.bot-membership-updated": "deny",
  "thread.tool-overrides-set": "deny",
  // Its title only; model, branch and worktree path are dropped.
  "thread.meta-updated": "project",
  "thread.project-moved": "deny",
  "thread.runtime-mode-set": "deny",
  "thread.interaction-mode-set": "deny",
  "thread.token-mode-set": "deny",
  "thread.goal-updated": "deny",
  "thread.goal-cleared": "deny",
  "thread.pull-request-watch-updated": "deny",
  "thread.command-watch-updated": "deny",
  "thread.queue-entry-added": "deny",
  "thread.queue-entry-edited": "deny",
  "thread.queue-reordered": "deny",
  "thread.queue-entries-removed": "deny",
  "thread.queue-entry-failed": "deny",
  "thread.queue-held": "deny",
  "thread.queue-released": "deny",
  "thread.context-handoff-requested": "deny",
  "thread.message-sent": "project",
  // Steered text reaches the thread as a `thread.message-sent` once accepted.
  "thread.turn-steer-requested": "deny",
  "thread.turn-steer-accepted": "deny",
  "thread.turn-steer-rejected": "deny",
  // Only that the agent starts working; the message arrives as `thread.message-sent`.
  "thread.turn-start-requested": "project",
  "thread.turn-interrupt-requested": "deny",
  "thread.approval-response-requested": "deny",
  "thread.user-input-response-requested": "deny",
  "thread.checkpoint-revert-requested": "deny",
  "thread.reverted": "deny",
  "thread.session-stop-requested": "deny",
  // Only whether the agent is working.
  "thread.session-set": "project",
  "thread.proposed-plan-upserted": "deny",
  "thread.turn-diff-completed": "deny",
  // Only a category and a time, for the kinds `guestActivityCategory` names.
  "thread.activity-appended": "project",
  "worktree.created": "deny",
  "worktree.archived": "deny",
  "worktree.restored": "deny",
  "worktree.deleted": "deny",
  "worktree.relocated": "deny",
  "worktree.metaUpdated": "deny",
  "worktree.sourceControlStateUpdated": "deny",
  "worktree.checkoutRemoved": "deny",
  "worktree.checkoutRestored": "deny",
  "worktree.manualPositionSet": "deny",
  "thread.attachedToWorktree": "deny",
  "thread.statusBucketOverridden": "deny",
  "thread.manualPositionSet": "deny",
} as const satisfies Record<OrchestrationEvent["type"], "project" | "end" | "deny">;

export type GuestEventDisposition = "project" | "end" | "deny";

export const guestEventDisposition = (type: string): GuestEventDisposition =>
  Object.hasOwn(GUEST_EVENT_POLICY, type)
    ? GUEST_EVENT_POLICY[type as keyof typeof GUEST_EVENT_POLICY]
    : "deny";

/** Activity kinds a guest learns of, by category. Every other kind is denied. */
const ACTIVITY_CATEGORY: Readonly<Record<string, GuestActivityCategory>> = {
  "tool.completed": "tool",
  "approval.requested": "approval-requested",
  "approval.resolved": "approval-resolved",
  "user-input.requested": "question",
  "user-input.resolved": "question-resolved",
  "runtime.error": "error",
};

export const guestActivityCategory = (kind: string): GuestActivityCategory | null =>
  Object.hasOwn(ACTIVITY_CATEGORY, kind) ? ACTIVITY_CATEGORY[kind]! : null;

export const projectActivityForGuest = (
  activity: Pick<OrchestrationThreadActivity, "id" | "kind" | "createdAt">,
): GuestActivity | null => {
  const category = guestActivityCategory(activity.kind);
  return category === null ? null : { id: activity.id, category, createdAt: activity.createdAt };
};

interface MessageFields {
  readonly id: string;
  readonly role: OrchestrationMessage["role"];
  readonly text: string;
  readonly attachments?: ReadonlyArray<unknown> | undefined;
  readonly streaming: boolean;
  readonly createdAt: string;
}

export const projectMessageForGuest = (
  message: MessageFields,
  redaction: GuestRedactionContext,
): GuestMessage | null =>
  message.role === "user" || message.role === "assistant"
    ? {
        id: message.id,
        role: message.role,
        text: redactGuestText(message.text, redaction),
        streaming: message.streaming,
        createdAt: message.createdAt,
        attachmentCount: message.attachments?.length ?? 0,
      }
    : null;

const isWorkingSessionStatus = (status: string) => status === "running" || status === "starting";

export const guestStatusOfThread = (
  thread: Pick<OrchestrationThread, "session" | "latestTurn">,
): GuestThreadStatus =>
  (thread.session !== null && isWorkingSessionStatus(thread.session.status)) ||
  thread.latestTurn?.state === "running"
    ? "working"
    : "idle";

export const projectThreadForGuest = (
  thread: Pick<OrchestrationThread, "title" | "messages" | "activities" | "session" | "latestTurn">,
  redaction: GuestRedactionContext,
  guest: {
    readonly name: string;
    readonly expiresAt: string;
    readonly proposals: ReadonlyArray<GuestOwnProposal>;
  },
): GuestThreadView => ({
  title: redactGuestText(thread.title, redaction),
  status: guestStatusOfThread(thread),
  messages: thread.messages.slice(-GUEST_SNAPSHOT_LIMITS.messages).flatMap((message) => {
    const projected = projectMessageForGuest(message, redaction);
    return projected === null ? [] : [projected];
  }),
  activities: thread.activities.slice(-GUEST_SNAPSHOT_LIMITS.activities).flatMap((activity) => {
    const projected = projectActivityForGuest(activity);
    return projected === null ? [] : [projected];
  }),
  proposals: [...guest.proposals],
  guestName: guest.name,
  expiresAt: guest.expiresAt,
});

export type GuestEventProjection =
  | { readonly kind: "items"; readonly items: ReadonlyArray<GuestStreamItem> }
  | { readonly kind: "end"; readonly reason: GuestStreamEndReason };

const NOTHING: GuestEventProjection = { kind: "items", items: [] };

/**
 * The guest items one event of the shared thread yields. Events of any other
 * aggregate are the caller's to drop first; this checks again and denies them.
 */
export const projectEventForGuest = (
  event: OrchestrationEvent,
  threadId: string,
  redaction: GuestRedactionContext,
): GuestEventProjection => {
  if (event.aggregateKind !== "thread" || event.aggregateId !== threadId) return NOTHING;
  const disposition = guestEventDisposition(event.type);
  if (disposition === "deny") return NOTHING;
  if (disposition === "end") return { kind: "end", reason: "thread-unavailable" };
  switch (event.type) {
    case "thread.meta-updated":
      return event.payload.title === undefined
        ? NOTHING
        : {
            kind: "items",
            items: [{ kind: "title", title: redactGuestText(event.payload.title, redaction) }],
          };
    case "thread.message-sent": {
      const payload = event.payload;
      if (payload.role !== "user" && payload.role !== "assistant") return NOTHING;
      if (payload.streaming) {
        return {
          kind: "items",
          items: [
            {
              kind: "message-delta",
              id: payload.messageId,
              role: payload.role,
              delta: redactGuestText(payload.text, redaction),
              createdAt: payload.createdAt,
            },
          ],
        };
      }
      const message = projectMessageForGuest(
        {
          id: payload.messageId,
          role: payload.role,
          text: payload.text,
          attachments: payload.attachments,
          streaming: false,
          createdAt: payload.createdAt,
        },
        redaction,
      );
      return message === null ? NOTHING : { kind: "items", items: [{ kind: "message", message }] };
    }
    case "thread.turn-start-requested":
      return { kind: "items", items: [{ kind: "status", status: "working" }] };
    case "thread.session-set":
      return {
        kind: "items",
        items: [
          {
            kind: "status",
            status: isWorkingSessionStatus(event.payload.session.status) ? "working" : "idle",
          },
        ],
      };
    case "thread.activity-appended": {
      const activity = projectActivityForGuest(event.payload.activity);
      return activity === null
        ? NOTHING
        : { kind: "items", items: [{ kind: "activity", activity }] };
    }
    default:
      return NOTHING;
  }
};
