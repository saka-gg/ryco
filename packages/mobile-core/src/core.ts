import * as Schema from "effect/Schema";

import { createBridgeServer, type BridgeServer } from "./bridge/server.ts";
import { createFeatures } from "./features.ts";
import type { AttachmentFilesService } from "./features/composer/attachmentFiles.ts";
import type { NativeHost } from "./host/native.ts";
import { createHostServices } from "./host/services.ts";
import { createHostAppLifecycle } from "./host/signals.ts";
import { createMobileHttpClient } from "./platform/httpClient.ts";
import { createPhoneCore } from "./runtime.ts";

/** What the host passes to `start`. */
export const CoreConfig = Schema.Struct({
  /** The Hub this build signs in to; null for a build that only pairs directly. */
  hostedAppUrl: Schema.NullOr(Schema.String),
});

const decodeConfig = Schema.decodeUnknownSync(Schema.fromJsonString(CoreConfig));

/** One 60 Hz frame. Not the display's: the core must also run while nothing is drawn. */
const FRAME_MS = 16;

export interface CoreOptions {
  readonly host: Pick<NativeHost, "callService" | "now" | "randomUUID" | "send">;
  readonly contracts: Readonly<Record<string, string>>;
  readonly validateOutput?: boolean;
  /** Picked files; no host provides them yet (see `AttachmentFilesService`). */
  readonly attachmentFiles?: AttachmentFilesService;
}

/**
 * The whole core on a host: runtime, features and bridge. `entry.ts` runs it in
 * the app; tests run it in Node, on Node's own globals, against a fake host.
 */
export function startCore(
  configJson: string,
  options: CoreOptions,
): Pick<BridgeServer, "dispose" | "receive"> {
  const { hostedAppUrl } = decodeConfig(configJson);
  const { host } = options;
  const { services, settle } = createHostServices(host.callService);
  const { lifecycle, receive: receiveSignal } = createHostAppLifecycle();
  const scheduleFrame = (callback: () => void) => {
    setTimeout(callback, FRAME_MS);
  };

  const core = createPhoneCore({
    config: { clientMode: "standard", ...(hostedAppUrl === null ? {} : { hostedAppUrl }) },
    httpClient: createMobileHttpClient(() => null),
    socket: {
      webSocketConstructor: (url, protocols) => {
        const { WebSocket: Socket } = globalThis as unknown as {
          readonly WebSocket: new (url: string, protocols?: unknown) => unknown;
        };
        return new Socket(url, typeof protocols === "object" ? [...protocols] : protocols);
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
    frameScheduler: { scheduleFrame },
    now: host.now,
    randomUUID: () => host.randomUUID(),
    ...(options.attachmentFiles === undefined ? {} : { attachmentFiles: options.attachmentFiles }),
  });

  const server = createBridgeServer({
    features: createFeatures(core),
    send: host.send,
    scheduleFrame,
    onSignal: receiveSignal,
    onServiceReply: settle,
    epoch: host.randomUUID(),
    contracts: options.contracts,
    logError: (message, error) => console.error(message, error),
    ...(options.validateOutput === undefined ? {} : { validateOutput: options.validateOutput }),
  });
  server.start();
  const stop = core.start();
  return {
    receive: server.receive,
    dispose: () => {
      server.dispose();
      stop();
    },
  };
}
