import {
  DEFAULT_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  ProviderDriverKind,
  TurnId,
  WorktreeId,
  defaultInstanceIdForDriver,
  type EnvironmentId,
  type ThreadWorkGroup,
} from "@ryco/contracts";
import { projectKindOf } from "@ryco/shared/projectKind";
import {
  MAX_WORKSPACE_SNAPSHOT_ENVIRONMENTS,
  isWorkspaceMetadataSnapshot,
  type WorkspaceMetadataSnapshot,
  type WorkspaceProjectMetadata,
  type WorkspaceThreadLatestTurn,
  type WorkspaceThreadMetadata,
  type WorkspaceWorktreeMetadata,
} from "@ryco/client-runtime/state/workspace";
import {
  isArchivedThreadStub,
  isThreadLineage,
  isThreadWorkGroup,
  type ArchivedThreadStub,
  type CachedEnvironmentShellSnapshot,
} from "@ryco/client-runtime/state/threads";

import { useStore, type AppState, type EnvironmentState } from "./store";
import type { SidebarThreadSummary } from "./types";

/** The last result of a derivation, reusable while every input keeps its identity. */
interface Memoized<Value> {
  readonly inputs: ReadonlyArray<unknown>;
  readonly value: Value;
}

function memoize<Value>(
  previous: Memoized<Value> | undefined,
  inputs: ReadonlyArray<unknown>,
  compute: () => Value,
): Memoized<Value> {
  if (previous && previous.inputs.every((input, index) => Object.is(input, inputs[index]))) {
    return previous;
  }
  return { inputs, value: compute() };
}

/**
 * The metadata arrays last derived for one environment. A store update that
 * leaves a source collection untouched (a streamed message, for one) keeps the
 * derived array's identity, so downstream equality checks, cached sizes and
 * validation results stay valid instead of being recomputed on every read.
 */
interface EnvironmentMetadataMemo {
  projects?: Memoized<ReadonlyArray<WorkspaceProjectMetadata>>;
  worktrees?: Memoized<ReadonlyArray<WorkspaceWorktreeMetadata>>;
  threads?: Memoized<ReadonlyArray<WorkspaceThreadMetadata>>;
  validity?: Memoized<boolean>;
}

const metadataMemoByEnvironment = new Map<EnvironmentId, EnvironmentMetadataMemo>();

/** Least recently read environments are forgotten beyond the number a cache can hold. */
function metadataMemoFor(environmentId: EnvironmentId): EnvironmentMetadataMemo {
  const existing = metadataMemoByEnvironment.get(environmentId);
  metadataMemoByEnvironment.delete(environmentId);
  const memo = existing ?? {};
  metadataMemoByEnvironment.set(environmentId, memo);
  if (metadataMemoByEnvironment.size > MAX_WORKSPACE_SNAPSHOT_ENVIRONMENTS) {
    const oldest = metadataMemoByEnvironment.keys().next();
    if (!oldest.done) metadataMemoByEnvironment.delete(oldest.value);
  }
  return memo;
}

function projectMetadata(
  environmentId: EnvironmentId,
  environment: EnvironmentState,
): WorkspaceProjectMetadata[] {
  return environment.projectIds.flatMap((projectId) => {
    const project = environment.projectById[projectId];
    return project
      ? [
          {
            environmentId,
            id: project.id,
            kind: projectKindOf(project),
            name: project.name,
            cwd: project.cwd,
            repositoryIdentity: project.repositoryIdentity ?? null,
            createdAt: project.createdAt ?? null,
            updatedAt: project.updatedAt ?? null,
          },
        ]
      : [];
  });
}

function worktreeMetadata(
  environmentId: EnvironmentId,
  environment: EnvironmentState,
): WorkspaceWorktreeMetadata[] {
  return (environment.worktreeIds ?? []).flatMap((worktreeId) => {
    const worktree = environment.worktreeById?.[worktreeId];
    return worktree
      ? [
          {
            environmentId,
            id: worktree.id,
            projectId: worktree.projectId,
            title: worktree.title ?? null,
            branch: worktree.branch,
            worktreePath: worktree.worktreePath,
            workItemLabel: worktree.workItemKey ?? worktree.prTitle ?? worktree.issueTitle ?? null,
            pullRequestNumber: worktree.prNumber,
            archivedAt: worktree.archivedAt,
            updatedAt: worktree.updatedAt,
          },
        ]
      : [];
  });
}

