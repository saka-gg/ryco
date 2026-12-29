import type {
  EnvironmentConnectionState,
  EnvironmentId,
  ExecutionEnvironmentPlatform,
  ModelSelection,
  ProjectId,
  ProjectKind,
  ProviderDriverKind,
  RelayEffectiveRole,
  RepositoryIdentity,
  ThreadId,
  ThreadLineage,
  ThreadSettlementOverride,
  ThreadWorkGroup,
  TurnId,
  WorktreeId,
} from "@ryco/contracts";

import type { ThreadTemporary } from "@ryco/contracts/temporary-thread";

import type { NodeProjectCopySupport, NodeTransport } from "../nodes/types.js";

export type WorkspaceClientTier = "native" | "hosted-web";

/** Native trust is authoritative input, never a synchronous UI classification. */
export type WorkspaceNativeTrustState =
  | "not-required"
  | "unknown"
  | "unverified"
  | "account-trusted"
  | "verified"
  | "identity-conflict";

export type WorkspaceMachineAccessReason =
  | "revoked"
  | "removed"
  | "native-client-required"
  | "trust-unknown"
  | "not-verified"
  | "identity-conflict"
  | "offline"
  | "role-unknown"
  | "viewer"
  /**
   * A direct session paired with the `client` role: it can work in existing
   * projects but not add, clone or copy projects there.
   */
  | "client-session";

export type WorkspaceCacheDisposition = "available" | "locked-stale" | "purge";

export interface WorkspaceMachineCatalogEntry {
  readonly environmentId: EnvironmentId;
  readonly nodeId: string | null;
  readonly label: string;
  readonly platform: ExecutionEnvironmentPlatform;
  readonly serverVersion: string | null;
  readonly capabilities: {
    readonly repositoryIdentity: boolean;
    readonly nativeClientRequired: boolean;
    /** Absent while the directory does not state it: unknown, not unsupported. */
    readonly threadSettlement?: boolean;
    readonly threadSnooze?: boolean;
  };
  readonly clientTier: WorkspaceClientTier;
  readonly nativeTrust: WorkspaceNativeTrustState;
  readonly effectiveRole: RelayEffectiveRole | null;
  readonly presence: {
    readonly online: boolean;
    readonly lastSeenAt: number | null;
    readonly observedAt: number;
  };
  readonly connectionState: EnvironmentConnectionState;
  /** How this client reaches the machine while it is connected; null otherwise. */
  readonly transport: NodeTransport | null;
  /** Cross-node project copy support; `unknown` until the machine states it. */
  readonly projectCopySupport: NodeProjectCopySupport;
  readonly deliveryUnknown: boolean;
  readonly revokedAt: number | null;
  readonly removed: boolean;
  readonly canReadMetadata: boolean;
  readonly canConnect: boolean;
  readonly canMutate: boolean;
  readonly cacheDisposition: WorkspaceCacheDisposition;
  readonly accessReasons: ReadonlyArray<WorkspaceMachineAccessReason>;
}

