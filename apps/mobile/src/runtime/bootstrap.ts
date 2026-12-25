import type { KVService, SecretKVService } from "@ryco/client-runtime/platform";

// The account runtime started below asks this adapter whether the app is in front.
import "../platform/hubHost";
// Importing the threads-runtime module registers its lazy configurator (a stored
// callback — no timers/sockets), the sanctioned registration pattern.
import "../state/threadsRuntime";
import { createMobileSavedEnvironmentCatalog } from "../connection/catalog";
import {
  createMobileEnvironmentDriver,
  type MobileEnvironmentDriver,
} from "../connection/environmentDriver";
import { createMobileRemoteEnvironmentApi } from "../connection/remoteApi";
import { createSavedSessionHints } from "@ryco/mobile-core/connection/savedSessionHints";
import { mobileKV } from "../platform/kv";
import { startHubAccountRuntime } from "@ryco/mobile-core/hostedHub/accountRuntime";
import { getMobileHostedConfig } from "@ryco/mobile-core/hostedHub/runtimeConfig";
import { initializeWsConnectionState } from "../rpc/wsConnectionState";
import { resetMobileHostedConnectionCoordinatorForTests } from "@ryco/mobile-core/connection/hostedConnectionCoordinator";
import { mobileHostedConnectionScopes } from "@ryco/mobile-core/connection/hostedConnectionScopes";
import { isSavedEnvironmentSwitchedOff } from "@ryco/client-runtime/connection";
import { registerEnvironmentDevicePurge } from "@ryco/mobile-core/persistence/environmentDevicePurge";
import { runWhenIdle } from "../navigation/idlePrewarm";
import { installHubPlane } from "@ryco/mobile-core/platform/hubHost";
import { bindMobileClientVisibility } from "../connection/clientVisibility";
import { getMobileHttpClient } from "../connection/runtimeConfig";
import { applyMobileTerminalEvent } from "../connection/terminalEventSink";
import { clearCheckpointDiffState } from "../rpc/checkpointDiffAtoms";
import { mobileRuntimeStartupBarrier } from "@ryco/mobile-core/runtime/startupBarrier";

type Catalog = ReturnType<typeof createMobileSavedEnvironmentCatalog>;
type RemoteApi = ReturnType<typeof createMobileRemoteEnvironmentApi>;

export interface MobileConnectionRegistry {
  readonly catalog: Catalog;
  readonly remoteApi: RemoteApi;
  readonly driver: MobileEnvironmentDriver;
}

// Single-homed app singletons: the PairingScreen (which persists the paired
// environment) and the supervisor (which reads it and connects) share ONE
// catalog/remoteApi/driver. Built lazily — no import-time side effects.
let appCatalog: Catalog | null = null;
let appRemoteApi: RemoteApi | null = null;
let appDriver: MobileEnvironmentDriver | null = null;

function getAppCatalog(): Catalog {
  return (appCatalog ??= createMobileSavedEnvironmentCatalog());
}
function getAppRemoteApi(): RemoteApi {
  return (appRemoteApi ??= createMobileRemoteEnvironmentApi());
}
function getAppDriver(): MobileEnvironmentDriver {
  return (appDriver ??= createMobileEnvironmentDriver({
    catalog: getAppCatalog(),
    remoteApi: getAppRemoteApi(),
    sessionHints: createSavedSessionHints(mobileKV),
    // The driver starts at the direct stage; the hosted primary waits for the
    // cached roster and projections, as it did before the stages were split.
    admitPrimaryConnection: () => mobileRuntimeStartupBarrier.isHydrated(),
  }));
}

/**
 * The connection registry: the saved-environment catalog (env registry + bearer
 * tokens in SecretKV), the direct-node bearer API (the pairing engine), and the
 * environment-connection driver (the supervisor that opens the live socket and
 * syncs the node stream into state/threads). The app uses the single-homed
 * singletons; a headless test passes `overrides` to build an isolated registry
 * with fake adapters.
 */
export function createMobileConnectionRegistry(overrides?: {
  readonly kv?: Pick<KVService, "getItem" | "setItem">;
  readonly secretKV?: SecretKVService;
  readonly remoteApi?: RemoteApi;
  readonly subscribeResume?: (listener: (reason: string) => void) => () => void;
}): MobileConnectionRegistry {
  if (!overrides) {
    return { catalog: getAppCatalog(), remoteApi: getAppRemoteApi(), driver: getAppDriver() };
  }
  const catalog = createMobileSavedEnvironmentCatalog({
    ...(overrides.kv ? { kv: overrides.kv } : {}),
    ...(overrides.secretKV ? { secretKV: overrides.secretKV } : {}),
  });
  const remoteApi = overrides.remoteApi ?? createMobileRemoteEnvironmentApi();
  const driver = createMobileEnvironmentDriver({
    catalog,
    remoteApi,
    ...(overrides.subscribeResume ? { subscribeResume: overrides.subscribeResume } : {}),
  });
  return { catalog, remoteApi, driver };
}

installHubPlane({
  connections: () => createMobileConnectionRegistry(),
  directHttpClient: () => getMobileHttpClient(),
  applyTerminalEvent: (event, environmentId) => applyMobileTerminalEvent(event, environmentId),
  bindClientVisibility: () => bindMobileClientVisibility(),
  clearCheckpointDiffs: () => clearCheckpointDiffState(),
});

