import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { mobileFilesMessages } from "@ryco/client-runtime/i18n/messages/mobileFiles";
import {
  ORCHESTRATION_WS_METHODS,
  PROJECT_CUSTOM_SYSTEM_PROMPT_MAX_CHARS,
} from "@ryco/contracts/orchestration";
import { WS_METHODS } from "@ryco/contracts/rpc";

import { nodeRoleAllows } from "../../connection/nodeRoleAccess.ts";
import {
  validateNodeWorkspacePath,
  workspaceActionErrorMessage,
} from "../newTask/model/projectActions.ts";
import { canChangeNodeSettings } from "../settings/model/nodeSettingsTargets.ts";
import type { InboxEnvironment } from "../chats/model/inboxModel.ts";

// Expo still calls these models in English.
const english = sourceTranslator(mobileFilesMessages);

// ---------------------------------------------------------------------------
// Access

type AccessEnvironment = Pick<
  InboxEnvironment,
  "label" | "connectionState" | "role" | "mutationReady" | "stale"
>;

export interface ProjectSettingsAccess {
  /** Project writes (`project.*` commands, scripts, workspaces) can run now. */
  readonly canEdit: boolean;
  /** Why not, stated once under the header. */
  readonly reason: string | null;
  /** The machine's own settings for this project (new-task defaults, Atlassian link). */
  readonly canManageNode: boolean;
  /** Why only the machine's own settings are out of reach, when project writes are fine. */
  readonly nodeReason: string | null;
  /** The reader may inspect workspaces (Git state, disk usage) on the machine. */
  readonly canInspectWorkspaces: boolean;
  /** The reader may change workspaces (archive, restore, delete) right now. */
  readonly canChangeWorkspaces: boolean;
}

/** An unknown role is not refused here: the node enforces it, as for every other write. */
const roleAllows = (role: AccessEnvironment["role"], method: string) =>
  role === undefined || nodeRoleAllows(role, method);

/**
 * Whether this phone can change a project on its machine right now, and why not. One answer per
 * checkout, so the screen says the reason once instead of on every dimmed control: the role on
 * the machine (a viewer can look, not change), then whether the machine is live and synced.
 */
export function projectSettingsAccess(
  environment: AccessEnvironment | null | undefined,
  t = english,
): ProjectSettingsAccess {
  const readOnly = (reason: string, canInspectWorkspaces = false): ProjectSettingsAccess => ({
    canEdit: false,
    reason,
    canManageNode: false,
    nodeReason: null,
    canInspectWorkspaces,
    canChangeWorkspaces: false,
  });
  if (!environment) return readOnly(t("projects.disconnected"));
  const { label } = environment;
  const canInspect =
    (environment.connectionState === "connected" || environment.connectionState === "read-only") &&
    roleAllows(environment.role, WS_METHODS.lifecyclePreviewWorkspace);
  if (
    environment.connectionState === "read-only" ||
    !roleAllows(environment.role, ORCHESTRATION_WS_METHODS.dispatchCommand)
  ) {
    return readOnly(t("projects.readOnly", { machine: label }), canInspect);
  }
  switch (environment.connectionState) {
    case "reconnecting":
      return readOnly(t("projects.connecting", { machine: label }));
    case "offline":
      return readOnly(
        environment.stale
          ? t("projects.cached", { machine: label })
          : t("projects.reconnect", { machine: label }),
      );
    case "connected":
      break;
  }
  if (environment.mutationReady === false)
    return readOnly(t("projects.connecting", { machine: label }), canInspect);
  const canManageNode = canChangeNodeSettings(environment);
  return {
    canEdit: true,
    reason: null,
    canManageNode,
    nodeReason: canManageNode ? null : t("projects.ownerOnly", { machine: label }),
    canInspectWorkspaces: canInspect,
    canChangeWorkspaces:
      canInspect && roleAllows(environment.role, WS_METHODS.lifecycleApplyWorkspace),
  };
}

// ---------------------------------------------------------------------------
// Location

export type ProjectRootChange =
  | { readonly kind: "unchanged" }
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "move"; readonly next: string };

/**
 * What a typed project root would do: nothing (empty or the same folder), a refusal (not a path
 * the machine can take), or a move. The machine owns the filesystem; the phone only checks the
 * path is absolute.
 */
export function checkProjectRoot(current: string, draft: string): ProjectRootChange {
  const trimmed = draft.trim();
  if (trimmed.length === 0 || trimmed === current) return { kind: "unchanged" };
  try {
    return { kind: "move", next: validateNodeWorkspacePath(trimmed) };
  } catch (error) {
    return { kind: "invalid", message: workspaceActionErrorMessage("add-project", error) };
  }
}

// ---------------------------------------------------------------------------
// Agent instructions

export const INSTRUCTIONS_MAX_CHARS = PROJECT_CUSTOM_SYSTEM_PROMPT_MAX_CHARS;

export interface InstructionsDraftView {
  readonly value: string;
  /** Save and Revert show only while the draft differs from the saved text. */
  readonly dirty: boolean;
  readonly counter: string;
  readonly counterTone: "muted" | "warning" | "danger";
  /** The longest instructions the machine accepts. */
  readonly max: number;
  /** What Save writes: the trimmed text, or null to clear the instructions. */
  readonly next: string | null;
}

export function instructionsDraftView(
  saved: string | null | undefined,
  draft: string | null,
  t = english,
): InstructionsDraftView {
  const savedText = saved ?? "";
  const value = draft ?? savedText;
  const trimmed = value.trim();
  const length = value.length;
  return {
    value,
    dirty: draft !== null && trimmed !== savedText.trim(),
    counter: t("projects.counter", { length, max: INSTRUCTIONS_MAX_CHARS }),
    counterTone:
      length >= INSTRUCTIONS_MAX_CHARS
        ? "danger"
        : length >= Math.floor(INSTRUCTIONS_MAX_CHARS * 0.9)
          ? "warning"
          : "muted",
    max: INSTRUCTIONS_MAX_CHARS,
    next: trimmed.length > 0 ? trimmed : null,
  } satisfies InstructionsDraftView;
}
