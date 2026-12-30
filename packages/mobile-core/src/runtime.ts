import {
  createDeviceFrameSource,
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
import { createNodeBrowserFrameSource } from "@ryco/client-runtime/connection/nodeBrowserFrameSource";
import {
  createDeviceRpcClient,
  createWsRpcClient,
  seedWsConnectionOnlineStatus,
  WsTransport,
  type WsRpcClient,
} from "@ryco/client-runtime/rpc";
import { configureThreadsRuntime } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId } from "@ryco/contracts";

import {
  createEnvironmentActions,
  type EnvironmentActions,
  type PhoneConnectionRegistry,
} from "./connection/environmentActions.ts";
import { createPhoneEnvironmentDriver } from "./connection/environmentDriver.ts";
import { createPhoneEnvironmentStateSink } from "./connection/environmentStateSink.ts";
import { createSavedEnvironmentKV } from "./connection/savedEnvironmentKv.ts";
import { createSavedSessionHints } from "./connection/savedSessionHints.ts";
import type { HubDevice } from "./host/hubDevice.ts";
import type { NotificationDevice } from "./host/notificationDevice.ts";
import type { WidgetDevice } from "./host/widgetDevice.ts";
import { createPhoneHub, type PhoneHub } from "./hostedHub/phoneHub.ts";
import type { AttachmentFilesService } from "./features/composer/attachmentFiles.ts";
import { createComposer, type Composer } from "./features/composer/composer.ts";
import {
  createDeviceThreadPinStore,
  type DeviceThreadPinStore,
} from "./features/chats/model/threadPinStore.ts";
import { createGroupChoices, type GroupChoices } from "./features/chats/model/groupChoices.ts";
import { createSnoozeWokeSeenStore } from "./features/chats/model/snoozeWokeSeen.ts";
import { createCheckoutChanges, type CheckoutChanges } from "./features/files/checkoutChanges.ts";
import { createPhoneMoves, type PhoneMoves } from "./features/continueElsewhere/phoneMoves.ts";
import { createNewTaskLaunches, type NewTaskLaunches } from "./features/newTask/launches.ts";
import { createProjectNotes, type ProjectNotes } from "./features/notes/projectNotes.ts";
import { startPhoneNodeDirectory } from "./features/projectCopy/nodeDirectory.ts";
import { createCopyNodes, type CopyNodes } from "./features/projectCopy/copies.ts";
import { createPhoneCopies, type PhoneCopies } from "./features/projectCopy/phoneCopies.ts";
import { resolveAppPairingTarget } from "./features/connection/model/pairingTarget.ts";
import { createPhoneTasks, type PhoneTasks } from "./features/tasks/service.ts";
import { createPullRequests, type PullRequests } from "./features/pullRequests/pullRequests.ts";
import { createPhoneSettings, type PhoneSettings } from "./features/settings/phoneSettings.ts";
import { createTerminals, type Terminals } from "./features/terminal/terminals.ts";
import { createSavedContent, type SavedContent } from "./persistence/savedContent.ts";
import { catalogReviewAccess } from "./persistence/savedReviewAccess.ts";
import { createSnapshotDb, type SnapshotDbHandle } from "./persistence/snapshotDb.ts";
import { createMobileEndpoint } from "./platform/endpoint.ts";
import type { RemoteFrameSink } from "./remoteScreens/remoteFrames.ts";
import { hubPlane, installHubPlane } from "./platform/hubHost.ts";
import { createPreferencesStore, type PreferencesStore } from "./preferences/preferences.ts";

/** The platform services the runtime is built on (`@ryco/client-runtime/platform`). */
export interface CorePlatform {
  readonly config: ClientRuntimeConfigService;
  readonly httpClient: HttpClientService;
  readonly socket: SocketService;
  readonly appLifecycle: AppLifecycleService;
  readonly kv: KVService;
  readonly secretKV: SecretKVService;
  /** The crashes this device keeps, as `diagnostics/fatalErrorRecorder.ts` writes them. */
  readonly crashLog: {
    readonly read: () => Promise<string | null>;
    readonly write: (text: string | null) => Promise<void>;
  };
  /** The database of what the machines answered (`persistence/snapshotDb.ts`). */
  readonly openClientCache: () => Promise<SnapshotDbHandle>;
  readonly frameScheduler: FrameSchedulerService;
  readonly now: () => number;
  /** What the Hub plane needs of the device beyond the services above. */
  readonly hub: HubDevice;
  readonly randomUUID: () => string;
  readonly attachmentFiles: AttachmentFilesService;
  readonly notifications: NotificationDevice;
  readonly widgets: WidgetDevice;
  /** Where the pictures of remote screens go (`remoteScreens/remoteFrames.ts`). */
  readonly remoteFrames: RemoteFrameSink;
}

