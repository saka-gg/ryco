import { EnvironmentId, type DesktopWorkspaceStateProjection } from "@ryco/contracts";
import type { HostedHubNode } from "@ryco/client-runtime/authorization";
import { DESKTOP_WORKSPACE_LEASE_EXPIRED_MESSAGE } from "./desktopWorkspaceChannels.ts";
import {
  createWorkspaceConnectionDemandState,
  isWorkspaceEnvironmentWarmOnly,
  noteRecentWorkspaceEnvironment,
  planWorkspaceConnectionDemand,
  reconcileWorkspaceMachineCatalog,
  releaseWorkspaceConnectionScope,
  renewWorkspaceConnectionScope,
  retainWorkspaceConnectionScope,
  setWorkspaceConnectionBackgrounded,
  setWorkspaceEnvironmentConnected,
  UNIFIED_WORKSPACE_MAX_CONNECTIONS,
  UNIFIED_WORKSPACE_WARM_LEASE_TTL_MS,
  workspaceMetadataPayloadBytes,
  type WorkspaceConnectionDemandPlan,
  type WorkspaceConnectionDemandState,
  type WorkspaceConnectionScope,
  type WorkspaceMachineCatalogEntry,
  type WorkspaceMachineCatalogInput,
  type WorkspaceMetadataCache,
  type WorkspaceMetadataSnapshot,
  type WorkspaceNativeTrustState,
} from "@ryco/client-runtime/state/workspace";

import type { DesktopWorkspaceWarmSetStore } from "./desktopWorkspaceWarmSet.ts";

/** Wakes after a return from the background, and warm restores, follow each other this far apart. */
const WAKE_STAGGER_MS = 250;
/**
 * How long a kept machine whose connection attempt failed is left alone. The next directory
 * refresh after it (every 90 s while a window is in sight, and on focus) tries again.
 */
export const DESKTOP_KEPT_MACHINE_RETRY_MS = 30_000;

export type DesktopWorkspaceIdentityStatus =
  | { readonly status: "signed-out" }
  | { readonly status: "unavailable" }
  | {
      readonly status: "ready";
      readonly accountId: string;
      readonly nodeId: string | null;
      readonly localNodeHandle: string | null;
      readonly accountE2eeReady?: true;
    };

export type DesktopWorkspaceAccountE2ee = NonNullable<
  DesktopWorkspaceStateProjection["accountE2ee"]
>;

export interface DesktopWorkspaceIdentityPort {
  readonly resume: () => Promise<DesktopWorkspaceIdentityStatus>;
  readonly connect: () => Promise<DesktopWorkspaceIdentityStatus>;
  readonly disconnect: () => Promise<void>;
  readonly listNodes: () => Promise<ReadonlyArray<HostedHubNode>>;
  readonly renameNode?: (nodeId: string, label: string) => Promise<void>;
  /**
   * The live account enrollment for `accountId`. Preferred over the status's
   * one-time `accountE2eeReady`, which only records how sign-in ended.
   */
  readonly accountE2ee?: (accountId: string) => DesktopWorkspaceAccountE2ee;
}

export interface DesktopWorkspaceTrustPort {
  readonly read: (
    hubOrigin: string,
    accountId: string,
    nodeId: string,
  ) => Promise<{ readonly environmentId: string } | null>;
}

export interface DesktopWorkspaceConnectionDriver {
  readonly connect: (input: {
    readonly environmentId: EnvironmentId;
    readonly delayMs: number;
  }) => Promise<void>;
  readonly release: (environmentId: EnvironmentId) => Promise<void>;
}

export interface DesktopWorkspaceVerificationPort {
  readonly begin: (input: {
    readonly accountId: string;
    readonly nodeId: string;
    readonly environmentId: EnvironmentId;
  }) => Promise<{ readonly handle: string }>;
  readonly cancel: (handle: string) => Promise<void>;
  readonly verifyApproval: (input: {
    readonly accountId: string;
    readonly nodeId: string;
    readonly environmentId: EnvironmentId;
    readonly payload: string;
  }) => Promise<void>;
}

export type DesktopWorkspaceClientStatus = "signed-out" | "ready" | "unavailable";

export interface DesktopWorkspaceClientSnapshot {
  readonly status: DesktopWorkspaceClientStatus;
  /** The Hub has been asked about the stored session, or there is none to ask about. */
  readonly sessionKnown: boolean;
  readonly accountId: string | null;
  readonly localEnvironmentId: EnvironmentId | null;
  readonly catalog: ReadonlyArray<WorkspaceMachineCatalogEntry>;
  /**
   * Metadata snapshots of the machines whose metadata may be shown, ordered by
   * environment. A snapshot is identified by its environment and `capturedAt`.
   */
  readonly snapshots: ReadonlyArray<WorkspaceMetadataSnapshot>;
  readonly demand: WorkspaceConnectionDemandState;
  readonly queuedEnvironmentIds: ReadonlyArray<EnvironmentId>;
  /** Online because this app is connected to them directly: the Hub does not reach them. */
  readonly offHubEnvironmentIds: ReadonlyArray<EnvironmentId>;
  /** Null unless signed in. */
  readonly accountE2ee: DesktopWorkspaceAccountE2ee | null;
  /**
   * Set only on a published state whose `snapshots` are the same as in the
   * previous publication, so a subscriber that already holds them can skip
   * them. A state read on demand never sets it.
   */
  readonly snapshotsUnchanged?: true;
}