function threadMetadata(
  environmentId: EnvironmentId,
  environment: EnvironmentState,
  deliveryUnknown: boolean,
): WorkspaceThreadMetadata[] {
  return environment.threadIds.flatMap((threadId): WorkspaceThreadMetadata[] => {
    const thread = environment.sidebarThreadSummaryById[threadId];
    if (isArchivedThreadStub(thread)) {
      return [
        {
          environmentId,
          id: thread.id,
          projectId: thread.projectId,
          worktreeId: thread.worktreeId ? WorktreeId.make(thread.worktreeId) : null,
          title: thread.title,
          createdAt: thread.createdAt,
          updatedAt: thread.updatedAt,
          archivedAt: thread.archivedAt,
          // Unknown for a stub, and marked so (`shellDetail`) rather than read.
          modelSelection: null,
          providerDriver: null,
          branch: thread.branch,
          hasPendingApprovals: false,
          hasPendingUserInput: false,
          hasActionableProposedPlan: false,
          deliveryUnknown,
          ...(isThreadLineage(thread.lineage) ? { lineage: thread.lineage } : {}),
          ...(thread.workGroup ? { workGroup: thread.workGroup } : {}),
          ...(thread.temporary ? { temporary: thread.temporary } : {}),
          latestUserMessageAt: thread.latestUserMessageAt,
          shellDetail: "archived-stub" as const,
        },
      ];
    }
    return thread
      ? [
          {
            environmentId,
            id: thread.id,
            projectId: thread.projectId,
            worktreeId: thread.worktreeId ? WorktreeId.make(thread.worktreeId) : null,
            title: thread.title,
            createdAt: thread.createdAt,
            updatedAt: thread.updatedAt ?? null,
            archivedAt: thread.archivedAt,
            settledOverride: thread.settledOverride ?? null,
            settledAt: thread.settledAt ?? null,
            snoozedUntil: thread.snoozedUntil ?? null,
            snoozedAt: thread.snoozedAt ?? null,
            hiddenAt: thread.hiddenAt ?? null,
            settleWhenIdleAt: thread.settleWhenIdleAt ?? null,
            // Cached so tag chips and the tag filter hold on a cold start.
            ...(thread.tags && thread.tags.length > 0 ? { tags: thread.tags } : {}),
            modelSelection: thread.modelSelection ?? null,
            providerDriver: thread.providerDriver ?? null,
            branch: thread.branch,
            hasPendingApprovals: thread.hasPendingApprovals,
            hasPendingUserInput: thread.hasPendingUserInput,
            hasActionableProposedPlan: thread.hasActionableProposedPlan,
            deliveryUnknown,
            // Cached so delegated folding does not flicker on a cold start.
            ...(isThreadLineage(thread.lineage) ? { lineage: thread.lineage } : {}),
            ...(thread.workGroup ? { workGroup: thread.workGroup } : {}),
            ...(thread.temporary ? { temporary: thread.temporary } : {}),
            // Cached so rows settle and sort as the live ones do.
            latestUserMessageAt: thread.latestUserMessageAt,
            latestTurn: endedLatestTurn(thread.latestTurn),
          },
        ]
      : [];
  });
}

export function readWorkspaceMetadataSnapshot(
  environmentId: EnvironmentId,
  capturedAt = Date.now(),
  deliveryUnknown = false,
  state: AppState = useStore.getState(),
): WorkspaceMetadataSnapshot | null {
  const environment = state.environmentStateById[environmentId];
  if (!environment?.bootstrapComplete) return null;
  const memo = metadataMemoFor(environmentId);
  memo.projects = memoize(memo.projects, [environment.projectIds, environment.projectById], () =>
    projectMetadata(environmentId, environment),
  );
  memo.worktrees = memoize(
    memo.worktrees,
    [environment.worktreeIds, environment.worktreeById],
    () => worktreeMetadata(environmentId, environment),
  );
  memo.threads = memoize(
    memo.threads,
    [environment.threadIds, environment.sidebarThreadSummaryById, deliveryUnknown],
    () => threadMetadata(environmentId, environment, deliveryUnknown),
  );
  const snapshot: WorkspaceMetadataSnapshot = {
    schemaVersion: 1,
    environmentId,
    capturedAt,
    projects: memo.projects.value,
    worktrees: memo.worktrees.value,
    threads: memo.threads.value,
  };
  // Validation walks every row, so it reruns only for a new set of arrays; the
  // capture time is the one other field it reads.
  memo.validity = memoize(
    memo.validity,
    [snapshot.projects, snapshot.worktrees, snapshot.threads, Number.isFinite(capturedAt)],
    () => isWorkspaceMetadataSnapshot(snapshot, environmentId),
  );
  return memo.validity.value ? snapshot : null;
}

