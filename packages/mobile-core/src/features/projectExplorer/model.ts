import {
  describePullRequestsListError,
  describeSourceControlError,
} from "@ryco/client-runtime/state/pull-request-review";
import { i18n, sourceTranslator } from "@ryco/client-runtime/i18n";
import { mobileProjectExplorerMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectExplorer";
import { readSourceControlFailure } from "@ryco/shared/sourceControlFailure";

import { nodeRoleAllows, type NodeSessionRole } from "../../connection/nodeRoleAccess.ts";

/**
 * What the project explorer screens share: the tabs, route params, and how a
 * failed read is put to the reader. React-free; the screens only lay it out.
 */

const english = sourceTranslator(mobileProjectExplorerMessages);
export const explorerText = () =>
  i18n.translator(i18n.getSnapshot(), mobileProjectExplorerMessages);
export type ProjectExplorerTab = "issues" | "actions" | "jira";

export function projectExplorerTabs(t = english): ReadonlyArray<{
  readonly value: ProjectExplorerTab;
  readonly label: string;
}> {
  return [
    { value: "issues", label: t("issues") },
    { value: "actions", label: t("actions") },
    { value: "jira", label: t("jira") },
  ];
}
export const PROJECT_EXPLORER_TABS = projectExplorerTabs();

// ── Failed reads ─────────────────────────────────────────────────────

/**
 * - `offline`: the node is not connected; reading resumes on reconnect.
 * - `no-remote`: the checkout has no host Ryco recognises; nothing to read.
 * - `unsupported`: the host has no such thing (workflow runs off GitHub/GitLab).
 * - `error`: anything else, in the host's words.
 */
export type ExplorerProblemKind = "offline" | "no-remote" | "unsupported" | "error";

export interface ExplorerProblem {
  readonly kind: ExplorerProblemKind;
  readonly title: string;
  readonly detail: string;
}

const NO_REMOTE_MARKERS = [
  "no recognized source control host",
  "failed to detect source control",
  "detectprovider",
];

/** The failed read of `what` ("issues", "workflow runs"), as the screen states it. */
export function describeExplorerProblem(error: unknown, what: string): ExplorerProblem {
  if (error instanceof Error && error.name === "PullRequestNodeOfflineError") {
    return {
      kind: "offline",
      title: english("nodeOffline"),
      detail: english("reconnect", { what }),
    };
  }
  const message = describeSourceControlError(error, english("cantRead", { what }));
  const lower = message.toLowerCase();
  // A checkout without a recognised host answers every read as the `unknown` provider.
  if (
    readSourceControlFailure(error)?.provider === "unknown" ||
    NO_REMOTE_MARKERS.some((marker) => lower.includes(marker))
  ) {
    return {
      kind: "no-remote",
      title: english("noRemote"),
      detail: english("noGithub", { what }),
    };
  }
  if (lower.includes("is not available for")) {
    return { kind: "unsupported", title: english("notAvailable"), detail: message };
  }
  return {
    kind: "error",
    title: english("cantReadTitle", { what }),
    detail: describePullRequestsListError(message),
  };
}

/** Why a change did not go through, in the host's words. */
export function describeExplorerChangeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.name === "PullRequestNodeOfflineError") {
    return english("reconnectChange");
  }
  return describeSourceControlError(error, fallback);
}

export const EXPLORER_NOT_READY = english("notReady");

export interface ExplorerChangeOffer {
  /** The session's role may make this change at all; a viewer is not offered it. */
  readonly offered: boolean;
  /** Why an offered change cannot be sent right now; null when it can. */
  readonly blockedReason: string | null;
}

/** Whether a change (`method`, a WS method name) is offered, and whether it can be sent now. */
export function explorerChangeOffer(input: {
  readonly mutationReady: boolean;
  /** The session's role on the node; undefined while unknown (the node then decides). */
  readonly role: NodeSessionRole | undefined;
  readonly method: string;
}): ExplorerChangeOffer {
  const offered = input.role === undefined || nodeRoleAllows(input.role, input.method);
  return { offered, blockedReason: offered && !input.mutationReady ? EXPLORER_NOT_READY : null };
}

/** "+3": rows show at most `visible` chips and count the rest. */
export function splitVisible<T>(
  items: ReadonlyArray<T>,
  visible: number,
): { readonly shown: ReadonlyArray<T>; readonly more: number } {
  const shown = items.slice(0, visible);
  return { shown, more: items.length - shown.length };
}
