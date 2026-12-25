import { composerPrimaryAction } from "./composerFooterModel.ts";

/** Why nothing can be sent, whatever is typed. */
export type ComposerBlockReason =
  | "missing"
  | "loading"
  | "read-only"
  | "unavailable"
  | "files-arriving"
  | "reverting"
  | "adding"
  | "settings"
  | "incomplete"
  | "no-machine"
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
  /** Names of picked files that are still being copied. */
  readonly adding: ReadonlyArray<string>;
  /** An upload that has to finish, be retried or be attached again. */
  readonly attachments: string | null;
  /** What a chat nobody started yet still waits for. */
  readonly start?: ComposerBlock | null;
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
  const [first, ...others] = input.adding;
  if (first !== undefined) {
    return {
      reason: "adding",
      message: others.length > 0 ? `Adding ${others.length + 1} files…` : `Adding '${first}'…`,
    };
  }
  if (input.attachments !== null) return { reason: "attachments", message: input.attachments };
  if (input.start) return input.start;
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
    block.reason !== "adding" &&
    block.reason !== "attachments" &&
    block.reason !== "no-model" &&
    block.reason !== "handoff"
  );
}

/** What to say while earlier drafts or waiting messages cannot be read from this phone. */
export function composerStorageProblem(unreadable: {
  readonly drafts: boolean;
  readonly messages: boolean;
}): string | null {
  const { drafts, messages } = unreadable;
  if (!drafts && !messages) return null;
  const what =
    drafts && messages
      ? "Your drafts and waiting messages"
      : drafts
        ? "Your drafts"
        : "Your waiting messages";
  return `${what} on this iPhone cannot be read right now. Nothing is deleted, but what you write now is lost if you close Ryco.`;
}

export type ComposerButton = "send" | "queue" | "steer" | "stop";

export interface ComposerButtonState {
  readonly kind: ComposerButton;
  readonly enabled: boolean;
}

/**
 * The round button with an empty field, with a message in it, and with a `/goal`. The field knows
 * which of the three it holds; everything else about the button is decided here.
 */
export function composerButtons(input: {
  readonly running: boolean;
  readonly canStop: boolean;
  /** Stop was asked for already. */
  readonly stopping: boolean;
  /** A message now declines the waiting approvals and joins the running turn. */
  readonly redirects: boolean;
  readonly block: ComposerBlock | null;
  /** A send whose answer decides whether the text stays. */
  readonly sending: boolean;
}): Readonly<Record<"empty" | "message" | "goal", ComposerButtonState>> {
  const { running, canStop, block } = input;
  const button = (hasContent: boolean, passes: boolean): ComposerButtonState => {
    const kind =
      hasContent && input.redirects
        ? "steer"
        : composerPrimaryAction({ hasContent, running, canStop });
    const enabled = kind === "stop" ? canStop && !input.stopping : passes && !input.sending;
    return { kind, enabled };
  };
  return {
    empty: button(false, false),
    message: button(true, block === null),
    goal: button(true, !blocksGoal(block)),
  };
}

export interface ComposerNotice {
  /**
   * `storage` says what this phone cannot read of earlier launches, `note` what will happen,
   * `blocked` why nothing can be sent, `error` what went wrong. At most one of each.
   */
  readonly kind: "storage" | "note" | "blocked" | "error";
  readonly text: string;
}

/** The screen shows by itself that it is loading or gone, and settings load in a moment. */
const SILENT: ReadonlyArray<ComposerBlockReason> = ["missing", "loading", "settings"];

/** The lines over the composer. */
export function composerNotices(input: {
  /** `composerStorageProblem`. In nobody's way: a message goes out all the same. */
  readonly storage: string | null;
  readonly block: ComposerBlock | null;
  readonly delivery: { readonly note: string | null };
  readonly error: string | null;
}): ReadonlyArray<ComposerNotice> {
  const { storage, block, delivery, error } = input;
  const passes =
    block?.reason === "files-arriving" ||
    block?.reason === "adding" ||
    block?.reason === "incomplete";
  const note = passes ? block.message : delivery.note;
  const notices: ComposerNotice[] = storage === null ? [] : [{ kind: "storage", text: storage }];
  if (note !== null) notices.push({ kind: "note", text: note });
  if (error !== null) notices.push({ kind: "error", text: error });
  else if (block !== null && !passes && !SILENT.includes(block.reason)) {
    notices.push({ kind: "blocked", text: block.message });
  }
  return notices;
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