/** What every feature builds on. A feature reads the shared stores beside it. */
export interface PhoneCore {
  readonly platform: CorePlatform;
  readonly registry: PhoneConnectionRegistry;
  readonly environmentActions: EnvironmentActions;
  readonly hub: PhoneHub;
  /** The one store of them: a second would write over the first's changes. */
  readonly preferences: PreferencesStore;
  readonly savedContent: SavedContent;
  /** What the settings screens change beside the preferences, and what runs because of it. */
  readonly settings: PhoneSettings;
  /** The chats pinned on this phone. */
  readonly threadPins: DeviceThreadPinStore;
  /** Which work groups are open on this phone. */
  readonly groupChoices: GroupChoices;
  /** When this phone last saw each chat that woke from snooze. */
  readonly wokeSeen: ReturnType<typeof createSnoozeWokeSeenStore>;
  /** Drafts, sends and the offline outbox, for every chat. */
  readonly composer: Composer;
  /** The person's own tasks on their machines. */
  readonly tasks: PhoneTasks;
  /** The tasks this phone sent, and those it keeps for a machine that is away. */
  readonly newTaskLaunches: NewTaskLaunches;
  /** What the hosts said of pull requests, and the reviews being written here. */
  readonly pullRequests: PullRequests;
  /** The folders whose files a turn changed. */
  readonly checkoutChanges: CheckoutChanges;
  /** The projects' notes, and what was typed in them and is not saved yet. */
  readonly notes: ProjectNotes;
  /** Holds two machines while work goes from one to the other. */
  readonly copyNodes: CopyNodes;
  /** The projects on their way to another machine. */
  readonly copies: PhoneCopies;
  /** The chats on their way to another machine. */
  readonly moves: PhoneMoves;
  /** The shells of every chat, and the output of those shown lately. In memory only. */
  readonly terminals: Terminals;
  /** Starts connecting every saved machine once the saved records have loaded, and the Hub. */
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
    isHostedHubMode: () => platform.config.clientMode === "hosted-hub",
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

