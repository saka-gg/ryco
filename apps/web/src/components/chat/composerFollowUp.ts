import type { FollowUpBehavior, SendShortcut } from "@ryco/contracts";
import type { ApprovalRedirect } from "@ryco/client-runtime/state/composer";

import { formatShortcutLabel } from "../../keybindings";
import { isMacPlatform } from "../../lib/utils";

/** Exactly the platform's mod key: Cmd on Mac, Ctrl elsewhere; both together count as neither. */
function isModKey(
  event: Pick<KeyboardEvent, "metaKey" | "ctrlKey">,
  platform: string = navigator.platform,
): boolean {
  return isMacPlatform(platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

/** Whether sending `prompt` needs Mod+Enter under the Send shortcut setting. */
export function sendRequiresModifier(sendShortcut: SendShortcut, prompt: string): boolean {
  return (
    sendShortcut === "mod-enter" ||
    (sendShortcut === "mod-enter-multiline" && /[\r\n]/.test(prompt))
  );
}

/**
 * Whether Mod+Enter is the plain send: under either Mod+Enter option, however many lines the prompt
 * has. Then the composer's other Mod+Enter keys take Mod+Shift+Enter: the opposite of the follow-up
 * setting, and `composer.sendAndNextThread` (the `modEnterSends` shortcut context). It depends on
 * the setting alone, never on the prompt, so the shortcut a hint names stays right as the prompt
 * grows.
 */
export function modEnterSends(sendShortcut: SendShortcut): boolean {
  return sendShortcut !== "enter";
}

/** Whether the opposite of the follow-up setting is Mod+Shift+Enter rather than Mod+Enter. */
function invertsFollowUpWithShift(sendShortcut: SendShortcut): boolean {
  return modEnterSends(sendShortcut);
}

/**
 * The Send shortcut in effect on this device. The frozen phone tier hides the setting, so there, on
 * a touch screen without a mouse or trackpad, Enter keeps sending. The tier follows the viewport,
 * so a narrow desktop window or a tablet with a trackpad keeps the setting.
 */
export function effectiveSendShortcut(
  sendShortcut: SendShortcut,
  device: { readonly phoneTier: boolean; readonly finePointer: boolean },
): SendShortcut {
  return device.phoneTier && !device.finePointer ? "enter" : sendShortcut;
}

/**
 * What Enter does in a focused prompt input: `null` leaves it to the input, which adds a new line.
 * Otherwise it sends, and `invertFollowUp` asks for the opposite of the follow-up setting (only the
 * chat composer uses it, while a turn runs). Shift+Enter alone always adds a line. The opposite is
 * Mod+Enter under the Enter setting and Mod+Shift+Enter under either Mod+Enter option.
 */
export function resolveComposerEnter(input: {
  readonly event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "shiftKey">;
  readonly sendShortcut: SendShortcut;
  /** The text the input holds now. */
  readonly prompt: string;
  readonly platform?: string;
}): { readonly invertFollowUp: boolean } | null {
  const { event, sendShortcut } = input;
  const mod = isModKey(event, input.platform);
  if (!invertsFollowUpWithShift(sendShortcut)) {
    return event.shiftKey ? null : { invertFollowUp: mod };
  }
  if (mod) return { invertFollowUp: event.shiftKey };
  return event.shiftKey || sendRequiresModifier(sendShortcut, input.prompt)
    ? null
    : { invertFollowUp: false };
}

/**
 * Mod+Enter, or Mod+Shift+Enter with `shift`, as the composer shows it: "⌘↵" / "Ctrl+Enter",
 * "⇧⌘↵" / "Ctrl+Shift+Enter".
 */
export function modEnterShortcutLabel(
  platform: string = navigator.platform,
  shift = false,
): string {
  const label = formatShortcutLabel(
    { key: "enter", metaKey: false, ctrlKey: false, shiftKey: shift, altKey: false, modKey: true },
    platform,
  );
  return isMacPlatform(platform) ? label.replace(/Enter$/, "↵") : label;
}

/** The shortcut that does the opposite of the follow-up setting (`resolveComposerEnter`). */
export function followUpInvertShortcutLabel(
  sendShortcut: SendShortcut,
  platform: string = navigator.platform,
): string {
  return modEnterShortcutLabel(platform, invertsFollowUpWithShift(sendShortcut));
}

/** What sends, as the composer shows it: "↵" / "Enter", or the Mod+Enter form when that is needed. */
export function sendShortcutLabel(
  sendShortcut: SendShortcut,
  prompt: string,
  platform: string = navigator.platform,
): string {
  if (sendRequiresModifier(sendShortcut, prompt)) return modEnterShortcutLabel(platform);
  return isMacPlatform(platform) ? "↵" : "Enter";
}

export interface RunningFollowUpDescription {
  /** What Enter does while the turn runs. */
  readonly effective: "queue" | "steer";
  /** What the other shortcut does; null where only one of them is possible. */
  readonly alternate: "queue" | "steer" | null;
  /** Enter declines the waiting approvals and steers the message into the turn. */
  readonly redirectsApproval?: true;
}

/**
 * What a message does to the running turn. Steering that is unavailable for the current selection
 * degrades to queueing. A send that redirects (`resolveApprovalRedirect`, the same decision the
 * send makes) steers whatever the setting says: it declines the waiting approvals first, or
 * follows an earlier redirect.
 */
export function describeRunningFollowUp(input: {
  readonly followUpBehavior: FollowUpBehavior;
  readonly steerUnavailableReason: string | null;
  /** False on the frozen phone tier, which only queues. */
  readonly surfaceAllowsSteer: boolean;
  readonly approvalRedirect?: ApprovalRedirect["kind"];
}): RunningFollowUpDescription {
  if (!input.surfaceAllowsSteer || input.steerUnavailableReason !== null) {
    return { effective: "queue", alternate: null };
  }
  if (input.approvalRedirect === "decline") {
    return { effective: "steer", alternate: "queue", redirectsApproval: true };
  }
  return input.followUpBehavior === "steer" || input.approvalRedirect === "steer"
    ? { effective: "steer", alternate: "queue" }
    : { effective: "queue", alternate: "steer" };
}
