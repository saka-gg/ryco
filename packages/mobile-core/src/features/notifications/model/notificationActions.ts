import type { ScopedThreadRef } from "@ryco/contracts";
import type { PushAlertKind } from "@ryco/contracts/push";
import type { PendingApproval, PendingUserInput } from "@ryco/client-runtime/state/session";
import type { ProviderApprovalDecision } from "@ryco/contracts";

import { alertShowsWholeApproval, type ShownAlert } from "./approvalAlert.ts";
import { threadAlertRefOf } from "./threadAlerts.ts";

/**
 * Actionable thread alerts. Every alert carries a category for its kind, so the Lock Screen and
 * Notification Center offer its actions: Approve / Deny on an approval, Reply / Open otherwise.
 *
 * An action never acts from the background. Answering an approval or sending a message needs a
 * live, authorized connection with a current shell, and a closed Ryco has none; the Hub lifecycle
 * rules (`AGENTS.md`) and the outbox decide when one exists. So every action opens Ryco: the
 * response becomes a pending action for that thread (`pendingNotificationActions.ts`), and the
 * thread's own screen carries it out once the connection is ready for mutations, with the same
 * calls and checks as its own buttons and composer. Nothing in a URL can start an action: deep
 * links stay read-only, only a notification response from iOS sets one.
 */

export const NOTIFICATION_CATEGORY_IDS = {
  approval: "ryco.approval",
  /** Input and plan-ready: something to answer. */
  answer: "ryco.answer",
  /** Completed, failed, stopped: a result to follow up. */
  result: "ryco.result",
  /**
   * An approval whose alert does not show all of it: it can be denied there, and approved only in
   * the app. The SwiftUI app's alerts alone carry it (`approvalAlert.ts`).
   */
  approvalReview: "ryco.approval.review",
} as const;
export type NotificationCategoryId =
  (typeof NOTIFICATION_CATEGORY_IDS)[keyof typeof NOTIFICATION_CATEGORY_IDS];

export const NOTIFICATION_ACTION_IDS = {
  approve: "ryco.approve",
  deny: "ryco.deny",
  reply: "ryco.reply",
  open: "ryco.open",
} as const;

/** What tapping the notification itself sends: iOS's default action. */
export const DEFAULT_NOTIFICATION_ACTION_ID = "expo.modules.notifications.actions.DEFAULT";

/** How long a tapped action waits for its thread to become ready before it gives up. */
export const NOTIFICATION_ACTION_TTL_MS = 2 * 60_000;
/** A reply that cannot reach a ready connection goes to the outbox after this. */
export const NOTIFICATION_REPLY_GRACE_MS = 15_000;

/** The category an alert of `kind` shows; `NotificationService.swift` maps the same way. */
export function notificationCategoryForKind(kind: PushAlertKind): NotificationCategoryId {
  switch (kind) {
    case "approval":
      return NOTIFICATION_CATEGORY_IDS.approval;
    case "input":
    case "plan-ready":
      return NOTIFICATION_CATEGORY_IDS.answer;
    case "completed":
    case "failed":
    case "stopped":
      return NOTIFICATION_CATEGORY_IDS.result;
  }
}

/** One action button, as `expo-notifications` registers it. */
export interface NotificationActionDefinition {
  readonly identifier: string;
  readonly buttonTitle: string;
  readonly textInput?: { readonly submitButtonTitle: string; readonly placeholder: string };
  readonly options: {
    readonly opensAppToForeground: true;
    readonly isAuthenticationRequired?: boolean;
    readonly isDestructive?: boolean;
  };
}

const REPLY: NotificationActionDefinition = {
  identifier: NOTIFICATION_ACTION_IDS.reply,
  buttonTitle: "Reply",
  textInput: { submitButtonTitle: "Send", placeholder: "Message" },
  // A reply is a message sent as the person: only from an unlocked phone.
  options: { opensAppToForeground: true, isAuthenticationRequired: true },
};

const OPEN: NotificationActionDefinition = {
  identifier: NOTIFICATION_ACTION_IDS.open,
  buttonTitle: "Open",
  options: { opensAppToForeground: true },
};

const DENY: NotificationActionDefinition = {
  identifier: NOTIFICATION_ACTION_IDS.deny,
  buttonTitle: "Deny",
  options: { opensAppToForeground: true, isAuthenticationRequired: true, isDestructive: true },
};

export interface NotificationCategoryDefinition {
  readonly identifier: NotificationCategoryId;
  readonly actions: ReadonlyArray<NotificationActionDefinition>;
}

/** Every category with its actions, registered once the app may post alerts. */
export const NOTIFICATION_CATEGORIES: ReadonlyArray<NotificationCategoryDefinition> = [
  {
    identifier: NOTIFICATION_CATEGORY_IDS.approval,
    actions: [
      {
        identifier: NOTIFICATION_ACTION_IDS.approve,
        buttonTitle: "Approve",
        // Approving runs a command or changes files: the phone must be unlocked.
        options: { opensAppToForeground: true, isAuthenticationRequired: true },
      },
      DENY,
    ],
  },
  { identifier: NOTIFICATION_CATEGORY_IDS.answer, actions: [REPLY, OPEN] },
  { identifier: NOTIFICATION_CATEGORY_IDS.result, actions: [REPLY, OPEN] },
];