  const checkoutChanges = createCheckoutChanges();
  const terminals = createTerminals();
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
    createRpcClient: (transport, { resolveSocketUrl }) => {
      // Calls share the application socket; pictures and live input get sockets of their own,
      // each attempt with a fresh token.
      const { socket } = platform;
      const openBrowserFrames: NonNullable<WsRpcClient["nodeBrowser"]["openFrameSource"]> = (
        request,
        handlers,
      ) =>
        createNodeBrowserFrameSource({ request, handlers, socket, resolveUrl: resolveSocketUrl });
      return createWsRpcClient(
        transport,
        createDeviceRpcClient(transport, {
          manageTransport: false,
          openFrameSource: (udid, handlers) =>
            createDeviceFrameSource({ udid, handlers, socket, resolveUrl: resolveSocketUrl }),
        }),
        {
          openNodeBrowserFrameSource: openBrowserFrames,
          openHandoffFrameSource: openBrowserFrames,
        },
      );
    },
    createStateSink: (hooks) =>
      createPhoneEnvironmentStateSink({
        ...hooks,
        clearThreadDraft: (ref) => composer.forgetChat(ref),
        onThreadRemoved: (ref) => {
          composer.forgetChat(ref);
          terminals.forgetThread(ref);
        },
        onThreadArchived: terminals.forgetThread,
        clearTerminalState: terminals.forgetThread,
        reconcileSnapshotDerivedState: terminals.reconcile,
        onEnvironmentProjectionChanged: (environmentId) => savedContent.markChanged(environmentId),
      }),
    // The features below own these stores once they exist in this app.
    markPromotedDraftThread: () => undefined,
    // Review drops its turn diffs itself, as each open chat's checkpoints move (review/source.ts).
    workspaceCaches: {
      invalidateCheckout: checkoutChanges.notify,
      invalidateCheckpointDiffs: () => undefined,
    },
    applyTerminalEvent: terminals.applyEvent,
    readUnsentThreadWork: () => composer.unsentWork(),
  });
  const registry: PhoneConnectionRegistry = { catalog, remoteApi, driver };
  const db = createSnapshotDb(platform.openClientCache);
  const hub = createPhoneHub(platform, registry, db, (environmentId) =>
    forgetEnvironment(environmentId),
  );
  // A machine reached through the Hub sends its terminals' events on the Hub's own plane.
  installHubPlane({ ...hubPlane(), applyTerminalEvent: terminals.applyEvent });
  const preferences = createPreferencesStore(platform.kv);
  preferences.hydratePreferences();
  const groupChoices = createGroupChoices(platform.kv);
  const threadPins = createDeviceThreadPinStore(platform.kv);
  const wokeSeen = createSnoozeWokeSeenStore(platform.kv);
  const savedContent = createSavedContent({
    db,
    catalog,
    preferences,
    appLifecycle,
    firstScreen: () => {
      threadPins.hydrate();
      wokeSeen.hydrate();
      return [preferences.whenPreferencesHydrated(), groupChoices.ready];
    },
    reviewAccess: catalogReviewAccess(catalog, createSavedSessionHints(platform.kv)),
  });
  const settings = createPhoneSettings({ platform, registry, hub, preferences });
  const composer = createComposer({ platform, registry, hub, preferences, settings });
  const pullRequests = createPullRequests({ kv: platform.kv, registry });
  const notes = createProjectNotes({
    kv: platform.kv,
    appLifecycle,
    apis: composer.services.apis,
    environments: composer.services.environments,
  });
  const copyNodes = createCopyNodes({ platform, registry, hub, apis: composer.services.apis });
  const copies = createPhoneCopies({ platform, apis: composer.services.apis, copyNodes });
  const moves = createPhoneMoves({ platform, registry, composer, threadPins, copyNodes });
  const tasks = createPhoneTasks({
    platform,
    registry,
    hub,
    preferences,
    db,
    composer,
    settings,
  });
  const newTaskLaunches = createNewTaskLaunches({
    kv: platform.kv,
    composer,
    tasks: tasks.chatStart,
  });
  /** Everything this phone holds of a machine beside the live stores. */
  const forgetEnvironment = (environmentId: EnvironmentId) => {
    savedContent.forgetEnvironment(environmentId);
    composer.forgetEnvironment(environmentId);
    newTaskLaunches.forgetEnvironment(environmentId);
    tasks.forgetEnvironment(environmentId);
    pullRequests.forgetEnvironment(environmentId);
    notes.forgetEnvironment(environmentId);
    moves.forgetEnvironment(environmentId);
    copies.forgetEnvironment(environmentId);
    terminals.forgetEnvironment(environmentId);
  };

  return {
    platform,
    registry,
    preferences,
    savedContent,
    settings,
    threadPins,
    groupChoices,
    wokeSeen,
    composer,
    tasks,
    newTaskLaunches,
    pullRequests,
    checkoutChanges,
    notes,
    copyNodes,
    copies,
    moves,
    terminals,
    environmentActions: createEnvironmentActions({
      registry,
      resolvePairingTarget: (input) => resolveAppPairingTarget(input, origin),
      trustStore: {
        // Loaded with the relay's encryption, which a phone that only pairs directly never runs.
        forgetEnvironment: async (environmentId) =>
          await (
            await import("./platform/e2eeTrustStore.ts")
          ).mobileE2eeTrustStore.forgetEnvironment(environmentId),
      },
      purgeEnvironmentContent: forgetEnvironment,
      // Another credential for the same machine can be somebody else's.
      purgeSavedReviewCopies: savedContent.forgetReviews,
    }),
    hub,
    start: () => {
      seedWsConnectionOnlineStatus(appLifecycle);
      const stops = [
        savedContent.start(),
        groupChoices.start(),
        composer.start(),
        tasks.start(),
        newTaskLaunches.run(),
        pullRequests.start(),
        notes.start(),
        copies.start(),
        startPhoneNodeDirectory({
          catalog: copyNodes.catalog,
          supervisor: registry.driver.supervisor,
          readApi: composer.services.apis.read,
        }),
        settings.start(),
        on("foreground", preferences.retryStoredRead),
        on("online", () => seedWsConnectionOnlineStatus(appLifecycle)),
        on("offline", () => seedWsConnectionOnlineStatus(appLifecycle)),
        hub.start(),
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
