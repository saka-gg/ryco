import * as Schema from "effect/Schema";

import { createBridgeServer, type BridgeServer } from "./bridge/server.ts";
import { wireDecoder } from "./bridge/unreadable.ts";
import { watchSocket, type WatchedSocket } from "./diagnostics/connectionLog.ts";
import { watchConnections } from "./diagnostics/watchConnections.ts";
import { createFeatures } from "./features.ts";
import { notificationService } from "./features/notifications/service.ts";
import { widgetService } from "./features/widgets/service.ts";
import { createHubDevice } from "./host/hubDevice.ts";
import { createHostClientCache } from "./host/clientCache.ts";
import { createHostAttachmentFiles } from "./host/attachmentFiles.ts";
import type { NativeHost } from "./host/native.ts";
import { createNotificationDevice } from "./host/notificationDevice.ts";
import { createHostServices } from "./host/services.ts";
import { createHostAppLifecycle } from "./host/signals.ts";
import { createWidgetDevice } from "./host/widgetDevice.ts";
import { createMobileHttpClient } from "./platform/httpClient.ts";
import type { InflateRaw } from "./platform/hubHost.ts";
import { createPhoneCore } from "./runtime.ts";

/** What the host passes to `start`. */
export const CoreConfig = Schema.Struct({
  /** The hosted web app, whose pairing links this build opens; null without one. */
  hostedAppUrl: Schema.NullOr(Schema.String),
  /** The Hub this build signs in to; null for a build that only pairs directly. */
  hub: Schema.NullOr(
    Schema.Struct({
      /** The Hub's public origin and nothing more. */
      baseUrl: Schema.String,
      /** The Hub's passkey relying party. */
      relyingParty: Schema.String,
    }),
  ),
  /** Which of the app's builds this is: it decides the sign-in callback's scheme. */
  variant: Schema.Literals(["development", "preview", "production"]),
  appVersion: Schema.String,
  /** Which build of that version this is; null for one that does not say. */
  buildNumber: Schema.NullOr(Schema.String),
  /** The name the Hub's consent page shows for this device. */
  deviceLabel: Schema.String,
  /** The push this build is signed for; null for a build that can receive none. */
  push: Schema.NullOr(
    Schema.Struct({
      /** The bundle id. */
      topic: Schema.String,
      environment: Schema.Literals(["sandbox", "production"]),
    }),
  ),
});

const decodeConfig = wireDecoder(Schema.fromJsonString(CoreConfig), "The configuration");

/** One 60 Hz frame. Not the display's: the core must also run while nothing is drawn. */
const FRAME_MS = 16;

export interface CoreOptions {
  readonly host: Pick<
    NativeHost,
    "callService" | "cancelService" | "now" | "randomUUID" | "send" | "showRemoteFrame"
  >;
  /** Off the JavaScript thread; without it the core inflates relay payloads itself. */
  readonly inflateRaw?: InflateRaw;
  readonly contracts: Readonly<Record<string, string>>;
  readonly validateOutput?: boolean;
}

/**
 * The whole core on a host: runtime, features and bridge. `entry.ts` runs it in
 * the app; tests run it in Node, on Node's own globals, against a fake host.
 */
export function startCore(
  configJson: string,
  options: CoreOptions,
): Pick<BridgeServer, "dispose" | "receive"> {
  const config = decodeConfig(configJson);
  const { hostedAppUrl } = config;
  const { host } = options;
  const { services, settle } = createHostServices(host);
  const { lifecycle, receive: receiveSignal } = createHostAppLifecycle();
  const { files, reportProgress } = createHostAttachmentFiles(
    services.attachments,
    host.randomUUID,
  );
  const scheduleFrame = (callback: () => void) => {
    setTimeout(callback, FRAME_MS);
  };

  const { device: notifications, deviceTokenChanged } = createNotificationDevice(
    services,
    config.push,
  );
  const { device: widgets, receive: receiveWidgetSignal } = createWidgetDevice(services);
  const hub = createHubDevice(services, config, options.inflateRaw ?? null);
  const core = createPhoneCore({
    config: {
      clientMode: hub.build().hosted === null ? "standard" : "hosted-hub",
      ...(hostedAppUrl === null ? {} : { hostedAppUrl }),
    },
    httpClient: createMobileHttpClient(() => null),
    socket: {
      webSocketConstructor: (url, protocols) => {
        const { WebSocket: Socket } = globalThis as unknown as {
          readonly WebSocket: new (url: string, protocols?: unknown) => WatchedSocket;
        };
        return watchSocket(
          url,
          new Socket(url, typeof protocols === "object" ? [...protocols] : protocols),
        );
      },
    },
    appLifecycle: lifecycle,
    kv: {
      getItem: async (key) => (await services.storage.get({ key })).value,
      setItem: async (key, value) => void (await services.storage.set({ key, value })),
      removeItem: async (key) => void (await services.storage.remove({ key })),
    },
    secretKV: {
      get: async (key) => (await services.secrets.get({ key })).value,
      set: async (key, value) => (await services.secrets.set({ key, value })).stored,
      remove: async (key) => void (await services.secrets.remove({ key })),
    },
    crashLog: {
      read: async () => (await services["crash-log"].read({})).text,
      write: async (text) => void (await services["crash-log"].write({ text })),
    },
    openClientCache: createHostClientCache(services["client-cache"]),
    frameScheduler: { scheduleFrame },
    now: host.now,
    hub,
    randomUUID: () => host.randomUUID(),
    attachmentFiles: files,
    notifications,
    widgets,
    remoteFrames: { show: host.showRemoteFrame },
  });

  const server = createBridgeServer({
    features: createFeatures(core),
    send: host.send,
    scheduleFrame,
    onSignal: (name, payload) => {
      if (name === "upload-progress") reportProgress(payload);
      else if (name === "device-token-changed") deviceTokenChanged();
      else if (!receiveWidgetSignal(name, payload)) receiveSignal(name, payload);
    },
    onServiceReply: settle,
    epoch: host.randomUUID(),
    contracts: options.contracts,
    logError: (message, error) => console.error(message, error),
    ...(options.validateOutput === undefined ? {} : { validateOutput: options.validateOutput }),
  });
  server.start();
  const stops = [
    watchConnections(core),
    core.start(),
    notificationService(core).start(),
    widgetService(core).start(),
  ];
  return {
    receive: server.receive,
    dispose: () => {
      server.dispose();
      for (const stop of stops) stop();
    },
  };
}
