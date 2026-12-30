import type { ProjectWorkspacesTranslator } from "@ryco/client-runtime/i18n/messages/mobileProjectWorkspaces";
import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { mobileFilesMessages } from "@ryco/client-runtime/i18n/messages/mobileFiles";
import { ATLASSIAN_NONE_VALUE } from "@ryco/client-runtime/projectSettings/atlassianLink";
import {
  diskSizeOf,
  diskText,
  formatDiskSize,
  sumDiskSizes,
  type DiskSize,
  type DiskUsageReading,
} from "@ryco/client-runtime/projectSettings/diskUsage";
import {
  PROJECT_SECTION_GROUPS,
  visibleProjectSections,
  type ProjectSection,
} from "@ryco/client-runtime/projectSettings/sections";
import {
  availableWorkspaceActions,
  workspaceFacts,
  type WorkspaceFact,
} from "@ryco/client-runtime/projectSettings/workspaces";
import type { WorkspaceActionId } from "@ryco/client-runtime/state/lifecycle";
import type { Project } from "@ryco/client-runtime/state/threads";
import type {
  EnvironmentId,
  ProjectId,
  WorkspaceLifecycleSummary,
  WorktreeId,
} from "@ryco/contracts";
import { excludeChatProjects } from "@ryco/shared/projectKind";

import { deriveLogicalProjectKey } from "@ryco/client-runtime/state/workspace";
import type { InboxEnvironment } from "../chats/model/inboxModel.ts";

const english = sourceTranslator(mobileFilesMessages);

/** Automations are edited in their own dialog on desktop. */
type PhoneProjectSection = Exclude<ProjectSection, "automations">;

export function projectSectionLabel(section: ProjectSection, t = english): string {
  return t(`section.${section}`);
}

export interface ProjectSettingsGroup {
  readonly label: string | null;
  readonly sections: readonly PhoneProjectSection[];
}

/**
 * The sections the phone shows, grouped and ordered as on the web. Owner-only sections leave
 * when the reader cannot manage the machine; a group left empty goes too.
 */
export function projectSettingsGroups(
  input: {
    readonly canManageNode: boolean;
  },
  t = english,
): readonly ProjectSettingsGroup[] {
  const visible = new Set(visibleProjectSections(input));
  return PROJECT_SECTION_GROUPS.map((group) => ({
    label:
      group.label === "Project"
        ? t("projects.title")
        : group.label === "Agents" || group.label === "Integrations"
          ? t(`group.${group.label}`)
          : group.label,
    sections: group.sections.filter(
      (section): section is PhoneProjectSection =>
        visible.has(section) && section !== "automations",
    ),
  })).filter((group) => group.sections.length > 0);
}

// ---------------------------------------------------------------------------
// Machines (checkouts)

type MachineEnvironment = Pick<
  InboxEnvironment,
  "environmentId" | "label" | "connectionState" | "stale"
>;

export interface ProjectCheckoutRow {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly label: string;
  readonly path: string;
  readonly status: string;
  readonly current: boolean;
}

export interface ProjectMissingMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

function machineStatus(environment: MachineEnvironment | undefined, t: typeof english): string {
  if (!environment) return t("checkout.unknown");
  return environment.connectionState === "offline" && environment.stale
    ? t("checkout.cached")
    : t(`checkout.${environment.connectionState}`);
}

/**
 * Where this project is checked out, and which known machines lack it. Checkouts are the
 * projects that share its repository (the logical key the project list merges by); a project
 * without a repository identity is only on its own machine. A machine is said to lack the
 * project only once its project list has arrived (it is online), never while it is offline or
 * still syncing.
 */
export function projectCheckouts(
  input: {
    readonly project: Pick<Project, "environmentId" | "id" | "cwd" | "repositoryIdentity">;
    readonly projects: ReadonlyArray<Project>;
    readonly environments: ReadonlyArray<MachineEnvironment>;
  },
  t = english,
): {
  readonly checkouts: readonly ProjectCheckoutRow[];
  readonly missing: readonly ProjectMissingMachine[];
} {
  const key = deriveLogicalProjectKey(input.project, { groupingMode: "repository" });
  const members = excludeChatProjects(input.projects).filter(
    (candidate) =>
      (candidate.environmentId === input.project.environmentId &&
        candidate.id === input.project.id) ||
      deriveLogicalProjectKey(candidate, { groupingMode: "repository" }) === key,
  );
  const environmentsById = new Map(
    input.environments.map((environment) => [environment.environmentId, environment]),
  );
  const checkouts = members
    .map((member) => {
      const environment = environmentsById.get(member.environmentId);
      const current =
        member.environmentId === input.project.environmentId && member.id === input.project.id;
      return {
        key: `${member.environmentId}:${member.id}`,
        environmentId: member.environmentId,
        projectId: member.id,
        label: environment?.label ?? t("checkout.unknown"),
        path: member.cwd,
        status: machineStatus(environment, t),
        current,
      };
    })
    // The checkout being edited first, then by machine name.
    .toSorted(
      (left, right) =>
        Number(right.current) - Number(left.current) || left.label.localeCompare(right.label),
    );
  const projectEnvironmentIds = new Set<string>(members.map((member) => member.environmentId));
  const seen = new Set<string>();
  const missing: ProjectMissingMachine[] = [];
  for (const environment of input.environments) {
    if (
      environment.connectionState !== "connected" ||
      environment.stale === true ||
      projectEnvironmentIds.has(environment.environmentId) ||
      seen.has(environment.environmentId)
    ) {
      continue;
    }
    seen.add(environment.environmentId);
    missing.push({ environmentId: environment.environmentId, label: environment.label });
  }
  return { checkouts, missing };
}

