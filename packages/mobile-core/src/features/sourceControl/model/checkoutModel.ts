import type { GitStackedAction, VcsRef, VcsStatusResult } from "@ryco/contracts";
import { dedupeRemoteBranchesWithLocalMatches } from "@ryco/shared/git";

/** Which folder a Git screen acts on, which branches it can switch to and what it may commit. */

// ---------------------------------------------------------------------------
// Checkout
// ---------------------------------------------------------------------------

/**
 * The folder a Git screen acts on. A route that names a worktree acts on that
 * worktree or on nothing: while the worktree is not known (not loaded yet,
 * after a reconnect, archived) it must never fall back to the project's main
 * checkout, or a commit, branch switch or note meant for the worktree would
 * land on main.
 */
export function resolveCheckoutCwd(input: {
  readonly worktreeId: string | null;
  readonly worktree: { readonly worktreePath: string | null } | null;
  readonly project: { readonly cwd: string } | null;
}): string | null {
  if (input.worktreeId !== null) return input.worktree?.worktreePath ?? null;
  return input.project?.cwd ?? null;
}

// ---------------------------------------------------------------------------
// Branches
// ---------------------------------------------------------------------------

export interface BranchRow {
  readonly key: string;
  readonly ref: VcsRef;
  readonly label: string;
  readonly detail: string;
  readonly current: boolean;
  /** Why the row cannot be switched to here; null when it can. */
  readonly disabledReason: string | null;
}

export interface BranchSections {
  readonly local: ReadonlyArray<BranchRow>;
  readonly remote: ReadonlyArray<BranchRow>;
}

function branchRow(ref: VcsRef, cwd: string): BranchRow {
  const elsewhere = ref.worktreePath !== null && ref.worktreePath !== cwd && !ref.current;
  const details: string[] = [];
  if (ref.current) details.push("Current");
  if (ref.isDefault) details.push("Default");
  if (ref.isRemote && ref.remoteName) details.push(ref.remoteName);
  if (elsewhere) details.push("Checked out in another worktree");
  return {
    key: `${ref.isRemote ? "remote" : "local"}:${ref.name}`,
    ref,
    label: ref.name,
    detail: details.join(" · ") || (ref.isRemote ? "Remote branch" : "Local branch"),
    current: ref.current,
    disabledReason: elsewhere ? "Checked out in another worktree" : null,
  };
}

/** Local branches first (current, then default, then by name), remote ones without a local twin. */
export function buildBranchSections(refs: ReadonlyArray<VcsRef>, cwd: string): BranchSections {
  const visible = dedupeRemoteBranchesWithLocalMatches(refs);
  const rank = (ref: VcsRef) => (ref.current ? 0 : ref.isDefault ? 1 : 2);
  const local = visible
    .filter((ref) => !ref.isRemote)
    .toSorted((left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name))
    .map((ref) => branchRow(ref, cwd));
  const remote = visible
    .filter((ref) => ref.isRemote === true)
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .map((ref) => branchRow(ref, cwd));
  return { local, remote };
}

// `git check-ref-format --branch`, the rules a person can break by typing.
// eslint-disable-next-line no-control-regex
const FORBIDDEN_BRANCH_CHARACTERS = /[\s~^:?*[\\\x00-\x1f\x7f]/u;

/** Why `name` cannot be a new branch, or null when it can. */
export function branchNameProblem(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "Enter a branch name.";
  if (FORBIDDEN_BRANCH_CHARACTERS.test(trimmed))
    return "Branch names cannot contain spaces or ~ ^ : ? * [ \\.";
  if (
    trimmed.startsWith("-") ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.endsWith(".") ||
    trimmed.endsWith(".lock") ||
    trimmed.includes("..") ||
    trimmed.includes("//") ||
    trimmed.includes("@{") ||
    trimmed === "@" ||
    trimmed.split("/").some((part) => part.startsWith("."))
  )
    return "That is not a valid branch name.";
  return null;
}

/** The branch the search would create: valid, and not one that already exists. */
export function branchToCreate(query: string, refs: ReadonlyArray<VcsRef>): string | null {
  const name = query.trim();
  if (branchNameProblem(name) !== null) return null;
  return refs.some((ref) => !ref.isRemote && ref.name === name) ? null : name;
}

// ---------------------------------------------------------------------------
// Commit
// ---------------------------------------------------------------------------

export interface CommitChoice {
  readonly action: Extract<GitStackedAction, "commit" | "commit_push" | "commit_push_pr">;
  readonly label: string;
  readonly enabled: boolean;
}

/** What the commit sheet offers for this checkout: commit always, pushing only with a remote. */
export function commitChoices(status: VcsStatusResult | null, mutable: boolean): CommitChoice[] {
  const canCommit = mutable && status?.isRepo === true && status.hasWorkingTreeChanges;
  const canPush = canCommit && status?.hasPrimaryRemote === true;
  const canOpenPr = canPush && status?.pr === null;
  return [
    { action: "commit", label: "Commit", enabled: canCommit },
    { action: "commit_push", label: "Commit & push", enabled: canPush },
    { action: "commit_push_pr", label: "Commit, push & open PR", enabled: canOpenPr },
  ];
}

/** What a fresh checkout needs before Git tools work: Git itself, then a host to push to. */
export type RepositorySetupStep = "initialize" | "publish" | null;

export function repositorySetupStep(status: VcsStatusResult | null): RepositorySetupStep {
  if (!status) return null;
  if (!status.isRepo) return "initialize";
  return status.hasPrimaryRemote ? null : "publish";
}