/**
 * What a subscriber can observe of the state, apart from its snapshots. The
 * observation and heartbeat times of a machine move on every directory read
 * without changing what a subscriber can do, so they are left out.
 */
function stateRevision(state: DesktopWorkspaceClientSnapshot): string {
  return JSON.stringify([
    state.status,
    state.sessionKnown,
    state.accountId,
    state.localEnvironmentId,
    state.catalog.map(({ presence, ...machine }) => [machine, presence.online]),
    state.demand.connections
      .filter((entry) => entry.connected)
      .map((entry) => entry.environmentId)
      .toSorted(),
    state.queuedEnvironmentIds,
    state.offHubEnvironmentIds,
    state.accountE2ee,
  ]);
}

function snapshotsRevision(snapshots: ReadonlyArray<WorkspaceMetadataSnapshot>): string {
  return JSON.stringify(snapshots.map((entry) => [entry.environmentId, entry.capturedAt]));
}

function nativeTrustForPin(
  pin: { readonly environmentId: string } | null,
  node: HostedHubNode,
  accountE2eeReady: boolean,
): WorkspaceNativeTrustState {
  if (pin === null) return accountE2eeReady ? "account-trusted" : "unverified";
  return pin.environmentId === node.environmentId ? "verified" : "identity-conflict";
}

export class DesktopWorkspaceClient {
  readonly #hubOrigin: string;
  readonly #identity: DesktopWorkspaceIdentityPort;
  readonly #trust: DesktopWorkspaceTrustPort;
  readonly #cache: WorkspaceMetadataCache;
  readonly #connection: DesktopWorkspaceConnectionDriver;
  readonly #verification: DesktopWorkspaceVerificationPort | undefined;
  readonly #warmSet: DesktopWorkspaceWarmSetStore | undefined;
  readonly #now: () => number;
  readonly #listeners = new Set<(snapshot: DesktopWorkspaceClientSnapshot) => void>();
  readonly #snapshots = new Map<EnvironmentId, WorkspaceMetadataSnapshot>();
  #identityStatus: DesktopWorkspaceIdentityStatus = { status: "signed-out" };
  #sessionKnown = false;
  #catalog: ReadonlyArray<WorkspaceMachineCatalogEntry> = [];
  /** What the Hub's directory last said, which the catalog is made of. */
  #directory: ReadonlyArray<WorkspaceMachineCatalogInput> = [];
  /** Machines this app is connected to over a direct route, which does not need the Hub. */
  readonly #direct = new Set<EnvironmentId>();
  #demandOperation: Promise<WorkspaceConnectionDemandPlan> | null = null;
  // The demand planner runs one dial at a time. Losing eligibility invalidates
  // that dial even if a subsequent directory restores eligibility before it ends.
  #pendingConnect: { readonly environmentId: EnvironmentId; invalidated: boolean } | null = null;
  #demandRevision = 0;
  /** Bumped by `resetRenderer`: what was asked of an earlier document is not recorded. */
  #rendererEpoch = 0;
  #demand = createWorkspaceConnectionDemandState(UNIFIED_WORKSPACE_MAX_CONNECTIONS);
  #queued: ReadonlyArray<EnvironmentId> = [];
  #leaseSequence = 0;
  #published: { readonly state: string; readonly snapshots: string } | null = null;
  /** The identity whose machine directory the catalog was last listed from. */
  #catalogIdentity: DesktopWorkspaceIdentityStatus | null = null;
  // Wake, account enrollment and directory notifications can all start concurrent reads.
  #catalogRequest = 0;
  #appliedCatalogRequest = 0;
  /** The account `#recent` belongs to, once its stored list was read. */
  #warmAccountId: string | null = null;
  /** The most recently used machines of `#warmAccountId`, newest first: the last warm set. */
  #recent: ReadonlyArray<EnvironmentId> = [];
  /** When each machine whose warm lease was dropped may be restored again. */
  readonly #warmCooldownUntil = new Map<EnvironmentId, number>();
  /** A launch owes a warm restore, as do a return from the background and a renderer reset. */
  #warmRestoreOwed = true;
  /**
   * The app window's current document started its workspace bridge, so it
   * receives connection commands. A reset document has not yet.
   */
  #rendererAttached = false;

  constructor(input: {
    readonly hubOrigin: string;
    readonly identity: DesktopWorkspaceIdentityPort;
    readonly trust: DesktopWorkspaceTrustPort;
    readonly cache: WorkspaceMetadataCache;
    readonly connection: DesktopWorkspaceConnectionDriver;
    readonly verification?: DesktopWorkspaceVerificationPort;
    /** Remembers the last warm set across launches; without it only this process does. */
    readonly warmSet?: DesktopWorkspaceWarmSetStore;
    readonly now?: () => number;
  }) {
    this.#hubOrigin = input.hubOrigin;
    this.#identity = input.identity;
    this.#trust = input.trust;
    this.#cache = input.cache;
    this.#connection = input.connection;
    this.#verification = input.verification;
    this.#warmSet = input.warmSet;
    this.#now = input.now ?? Date.now;
  }