/** The route the project copy flow opens with: from this checkout, to the machine picked. */
export interface CopyProjectRouteParams {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly targetEnvironmentId: EnvironmentId;
}

export function copyProjectRouteParams(
  source: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  target: { readonly environmentId: EnvironmentId },
): CopyProjectRouteParams {
  return {
    environmentId: source.environmentId,
    projectId: source.projectId,
    targetEnvironmentId: target.environmentId,
  };
}

// ---------------------------------------------------------------------------
// Workspaces

export interface ProjectWorkspaceRow {
  readonly worktreeId: WorktreeId;
  readonly title: string;
  readonly branch: string;
  readonly archived: boolean;
  readonly facts: readonly WorkspaceFact[];
  /** Its space on disk ("1.4 GB"), or null when unmeasured or removed. */
  readonly disk: string | null;
  readonly actions: readonly WorkspaceActionId[];
}

export interface ProjectWorkspacesView {
  readonly rows: readonly ProjectWorkspaceRow[];
  /** Every checkout on disk together, main included ("1.4 GB", "Measuring…"). */
  readonly diskTotal: string;
  readonly diskPartial: boolean;
}

/**
 * The project's workspaces as the machine inspected them, with what each takes on disk. The
 * main checkout is never a workspace row; it counts toward the total.
 */
export function projectWorkspacesView(
  input: {
    readonly summaries: ReadonlyArray<WorkspaceLifecycleSummary>;
    readonly disk: DiskUsageReading;
  },
  t?: ProjectWorkspacesTranslator,
): ProjectWorkspacesView {
  const usageById = new Map(
    input.disk.status === "ready"
      ? input.disk.workspaces.map((usage) => [usage.worktreeId, usage])
      : [],
  );
  const sizeOf = (worktreeId: WorktreeId): DiskSize | null => {
    const usage = usageById.get(worktreeId);
    return usage ? diskSizeOf(usage) : null;
  };
  const rows = input.summaries
    .filter((summary) => !summary.main)
    .map((summary) => {
      const size = summary.checkout === "removed" ? null : sizeOf(summary.worktreeId);
      return {
        worktreeId: summary.worktreeId,
        title: summary.title.trim() || summary.branch,
        branch: summary.branch,
        archived: summary.archivedAt !== null,
        facts: workspaceFacts(summary, t),
        disk: size ? formatDiskSize(size) : null,
        actions: availableWorkspaceActions(summary),
      };
    });
  const total =
    input.disk.status === "ready"
      ? sumDiskSizes(input.disk.workspaces.map((usage) => ({ disk: diskSizeOf(usage) })))
      : null;
  return {
    rows,
    diskTotal: diskText(total, input.disk),
    diskPartial: total?.partial === true,
  };
}

/** A workspace row's second line: its branch when the title differs, then what needs care. */
export function workspaceRowDetail(row: ProjectWorkspaceRow, t = english): string | undefined {
  const parts = [
    row.branch !== row.title ? row.branch : null,
    row.archived ? t("checkout.archived") : null,
    ...row.facts.map((fact) => fact.label),
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

/**
 * The "also delete conversations" switch. The phone has no undo for deleted conversations, so it
 * says they go with the workspace rather than promising one.
 */
export function workspaceReviewConversationCopy(
  count: number,
  deleting: boolean,
  t = english,
): { readonly label: string; readonly detail: string } {
  return {
    label: t("checkout.conversations", { count }),
    detail: deleting ? t("checkout.deleting") : t("checkout.keeping"),
  };
}

/** The menu a workspace row opens: Archive or Restore, then Delete workspace… */
export function workspaceActionLabel(action: WorkspaceActionId, t = english): string {
  return t(`checkout.${action}`);
}

// ---------------------------------------------------------------------------
// Jira & Bitbucket

/** A connection picker's value as its row says it. */
export function atlassianConnectionLabel(
  value: string,
  connections: ReadonlyArray<{ readonly connectionId: string; readonly label: string }>,
  labels?: { readonly none: string; readonly unknown: string },
): string {
  if (value === ATLASSIAN_NONE_VALUE) return labels?.none ?? english("checkout.unlinked");
  return (
    connections.find((connection) => connection.connectionId === value)?.label ??
    labels?.unknown ??
    english("checkout.noConnection")
  );
}

// ---------------------------------------------------------------------------
// Mutation results

export type SettingsWriteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

/**
 * Runs one write when the machine takes changes, as a result instead of a throw, so screens
 * branch on it without try/catch (which the React Compiler cannot compile).
 */
export async function runSettingsWrite(input: {
  readonly canEdit: boolean;
  readonly write: () => Promise<unknown>;
  /** Said when the write fails without a message of its own. */
  readonly fallback: string;
}): Promise<SettingsWriteResult> {
  if (!input.canEdit) {
    return {
      ok: false,
      message: english("checkout.notReady"),
    };
  }
  try {
    await input.write();
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error && error.message ? error.message : input.fallback,
    };
  }
}