export const APPROVAL_REVIEW_CATEGORY: NotificationCategoryDefinition = {
  identifier: NOTIFICATION_CATEGORY_IDS.approvalReview,
  actions: [OPEN, DENY],
};

/** What a response asks the thread to do. */
export type NotificationThreadAction =
  | {
      readonly kind: "approve" | "deny";
      readonly turnId: string | null;
      /**
       * The approval the alert announced (local `requestId`, a sealed push's `rq`). Null from a
       * node that does not name it: then nothing is answered from the alert.
       */
      readonly requestId: string | null;
      /**
       * The alert the person answered: then Approve needs all of the request to have stood there.
       * Absent in the Expo app, which approves by id alone.
       */
      readonly shown?: ShownAlert;
    }
  | { readonly kind: "reply"; readonly text: string };

/** A notification response, decoded: the thread it names and what to do there. */
export interface NotificationRoute {
  readonly ref: ScopedThreadRef;
  /** Null just opens the thread. */
  readonly action: NotificationThreadAction | null;
  /** Each response is routed once, also when the one that launched the app arrives again. */
  readonly responseKey: string;
}

/** The parts of an `expo-notifications` response this reads. */
export interface NotificationResponseLike {
  readonly actionIdentifier: string;
  readonly userText?: string | undefined;
  readonly notification: {
    readonly date: number;
    readonly request: {
      readonly identifier: string;
      readonly content: { readonly data?: unknown };
    };
  };
}

/**
 * A string field of an alert's data: `turnId` (a local alert's turn, an opened push's `tu`) or
 * `requestId` (its approval, a push's `rq`).
 */