  snapshot(): DesktopWorkspaceClientSnapshot {
    const ready = this.#identityStatus.status === "ready" ? this.#identityStatus : null;
    return {
      status: this.#identityStatus.status,
      sessionKnown: this.#sessionKnown,
      accountId: ready?.accountId ?? null,
      localEnvironmentId: this.#localEnvironmentId(),
      catalog: this.#catalog,
      snapshots: this.#availableSnapshots(),
      demand: this.#demand,
      queuedEnvironmentIds: this.#queued,
      offHubEnvironmentIds: this.#directory
        .filter((machine) => !machine.online && this.#direct.has(machine.environmentId))
        .map((machine) => machine.environmentId),
      accountE2ee: ready === null ? null : this.#accountE2ee(ready),
    };
  }

  /** The colocated machine: reached directly, never over the relay, so never part of the warm set. */
  #localEnvironmentId(): EnvironmentId | null {
    if (this.#identityStatus.status !== "ready") return null;
    const nodeId = this.#identityStatus.nodeId;
    return this.#catalog.find((entry) => entry.nodeId === nodeId)?.environmentId ?? null;
  }

  /** Same eligibility as the unified workspace index: only readable machines contribute. */
  #availableSnapshots(): ReadonlyArray<WorkspaceMetadataSnapshot> {
    const readable = new Set(
      this.#catalog
        .filter((machine) => machine.cacheDisposition === "available" && machine.canReadMetadata)
        .map((machine) => machine.environmentId),
    );
    return Array.from(this.#snapshots.values())
      .filter((entry) => readable.has(entry.environmentId))
      .toSorted((left, right) =>
        String(left.environmentId).localeCompare(String(right.environmentId)),
      );
  }

  #accountE2ee(
    identity: Extract<DesktopWorkspaceIdentityStatus, { readonly status: "ready" }>,
  ): DesktopWorkspaceAccountE2ee {
    return (
      this.#identity.accountE2ee?.(identity.accountId) ??
      (identity.accountE2eeReady === true ? "ready" : "unavailable")
    );
  }

