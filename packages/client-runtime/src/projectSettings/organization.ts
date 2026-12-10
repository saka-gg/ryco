/**
 * Project pins and archive, as every client reads them.
 *
 * The node keeps `pinnedAt` and `archivedAt` on each project record (one checkout on one node).
 * A logical project groups one repository's checkouts across nodes, and its records can disagree
 * while a write has reached only some nodes. The group then stays visible: it is pinned when any
 * record is pinned, and archived only when every record is.
 *
 * Pinned projects lead project lists in the order they already had; archived projects leave
 * pickers, and lists that still show one (the sidebar while it has active threads, the projects
 * page) put it last.
 */

export interface ProjectOrganizationState {
  readonly pinnedAt?: string | null | undefined;
  readonly archivedAt?: string | null | undefined;
}

export interface ProjectOrganizationChange {
  readonly pinned?: boolean;
  readonly archived?: boolean;
}

export function isProjectPinned(project: ProjectOrganizationState): boolean {
  return (project.pinnedAt ?? null) !== null;
}

export function isProjectArchived(project: ProjectOrganizationState): boolean {
  return (project.archivedAt ?? null) !== null;
}

/** Pinned when any member is. */
export function isProjectGroupPinned(members: ReadonlyArray<ProjectOrganizationState>): boolean {
  return members.some(isProjectPinned);
}

/** Archived only when every member is (and there is one). */
export function isProjectGroupArchived(members: ReadonlyArray<ProjectOrganizationState>): boolean {
  return members.length > 0 && members.every(isProjectArchived);
}

export const PROJECT_RANK_PINNED = 0;
export const PROJECT_RANK_OPEN = 1;
export const PROJECT_RANK_ARCHIVED = 2;

/** Where a project group goes in a list: pinned first, archived last (archive wins). */
export function projectGroupRank(members: ReadonlyArray<ProjectOrganizationState>): number {
  if (isProjectGroupArchived(members)) return PROJECT_RANK_ARCHIVED;
  return isProjectGroupPinned(members) ? PROJECT_RANK_PINNED : PROJECT_RANK_OPEN;
}

/**
 * `items` stably sorted by rank: items keep their order within a rank. Returns `items` itself
 * when it is already in rank order, so memoized consumers stay stable.
 */
export function orderByRank<T>(
  items: ReadonlyArray<T>,
  rankOf: (item: T) => number,
): ReadonlyArray<T> {
  const ranks = items.map(rankOf);
  if (ranks.every((rank, index) => index === 0 || ranks[index - 1]! <= rank)) return items;
  return items
    .map((item, index) => ({ item, index, rank: ranks[index]! }))
    .toSorted((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ item }) => item);
}

/**
 * The groups without the archived ones, except those `keep` holds on to. Returns `groups`
 * itself when nothing is dropped.
 */
export function withoutArchivedProjectGroups<T>(
  groups: ReadonlyArray<T>,
  membersOf: (group: T) => ReadonlyArray<ProjectOrganizationState>,
  keep?: (group: T) => boolean,
): ReadonlyArray<T> {
  const dropped = (group: T) =>
    isProjectGroupArchived(membersOf(group)) && (keep === undefined || !keep(group));
  return groups.some(dropped) ? groups.filter((group) => !dropped(group)) : groups;
}

/**
 * What a project picker offers: archived groups dropped, pinned groups first, otherwise in the
 * given order. Pass `(project) => [project]` for a list of single checkouts.
 */
export function pickableProjectGroups<T>(
  groups: ReadonlyArray<T>,
  membersOf: (group: T) => ReadonlyArray<ProjectOrganizationState>,
): ReadonlyArray<T> {
  return orderByRank(withoutArchivedProjectGroups(groups, membersOf), (group) =>
    projectGroupRank(membersOf(group)),
  );
}

/** The members a change still has to reach: those not already in the requested state. */
export function projectGroupMembersToUpdate<T extends ProjectOrganizationState>(
  members: ReadonlyArray<T>,
  change: ProjectOrganizationChange,
): T[] {
  return members.filter(
    (member) =>
      (change.pinned !== undefined && isProjectPinned(member) !== change.pinned) ||
      (change.archived !== undefined && isProjectArchived(member) !== change.archived),
  );
}
