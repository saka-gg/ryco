/**
 * Why a connected app's request was not done. Every message goes to a language model and its
 * person: what is wrong, and what they can do about it. Never internals.
 *
 * @module hubApps/hubAppFailure
 */
import type { HubAppCallErrorCode, HubAppCallOutcome } from "@ryco/contracts/hub-app-calls";
import { Effect } from "effect";

/** As long as the Hub takes a message. */
const MESSAGE_MAX_CHARS = 1_000;

export class HubAppFailure {
  readonly _tag = "HubAppFailure";
  readonly code: HubAppCallErrorCode;
  readonly message: string;
  /** The kind of an error nobody planned for, worth a line in the node's log. */
  readonly unexpected: string | undefined;
  constructor(code: HubAppCallErrorCode, message: string, unexpected?: string) {
    this.code = code;
    this.message = message;
    this.unexpected = unexpected;
  }
}

export const failCall = (code: HubAppCallErrorCode, message: string) =>
  Effect.fail(new HubAppFailure(code, message));

export const failureOutcome = (failure: HubAppFailure): HubAppCallOutcome => ({
  kind: "error",
  code: failure.code,
  message:
    failure.message.length <= MESSAGE_MAX_CHARS
      ? failure.message
      : `${failure.message.slice(0, MESSAGE_MAX_CHARS - 1)}…`,
});

export const HUB_APPS_OFF = new HubAppFailure(
  "off",
  "Connected apps are off on this device. Turn them on in Ryco on the device, under Settings → Agent Control → Connected apps, or on the Hub's home page.",
);
export const HUB_APP_BLOCKED = new HubAppFailure(
  "off",
  "The owner blocked this app on this device. To let it in again, remove it from the list in Ryco on the device, under Settings → Agent Control → Connected apps.",
);
const FAILED_MESSAGE =
  "Ryco could not do this on the device. Try again, or look in Ryco on the device.";
const unexpectedFailure = (kind: string) => new HubAppFailure("failed", FAILED_MESSAGE, kind);
const NOT_ALLOWED = new HubAppFailure(
  "refused",
  "This app's access does not allow that. Change what it may do on the Hub, under Apps.",
);

/** At most this many choices are named in one answer. */
const CHOICES_MAX = 8;

/** `"A", "B" and 3 more`. */
export const listChoices = (choices: ReadonlyArray<string>): string => {
  const unique = [...new Set(choices)];
  const shown = unique.slice(0, CHOICES_MAX).map((choice) => `"${choice.slice(0, 160)}"`);
  const more = unique.length - shown.length;
  return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
};

const taggedAs = (error: unknown): { readonly _tag: string; readonly reason?: unknown } | null =>
  typeof error === "object" && error !== null && "_tag" in error && typeof error._tag === "string"
    ? (error as { readonly _tag: string; readonly reason?: unknown })
    : null;

/** What an app is told about an error of the services it goes through. */
export const toHubAppFailure = (error: unknown): HubAppFailure => {
  if (error instanceof HubAppFailure) return error;
  const tagged = taggedAs(error);
  switch (tagged?._tag) {
    case "AgentControlDisabledError":
      return HUB_APPS_OFF;
    case "AgentControlDuplicateRequestError":
      return requestIdReused;
    case "AgentControlExternalIntegrationError":
      return integrationFailure(tagged.reason);
    case "AgentControlPlanValidationError":
      return planFailure(tagged as { readonly reason?: unknown; readonly detail?: unknown });
    case "ToolFailure":
      return typeof tagged.reason === "string" && tagged.reason.includes("not found")
        ? new HubAppFailure("not-found", tagged.reason)
        : new HubAppFailure("failed", String(tagged.reason));
    default:
      return unexpectedFailure(
        tagged?._tag ?? (error instanceof Error ? error.name : typeof error),
      );
  }
};

export const requestIdReused = new HubAppFailure(
  "invalid",
  "This requestId already belongs to a different request. Use a new one.",
);

const integrationFailure = (reason: unknown): HubAppFailure => {
  switch (reason) {
    case "revoked":
      return HUB_APP_BLOCKED;
    case "rate-limited":
      return new HubAppFailure(
        "rate-limited",
        "This app sent too many requests to this device in the last minute. Wait a moment, then try again.",
      );
    case "capacity-exhausted":
      return new HubAppFailure(
        "rate-limited",
        "Too many of this app's new threads are still starting or wait for approval on this device. Let one start, or answer them in Ryco, then try again.",
      );
    case "capability-denied":
      return NOT_ALLOWED;
    case "project-denied":
      return new HubAppFailure("not-found", "There is no such project on this device.");
    case "task-conflict":
      return requestIdReused;
    default:
      return unexpectedFailure(`AgentControlExternalIntegrationError:${String(reason)}`);
  }
};

const planFailure = (error: { readonly reason?: unknown; readonly detail?: unknown }) => {
  const detail = typeof error.detail === "string" ? error.detail : FAILED_MESSAGE;
  switch (error.reason) {
    case "project-scope":
      return new HubAppFailure("not-found", "There is no such project or thread on this device.");
    case "project-unavailable":
      return new HubAppFailure("not-found", "This project is no longer on this device.");
    case "privilege-escalation":
    case "worktree-escalation":
    case "caller-stale":
      return NOT_ALLOWED;
    case "worktree-preflight":
      return new HubAppFailure(
        "not-found",
        "This project has no such branch to start from. Leave baseBranch out to start from the current one.",
      );
    case "invalid-plan":
    case "invalid-options":
      return new HubAppFailure("invalid", detail);
    default:
      return new HubAppFailure("failed", detail);
  }
};