  subscribe(listener: (snapshot: DesktopWorkspaceClientSnapshot) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async resume(): Promise<DesktopWorkspaceClientSnapshot> {
    return this.#adoptIdentity(await this.#identity.resume());
  }

  async connectIdentity(): Promise<DesktopWorkspaceClientSnapshot> {
    return this.#adoptIdentity(await this.#identity.connect());
  }

  async signOut(): Promise<DesktopWorkspaceClientSnapshot> {
    const ready = this.#identityStatus.status === "ready" ? this.#identityStatus : null;
    for (const connection of this.#demand.connections.filter((entry) => entry.connected)) {
      await this.#connection.release(connection.environmentId).catch(() => undefined);
    }
    await this.#identity.disconnect();
    if (ready) {
      await this.#cache
        .purgeAccount({
          hubOrigin: this.#hubOrigin,
          accountId: ready.accountId,
        })
        .catch(() => undefined);
    }
    this.#identityStatus = { status: "signed-out" };
    this.#sessionKnown = true;
    this.#forgetCatalog();
    this.#snapshots.clear();
    this.#demand = createWorkspaceConnectionDemandState(UNIFIED_WORKSPACE_MAX_CONNECTIONS);
    this.#queued = [];
    this.#forgetWarmSet({ deleteStored: true });
    return this.#publish();
  }

  /**
   * Remove every live capability immediately when native account authorization
   * is revoked. Transport release continues asynchronously, but callers and the
   * renderer observe the unavailable state before another mutation can start.
   */
  invalidateAccess(): DesktopWorkspaceClientSnapshot {
    const connected = this.#demand.connections
      .filter((entry) => entry.connected)
      .map((entry) => entry.environmentId);
    this.#identityStatus = { status: "unavailable" };
    this.#sessionKnown = true;
    this.#forgetCatalog();
    this.#snapshots.clear();
    this.#demand = createWorkspaceConnectionDemandState(UNIFIED_WORKSPACE_MAX_CONNECTIONS);
    this.#queued = [];
    this.#forgetWarmSet({ deleteStored: true });
    const snapshot = this.#publish();
    for (const environmentId of connected) {
      void this.#connection.release(environmentId).catch(() => undefined);
    }
    return snapshot;
  }

  /**
   * The renderer document that held every lease and made every connection is
   * gone: reloaded, crashed or closed with its window. Its leases go, and every
   * connection counts as disconnected, because it lived in that document. The
   * next document retains what it needs again, and the planner then sends it
   * fresh connect commands instead of believing the old document's
   * connections still stand. No release is sent: there is nobody to receive
   * it. The identity, the catalog, the snapshots and `backgrounded` stay, and
   * so does the last warm set: the next document gets it back once its bridge
   * started (`attachRenderer`).
   */
  resetRenderer(): DesktopWorkspaceClientSnapshot {
    this.#rendererEpoch += 1;
    this.#rendererAttached = false;
    this.#warmRestoreOwed = true;
    this.#direct.clear();
    this.#reconcileCatalog();
    // A reconcile still running re-plans against this state once its current
    // step returns, and does not record what it asked of the gone document.
    this.#demandRevision += 1;
    this.#demand = {
      ...this.#demand,
      leases: [],
      connections: this.#demand.connections.map((connection) =>
        connection.connected ? { ...connection, connected: false } : connection,
      ),
    };
    this.#queued = [];
    this.#syncCatalogConnectionStates();
    return this.#publish();
  }

  /**
   * The app window's current document started its workspace bridge: it
   * subscribed to connection commands and read the state. A warm restore owed
   * since launch or since the previous document went runs now, if the catalog
   * is ready.
   */
  attachRenderer(): void {
    this.#rendererAttached = true;
    if (this.#takeWarmRestore()) void this.#applyDemand(WAKE_STAGGER_MS);
  }

  /**
   * This app's connection to a machine took a direct route, or left it. What
   * the Hub says of the machine's presence is then no reason to end the
   * connection: the machine may have lost the Hub, or the Hub just restarted.
   */
  reportDirectRoute(environmentId: EnvironmentId, direct: boolean): void {
    if (direct === this.#direct.has(environmentId)) return;
    if (direct) this.#direct.add(environmentId);
    else this.#direct.delete(environmentId);
    this.#reconcileCatalog();
    void this.#releaseIneligibleConnections();
    this.#publish();
  }

  #forgetCatalog(): void {
    this.#directory = [];
    this.#direct.clear();
    this.#catalog = [];
  }

  /** The catalog of the directory last read. A machine reached directly is online, whatever the Hub says. */
  #reconcileCatalog(): void {
    this.#catalog = reconcileWorkspaceMachineCatalog(
      this.#directory.map((machine) => ({
        ...machine,
        online: machine.online || this.#direct.has(machine.environmentId),
      })),
    );
    this.#syncCatalogConnectionStates();
  }

  async refreshCatalog(): Promise<DesktopWorkspaceClientSnapshot> {
    if (this.#identityStatus.status !== "ready") return this.snapshot();
    const identity = this.#identityStatus;
    const request = ++this.#catalogRequest;
    // A newer failed read must not discard a good response. Once a newer catalog lands,
    // however, a slower response must never undo a revocation or drop a healthy connection.
    const current = () =>
      this.#identityStatus === identity && request >= this.#appliedCatalogRequest;
    let nodes: ReadonlyArray<HostedHubNode>;
    try {
      nodes = await this.#identity.listNodes();
    } catch {
      // A directory failure is scoped to workspace refresh. It must not turn a
      // valid account session into a sign-out or affect the colocated node.
      return this.#publish();
    }
    if (!current()) return this.snapshot();
    const pins = await Promise.all(
      nodes.map(async (node) => {
        try {
          return await this.#trust.read(this.#hubOrigin, identity.accountId, node.id);
        } catch {
          return undefined;
        }
      }),
    );
    if (!current()) return this.snapshot();
    // Enrollment and connection state can both change during the trust reads.
    const accountE2eeReady = this.#accountE2ee(identity) === "ready";
    const inputs = nodes.map((node, index) => {
      const pin = pins[index];
      return {
        environmentId: node.environmentId,
        nodeId: node.id,
        label: node.label,
        platform: { os: node.platformOs, arch: node.platformArch },
        serverVersion: node.clientVersion,
        capabilities: {
          repositoryIdentity: true,
          nativeClientRequired: true,
        },
        clientTier: "native" as const,
        nativeTrust:
          pin === undefined ? ("unknown" as const) : nativeTrustForPin(pin, node, accountE2eeReady),
        requiresNativeVerification: true,
        effectiveRole: node.effectiveRole,
        online: node.presence.online,
        lastSeenAt: node.presence.lastHeartbeatAt,
        observedAt: this.#now(),
        revokedAt: node.revokedAt,
      };
    });
    this.#directory = inputs;
    this.#reconcileCatalog();
    this.#catalogIdentity = identity;
    this.#appliedCatalogRequest = request;
    // Machines stay connected: every directory read renews the kept set, so a
    // machine that came online, finished verification or whose failed attempt
    // has waited long enough is connected without anyone opening it, and a
    // kept lease never runs out while the app is in use.
    this.#warmRestoreOwed = true;
    await Promise.all([this.#releaseIneligibleConnections(), this.#reconcileCacheDisposition()]);
    if (!current()) return this.snapshot();
    if (this.#takeWarmRestore()) {
      // The renderer checks canConnect against its last projection before dialing.
      this.#publish();
      await this.#applyDemand(WAKE_STAGGER_MS);
    }
    return this.#publish();
  }

  async renameDevice(
    environmentId: EnvironmentId,
    label: string,
  ): Promise<DesktopWorkspaceClientSnapshot> {
    const normalized = label.trim();
    if (!normalized || normalized.length > 100)
      throw new Error("Use a device name of 1–100 characters.");
    if (this.#identityStatus.status !== "ready" || !this.#identity.renameNode)
      throw new Error("Sign in to rename a device.");
    const identity = this.#identityStatus;
    const machine = this.#catalog.find((entry) => entry.environmentId === environmentId);
    if (!machine?.nodeId || machine.effectiveRole !== "owner" || !machine.canReadMetadata)
      throw new Error("Only the device owner can rename it.");
    await this.#identity.renameNode(machine.nodeId, normalized);
    // An account switch must not publish the previous account's device labels.
    if (this.#identityStatus !== identity) return this.snapshot();
    return this.refreshCatalog();
  }

  /**
   * The snapshot must already be validated, as the IPC boundary does for what
   * the renderer sends. It is measured here, once, and the cache relies on that.
   */
  async acceptWorkspaceSnapshot(
    snapshot: WorkspaceMetadataSnapshot,
  ): Promise<DesktopWorkspaceClientSnapshot> {
    if (this.#identityStatus.status !== "ready")
      throw new Error("Desktop workspace client is signed out.");
    const machine = this.#catalog.find((entry) => entry.environmentId === snapshot.environmentId);
    if (!machine?.canReadMetadata) throw new Error("Desktop workspace snapshot is not eligible.");
    this.#snapshots.set(snapshot.environmentId, snapshot);
    await this.#cache.replace({
      namespace: {
        hubOrigin: this.#hubOrigin,
        accountId: this.#identityStatus.accountId,
        environmentId: snapshot.environmentId,
      },
      snapshot,
      payloadBytes: workspaceMetadataPayloadBytes(snapshot),
      updatedAt: this.#now(),
    });
    return this.#publish();
  }

  async retainScope(input: {
    readonly environmentId: EnvironmentId;
    readonly scope: WorkspaceConnectionScope;
    readonly leaseId?: string;
  }): Promise<{
    readonly leaseId: string;
    readonly snapshot: DesktopWorkspaceClientSnapshot;
  }> {
    const machine = this.#catalog.find((entry) => entry.environmentId === input.environmentId);
    if (!machine?.canConnect) throw new Error("Desktop workspace machine is not connectable.");
    const leaseId = input.leaseId ?? `desktop-workspace-${++this.#leaseSequence}`;
    this.#demand = retainWorkspaceConnectionScope(this.#demand, {
      leaseId,
      environmentId: input.environmentId,
      scope: input.scope,
      now: this.#now(),
    });
    this.#noteUsed(input.environmentId);
    await this.#applyDemand();
    return { leaseId, snapshot: this.snapshot() };
  }

  async renewScope(leaseId: string): Promise<DesktopWorkspaceClientSnapshot> {
    if (!this.#demand.leases.some((lease) => lease.leaseId === leaseId)) {
      throw new Error(DESKTOP_WORKSPACE_LEASE_EXPIRED_MESSAGE);
    }
    this.#demand = renewWorkspaceConnectionScope(this.#demand, leaseId, this.#now());
    await this.#applyDemand();
    return this.snapshot();
  }

  async releaseScope(leaseId: string): Promise<DesktopWorkspaceClientSnapshot> {
    this.#demand = releaseWorkspaceConnectionScope(this.#demand, leaseId);
    await this.#applyDemand();
    return this.snapshot();
  }

  async setBackgrounded(backgrounded: boolean): Promise<DesktopWorkspaceClientSnapshot> {
    const wasBackgrounded = this.#demand.backgrounded;
    this.#demand = setWorkspaceConnectionBackgrounded(this.#demand, backgrounded);
    if (backgrounded) {
      // Background drops the warm set; the return from it restores it.
      this.#dropWarmLeases(() => true);
    } else if (wasBackgrounded) {
      this.#warmRestoreOwed = true;
      this.#takeWarmRestore();
    }
    await this.#applyDemand(backgrounded ? 0 : WAKE_STAGGER_MS);
    return this.snapshot();
  }

  reportConnection(
    environmentId: EnvironmentId,
    connected: boolean,
  ): DesktopWorkspaceClientSnapshot {
    const machine = this.#catalog.find((entry) => entry.environmentId === environmentId);
    if (!machine) {
      throw new Error("Desktop workspace machine does not match.");
    }
    // A renderer reply can arrive after this machine lost access.
    if (
      !machine.canConnect ||
      (this.#pendingConnect?.environmentId === environmentId && this.#pendingConnect.invalidated)
    ) {
      return this.snapshot();
    }
    // A kept machine keeps its lease when its relay drops: the renderer's
    // connection reconnects and takes a fresh snapshot, like any demanded one.
    this.#demand = setWorkspaceEnvironmentConnected(
      this.#demand,
      environmentId,
      connected,
      this.#now(),
    );
    this.#syncCatalogConnectionStates();
    return this.#publish();
  }

  async beginVerification(input: {
    readonly nodeId: string;
    readonly environmentId: EnvironmentId;
  }): Promise<{ readonly handle: string }> {
    if (this.#identityStatus.status !== "ready" || !this.#verification) {
      throw new Error("Desktop workspace verification is unavailable.");
    }
    const exact = this.#catalog.find(
      (machine) => machine.nodeId === input.nodeId && machine.environmentId === input.environmentId,
    );
    if (!exact) throw new Error("Desktop workspace machine does not match.");
    if (
      !exact.presence.online ||
      (exact.nativeTrust !== "unverified" &&
        exact.nativeTrust !== "unknown" &&
        exact.nativeTrust !== "account-trusted")
    ) {
      throw new Error("Desktop workspace machine is not eligible for verification.");
    }
    return this.#verification.begin({
      accountId: this.#identityStatus.accountId,
      nodeId: input.nodeId,
      environmentId: input.environmentId,
    });
  }

  async cancelVerification(handle: string): Promise<void> {
    if (!this.#verification) return;
    await this.#verification.cancel(handle);
  }

  async verifyApproval(input: {
    readonly nodeId: string;
    readonly environmentId: EnvironmentId;
    readonly payload: string;
  }): Promise<DesktopWorkspaceClientSnapshot> {
    if (this.#identityStatus.status !== "ready" || !this.#verification) {
      throw new Error("Desktop workspace verification is unavailable.");
    }
    const exact = this.#catalog.find(
      (machine) => machine.nodeId === input.nodeId && machine.environmentId === input.environmentId,
    );
    if (!exact) throw new Error("Desktop workspace machine does not match.");
    await this.#verification.verifyApproval({
      accountId: this.#identityStatus.accountId,
      nodeId: input.nodeId,
      environmentId: input.environmentId,
      payload: input.payload,
    });
    return this.refreshCatalog();
  }

  async purgeCache(environmentId?: EnvironmentId): Promise<DesktopWorkspaceClientSnapshot> {
    if (this.#identityStatus.status !== "ready") return this.snapshot();
    if (environmentId) {
      await this.#cache.purgeEnvironment({
        hubOrigin: this.#hubOrigin,
        accountId: this.#identityStatus.accountId,
        environmentId,
      });
      this.#snapshots.delete(environmentId);
    } else {
      await this.#cache.purgeAccount({
        hubOrigin: this.#hubOrigin,
        accountId: this.#identityStatus.accountId,
      });
      this.#snapshots.clear();
    }
    return this.#publish();
  }

  async #adoptIdentity(
    status: DesktopWorkspaceIdentityStatus,
  ): Promise<DesktopWorkspaceClientSnapshot> {
    // The Hub could not be asked: nothing says this account's session ended. Its
    // machines stay, and with them the connections that do not need the Hub.
    if (status.status === "unavailable" && this.#identityStatus.status === "ready") {
      return this.snapshot();
    }
    this.#identityStatus = status;
    this.#sessionKnown = true;
    if (status.status !== "ready") {
      // The Hub answered that this session is signed out: its warm set goes
      // with it. An unreachable Hub keeps it for the resume that follows.
      if (status.status === "signed-out") this.#forgetWarmSet({ deleteStored: true });
      this.#forgetCatalog();
      this.#snapshots.clear();
      return this.#publish();
    }
    if (this.#warmAccountId !== status.accountId) {
      // Another account's machines are not this one's warm set.
      this.#forgetWarmSet({ deleteStored: false });
      this.#warmAccountId = status.accountId;
      this.#recent = this.#readStoredWarmSet(status.accountId);
    }
    for (const record of await this.#cache.list({
      hubOrigin: this.#hubOrigin,
      accountId: status.accountId,
    })) {
      this.#snapshots.set(record.namespace.environmentId, record.snapshot);
    }
    return this.refreshCatalog();
  }

  async #reconcileCacheDisposition(): Promise<void> {
    if (this.#identityStatus.status !== "ready") return;
    const { accountId } = this.#identityStatus;
    const rejected = this.#catalog.filter((machine) => machine.cacheDisposition === "purge");
    // Withdraw metadata and enqueue every purge in the cache's serialized write queue
    // before another directory can admit new snapshots.
    await Promise.all(
      rejected.map(({ environmentId }) => {
        this.#snapshots.delete(environmentId);
        return this.#cache
          .purgeEnvironment({ hubOrigin: this.#hubOrigin, accountId, environmentId })
          .catch(() => undefined);
      }),
    );
  }

  #applyDemand(wakeStaggerMs = 0): Promise<WorkspaceConnectionDemandPlan> {
    this.#demandRevision += 1;
    if (this.#demandOperation) return this.#demandOperation;
    this.#demandOperation = Promise.resolve()
      .then(async () => {
        let plan: WorkspaceConnectionDemandPlan;
        let revision: number;
        do {
          revision = this.#demandRevision;
          plan = await this.#reconcileDemand(wakeStaggerMs);
        } while (revision !== this.#demandRevision);
        return plan;
      })
      .finally(() => {
        this.#demandOperation = null;
      });
    return this.#demandOperation;
  }

  async #reconcileDemand(wakeStaggerMs: number): Promise<WorkspaceConnectionDemandPlan> {
    const identity = this.#identityStatus;
    const rendererEpoch = this.#rendererEpoch;
    const current = () =>
      this.#identityStatus === identity && this.#rendererEpoch === rendererEpoch;
    const plan = planWorkspaceConnectionDemand(this.#demand, {
      now: this.#now(),
      wakeStaggerMs,
    });
    this.#demand = plan.state;
    for (const environmentId of plan.release) {
      await this.#connection.release(environmentId).catch(() => undefined);
      if (!current()) break;
      if (!this.#demand.connections.some((entry) => entry.environmentId === environmentId))
        continue;
      this.#demand = setWorkspaceEnvironmentConnected(
        this.#demand,
        environmentId,
        false,
        this.#now(),
      );
    }
    for (const request of plan.connect) {
      if (!current() || identity.status !== "ready") break;
      if (
        !this.#catalog.some(
          (machine) => machine.environmentId === request.environmentId && machine.canConnect,
        ) ||
        !this.#demand.connections.some((entry) => entry.environmentId === request.environmentId)
      )
        continue;
      const attempt = { environmentId: request.environmentId, invalidated: false };
      this.#pendingConnect = attempt;
      try {
        await this.#connection.connect(request);
        if (this.#identityStatus !== identity) {
          await this.#connection.release(request.environmentId).catch(() => undefined);
          break;
        }
        // Asked of a renderer that is gone since: the next plan asks the new one.
        if (this.#rendererEpoch !== rendererEpoch) break;
        if (attempt.invalidated) {
          await this.#connection.release(request.environmentId).catch(() => undefined);
          continue;
        }
        this.#demand = setWorkspaceEnvironmentConnected(
          this.#demand,
          request.environmentId,
          true,
          this.#now(),
        );
      } catch {
        if (!current()) break;
        if (attempt.invalidated) continue;
        this.#demand = setWorkspaceEnvironmentConnected(
          this.#demand,
          request.environmentId,
          false,
          this.#now(),
        );
        // A kept machine that could not connect waits for a later directory refresh.
        this.#yieldWarm(request.environmentId);
      } finally {
        this.#pendingConnect = null;
      }
    }
    if (this.#identityStatus !== identity) return plan;
    // A warm machine waiting for a free slot is not demand anyone waits for.
    const now = this.#now();
    this.#queued = plan.queued.filter(
      (environmentId) =>
        this.#demand.leases.some((lease) => lease.environmentId === environmentId) &&
        !isWorkspaceEnvironmentWarmOnly(this.#demand, environmentId, { now }),
    );
    this.#syncCatalogConnectionStates();
    this.#publish();
    return plan;
  }

  async #releaseIneligibleConnections(): Promise<void> {
    const eligible = new Set(
      this.#catalog.filter((machine) => machine.canConnect).map((machine) => machine.environmentId),
    );
    if (this.#pendingConnect && !eligible.has(this.#pendingConnect.environmentId)) {
      this.#pendingConnect.invalidated = true;
    }
    const rejected = new Set(
      this.#demand.connections
        .filter((connection) => !eligible.has(connection.environmentId))
        .map((connection) => connection.environmentId),
    );
    if (rejected.size === 0) return;
    // Withdraw demand before yielding. An older release completing after a new catalog
    // must not delete connections the newer catalog has already restored.
    const releasing = this.#demand.connections.filter(
      (connection) => rejected.has(connection.environmentId) && connection.connected,
    );
    this.#demand = {
      ...this.#demand,
      leases: this.#demand.leases.filter((lease) => !rejected.has(lease.environmentId)),
      connections: this.#demand.connections.filter(
        (connection) => !rejected.has(connection.environmentId),
      ),
    };
    this.#queued = this.#queued.filter((environmentId) => !rejected.has(environmentId));
    this.#syncCatalogConnectionStates();
    await Promise.all(
      releasing.map(({ environmentId }) =>
        this.#connection.release(environmentId).catch(() => undefined),
      ),
    );
  }

  /**
   * A mounted view, an interactive scope or any other renderer demand used the
   * machine: it moves to the front of the last warm set, its warm lease lasts
   * longer and its cooldown ends. The colocated machine is never part of it.
   */
  #noteUsed(environmentId: EnvironmentId): void {
    const identity = this.#identityStatus;
    if (identity.status !== "ready" || this.#warmAccountId !== identity.accountId) return;
    if (environmentId === this.#localEnvironmentId()) return;
    this.#warmCooldownUntil.delete(environmentId);
    const now = this.#now();
    this.#demand = {
      ...this.#demand,
      leases: this.#demand.leases.map((lease) =>
        lease.environmentId === environmentId && lease.warm === true && lease.expiresAt > now
          ? { ...lease, expiresAt: now + UNIFIED_WORKSPACE_WARM_LEASE_TTL_MS }
          : lease,
      ),
    };
    const next = noteRecentWorkspaceEnvironment(
      this.#recent,
      environmentId,
      UNIFIED_WORKSPACE_MAX_CONNECTIONS,
    );
    if (next === this.#recent) return;
    this.#recent = next;
    try {
      this.#warmSet?.write({ hubOrigin: this.#hubOrigin, accountId: identity.accountId }, next);
    } catch {
      // A list that could not be stored only costs the next launch its restore.
    }
  }

  #readStoredWarmSet(accountId: string): ReadonlyArray<EnvironmentId> {
    try {
      return this.#warmSet?.read({ hubOrigin: this.#hubOrigin, accountId }) ?? [];
    } catch {
      return [];
    }
  }

  /** Signed out, revoked or another account: the last warm set and its cooldowns go. */
  #forgetWarmSet(input: { readonly deleteStored: boolean }): void {
    this.#recent = [];
    this.#warmAccountId = null;
    this.#warmCooldownUntil.clear();
    this.#dropWarmLeases(() => true);
    if (!input.deleteStored) return;
    try {
      this.#warmSet?.clear();
    } catch {
      // Nothing more can be done; the next sign-in reads only its own account's list.
    }
  }

  /** Removes the warm leases of the machines `which` selects; `true` when any went. */
  #dropWarmLeases(which: (environmentId: EnvironmentId) => boolean): boolean {
    const leases = this.#demand.leases.filter(
      (lease) => lease.warm !== true || !which(lease.environmentId),
    );
    if (leases.length === this.#demand.leases.length) return false;
    this.#demand = { ...this.#demand, leases };
    return true;
  }

  /**
   * A machine only warm leases hold loses them and is left out of restores
   * until its retry pause ends or the user uses it. `false` for any other machine.
   */
  #yieldWarm(environmentId: EnvironmentId): boolean {
    const now = this.#now();
    if (!isWorkspaceEnvironmentWarmOnly(this.#demand, environmentId, { now })) return false;
    this.#dropWarmLeases((candidate) => candidate === environmentId);
    this.#warmCooldownUntil.set(environmentId, now + DESKTOP_KEPT_MACHINE_RETRY_MS);
    return true;
  }

  /**
   * Runs an owed warm restore once everything it needs is there: a signed-in
   * account whose stored list was read, a catalog listed for it, a renderer
   * that receives connection commands, and the foreground. It replaces the
   * warm leases with ones for the kept machines: the most recently used first,
   * then the other listed machines, each connectable, online and not pausing
   * after a failed attempt, at most the connection limit. A machine never
   * opened on this Desktop is kept too, so its thread list is live and not
   * absent. The planner connects them only into free slots, never displacing
   * other demand. `true` when the leases changed, so demand must be applied.
   */
  #takeWarmRestore(): boolean {
    const identity = this.#identityStatus;
    if (
      !this.#warmRestoreOwed ||
      !this.#rendererAttached ||
      this.#demand.backgrounded ||
      identity.status !== "ready" ||
      this.#catalogIdentity !== identity ||
      this.#warmAccountId !== identity.accountId
    ) {
      return false;
    }
    this.#warmRestoreOwed = false;
    const now = this.#now();
    for (const [environmentId, until] of Array.from(this.#warmCooldownUntil)) {
      if (until <= now) this.#warmCooldownUntil.delete(environmentId);
    }
    const local = this.#localEnvironmentId();
    const unused = this.#catalog
      .map((machine) => machine.environmentId)
      .filter((environmentId) => !this.#recent.includes(environmentId))
      .toSorted((left, right) => String(left).localeCompare(String(right)));
    const restored = [...this.#recent, ...unused]
      .filter(
        (environmentId) =>
          environmentId !== local &&
          !this.#warmCooldownUntil.has(environmentId) &&
          this.#catalog.some(
            (machine) => machine.environmentId === environmentId && machine.canConnect,
          ),
      )
      .slice(0, this.#demand.platformMaxConnections);
    const dropped = this.#dropWarmLeases(() => true);
    restored.forEach((environmentId, index) => {
      this.#demand = retainWorkspaceConnectionScope(this.#demand, {
        leaseId: `desktop-workspace-warm-${++this.#leaseSequence}`,
        environmentId,
        scope: { type: "interactive" },
        // Retain recency keeps the list's order, so the staggered wakes follow it.
        now: now - index,
        ttlMs: UNIFIED_WORKSPACE_WARM_LEASE_TTL_MS,
        warm: true,
      });
    });
    return dropped || restored.length > 0;
  }

  #syncCatalogConnectionStates(): void {
    this.#catalog = this.#catalog.map((machine) => ({
      ...machine,
      connectionState:
        this.#demand.connections.find(
          (connection) => connection.environmentId === machine.environmentId,
        )?.connected === true
          ? "connected"
          : "disconnected",
    }));
  }

  /**
   * Notifies subscribers only when what they can observe changed, so a lease
   * renewal or a focus change that alters nothing publishes nothing.
   */
  #publish(): DesktopWorkspaceClientSnapshot {
    const snapshot = this.snapshot();
    const revision = {
      state: stateRevision(snapshot),
      snapshots: snapshotsRevision(snapshot.snapshots),
    };
    const previous = this.#published;
    if (previous?.state === revision.state && previous.snapshots === revision.snapshots) {
      return snapshot;
    }
    this.#published = revision;
    const published =
      previous?.snapshots === revision.snapshots
        ? { ...snapshot, snapshotsUnchanged: true as const }
        : snapshot;
    for (const listener of this.#listeners) listener(published);
    return published;
  }
}