function dataStringOf(data: unknown, key: "turnId" | "requestId"): string | null {
  if (typeof data !== "object" || data === null) return null;
  const value = (data as Readonly<Record<string, unknown>>)[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * The route a response asks for, or null when it names no thread (a push the extension could not
 * open, a dismissal) or an action this app does not know. A reply with no text just opens.
 */
export function notificationRouteOf(response: NotificationResponseLike): NotificationRoute | null {
  const ref = threadAlertRefOf(response.notification.request.content.data);
  if (ref === null) return null;
  const responseKey = `${response.notification.request.identifier}:${response.notification.date}:${response.actionIdentifier}`;
  const route = (action: NotificationThreadAction | null): NotificationRoute => ({
    ref,
    action,
    responseKey,
  });
  switch (response.actionIdentifier) {
    case DEFAULT_NOTIFICATION_ACTION_ID:
    case NOTIFICATION_ACTION_IDS.open:
      return route(null);
    case NOTIFICATION_ACTION_IDS.approve:
    case NOTIFICATION_ACTION_IDS.deny: {
      const data = response.notification.request.content.data;
      return route({
        kind: response.actionIdentifier === NOTIFICATION_ACTION_IDS.approve ? "approve" : "deny",
        turnId: dataStringOf(data, "turnId"),
        requestId: dataStringOf(data, "requestId"),
      });
    }
    case NOTIFICATION_ACTION_IDS.reply: {
      const text = response.userText?.trim() ?? "";
      return route(text.length > 0 ? { kind: "reply", text } : null);
    }
    default:
      return null;
  }
}

/** A pending action as the thread screen sees it. */
export interface PendingThreadAction {
  readonly action: NotificationThreadAction;
  /** When the person tapped it, epoch ms. */
  readonly at: number;
}

export type NotificationThreadActionStep =
  /** Not yet: the connection or the thread is not ready. */
  | { readonly kind: "wait" }
  | {
      readonly kind: "respond";
      readonly approval: Pick<PendingApproval, "requestId" | "approvalIdentity">;
      readonly decision: ProviderApprovalDecision;
    }
  /** A reply that answers the thread's waiting question with its text. */
  | {
      readonly kind: "answer";
      readonly userInput: Pick<PendingUserInput, "requestId" | "userInputIdentity">;
      readonly answers: Readonly<Record<string, string>>;
    }
  | { readonly kind: "send"; readonly text: string }
  /** It cannot be carried out; the screen says why and the person answers there. */
  | { readonly kind: "refuse"; readonly message: string };

/** A request this device may still answer: not on its way, not settled. */
function isOpenRequest(request: Pick<PendingApproval, "responseState">): boolean {
  return (
    request.responseState === undefined ||
    request.responseState === "retryable" ||
    request.responseState === "invalidated"
  );
}

/**
 * The question's one answer field when a reply's text can be its answer: a single question with
 * no options to pick from. Anything with options needs its card.
 */
function freeTextQuestionIdOf(userInput: PendingUserInput): string | null {
  const [question, ...rest] = userInput.questions;
  return question !== undefined && rest.length === 0 && question.options.length === 0
    ? question.id
    : null;
}

/**
 * What the thread screen does with a pending action now.
 *
 * - An approval waits for a connection ready for mutations and the thread's live (not cached)
 *   detail, then answers the one approval the alert announced, by its request id, and no other:
 *   one answered elsewhere meanwhile is refused even when a newer one waits, and an alert that
 *   names no approval (an older node) answers nothing. The person then chooses on screen.
 * - A reply to a thread whose question waits answers that question when its text can be the
 *   answer (one question, no options); a question with options is answered on its card. Either
 *   way the reply never queues behind the question it was meant to answer.
 * - Any other reply waits for the thread and a ready connection, and after a short grace is sent
 *   anyway: the send then queues it in the outbox, as it would anything typed offline. It never
 *   goes while the composer is closed, nor over a queued message being edited here.
 * - Past {@link NOTIFICATION_ACTION_TTL_MS} from the tap it gives up, so a phone that reconnects
 *   much later never answers a question the person may no longer mean.
 */
export function decideNotificationThreadAction(input: {
  readonly pending: PendingThreadAction;
  readonly nowMs: number;
  /** The thread's live detail is loaded: its activities, where approvals and questions live. */
  readonly threadLoaded: boolean;
  /** The connection is ready for mutations and the prompts on screen are live. */
  readonly ready: boolean;
  readonly pendingApprovals: ReadonlyArray<PendingApproval>;
  /** The questions the thread waits on (blocking ones). */
  readonly pendingUserInputs: ReadonlyArray<PendingUserInput>;
  readonly composer: {
    /** The composer takes no message now (`composerDisabled`). */
    readonly disabled: boolean;
    /** A queued message is being edited: a send would replace it. */
    readonly editingQueuedMessage: boolean;
  };
}): NotificationThreadActionStep {
  const { pending, nowMs } = input;
  const timedOut = nowMs - pending.at >= NOTIFICATION_ACTION_TTL_MS;
  const waitOr = (message: string): NotificationThreadActionStep =>
    timedOut ? { kind: "refuse", message } : { kind: "wait" };
  const action = pending.action;
  if (action.kind === "reply") {
    if (!input.threadLoaded) return waitOr("The reply was not sent: this thread did not load.");
    const question = input.pendingUserInputs.find(isOpenRequest);
    if (question !== undefined) {
      const questionId = freeTextQuestionIdOf(question);
      if (questionId === null) {
        return {
          kind: "refuse",
          message: "The reply was not sent: this question needs a choice. Answer it here.",
        };
      }
      if (!input.ready) {
        return waitOr(
          "The reply was not sent: Ryco could not reach this machine in time. Answer here.",
        );
      }
      return {
        kind: "answer",
        userInput: {
          requestId: question.requestId,
          ...(question.userInputIdentity && { userInputIdentity: question.userInputIdentity }),
        },
        answers: { [questionId]: action.text },
      };
    }
    if (input.composer.editingQueuedMessage) {
      return {
        kind: "refuse",
        message: "The reply was not sent: a queued message is being edited here.",
      };
    }
    if (input.composer.disabled) {
      return waitOr("The reply was not sent: this thread takes no messages right now.");
    }
    return input.ready || nowMs - pending.at >= NOTIFICATION_REPLY_GRACE_MS
      ? { kind: "send", text: action.text }
      : { kind: "wait" };
  }
  const verb = action.kind === "approve" ? "approve" : "deny";
  if (!input.threadLoaded || !input.ready) {
    return waitOr(
      `Ryco could not reach this machine in time to ${verb}. Answer here once it is connected.`,
    );
  }
  const open = input.pendingApprovals.filter(isOpenRequest);
  if (action.requestId === null) {
    return open.length === 0
      ? { kind: "refuse", message: "That approval was already answered." }
      : { kind: "refuse", message: "This alert does not say which approval it was. Choose here." };
  }
  const approval = open.find(
    (candidate) =>
      candidate.requestId === action.requestId &&
      (action.turnId === null ||
        candidate.turnId === undefined ||
        candidate.turnId === action.turnId),
  );
  if (approval === undefined) {
    return {
      kind: "refuse",
      message:
        open.length === 0
          ? "That approval was already answered."
          : "That approval was already answered. Another one waits here.",
    };
  }
  if (
    action.kind === "approve" &&
    action.shown !== undefined &&
    !alertShowsWholeApproval(action.shown, approval)
  ) {
    return {
      kind: "refuse",
      message: "Not approved: the notification did not show all of this request. Decide here.",
    };
  }
  return {
    kind: "respond",
    approval: {
      requestId: approval.requestId,
      ...(approval.approvalIdentity && { approvalIdentity: approval.approvalIdentity }),
    },
    decision: action.kind === "approve" ? "accept" : "decline",
  };
}
