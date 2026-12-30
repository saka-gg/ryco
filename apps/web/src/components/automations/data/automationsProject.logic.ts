import type { SidebarProjectSnapshot } from "../../../sidebarProjectGrouping";
import type { AutomationsSearch } from "../automationsSearch";
import type { LastProject } from "./automationsProjectStorage";

/**
 * A checkout link identifies the whole logical project. Keep an explicit
 * missing checkout separate from the default, since it may still be loading
 * and a new schedule must never open against a different project.
 */
export function resolveAutomationsProject(
  snapshots: readonly SidebarProjectSnapshot[],
  search: AutomationsSearch,
  last: LastProject,
): SidebarProjectSnapshot | null {
  const byCheckout = (env: string, project: string) =>
    snapshots.find((snapshot) =>
      snapshot.memberProjects.some(
        (member) => member.environmentId === env && member.id === project,
      ),
    );

  if (search.env && search.project) return byCheckout(search.env, search.project) ?? null;
  // Grouping can change the logical key, so remember a checkout as well.
  const remembered =
    last &&
    (snapshots.find((snapshot) => snapshot.projectKey === last.projectKey) ??
      byCheckout(last.environmentId, last.projectId));
  return remembered ?? snapshots[0] ?? null;
}
