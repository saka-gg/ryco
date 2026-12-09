import {
  isProjectGroupArchived,
  isProjectGroupPinned,
  projectGroupMembersToUpdate,
  type ProjectOrganizationChange,
  type ProjectOrganizationState,
} from "@ryco/client-runtime/projectSettings/organization";

import type { EnvironmentId, ServerConfig } from "@ryco/contracts";

import { stackedThreadToast, toastManager } from "./components/ui/toast";
import {
  readEnvironmentServerConfig,
  useEnvironmentServerConfigSelector,
} from "./hooks/useChatsAvailability";
import { errorMessage } from "./lib/errorMessage";
import { updateProjectMeta, type ProjectCheckoutRef } from "./projectMutations";

/**
 * Pin and archive for a logical project, shared by every surface that offers them (the sidebar's
 * menus, the projects page). The node keeps the state on each checkout's record; a group is
 * written one checkout at a time, and reads as pinned when any checkout is and archived only
 * when every one is (`@ryco/client-runtime/projectSettings/organization`).
 */

type OrganizedMember = ProjectCheckoutRef & ProjectOrganizationState;

export interface OrganizedProjectGroup {
  readonly displayName: string;
  readonly memberProjects: ReadonlyArray<OrganizedMember>;
}

export interface ProjectGroupOrganization {
  readonly pinned: boolean;
  readonly archived: boolean;
}

/** Whether the checkout's node keeps pins and archive; older nodes ignore both. */
function supportsProjectOrganization(member: Pick<ProjectCheckoutRef, "environmentId">): boolean {
  return (
    readEnvironmentServerConfig(member.environmentId)?.environment.capabilities
      .projectOrganization === true
  );
}

/**
 * The group's pin and archive state; null unless every checkout's node keeps it, so surfaces
 * hide the actions (a write an older node ignores would leave the group half done). A
 * non-reactive read, for menus as they open.
 */
export function readProjectGroupOrganization(
  group: OrganizedProjectGroup,
): ProjectGroupOrganization | null {
  const members = group.memberProjects;
  if (members.length === 0 || !members.every(supportsProjectOrganization)) return null;
  return { pinned: isProjectGroupPinned(members), archived: isProjectGroupArchived(members) };
}

const selectProjectOrganizationSupport = (config: ServerConfig | null): boolean =>
  config?.environment.capabilities.projectOrganization === true;

/**
 * {@link readProjectGroupOrganization} for a rendered surface: it also re-renders when the
 * shown checkout's node config arrives, so the actions appear once it says it keeps them.
 */
export function useProjectGroupOrganization(
  group: OrganizedProjectGroup,
  shownEnvironmentId: EnvironmentId,
): ProjectGroupOrganization | null {
  useEnvironmentServerConfigSelector(shownEnvironmentId, selectProjectOrganizationSupport);
  return readProjectGroupOrganization(group);
}

/**
 * Writes the change to every checkout not already there, one node at a time. Every write is
 * tried; the first failure is rethrown after the rest.
 */
async function writeProjectGroupOrganization(
  group: OrganizedProjectGroup,
  change: ProjectOrganizationChange,
): Promise<void> {
  const members = projectGroupMembersToUpdate(group.memberProjects, change);
  let failure: { readonly error: unknown } | null = null;
  for (const member of members) {
    try {
      await updateProjectMeta(member, change);
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure !== null) throw failure.error;
}

function reportFailure(title: string, error: unknown): void {
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: errorMessage(error, "The request failed."),
    }),
  );
}

export async function setProjectGroupPinned(
  group: OrganizedProjectGroup,
  pinned: boolean,
): Promise<void> {
  try {
    await writeProjectGroupOrganization(group, { pinned });
  } catch (error) {
    reportFailure(pinned ? "Could not pin project" : "Could not unpin project", error);
  }
}

/** Archives or unarchives; an archive offers Undo, since the project leaves the sidebar. */
export async function setProjectGroupArchived(
  group: OrganizedProjectGroup,
  archived: boolean,
): Promise<void> {
  try {
    await writeProjectGroupOrganization(group, { archived });
  } catch (error) {
    reportFailure(archived ? "Could not archive project" : "Could not unarchive project", error);
    return;
  }
  if (!archived) return;
  const toastId = toastManager.add(
    stackedThreadToast({
      type: "success",
      title: `Archived ${group.displayName}`,
      description: "Its threads, settings and files are kept. Unarchive it from the Projects page.",
      actionProps: {
        children: "Undo",
        onClick: () => {
          toastManager.close(toastId);
          void setProjectGroupArchived(group, false);
        },
      },
    }),
  );
}
