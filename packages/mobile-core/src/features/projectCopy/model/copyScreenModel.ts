import type { ProjectCopyMode, ProjectCopyOptionsPlan } from "@ryco/client-runtime/projectCopy";
import type { Project } from "@ryco/client-runtime/state/threads";
import { deriveLogicalProjectKey } from "@ryco/client-runtime/state/workspace";
import type { ScopedProjectRef } from "@ryco/contracts";
import { isChatProject } from "@ryco/shared/projectKind";

/**
 * Every checkout of the project `ref` names, across machines: the project the
 * copy starts from and those of the same repository (the logical project).
 * A chat's folder is never a project to copy.
 */
export function copyMembersOf(
  projects: ReadonlyArray<Project>,
  ref: ScopedProjectRef,
): ReadonlyArray<Project> {
  const project = projects.find(
    (candidate) => candidate.environmentId === ref.environmentId && candidate.id === ref.projectId,
  );
  if (!project || isChatProject(project)) return [];
  const key = deriveLogicalProjectKey(project);
  const members = projects.filter(
    (candidate) => !isChatProject(candidate) && deriveLogicalProjectKey(candidate) === key,
  );
  return members.length > 0 ? members : [project];
}

export interface CopyModeRow {
  readonly mode: ProjectCopyMode;
  readonly label: string;
  readonly detail: string;
  readonly available: boolean;
}

/** The phone's own words for the ways to copy; the reasons come from the shared plan. */
export interface CopyModeWords {
  readonly labels: Readonly<Record<ProjectCopyMode, string>>;
  readonly clones: string;
  readonly cloneUnavailable: string;
  readonly unreachable: string;
  readonly sends: string;
  readonly sendUnavailable: string;
  readonly links: string;
}

const ENGLISH: CopyModeWords = {
  labels: {
    clone: "Clone from the remote",
    "send-files": "Send the files",
    link: "Link the existing folder",
  },
  clones: "Clones the repository there.",
  cloneUnavailable: "No remote to clone from.",
  unreachable: "The destination can't reach the remote.",
  sends: "This phone carries the repository over, history included.",
  sendUnavailable: "Not possible for this project.",
  links: "Adds the checkout that is already there, copying nothing.",
};

/** The How rows: each mode with what it does or why it can't, in the order the form shows them. */
export function copyModeRows(
  options: ProjectCopyOptionsPlan,
  words: CopyModeWords = ENGLISH,
): ReadonlyArray<CopyModeRow> {
  const { clone, sendFiles, link } = options.modes;
  const cloneDetail = clone.available
    ? clone.reachable === false
      ? (clone.reachabilityDetail ?? words.unreachable)
      : (clone.remoteUrl ?? words.clones)
    : (clone.reason ?? words.cloneUnavailable);
  const row = (mode: ProjectCopyMode, detail: string, available: boolean): CopyModeRow => ({
    mode,
    label: words.labels[mode],
    detail,
    available,
  });
  return [
    row("clone", cloneDetail, clone.available),
    row(
      "send-files",
      sendFiles.available ? words.sends : (sendFiles.reason ?? words.sendUnavailable),
      sendFiles.available,
    ),
    // Link only applies where a checkout already sits in the folder.
    ...(link.available || options.choices.mode === "link"
      ? [row("link", words.links, link.available)]
      : []),
  ];
}

/** The primary button's words for the effective mode. */
export function copyStartLabel(mode: ProjectCopyMode, targetLabel: string): string {
  if (mode === "link") return `Link on ${targetLabel}`;
  return `Copy to ${targetLabel}`;
}

/** "1 changed file", "3 changed files", "No changes". */
export function changedFilesLabel(count: number): string {
  if (count === 0) return "No changes";
  return `${count} changed ${count === 1 ? "file" : "files"}`;
}
