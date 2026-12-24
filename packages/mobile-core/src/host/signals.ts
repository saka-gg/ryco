import * as Schema from "effect/Schema";
import type { AppLifecycleService } from "@ryco/client-runtime/platform";

import type { WireSchema } from "../bridge/define.ts";
import { createPhoneLifecycle } from "../platform/phoneLifecycle.ts";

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
} as const satisfies Readonly<Record<string, WireSchema>>;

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
        case "app-phase":
          lifecycle.reportPhase(Schema.decodeUnknownSync(HOST_SIGNALS["app-phase"])(payload).phase);
          return;
        case "network-path":
          lifecycle.reportNetwork(Schema.decodeUnknownSync(HOST_SIGNALS["network-path"])(payload));
          return;
        default:
          throw new Error(`Unknown host signal ${name}.`);
      }
    },
  };
}
