import * as Schema from "effect/Schema";
import type { AppLifecycleService } from "@ryco/client-runtime/platform";

import { Empty, type WireSchema } from "../bridge/define.ts";
import { wireDecoder } from "../bridge/unreadable.ts";
import { connectionLog } from "../diagnostics/connectionLog.ts";
import { createPhoneLifecycle } from "../platform/phoneLifecycle.ts";
import { WIDGET_SIGNALS } from "./widgetDevice.ts";

/** What the host tells the core without being asked. */
export const HOST_SIGNALS = {
  "app-phase": Schema.Struct({
    phase: Schema.Literals(["active", "inactive", "background"]).annotate({
      identifier: "AppPhase",
    }),
  }),
  "network-path": Schema.Struct({
    online: Schema.Boolean,
    /** Tells two networks apart; null while offline or when the system does not say. */
    path: Schema.NullOr(
      Schema.Literals(["wifi", "cellular", "wired", "other"]).annotate({
        identifier: "NetworkPathKind",
      }),
    ),
  }),
  "upload-progress": Schema.Struct({
    uploadId: Schema.String,
    /** 0 to 1. */
    progress: Schema.Number,
  }),
  /** APNs gave the app another device token than the one it last answered with. */
  "device-token-changed": Empty,
  ...WIDGET_SIGNALS,
} as const satisfies Readonly<Record<string, WireSchema>>;

const readAppPhase = wireDecoder(HOST_SIGNALS["app-phase"], "The signal app-phase");
const readNetworkPath = wireDecoder(HOST_SIGNALS["network-path"], "The signal network-path");

/** `AppLifecycleService` from the host's signals. */
export function createHostAppLifecycle(): {
  readonly lifecycle: AppLifecycleService;
  readonly receive: (name: string, payload: unknown) => void;
} {
  const lifecycle = createPhoneLifecycle();
  return {
    lifecycle,
    receive: (name, payload) => {
      switch (name) {
        case "app-phase": {
          const { phase } = readAppPhase(payload);
          connectionLog.note("phase", { phase });
          lifecycle.reportPhase(phase);
          return;
        }
        case "network-path": {
          const network = readNetworkPath(payload);
          connectionLog.note("network", network);
          lifecycle.reportNetwork(network);
          return;
        }
        default:
          throw new Error(`Unknown host signal ${name}.`);
      }
    },
  };
}
