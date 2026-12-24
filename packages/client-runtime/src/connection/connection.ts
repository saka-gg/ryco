import type {
  EnvironmentId,
  ExecutionEnvironmentDescriptor,
  OrchestrationStubbedShellSnapshot,
  OrchestrationShellStreamEvent,
  OrchestrationShellSubscriptionItem,
  ServerConfig,
  ServerConfigStreamEvent,
  ServerConfigStreamWireEvent,
  ServerLifecycleWelcomePayload,
  TerminalEvent,
} from "@ryco/contracts";

import type { KnownEnvironment } from "../knownEnvironment.ts";
import {
  getGitActionRecovery,
  type GitActionRecoveryReadiness,
  type HostedGitActionDeliveryBinding,
} from "../rpc/gitActionRecovery.ts";
import type { WsRpcClient } from "../rpc/index.ts";
import { skipNewerNodeContent } from "../rpc/newerNodeState.ts";
import { jitterRetryDelayMs } from "../rpc/retryJitter.ts";
import { projectServerConfigEvent } from "../rpc/serverConfigProjection.ts";
import {
  getWsConnectionStatusForEnvironment,
  clearWsConnectionStatusForEnvironment,
} from "../rpc/wsConnectionState.ts";
import { registerDeviceConnection } from "../state/device/runtime.ts";

export interface PushSequenceMonitor {
  readonly recordEvent: (environmentId: EnvironmentId, sequence: number) => void;
  readonly recordSnapshot: (environmentId: EnvironmentId, sequence: number) => void;
}

/** One config update the connection accepted from its config stream. */
export interface EnvironmentConfigUpdate {
  /** The connection's config after the event (inner descriptors normalized for Hub relays). */
  readonly config: ServerConfig;
  /** The event exactly as the node's stream delivered it. */
  readonly event: ServerConfigStreamEvent;
}

/**
 * The node's pushed config, as this connection's one `subscribeConfig` stream
 * keeps it. Every value is stamped with the socket attempt (and, for a hosted
 * connection, the lifecycle generation) it arrived on.
 */
export interface EnvironmentConnectionConfig {
  /**
   * The config, or `null` unless all of these hold: the connection is not
   * disposed, its socket is connected, the snapshot arrived on the current
   * socket attempt and subscription, and a hosted connection's generation is
   * still the owner's current one. A resubscribe, a reconnect and a dispose
   * reset it until the next snapshot.
   */
  readonly read: () => ServerConfig | null;
  /**
   * The node's own descriptor from this session's config snapshot, before
   * the Hub route id replaced its local id. Only for matching peer links
   * and publishing directory aliases. State and routing keep the Hub id.
   */
  readonly readNodeDescriptor: () => ExecutionEnvironmentDescriptor | null;
  /**
   * Observes every accepted update from now on (the current value is
   * `read()`). Incremental events are delivered only on
   * top of a current-attempt snapshot, and nothing is delivered for a stale
   * hosted generation. While any listener is held the stream stays open; a
   * primary connection without `onConfigUpdated` opens it on the first one.
   */
  readonly subscribe: (listener: (update: EnvironmentConfigUpdate) => void) => () => void;
}

export interface EnvironmentConnection {
  readonly kind: "primary" | "saved";
  readonly environmentId: EnvironmentId;
  readonly knownEnvironment: KnownEnvironment;
  readonly client: WsRpcClient;
  readonly ensureBootstrapped: () => Promise<void>;
  /** Snapshot evidence is scoped to the socket attempt that delivered it. */
  readonly shellSnapshotReadiness: {
    readonly read: () => object | null;
    readonly subscribe: (listener: () => void) => () => void;
  };
  /**
   * Whether this connection's session is current: its socket attempt accepted
   * its own thread list (a snapshot, or a resume the server verified), its
   * hosted generation is still the owner's, and a hosted session is adoptable
   * (`resumeReadiness`). Git action recovery and a Hub relay's thread resume
   * wait for it.
   */
  readonly sessionReadiness: {
    readonly read: () => boolean;
    readonly subscribe: (listener: () => void) => () => void;
  };
  readonly config: EnvironmentConnectionConfig;
  readonly reconnect: () => Promise<void>;
  readonly dispose: () => Promise<void>;
}

/**
 * A config snapshot can precede the session that makes its peer identity
 * usable. Observe both the existing sessions and their replacements, without
 * connecting to any additional machines.
 */