export interface WorkspaceProjectMetadata {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  /** Absent in caches written before chats existed, which only held regular projects. */
  readonly kind?: ProjectKind | undefined;
  readonly name: string;
  readonly cwd: string;
  readonly repositoryIdentity: RepositoryIdentity | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

export interface WorkspaceWorktreeMetadata {
  readonly environmentId: EnvironmentId;
  readonly id: WorktreeId;
  readonly projectId: ProjectId;
  readonly title: string | null;
  readonly branch: string;
  readonly worktreePath: string | null;
  readonly workItemLabel: string | null;
  readonly pullRequestNumber: number | null;
  readonly archivedAt: string | null;
  readonly updatedAt: string;
}

/** A thread's latest turn as cached: only once it ended, so a cached row never claims live work. */
export interface WorkspaceThreadLatestTurn {
  readonly turnId: TurnId;
  readonly state: "interrupted" | "completed" | "error";
  readonly requestedAt: string;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
}

export interface WorkspaceThreadMetadata {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly worktreeId: WorktreeId | null;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string | null;
  readonly archivedAt: string | null;
  /** Optional for backward compatibility with schema-v1 metadata caches. */
  readonly settledOverride?: ThreadSettlementOverride | null;
  /** Optional for backward compatibility with schema-v1 metadata caches. */
  readonly settledAt?: string | null;
  readonly snoozedUntil?: string | null;
  readonly snoozedAt?: string | null;
  readonly hiddenAt?: string | null;
  readonly settleWhenIdleAt?: string | null;
  /** Optional: older caches omit it, and it is absent while the thread has no tag. */
  readonly tags?: ReadonlyArray<string>;
  readonly modelSelection: ModelSelection | null;
  readonly providerDriver: ProviderDriverKind | null;
  readonly branch: string | null;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly hasActionableProposedPlan: boolean;
  readonly deliveryUnknown: boolean;
  /** Server-owned provenance. Optional: older caches omit it; validate before reuse. */
  readonly lineage?: ThreadLineage | null;
  /** Which threads it works with. Optional as `lineage` is; validate before reuse. */
  readonly workGroup?: ThreadWorkGroup;
  /** A temporary chat: shown while the app runs, never stored (`withoutTemporaryThreads`). */
  readonly temporary?: ThreadTemporary;
  /**
   * The thread's last activity, so cached rows settle and sort as the live
   * ones do. Optional: older caches omit them; validate before reuse.
   */
  readonly latestUserMessageAt?: string | null;
  readonly latestTurn?: WorkspaceThreadLatestTurn | null;
  /**
   * `"archived-stub"`: the row was an archived thread's stub, so model
   * selection, provider, pending flags and the latest turn are unknown (stored
   * as null and false) and it rehydrates as a stub again. Optional: absent in
   * older caches; older readers ignore it.
   */
  readonly shellDetail?: "archived-stub";
}

export const WORKSPACE_METADATA_SNAPSHOT_SCHEMA_VERSION = 1 as const;

export interface WorkspaceMetadataSnapshot {
  readonly schemaVersion: typeof WORKSPACE_METADATA_SNAPSHOT_SCHEMA_VERSION;
  readonly environmentId: EnvironmentId;
  readonly capturedAt: number;
  readonly projects: ReadonlyArray<WorkspaceProjectMetadata>;
  readonly worktrees: ReadonlyArray<WorkspaceWorktreeMetadata>;
  readonly threads: ReadonlyArray<WorkspaceThreadMetadata>;
}

export interface WorkspaceMetadataCacheNamespace {
  readonly hubOrigin: string;
  readonly accountId: string;
  readonly environmentId: EnvironmentId;
}

export interface WorkspaceMetadataCacheRecord {
  readonly namespace: WorkspaceMetadataCacheNamespace;
  readonly snapshot: WorkspaceMetadataSnapshot;
  readonly payloadBytes: number;
  readonly updatedAt: number;
}

/** Platform storage port. Implementations must not route through a service worker. */
export interface WorkspaceMetadataCache {
  readonly load: (
    namespace: WorkspaceMetadataCacheNamespace,
  ) => Promise<WorkspaceMetadataCacheRecord | null>;
  readonly list: (input: {
    readonly hubOrigin: string;
    readonly accountId: string;
  }) => Promise<ReadonlyArray<WorkspaceMetadataCacheRecord>>;
  readonly replace: (record: WorkspaceMetadataCacheRecord) => Promise<void>;
  readonly purgeEnvironment: (namespace: WorkspaceMetadataCacheNamespace) => Promise<void>;
  readonly purgeAccount: (input: {
    readonly hubOrigin: string;
    readonly accountId: string;
  }) => Promise<void>;
}

export interface WorkspacePhysicalProjectVariant {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly physicalKey: string;
  readonly name: string;
  readonly cwd: string;
  readonly repositoryIdentity: RepositoryIdentity | null;
  readonly machineLabel: string;
  readonly online: boolean;
  readonly canMutate: boolean;
  readonly nativeTrust: WorkspaceNativeTrustState;
  readonly effectiveRole: RelayEffectiveRole | null;
  readonly lastUsedAt: number | null;
  readonly lastLiveAt: number | null;
  readonly localDesktop: boolean;
}

export interface WorkspaceLogicalProject {
  readonly key: string;
  readonly label: string;
  readonly repositoryIdentity: RepositoryIdentity | null;
  readonly variants: ReadonlyArray<WorkspacePhysicalProjectVariant>;
  readonly ambiguous: boolean;
}

export type WorkspaceSnapshotVisibility =
  | { readonly status: "available"; readonly snapshot: WorkspaceMetadataSnapshot }
  | {
      readonly status: "locked-stale";
      readonly environmentId: EnvironmentId;
      readonly capturedAt: number;
    };

export interface UnifiedWorkspaceIndex {
  readonly machines: ReadonlyArray<WorkspaceMachineCatalogEntry>;
  readonly snapshots: ReadonlyArray<WorkspaceSnapshotVisibility>;
  readonly projects: ReadonlyArray<WorkspaceProjectMetadata>;
  readonly worktrees: ReadonlyArray<WorkspaceWorktreeMetadata>;
  readonly threads: ReadonlyArray<WorkspaceThreadMetadata>;
  readonly logicalProjects: ReadonlyArray<WorkspaceLogicalProject>;
}