let initialized = false;
let stopEnvironmentDriver: (() => void) | null = null;
let stopHubAccountRuntime: (() => void) | null = null;

/**
 * One-time runtime initialization run from the app root. Seeds the ws
 * online-status atom from AppLifecycle and starts the environment-connection
 * driver (which subscribes the saved-environment registry, so a newly paired
 * environment auto-connects, and wires AppState resume/reconnect). Idempotent.
 */
export function initializeMobileRuntime(): MobileConnectionRegistry {
  const registry = createMobileConnectionRegistry();
  if (!initialized) {
    initialized = true;
    initializeWsConnectionState();
    // Pull request drafts and the PRs tab's place leave with a node's cached
    // content; loaded only when a purge runs.
    registerEnvironmentDevicePurge((environmentId) =>
      import("../features/pullRequests/pullRequestDeviceData").then((module) =>
        module.clearPullRequestDeviceData(environmentId),
      ),
    );
    // Attachment files read over a machine's connection live for one run of
    // the app: the previous run's go once the launch is idle (the delete is
    // synchronous and recursive, and the module pulls in expo-file-system and
    // the rpc barrel), or before this run's first write if that comes sooner;
    // a machine's go with its cached content.
    registerEnvironmentDevicePurge((environmentId) =>
      import("../features/threads/attachmentFiles").then((module) =>
        module.purgeAttachmentFiles(environmentId),
      ),
    );
    runWhenIdle(() => {
      void import("../features/threads/attachmentFiles")
        .then((module) => module.clearAttachmentFilesFromEarlierRuns())
        .catch(() => undefined);
    });
    // Wave 2: hydrate the snapshot cache (cached node roster + per-environment
    // projections) before the hosted lifecycle can attempt a connection.
    // Catalog hydration must land first or the orphan check would misread
    // direct environments; it is also all the direct supervisor needs, so its
    // network pre-flight overlaps the SQLite open and decode (live data wins
    // the race in the threads store; see `startupBarrier`).
    void mobileRuntimeStartupBarrier.beginHydration(
      async ({ markDirectReady }) => {
        const modules = Promise.all([
          import("../platform/kv"),
          import("../platform/appLifecycle"),
          import("../persistence/environmentSnapshotPersistence"),
        ]);
        // Awaited below; a catalog failure first must not leave it unhandled.
        modules.catch(() => undefined);
        await registry.catalog.waitForHydration();
        markDirectReady();
        const [{ mobileKV }, { mobileAppLifecycle }, { initializeMobileSnapshotPersistence }] =
          await modules;
        await initializeMobileSnapshotPersistence({
          kv: mobileKV,
          hasDirectEnvironment: (environmentId) => registry.catalog.get(environmentId) !== null,
          reviewAccess: {
            hubOrigin: () => getMobileHostedConfig()?.hubOrigin ?? null,
            paired: (id) => {
              const record = registry.catalog.get(id);
              const role = registry.catalog.runtimeStore.getState().byId[id]?.role ?? null;
              return record ? { createdAt: record.createdAt, role } : null;
            },
            subscribe: (onChange) => {
              const stopRecords = registry.catalog.registryStore.subscribe(onChange);
              const stopRuntime = registry.catalog.runtimeStore.subscribe(onChange);
              return () => {
                stopRecords();
                stopRuntime();
              };
            },
          },
          isEnvironmentSwitchedOff: (environmentId) =>
            isSavedEnvironmentSwitchedOff(registry.catalog.get(environmentId)),
          // Debounced snapshot captures are flushed before iOS may suspend us.
          subscribeBackground: (listener) =>
            mobileAppLifecycle.subscribe((event) => {
              if (event === "background") listener();
            }),
          // Saved with each thread's body: the window position it was current to.
          readThreadSequence: (environmentId, threadId) =>
            registry.driver.supervisor.readThreadDetailSequence(environmentId, threadId),
        });
      },
      (error: unknown) => {
        console.warn("[snapshot-cache] cold-start hydration failed", error);
      },
    );
    stopHubAccountRuntime = startHubAccountRuntime({ registry, kv: mobileKV });
    mobileRuntimeStartupBarrier.runAfterDirectReady(
      () => {
        stopEnvironmentDriver = registry.driver.start();
      },
      (error: unknown) => {
        console.warn("[connection] mobile runtime startup failed", error);
      },
    );
    mobileRuntimeStartupBarrier.runAfterHydration(
      () => registry.driver.releaseDeferredPrimaryConnection(),
      (error: unknown) => {
        console.warn("[connection] hosted primary startup failed", error);
      },
    );
  }
  return registry;
}

/** Test seam: drop the app singletons and init flag. */
export function resetMobileRuntimeInitForTests(): void {
  initialized = false;
  mobileRuntimeStartupBarrier.reset();
  stopEnvironmentDriver?.();
  stopEnvironmentDriver = null;
  appCatalog = null;
  appRemoteApi = null;
  appDriver = null;
  stopHubAccountRuntime?.();
  stopHubAccountRuntime = null;
  mobileHostedConnectionScopes.reset();
  resetMobileHostedConnectionCoordinatorForTests();
}