export function subscribeEnvironmentSessionReadiness(
  registry: {
    readonly list: () => ReadonlyArray<Pick<EnvironmentConnection, "sessionReadiness">>;
    readonly subscribe: (listener: () => void) => () => void;
  },
  listener: () => void,
): () => void {
  let stops: Array<() => void> = [];
  const bind = () => {
    for (const stop of stops) stop();
    stops = registry.list().map((connection) => connection.sessionReadiness.subscribe(listener));
  };
  const stopRegistry = registry.subscribe(() => {
    bind();
    listener();
  });
  bind();
  return () => {
    stopRegistry();
    for (const stop of stops) stop();
  };
}

/**
 * The hosted lifecycle generation a connection was created for. Hosted
 * recovery has one owner that advances the generation on every node switch,
 * sign-out, account change, suspension or deactivation; a connection of an
 * older generation (or of none) publishes no config and reads none.
 */
export interface ConnectionLifecycleGeneration {
  readonly generation: number;
  /** The owner's current generation; `null` when it has none for this environment. */
  readonly readCurrent: () => number | null;
  /** Retry only a read stream of an established, still-authorized session. */
  readonly allowsShellRecovery?: (phase: "restart" | "snapshot") => boolean;
}

export interface OrchestrationHandlers {
  /**
   * Forget the previous stream's sequence baseline before accepting the first
   * authoritative snapshot from a replacement subscription. Node processes
   * may restart their in-memory projection sequence at a lower value.
   */
  readonly resetShellProjection: (environmentId: EnvironmentId) => void;
  readonly applyShellEvent: (
    event: OrchestrationShellStreamEvent,
    environmentId: EnvironmentId,
  ) => void;
  /** Archived threads may arrive as stubs (`snapshot.archivedThreadStubs`). */
  readonly syncShellSnapshot: (
    snapshot: OrchestrationStubbedShellSnapshot,
    environmentId: EnvironmentId,
  ) => void;
  readonly applyTerminalEvent: (event: TerminalEvent, environmentId: EnvironmentId) => void;
  /**
   * The last shell sequence applied for this environment. When provided, a
   * replacement subscription asks the server to resume after it instead of
   * resending the whole shell, and the projection is reset only if a snapshot
   * arrives after all. Leave it out where a fresh snapshot is required — a hosted
   * session must accept a current snapshot before it may mutate.
   */
  readonly readShellResumeSequence?: (environmentId: EnvironmentId) => number | null;
  /**
   * A shell event of a kind a newer node added arrived at `sequence`: nothing
   * to apply, but the shell's sequence moves past it, so a resume does not
   * replay it. Belongs with `readShellResumeSequence`.
   */
  readonly skipShellEvent?: (sequence: number, environmentId: EnvironmentId) => void;
  /** A replacement subscription resumed on top of the shell already held. */
  readonly onShellResumed?: (environmentId: EnvironmentId) => void;
}

export interface RefreshMetadataContext {
  /**
   * The full config snapshot the replacement config subscription delivers
   * after the reconnect began (or already delivered). Never rejects; it stays
   * pending while no snapshot arrives, so callers bound their wait.
   */
  readonly configSnapshot: Promise<ServerConfig>;
}

export interface EnvironmentConnectionInput extends OrchestrationHandlers {
  readonly kind: "primary" | "saved";
  readonly knownEnvironment: KnownEnvironment;
  readonly client: WsRpcClient;
  readonly pushSequenceMonitor: PushSequenceMonitor;
  readonly refreshMetadata?: (context: RefreshMetadataContext) => Promise<void>;
  readonly onConfigUpdated?: (
    config: ServerConfig,
    source: ServerConfigStreamEvent["type"],
  ) => void;
  /** Hosted connections only: see {@link ConnectionLifecycleGeneration}. */
  readonly lifecycleGeneration?: ConnectionLifecycleGeneration;
  /**
   * Hosted connections only: whether the lifecycle owner lets this connection's session follow
   * a dropped Git action again (`hostedEnvironmentResumeReadiness`). On top of a connected
   * socket, the current generation and a shell snapshot of the current attempt.
   */
  readonly resumeReadiness?: GitActionRecoveryReadiness;
  /**
   * Hosted connections only: the claim on this connection's Git action deliveries that its relay
   * attempt factory was given too (`bindHostedGitActionDelivery`). The connection's recovery
   * takes it up once attached.
   */
  readonly gitActionDelivery?: HostedGitActionDeliveryBinding;
  readonly onWelcome?: (payload: ServerLifecycleWelcomePayload) => void;
  readonly onResubscribe?: (environmentId: EnvironmentId) => void;
  readonly onShellError?: (environmentId: EnvironmentId) => void;
  /** Runs once the connection is disposed: what its owner keeps running for it stops with it. */
  readonly onDispose?: () => void;
}