/**
 * A Desktop-local server has a direct environment id and, while enrolled, a
 * separate Hub environment id. Main owns the Hub cache namespace, so publish
 * the direct shell under that namespace without hydrating a second renderer
 * copy of the same physical server.
 */
export function remapWorkspaceMetadataSnapshotEnvironment(
  snapshot: WorkspaceMetadataSnapshot,
  environmentId: EnvironmentId,
): WorkspaceMetadataSnapshot {
  if (snapshot.environmentId === environmentId) return snapshot;
  return {
    ...snapshot,
    environmentId,
    projects: snapshot.projects.map((project) => ({ ...project, environmentId })),
    worktrees: snapshot.worktrees.map((worktree) => ({ ...worktree, environmentId })),
    threads: snapshot.threads.map((thread) => ({ ...thread, environmentId })),
  };
}

/** Rehydrate only the list-safe shell fields represented by the shared schema. */
export function workspaceMetadataToCachedShellSnapshot(
  snapshot: WorkspaceMetadataSnapshot,
): CachedEnvironmentShellSnapshot {
  return {
    capturedAt: snapshot.capturedAt,
    projects: snapshot.projects.map((project) => ({
      id: project.id,
      environmentId: project.environmentId,
      kind: projectKindOf(project),
      name: project.name,
      cwd: project.cwd,
      repositoryIdentity: project.repositoryIdentity,
      defaultModelSelection: null,
      createdAt: project.createdAt ?? undefined,
      updatedAt: project.updatedAt ?? undefined,
      scripts: [],
    })),
    worktrees: snapshot.worktrees.map((worktree) => ({
      id: worktree.id,
      environmentId: worktree.environmentId,
      projectId: worktree.projectId,
      title: worktree.title,
      branch: worktree.branch,
      worktreePath: worktree.worktreePath,
      origin: "manual",
      prNumber: worktree.pullRequestNumber,
      issueNumber: null,
      prTitle: worktree.workItemLabel,
      issueTitle: null,
      prState: null,
      prIsDraft: null,
      issueState: null,
      workItemProvider: null,
      workItemKey: null,
      workItemTitle: worktree.workItemLabel,
      workItemState: null,
      workItemStateName: null,
      workItemUrl: null,
      createdAt: worktree.updatedAt,
      updatedAt: worktree.updatedAt,
      archivedAt: worktree.archivedAt,
      manualPosition: 0,
    })),
    threads: snapshot.threads.map((thread) => {
      // Cached lineage is untrusted storage: drop it unless it is well formed.
      if (thread.shellDetail === "archived-stub" && thread.archivedAt !== null) {
        const stub: ArchivedThreadStub = {
          shellDetail: "archived-stub",
          id: thread.id,
          environmentId: thread.environmentId,
          projectId: thread.projectId,
          title: thread.title,
          createdAt: thread.createdAt,
          updatedAt: thread.updatedAt ?? thread.createdAt,
          archivedAt: thread.archivedAt,
          branch: thread.branch,
          worktreePath: null,
          worktreeId: thread.worktreeId,
          latestUserMessageAt: readCachedTimestamp(thread.latestUserMessageAt),
          lineage: isThreadLineage(thread.lineage) ? thread.lineage : null,
          ...readCachedWorkGroup(thread.workGroup),
          ...(thread.temporary ? { temporary: thread.temporary } : {}),
        };
        return { shell: stub, summary: stub };
      }
      const driver = thread.providerDriver ?? ProviderDriverKind.make("codex");
      const modelSelection = thread.modelSelection ?? {
        instanceId: defaultInstanceIdForDriver(driver),
        model: DEFAULT_MODEL_BY_PROVIDER[driver] ?? DEFAULT_MODEL,
      };
      // Cached lineage is untrusted storage: drop it unless it is well formed.
      const lineage = isThreadLineage(thread.lineage) ? thread.lineage : null;
      const tags = readCachedTags(thread.tags);
      const workGroup = readCachedWorkGroup(thread.workGroup);
      const temporary = thread.temporary ? { temporary: thread.temporary } : {};
      const shell = {
        id: thread.id,
        environmentId: thread.environmentId,
        codexThreadId: null,
        projectId: thread.projectId,
        title: thread.title,
        modelSelection,
        runtimeMode: "full-access" as const,
        interactionMode: "default" as const,
        error: null,
        createdAt: thread.createdAt,
        archivedAt: thread.archivedAt,
        settledOverride: thread.settledOverride ?? null,
        settledAt: thread.settledAt ?? null,
        snoozedUntil: thread.snoozedUntil ?? null,
        snoozedAt: thread.snoozedAt ?? null,
        hiddenAt: thread.hiddenAt ?? null,
        settleWhenIdleAt: thread.settleWhenIdleAt ?? null,
        ...tags,
        ...workGroup,
        ...temporary,
        updatedAt: thread.updatedAt ?? undefined,
        branch: thread.branch,
        worktreePath: null,
        worktreeId: thread.worktreeId,
        lineage,
      };
      return {
        shell,
        summary: {
          id: thread.id,
          environmentId: thread.environmentId,
          projectId: thread.projectId,
          title: thread.title,
          interactionMode: "default" as const,
          modelSelection,
          providerDriver: thread.providerDriver,
          session: null,
          createdAt: thread.createdAt,
          archivedAt: thread.archivedAt,
          settledOverride: thread.settledOverride ?? null,
          settledAt: thread.settledAt ?? null,
          snoozedUntil: thread.snoozedUntil ?? null,
          snoozedAt: thread.snoozedAt ?? null,
          hiddenAt: thread.hiddenAt ?? null,
          settleWhenIdleAt: thread.settleWhenIdleAt ?? null,
          ...tags,
          ...workGroup,
          ...temporary,
          updatedAt: thread.updatedAt ?? undefined,
          latestTurn: readCachedLatestTurn(thread.latestTurn),
          branch: thread.branch,
          worktreePath: null,
          worktreeId: thread.worktreeId,
          latestUserMessageAt: readCachedTimestamp(thread.latestUserMessageAt),
          hasPendingApprovals: thread.hasPendingApprovals,
          hasPendingUserInput: thread.hasPendingUserInput,
          hasActionableProposedPlan: thread.hasActionableProposedPlan,
          lineage,
        },
      };
    }),
  };
}

