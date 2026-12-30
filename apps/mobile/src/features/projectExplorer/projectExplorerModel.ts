import { normalizeRunId } from "@ryco/mobile-core/features/projectWorkflows/model";
import { normalizeWorkItemKey } from "@ryco/mobile-core/features/projectWorkItems/model";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";
import {
  PROJECT_EXPLORER_TABS,
  type ProjectExplorerTab,
} from "@ryco/mobile-core/features/projectExplorer/model";
export * from "@ryco/mobile-core/features/projectExplorer/model";
import { firstRouteParam, type RouteParam } from "../../lib/routeParams";

export { firstRouteParam };

export interface ExplorerScope {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
}

/** The node and project every explorer route names. */
export function explorerScopeFromParams(params: {
  readonly environmentId?: RouteParam;
  readonly projectId?: RouteParam;
}): ExplorerScope {
  const environmentId = firstRouteParam(params.environmentId);
  const projectId = firstRouteParam(params.projectId);
  return {
    environmentId: environmentId === null ? null : EnvironmentId.make(environmentId),
    projectId: projectId === null ? null : ProjectId.make(projectId),
  };
}

/** The tab a link asks for; anything else opens Issues. */
export function parseProjectExplorerTab(value: RouteParam): ProjectExplorerTab {
  const raw = firstRouteParam(value);
  return PROJECT_EXPLORER_TABS.find((tab) => tab.value === raw)?.value ?? "issues";
}

/** A Jira key as the host spells it ("ABC-12"); null for anything that is not one. */
export function parseWorkItemKeyParam(value: RouteParam): string | null {
  return normalizeWorkItemKey(firstRouteParam(value));
}

/** A workflow run id (the host's numeric or opaque id); null when missing. */
export function parseRunIdParam(value: RouteParam): string | null {
  return normalizeRunId(firstRouteParam(value));
}