/** The next config snapshot, for a reconnect's metadata refresh to reuse. */
function createConfigSnapshotWaiter() {
  let resolve: ((config: ServerConfig) => void) | null = null;
  const promise = new Promise<ServerConfig>((nextResolve) => {
    resolve = nextResolve;
  });
  return {
    promise,
    resolve: (config: ServerConfig) => {
      resolve?.(config);
      resolve = null;
    },
  };
}

function createBootstrapGate() {
  let resolve: (() => void) | null = null;
  let reject: ((error: unknown) => void) | null = null;
  const createPendingPromise = () => {
    const pending = new Promise<void>((nextResolve, nextReject) => {
      resolve = nextResolve;
      reject = nextReject;
    });
    // A push subscription can fail before a caller starts waiting for the
    // initial shell snapshot. Mark that early rejection as observed so native
    // development clients do not surface an uncaught-promise overlay. Returning
    // the original promise from `wait` still preserves the rejection for every
    // caller that needs to react to the failed bootstrap.
    void pending.catch(() => undefined);
    return pending;
  };
  let promise = createPendingPromise();

  return {
    wait: () => promise,
    resolve: () => {
      resolve?.();
      resolve = null;
      reject = null;
    },
    reject: (error: unknown) => {
      reject?.(error);
      resolve = null;
      reject = null;
    },
    reset: () => {
      // reconnect() and the transport's onResubscribe can both reset the same
      // attempt. Keep every waiter until a baseline lands or this attempt fails.
      if (resolve === null) promise = createPendingPromise();
    },
  };
}

