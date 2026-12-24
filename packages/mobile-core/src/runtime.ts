import {
  createRemoteEnvironmentApi,
  createSavedEnvironmentCatalog,
} from "@ryco/client-runtime/connection";
import {
  NOOP_OBSERVABILITY,
  type AppLifecycleService,
  type ClientRuntimeConfigService,
  type FrameSchedulerService,
  type HttpClientService,
  type KVService,
  type SecretKVService,
  type SocketService,
} from "@ryco/client-runtime/platform";
import {
  createWsRpcClient,
  seedWsConnectionOnlineStatus,
  WsTransport,
} from "@ryco/client-runtime/rpc";
import { configureThreadsRuntime } from "@ryco/client-runtime/state/threads";

import {
  createEnvironmentActions,
  type EnvironmentActions,
  type PhoneConnectionRegistry,
} from "./connection/environmentActions.ts";
import { createPhoneEnvironmentDriver } from "./connection/environmentDriver.ts";
import { createPhoneEnvironmentStateSink } from "./connection/environmentStateSink.ts";
import { createSavedEnvironmentKV } from "./connection/savedEnvironmentKv.ts";
import { createSavedSessionHints } from "./connection/savedSessionHints.ts";
import { resolveAppPairingTarget } from "./features/connection/model/pairingTarget.ts";
import { createSavedContent, type SavedContent } from "./persistence/savedContent.ts";
import { createSnapshotDb, type SnapshotDbHandle } from "./persistence/snapshotDb.ts";
import { createMobileEndpoint } from "./platform/endpoint.ts";
import { createPreferencesStore, type PreferencesStore } from "./preferences/preferences.ts";

/** The platform services the runtime is built on (`@ryco/client-runtime/platform`). */
export interface CorePlatform {
  readonly config: ClientRuntimeConfigService;
  readonly httpClient: HttpClientService;
  readonly socket: SocketService;
  readonly appLifecycle: AppLifecycleService;
  readonly kv: KVService;
  readonly secretKV: SecretKVService;
  /** The database of what the machines answered (`persistence/snapshotDb.ts`). */
  readonly openClientCache: () => Promise<SnapshotDbHandle>;
  readonly frameScheduler: FrameSchedulerService;
  readonly now: () => number;
}

/** What every feature builds on. A feature reads the shared stores beside it. */
export interface PhoneCore {
  readonly platform: CorePlatform;
  readonly registry: PhoneConnectionRegistry;
  readonly environmentActions: EnvironmentActions;
  /** The one store of them: a second would write over the first's changes. */
  readonly preferences: PreferencesStore;
  readonly savedContent: SavedContent;
  /** Starts connecting every saved machine once the saved records have loaded. */
  readonly start: () => () => void;
}

/**
 * Composes the shared client runtime for the SwiftUI app: the same catalog,
 * supervisor, transport and threads store the Expo app runs, bound to the
 * services the native host provides. No connection, sync or auth rule lives
 * here.
 */
export function createPhoneCore(platform: CorePlatform): PhoneCore {
  configureThreadsRuntime({
    clock: { now: platform.now },
    frameScheduler: platform.frameScheduler,
    observability: NOOP_OBSERVABILITY,
    isHostedHubMode: () => false,
    // Message attachments are read over the machine's own connection.
    resolveAttachmentPreviewUrl: () => undefined,
  });

  const origin = createMobileEndpoint(platform.config).origin();
  const catalog = createSavedEnvironmentCatalog({
    kv: createSavedEnvironmentKV(platform.kv),
    secretKV: platform.secretKV,
  });
  const remoteApi = createRemoteEnvironmentApi(platform.httpClient, origin);
  const { appLifecycle } = platform;
  const on = (wanted: string, listener: () => void) =>
    appLifecycle.subscribe((event) => {
      if (event === wanted) listener();
    });

  const driver = createPhoneEnvironmentDriver({
    catalog,
    remoteApi,
    sessionHints: createSavedSessionHints(platform.kv),
    subscribeResume: (listener) => on("resume", () => listener("app-active")),
    subscribeNetworkChange: (listener) => on("network-changed", listener),
    createTransport: (url, handlers) =>
      new WsTransport(
        url,
        { observability: NOOP_OBSERVABILITY, socket: platform.socket },
        handlers,
      ),
    createRpcClient: (transport) => createWsRpcClient(transport),
    createStateSink: createPhoneEnvironmentStateSink,
    // The features below own these stores once they exist in this app.
    markPromotedDraftThread: () => undefined,
    workspaceCaches: {
      invalidateCheckout: () => undefined,
      invalidateCheckpointDiffs: () => undefined,
    },
    applyTerminalEvent: () => undefined,
    readUnsentThreadWork: () => ({ queuesByThreadKey: {}, draftsByThreadKey: {} }),
  });
  const registry: PhoneConnectionRegistry = { catalog, remoteApi, driver };
  const preferences = createPreferencesStore(platform.kv);
  preferences.hydratePreferences();
  const savedContent = createSavedContent({
    db: createSnapshotDb(platform.openClientCache),
    preferences,
    appLifecycle,
  });

  return {
    platform,
    registry,
    preferences,
    savedContent,
    environmentActions: createEnvironmentActions({
      registry,
      resolvePairingTarget: (input) => resolveAppPairingTarget(input, origin),
      // This app keeps no relay trust records yet: it only pairs directly.
      trustStore: { forgetEnvironment: async () => undefined },
      purgeEnvironmentContent: savedContent.forgetEnvironment,
    }),
    start: () => {
      seedWsConnectionOnlineStatus(appLifecycle);
      const stops = [
        savedContent.start(),
        on("online", () => seedWsConnectionOnlineStatus(appLifecycle)),
        on("offline", () => seedWsConnectionOnlineStatus(appLifecycle)),
      ];
      let stopped = false;
      void catalog.waitForHydration().then(
        () => {
          if (!stopped) stops.push(driver.start());
        },
        (error: unknown) => console.error("The saved machines could not be read.", error),
      );
      return () => {
        stopped = true;
        for (const stop of stops) stop();
      };
    },
  };
}
