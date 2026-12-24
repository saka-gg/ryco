import {
  createDeviceFrameSource,
  type EnvironmentConnection,
  type EnvironmentStateSink,
  type SavedEnvironmentRecord,
} from "@ryco/client-runtime/connection";
import {
  createPhoneEnvironmentDriver,
  PHONE_SAVED_ENVIRONMENT_CONNECT_CONCURRENCY,
  type PhoneCatalogLike,
  type PhoneEnvironmentDriver,
  type PhoneEnvironmentDriverDeps,
} from "@ryco/mobile-core/connection/environmentDriver";

// Registers the threads runtime's mobile configurator.
import "../state/threadsRuntime";
import { createDeviceRpcClient, createWsRpcClient } from "../rpc/wsRpcClient";
import { WsTransport } from "../rpc/wsTransport";
import { markPromotedDraftThreadByRef, useComposerDraftStore } from "../state/composerDraftStore";
import { useMessageQueueStore } from "../state/messageQueueStore";
import { invalidateCheckpointDiffChanges } from "../rpc/checkpointDiffAtoms";
import { invalidateProjectFilesForCheckout } from "../rpc/projectFilesAtoms";
import { markEnvironmentSnapshotDirty } from "../persistence/environmentSnapshotPersistence";
import { createHostedPrimaryConnectionIfLoaded } from "@ryco/mobile-core/hostedHub/primaryConnectionFactory";
import { subscribeAppStateResume } from "./appStateResume";
import { bindMobileClientVisibility } from "./clientVisibility";
import { createMobileEnvironmentStateSink } from "./environmentStateSink";
import { subscribeNetworkPathChange } from "./networkPathChange";
import { applyMobileTerminalEvent } from "./terminalEventSink";

export type MobileCatalogLike = PhoneCatalogLike;
export type MobileEnvironmentDriver = PhoneEnvironmentDriver;

/** Directly paired machines the phone connects at once; a phone rarely has more. */
export const MOBILE_SAVED_ENVIRONMENT_CONNECT_CONCURRENCY =
  PHONE_SAVED_ENVIRONMENT_CONNECT_CONCURRENCY;

export interface MobileEnvironmentDriverDeps extends Pick<
  PhoneEnvironmentDriverDeps,
  | "admitPrimaryConnection"
  | "catalog"
  | "remoteApi"
  | "sessionHints"
  | "threadDetailEventScheduling"
> {
  readonly stateSink?: EnvironmentStateSink;
  readonly subscribeResume?: PhoneEnvironmentDriverDeps["subscribeResume"];
  readonly subscribeNetworkChange?: PhoneEnvironmentDriverDeps["subscribeNetworkChange"];
  /** Test seam: replaces the connect that opens a live socket. */
  readonly connectSavedEnvironment?: (
    record: SavedEnvironmentRecord,
    isCancelled: () => boolean,
  ) => Promise<EnvironmentConnection>;
}

/**
 * The Expo binding of the shared phone connection driver
 * (`@ryco/mobile-core/connection/environmentDriver`): this app's stores, caches,
 * sockets and lifecycle. Fully injectable so a headless test can drive it with
 * fakes.
 */
export function createMobileEnvironmentDriver(
  deps: MobileEnvironmentDriverDeps,
): MobileEnvironmentDriver {
  const { stateSink, subscribeNetworkChange, subscribeResume, ...shared } = deps;
  return createPhoneEnvironmentDriver({
    ...shared,
    subscribeResume: subscribeResume ?? subscribeAppStateResume,
    subscribeNetworkChange: subscribeNetworkChange ?? subscribeNetworkPathChange,
    createTransport: (url, handlers) => new WsTransport(url, handlers),
    createRpcClient: (transport, { resolveSocketUrl }) => {
      // Device control shares the application socket; video and live input get
      // the node's frame socket, each attempt with a fresh socket token.
      bindMobileClientVisibility();
      return createWsRpcClient(
        transport,
        createDeviceRpcClient(transport, {
          manageTransport: false,
          openFrameSource: (udid, handlers) =>
            createDeviceFrameSource({
              udid,
              handlers,
              socket: { webSocketConstructor: (url) => new WebSocket(url) },
              resolveUrl: resolveSocketUrl,
            }),
        }),
      );
    },
    // Every projection write marks its environment dirty for the debounced
    // snapshot-cache capture (a no-op until persistence is initialized at app
    // bootstrap).
    createStateSink: (hooks) =>
      stateSink ??
      createMobileEnvironmentStateSink({
        ...hooks,
        onEnvironmentProjectionChanged: markEnvironmentSnapshotDirty,
      }),
    markPromotedDraftThread: markPromotedDraftThreadByRef,
    workspaceCaches: {
      invalidateCheckout: invalidateProjectFilesForCheckout,
      invalidateCheckpointDiffs: invalidateCheckpointDiffChanges,
    },
    applyTerminalEvent: applyMobileTerminalEvent,
    readUnsentThreadWork: () => ({
      queuesByThreadKey: useMessageQueueStore.getState().queuesByThreadKey,
      draftsByThreadKey: useComposerDraftStore.getState().draftsByThreadKey,
    }),
    createPrimaryConnection: createHostedPrimaryConnectionIfLoaded,
  });
}