export function createEnvironmentConnection(
  input: EnvironmentConnectionInput,
): EnvironmentConnection {
  const environmentId = input.knownEnvironment.environmentId;
  if (!environmentId) {
    throw new Error(
      `Known environment ${input.knownEnvironment.label} is missing its environmentId.`,
    );
  }

  let disposed = false;
  const bootstrapGate = createBootstrapGate();
  let shellSnapshot: { readonly attempt: number } | null = null;
  const shellReadinessListeners = new Set<() => void>();
  const notifyShellReadiness = () => {
    // A callback can replace its connection subscription while being notified.
    const listeners = Array.from(shellReadinessListeners);
    for (const listener of listeners) listener();
  };
  const invalidateShellReadiness = () => {
    shellSnapshot = null;
    notifyShellReadiness();
  };
  const shouldObserveLifecycle = input.kind === "saved" || input.onWelcome !== undefined;
  // Saved connections and those with a config handler hold their one config
  // stream for their whole life. A primary without one opens it for its first
  // observer.
  const holdsConfigForLife = input.kind === "saved" || input.onConfigUpdated !== undefined;
  const lifecycleGeneration = input.lifecycleGeneration;
  const isCurrentGeneration = () =>
    lifecycleGeneration === undefined ||
    lifecycleGeneration.readCurrent() === lifecycleGeneration.generation;
  const currentAttempt = () => getWsConnectionStatusForEnvironment(environmentId).attemptCount;
  let observedConfig: {
    readonly config: ServerConfig;
    readonly nodeDescriptor: ExecutionEnvironmentDescriptor;
    readonly attempt: number;
    readonly generation: number | null;
  } | null = null;
  const configListeners = new Set<(update: EnvironmentConfigUpdate) => void>();
  // Re-armed when a reconnect begins: the replacement subscription's first
  // item is a full snapshot, which the metadata refresh reuses.
  let configSnapshotWaiter = createConfigSnapshotWaiter();
  const observeEnvironmentIdentity = (nextEnvironmentId: EnvironmentId, source: string) => {
    if (environmentId !== nextEnvironmentId) {
      throw new Error(
        `Environment connection ${environmentId} changed identity to ${nextEnvironmentId} via ${source}.`,
      );
    }
  };
  const normalizeObservedEnvironment = (
    descriptor: ExecutionEnvironmentDescriptor,
    source: string,
  ): ExecutionEnvironmentDescriptor => {
    if (input.knownEnvironment.source !== "hub-hosted") {
      observeEnvironmentIdentity(descriptor.environmentId, source);
      return descriptor;
    }
    // A Hub enrollment owns a stable, opaque environment id independently of
    // the node's legacy local UUID. The authenticated relay target is the
    // authority here; normalize inner descriptors so node-owned state remains
    // keyed to that exact Hub environment without weakening direct connections.
    return {
      ...descriptor,
      environmentId,
      label: input.knownEnvironment.label,
    };
  };

  const unsubLifecycle = shouldObserveLifecycle
    ? input.client.server.subscribeLifecycle((event) => {
        if (event.type !== "welcome") return;
        const payload = {
          ...event.payload,
          environment: normalizeObservedEnvironment(
            event.payload.environment,
            "server lifecycle welcome",
          ),
        };
        input.onWelcome?.(payload);
      })
    : () => undefined;
  const observeConfigEvent = (event: ServerConfigStreamWireEvent) => {
    // A stale hosted generation never publishes config, not even a snapshot.
    if (disposed || !isCurrentGeneration()) return;
    if (skipNewerNodeContent(environmentId, event)) return;
    const attempt = currentAttempt();
    // Incremental events apply only on top of this attempt's own snapshot.
    const base =
      event.type === "snapshot" || observedConfig?.attempt !== attempt
        ? null
        : observedConfig.config;
    const normalizedEvent =
      event.type === "snapshot"
        ? {
            ...event,
            config: {
              ...event.config,
              environment: normalizeObservedEnvironment(
                event.config.environment,
                "server config snapshot",
              ),
            },
          }
        : event;
    const nextConfig = projectServerConfigEvent(base, normalizedEvent);
    const nodeDescriptor =
      event.type === "snapshot" ? event.config.environment : observedConfig?.nodeDescriptor;
    if (!nextConfig || !nodeDescriptor) return;
    observedConfig = {
      config: nextConfig,
      nodeDescriptor,
      attempt,
      generation: lifecycleGeneration === undefined ? null : lifecycleGeneration.readCurrent(),
    };
    if (normalizedEvent.type === "snapshot") configSnapshotWaiter.resolve(nextConfig);
    input.onConfigUpdated?.(nextConfig, normalizedEvent.type);
    const update = { config: nextConfig, event };
    for (const listener of Array.from(configListeners)) listener(update);
  };
  let configStreamHolds = 0;
  let unsubConfigStream: (() => void) | null = null;
  const holdConfigStream = (): (() => void) => {
    configStreamHolds += 1;
    if (unsubConfigStream === null && !disposed) {
      unsubConfigStream = input.client.server.subscribeConfig(observeConfigEvent, {
        onResubscribe: () => {
          observedConfig = null;
        },
      });
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      configStreamHolds -= 1;
      if (configStreamHolds > 0) return;
      observedConfig = null;
      const unsubscribe = unsubConfigStream;
      unsubConfigStream = null;
      unsubscribe?.();
    };
  };
  const unsubConfig = holdsConfigForLife ? holdConfigStream() : () => undefined;
  // Resume is attempted only on top of a baseline this connection established
  // itself, and a projection reset waits until the server has chosen between
  // resuming and sending a snapshot.
  let hasShellBaseline = false;
  let awaitingResubscribeBaseline = false;
  const readShellResumeSequence = input.readShellResumeSequence;
  let failedShellAttempts = 0;
  let shellRetry: ReturnType<typeof setTimeout> | null = null;
  let unsubShell: () => void = () => undefined;
  const acceptShellBaseline = () => {
    hasShellBaseline = true;
    failedShellAttempts = 0;
    bootstrapGate.resolve();
    const attempt = currentAttempt();
    if (shellSnapshot?.attempt !== attempt) shellSnapshot = { attempt };
    notifyShellReadiness();
  };
  const applyShellItem = (item: OrchestrationShellSubscriptionItem) => {
    if (skipNewerNodeContent(environmentId, item)) {
      // A kind a newer node added: skipped, but a shell event's sequence
      // still counts.
      if (item.sequence === undefined) return;
      input.pushSequenceMonitor.recordEvent(environmentId, item.sequence);
      input.skipShellEvent?.(item.sequence, environmentId);
      return;
    }
    if (item.kind === "resumed") {
      awaitingResubscribeBaseline = false;
      input.pushSequenceMonitor.recordSnapshot(environmentId, item.fromSequence);
      acceptShellBaseline();
      input.onShellResumed?.(environmentId);
      return;
    }
    if (item.kind === "snapshot") {
      if (awaitingResubscribeBaseline) {
        awaitingResubscribeBaseline = false;
        input.resetShellProjection(environmentId);
      }
      input.pushSequenceMonitor.recordSnapshot(environmentId, item.snapshot.snapshotSequence);
      input.syncShellSnapshot(item.snapshot, environmentId);
      acceptShellBaseline();
      return;
    }
    input.pushSequenceMonitor.recordEvent(environmentId, item.sequence);
    input.applyShellEvent(item, environmentId);
  };
  const beginShellResubscribe = (notifyOwner = true) => {
    bootstrapGate.reset();
    invalidateShellReadiness();
    if (readShellResumeSequence !== undefined && hasShellBaseline) {
      awaitingResubscribeBaseline = true;
    } else {
      input.resetShellProjection(environmentId);
    }
    if (notifyOwner) input.onResubscribe?.(environmentId);
  };
  const allowsShellRecovery = (phase: "restart" | "snapshot") =>
    !disposed &&
    isCurrentGeneration() &&
    (lifecycleGeneration === undefined ||
      lifecycleGeneration.allowsShellRecovery?.(phase) === true);
  const subscribeShell = (needsFullSnapshot = false) => {
    let failed = false;
    const current = () => !disposed && !failed && isCurrentGeneration();
    unsubShell = input.client.orchestration.subscribeShell(
      (item) => {
        if (!current()) return;
        if (
          needsFullSnapshot &&
          (!("kind" in item) || item.kind !== "snapshot" || !allowsShellRecovery("snapshot"))
        )
          return;
        applyShellItem(item);
        needsFullSnapshot = false;
      },
      {
        archivedThreads: "stub",
        ...(readShellResumeSequence === undefined
          ? {}
          : {
              resumeFromSequence: () =>
                hasShellBaseline && current() ? readShellResumeSequence(environmentId) : null,
            }),
        onResubscribe: () => {
          if (current()) beginShellResubscribe();
        },
        onError: () => {
          if (!current()) return;
          failed = true;
          bootstrapGate.reset();
          bootstrapGate.reject(new Error("Shell snapshot synchronization failed."));
          invalidateShellReadiness();
          input.onShellError?.(environmentId);
          // An initial hosted sync failure belongs to its owner. An established
          // session can keep its authorized socket and replace just this read.
          if (!allowsShellRecovery("restart")) return;
          if (lifecycleGeneration !== undefined) input.onResubscribe?.(environmentId);
          if (!allowsShellRecovery("restart")) return;
          const delay = Math.min(1_000 * 2 ** Math.min(failedShellAttempts, 5), 30_000);
          shellRetry = setTimeout(
            retryShell,
            jitterRetryDelayMs(delay, failedShellAttempts++, "shell-retry"),
          );
        },
      },
    );
  };
  const retryShell = () => {
    if (shellRetry === null) return;
    clearTimeout(shellRetry);
    shellRetry = null;
    if (!allowsShellRecovery("restart")) return;
    unsubShell();
    // A listener failure can leave a partly applied baseline. Recover from
    // a full snapshot even when ordinary socket reconnects can resume.
    hasShellBaseline = false;
    awaitingResubscribeBaseline = false;
    beginShellResubscribe(lifecycleGeneration === undefined);
    // Reset and notification callbacks can withdraw or replace the session.
    if (allowsShellRecovery("restart")) subscribeShell(true);
  };
  subscribeShell();
  const unsubTerminalEvent = input.client.terminal.onEvent((event) => {
    if (skipNewerNodeContent(environmentId, event)) return;
    input.applyTerminalEvent(event, environmentId);
  });
  // The device event stream starts only while a device surface retains it.
  const deviceBinding = input.client.device
    ? registerDeviceConnection(environmentId, input.client.device)
    : null;
  const shellSnapshotReadiness: EnvironmentConnection["shellSnapshotReadiness"] = {
    read: () => {
      const status = getWsConnectionStatusForEnvironment(environmentId);
      return !disposed &&
        status.phase === "connected" &&
        shellSnapshot?.attempt === status.attemptCount
        ? shellSnapshot
        : null;
    },
    subscribe: (listener) => {
      shellReadinessListeners.add(listener);
      return () => {
        shellReadinessListeners.delete(listener);
      };
    },
  };
  const config: EnvironmentConnectionConfig = {
    read: () => {
      if (disposed || observedConfig === null) return null;
      const status = getWsConnectionStatusForEnvironment(environmentId);
      if (status.phase !== "connected" || observedConfig.attempt !== status.attemptCount) {
        return null;
      }
      if (
        lifecycleGeneration !== undefined &&
        (observedConfig.generation !== lifecycleGeneration.generation || !isCurrentGeneration())
      ) {
        return null;
      }
      return observedConfig.config;
    },
    readNodeDescriptor: () =>
      sessionReadiness.read() && config.read() ? (observedConfig?.nodeDescriptor ?? null) : null,
    subscribe: (listener) => {
      if (disposed) return () => undefined;
      const entry = (update: EnvironmentConfigUpdate) => listener(update);
      configListeners.add(entry);
      const release = holdConfigStream();
      return () => {
        configListeners.delete(entry);
        release();
      };
    },
  };
  const resumeReadiness = input.resumeReadiness;
  const sessionReadiness: EnvironmentConnection["sessionReadiness"] = {
    read: () =>
      shellSnapshotReadiness.read() !== null &&
      isCurrentGeneration() &&
      (resumeReadiness?.read() ?? true),
    subscribe: (listener) => {
      const unsubscribeShell = shellSnapshotReadiness.subscribe(listener);
      const unsubscribeResume = resumeReadiness?.subscribe(listener);
      return () => {
        unsubscribeShell();
        unsubscribeResume?.();
      };
    },
  };
  // Every git action of this connection goes through the recovery: a caller that asks for it
  // gets an action that outlives a drop and is followed again on whichever connection of the
  // environment is ready next.
  const gitRecovery = input.client.git
    ? getGitActionRecovery().attach({
        environmentId,
        git: input.client.git,
        readiness: sessionReadiness,
        isCurrent: () => !disposed && isCurrentGeneration(),
        supportsRecoverable: () =>
          config.read()?.environment.capabilities.recoverableGitActions === true,
        accountBound: lifecycleGeneration !== undefined,
        ...(input.gitActionDelivery
          ? { markUncertain: input.gitActionDelivery.markUncertain }
          : {}),
      })
    : null;
  if (gitRecovery) input.gitActionDelivery?.claim();
  const client: WsRpcClient = gitRecovery
    ? {
        ...input.client,
        git: { ...input.client.git, runStackedAction: gitRecovery.runStackedAction },
      }
    : input.client;
  const cleanup = () => {
    disposed = true;
    if (shellRetry !== null) clearTimeout(shellRetry);
    bootstrapGate.reject(new Error("Environment connection disposed."));
    gitRecovery?.detach();
    invalidateShellReadiness();
    shellReadinessListeners.clear();
    unsubShell();
    unsubTerminalEvent();
    unsubLifecycle();
    unsubConfig();
    // Observers' holds end with the connection.
    observedConfig = null;
    configListeners.clear();
    const unsubscribeConfigStream = unsubConfigStream;
    unsubConfigStream = null;
    unsubscribeConfigStream?.();
    deviceBinding?.dispose();
  };

  return {
    kind: input.kind,
    environmentId,
    knownEnvironment: input.knownEnvironment,
    client,
    ensureBootstrapped: () => bootstrapGate.wait(),
    shellSnapshotReadiness,
    sessionReadiness,
    config,
    reconnect: async () => {
      bootstrapGate.reset();
      invalidateShellReadiness();
      // The replacement socket's own snapshot is the next current config.
      observedConfig = null;
      deviceBinding?.reconnecting();
      const configSnapshot = createConfigSnapshotWaiter();
      configSnapshotWaiter = configSnapshot;
      try {
        // The simulator pane re-reads the inventory itself when the device
        // generation changes; nothing here waits on simulator discovery.
        await input.client.reconnect();
        retryShell();
        await input.refreshMetadata?.({ configSnapshot: configSnapshot.promise });
        await bootstrapGate.wait();
      } catch (error) {
        bootstrapGate.reject(error);
        throw error;
      }
    },
    dispose: async () => {
      if (disposed) return;
      cleanup();
      // The transport drops close events after disposal. Clear the keyed
      // status before yielding, since a replacement may already be connected
      // when this client's asynchronous shutdown finishes.
      clearWsConnectionStatusForEnvironment(environmentId);
      input.onDispose?.();
      await input.client.dispose();
    },
  };
}
