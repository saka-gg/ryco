import { composerPrimaryAction } from "./composerFooterModel.ts";

/** Why nothing can be sent, whatever is typed. */
export type ComposerBlockReason =
  | "missing"
  | "loading"
  | "read-only"
  | "unavailable"
  | "files-arriving"
  | "reverting"
  | "attachments"
  | "no-model"
  | "handoff";

export interface ComposerBlock {
  readonly reason: ComposerBlockReason;
  readonly message: string;
}

export interface ComposerGateInput {
  readonly phase: "loading" | "ready" | "missing";
  /** This phone may only watch the machine. */
  readonly readOnly: boolean;
  /** Why the machine will not come back, from the cached view. */
  readonly unavailable: string | null;
  readonly filesArriving: string | null;
  readonly reverting: boolean;
  /** An upload that has to finish, be retried or be attached again. */
  readonly attachments: string | null;
  readonly hasModel: boolean;
  readonly handoffAllowed: boolean;
}

/**
 * The first reason a message cannot go out, or null. A machine that is away or still catching up
 * is not one: the message is kept and sent later (`composerDelivery`). Neither is a usage limit,
 * which the node decides about when the turn starts.
 */
export function composerBlock(input: ComposerGateInput): ComposerBlock | null {
  if (input.phase === "missing") {
    return { reason: "missing", message: "This chat is no longer on its machine." };
  }
  if (input.phase === "loading") {
    return { reason: "loading", message: "Thread is not loaded yet." };
  }
  if (input.readOnly) return { reason: "read-only", message: "This machine is read-only." };
  if (input.unavailable !== null) return { reason: "unavailable", message: input.unavailable };
  if (input.filesArriving !== null) {
    return { reason: "files-arriving", message: input.filesArriving };
  }
  if (input.reverting) {
    return { reason: "reverting", message: "Wait for the revert to finish." };
  }
  if (input.attachments !== null) return { reason: "attachments", message: input.attachments };
  if (!input.hasModel) {
    return { reason: "no-model", message: "No model is configured for this project." };
  }
  if (!input.handoffAllowed) {
    return {
      reason: "handoff",
      message: "Wait for this task to become idle before handing context to another provider.",
    };
  }
  return null;
}

/** Reasons a `/goal` does not care about: it starts no turn with this model or these files. */
export function blocksGoal(block: ComposerBlock | null): boolean {
  return (
    block !== null &&
    block.reason !== "attachments" &&
    block.reason !== "no-model" &&
    block.reason !== "handoff"
  );
}

/** What to say while earlier drafts or waiting messages cannot be read from this phone. */
export function composerStorageProblem(unreadable: {
  readonly drafts: boolean;
  readonly messages: boolean;
}): { readonly missing: "drafts" | "messages" | "both"; readonly message: string } | null {
  const { drafts, messages } = unreadable;
  if (!drafts && !messages) return null;
  const [missing, what] =
    drafts && messages
      ? (["both", "Your drafts and waiting messages"] as const)
      : drafts
        ? (["drafts", "Your drafts"] as const)
        : (["messages", "Your waiting messages"] as const);
  return {
    missing,
    message: `${what} on this iPhone cannot be read right now. Nothing is deleted, but what you write now is lost if you close Ryco.`,
  };
}

export type ComposerButton = "send" | "queue" | "steer" | "stop";

/** What the round button does with an empty and with a filled field. */
export function composerButtons(input: {
  readonly running: boolean;
  readonly canStop: boolean;
  /** A message now declines the waiting approvals and joins the running turn. */
  readonly redirects: boolean;
}): { readonly empty: ComposerButton; readonly filled: ComposerButton } {
  const { running, canStop } = input;
  const filled = composerPrimaryAction({ hasContent: true, running, canStop });
  return {
    empty: composerPrimaryAction({ hasContent: false, running, canStop }),
    filled: input.redirects ? "steer" : filled,
  };
}

export type ComposerDelivery = "now" | "queue" | "later";

/** What happens to a message sent now, and the line that says so when it will not go out at once. */
export function composerDelivery(input: {
  readonly socketConnected: boolean;
  /** Connected, and the rows shown are the machine's own rather than saved ones. */
  readonly connected: boolean;
  readonly waits: boolean;
  readonly machine: string | null;
}): { readonly route: ComposerDelivery; readonly note: string | null } {
  const machine = input.machine ?? "the machine";
  if (!input.socketConnected) {
    return {
      route: "later",
      note: `Not connected. A message is kept on this iPhone and sent when ${machine} is back.`,
    };
  }
  if (!input.connected) {
    return {
      route: "later",
      note: `Catching up with ${machine}. A message is kept on this iPhone and sent right after.`,
    };
  }
  return { route: input.waits ? "queue" : "now", note: null };
}
