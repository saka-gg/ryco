import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { mobileProjectCloneMessages } from "@ryco/client-runtime/i18n/messages/mobileProjectClone";
import {
  buildCloneImportInput,
  cloneFolderName,
} from "@ryco/client-runtime/projectCopy/addProject";
import type { NodeCatalogEntry } from "@ryco/client-runtime/state/nodes";
import type { Project } from "@ryco/client-runtime/state/threads";
import { deriveLogicalProjectKey } from "@ryco/client-runtime/state/workspace";
import type { EnvironmentId, ProjectId } from "@ryco/contracts";
import {
  ProjectCopyAbsolutePath,
  ProjectCopyRelativePath,
  type NodePathHints,
  type ProjectImportId,
  type ProjectImportStartInput,
} from "@ryco/contracts/project-copy";
import { isChatProject } from "@ryco/shared/projectKind";
import { inferHomeDirectory, normalizeProjectPathForDispatch } from "@ryco/shared/projectPaths";
import * as Schema from "effect/Schema";

const english = sourceTranslator(mobileProjectCloneMessages);

/** Where a project on the phone's Add Project sheet comes from. */
export type AddProjectSource = "folder" | "clone" | "copy" | "link";

/** The machines a project can be added to now: online (or connecting) and open to changes. */
export function addProjectMachines(
  nodes: ReadonlyArray<NodeCatalogEntry>,
): ReadonlyArray<NodeCatalogEntry> {
  return nodes.filter((node) => node.presence !== "offline" && node.canMutate);
}

/** The machine the sheet starts on: the one asked for when it can take a project, else the first. */
export function initialAddProjectMachine(
  machines: ReadonlyArray<NodeCatalogEntry>,
  requested: EnvironmentId | null,
): EnvironmentId | null {
  const asked = machines.find((node) => node.environmentId === requested);
  if (asked) return asked.environmentId;
  return (
    machines.find((node) => node.presence === "online")?.environmentId ??
    machines[0]?.environmentId ??
    null
  );
}

/** A project on another machine that the copy and link sources offer. */
export interface OtherMachineProject {
  readonly project: Project;
  readonly machineLabel: string;
}

/**
 * Projects on other machines that `target` does not have yet (by repository),
 * one per logical project: what "Copy from another machine" and "Link a
 * checkout already here" list. Chats are never projects to copy.
 */
export function otherMachineProjects(input: {
  readonly projects: ReadonlyArray<Project>;
  readonly target: EnvironmentId;
  readonly labelOf: (environmentId: EnvironmentId) => string | null;
}): ReadonlyArray<OtherMachineProject> {
  const onTarget = new Set(
    input.projects
      .filter((project) => project.environmentId === input.target && !isChatProject(project))
      .map((project) => deriveLogicalProjectKey(project)),
  );
  const seen = new Set<string>();
  const rows: OtherMachineProject[] = [];
  for (const project of input.projects) {
    if (project.environmentId === input.target || isChatProject(project)) continue;
    const key = deriveLogicalProjectKey(project);
    if (onTarget.has(key) || seen.has(key)) continue;
    const machineLabel = input.labelOf(project.environmentId);
    if (machineLabel === null) continue;
    seen.add(key);
    rows.push({ project, machineLabel });
  }
  return rows.toSorted((left, right) =>
    left.project.name.localeCompare(right.project.name, undefined, { sensitivity: "base" }),
  );
}

/** The folder a clone gets inside `parent`, with the parent's separator. */
export function cloneDestinationPath(parent: string, folderName: string): string {
  const base = normalizeProjectPathForDispatch(parent);
  const separator = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  return base.endsWith(separator) ? `${base}${folderName}` : `${base}${separator}${folderName}`;
}

/** The machine's chosen code directory, else a home inferred only from that machine. */
export function cloneStartPath(
  hints: Pick<NodePathHints, "homeDirectory" | "defaultProjectDirectory"> | null | undefined,
  projects: readonly Pick<Project, "environmentId" | "cwd">[],
  environmentId: string | null,
) {
  const knownHome =
    hints?.homeDirectory ??
    projects
      .filter((project) => project.environmentId === environmentId)
      .map((project) => inferHomeDirectory(project.cwd))
      .find((home) => home !== null) ??
    null;
  return { knownHome, startPath: hints?.defaultProjectDirectory ?? knownHome ?? "/" };
}

const absolute = Schema.is(ProjectCopyAbsolutePath);
const relative = Schema.is(ProjectCopyRelativePath);

/** A repository name is one child of the chosen directory, never the directory itself or its parent. */
export function cloneDraft(
  remoteUrl: string,
  parent: string,
): { folderName: string | null; destinationPath: string | null } {
  const name = cloneFolderName(remoteUrl, remoteUrl);
  const folderName =
    name && !name.includes("/") && relative(name) && name === name.trim() ? name : null;
  const base = normalizeProjectPathForDispatch(parent);
  if (!folderName || !absolute(base) || base.split(/[\\/]/u).includes("..")) {
    return { folderName, destinationPath: null };
  }
  const path = cloneDestinationPath(base, folderName);
  return { folderName, destinationPath: absolute(path) ? path : null };
}

/** Recompute from the typed URL and directory when the button is pressed. */
export function cloneInput(input: {
  readonly remoteUrl: string;
  readonly parent: string;
  readonly importId: ProjectImportId;
  readonly projectId: ProjectId;
}): ProjectImportStartInput | null {
  const { destinationPath } = cloneDraft(input.remoteUrl, input.parent);
  if (!destinationPath) return null;
  return buildCloneImportInput({
    importId: input.importId,
    projectId: input.projectId,
    destinationPath,
    remoteUrl: input.remoteUrl,
  });
}

/** What the primary button of each source says. */
export function addProjectActionLabel(
  source: AddProjectSource,
  machineLabel: string,
  t = english,
): string {
  return source === "clone" ? t("add.clone", { machine: machineLabel }) : t(`add.${source}`);
}

/** The clone form previews a folder while typing. The import itself checks the complete URL. */
export function cloneButton(
  busy: boolean,
  folderName: string | null,
  machineLabel: string,
  t = english,
) {
  return {
    label: busy ? t("starting") : addProjectActionLabel("clone", machineLabel, t),
    disabled: busy || folderName === null,
  };
}
