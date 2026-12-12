import { pickableProjectGroups } from "@ryco/client-runtime/projectSettings/organization";
import { excludeChatProjects } from "@ryco/shared/projectKind";
import type { Project } from "../types";
import { orderItemsByPreferredIds } from "../components/Sidebar.logic";
import { getProjectOrderKey } from "../logicalProject";

export function orderedDraftProjects(
  projects: readonly Project[],
  projectOrder: readonly string[],
) {
  return pickableProjectGroups(
    orderItemsByPreferredIds({
      items: excludeChatProjects(projects),
      preferredIds: projectOrder,
      getId: getProjectOrderKey,
    }),
    (project) => [project],
  );
}