/** The latest turn worth caching: one that ended. A running turn is live state, never cached. */
function endedLatestTurn(
  turn: SidebarThreadSummary["latestTurn"],
): WorkspaceThreadLatestTurn | null {
  if (turn === null || turn.state === "running") return null;
  return {
    turnId: turn.turnId,
    state: turn.state,
    requestedAt: turn.requestedAt,
    startedAt: turn.startedAt,
    completedAt: turn.completedAt,
  };
}

const ENDED_TURN_STATES = new Set(["interrupted", "completed", "error"]);

/** Cached tags are untrusted storage: only strings are kept, and none leaves the key out. */
function readCachedTags(value: unknown): { readonly tags?: ReadonlyArray<string> } {
  if (!Array.isArray(value)) return {};
  const tags = value.filter((tag): tag is string => typeof tag === "string" && tag.length > 0);
  return tags.length > 0 ? { tags } : {};
}

function readCachedWorkGroup(value: unknown): { readonly workGroup?: ThreadWorkGroup } {
  return isThreadWorkGroup(value) ? { workGroup: value } : {};
}

function readCachedTimestamp(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}

/** Cached turns are untrusted storage: only a well-formed ended turn is used. */
function readCachedLatestTurn(value: unknown): SidebarThreadSummary["latestTurn"] {
  if (typeof value !== "object" || value === null) return null;
  const turn = value as Partial<Record<keyof WorkspaceThreadLatestTurn, unknown>>;
  const requestedAt = readCachedTimestamp(turn.requestedAt);
  if (
    typeof turn.turnId !== "string" ||
    turn.turnId.length === 0 ||
    typeof turn.state !== "string" ||
    !ENDED_TURN_STATES.has(turn.state) ||
    requestedAt === null
  ) {
    return null;
  }
  return {
    turnId: TurnId.make(turn.turnId),
    state: turn.state as WorkspaceThreadLatestTurn["state"],
    requestedAt,
    startedAt: readCachedTimestamp(turn.startedAt),
    completedAt: readCachedTimestamp(turn.completedAt),
    assistantMessageId: null,
  };
}
