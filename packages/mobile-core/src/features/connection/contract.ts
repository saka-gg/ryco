import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";
import { CONNECTION_DISPLAY_STATES } from "./model/connectionRows.ts";

/** One paired machine and how its connection stands. */
const Machine = Schema.Struct({
  /** The machine's environment id. */
  id: Schema.String,
  label: Schema.String,
  /** Host and port, for telling two machines with one name apart. */
  address: Schema.String,
  status: Schema.Literals(CONNECTION_DISPLAY_STATES),
  statusLabel: Schema.String,
  /** One plain sentence on why it is not connected. */
  statusDetail: Schema.NullOr(Schema.String),
  /** The machine turned this phone's credential down; pairing again fixes it. */
  needsPairing: Schema.Boolean,
  switchedOff: Schema.Boolean,
  /** What this phone may do there; null until the machine has said. */
  role: Schema.NullOr(Schema.Literals(["client", "owner"])),
}).annotate({ identifier: "Machine" });

const MachineReference = Schema.Struct({ environmentId: Schema.String });

export const connectionContract = defineFeature("connection", {
  topics: {
    /** The paired machines and whether the app has any. */
    status: topic({
      params: Empty,
      state: Schema.Struct({
        /** `starting` until the saved machines have been read. */
        phase: Schema.Literals(["starting", "no-machines", "ready"]).annotate({
          identifier: "Phase",
        }),
        online: Schema.Boolean,
      }),
      lists: { machines: list(Machine) },
    }),
  },
  commands: {
    /**
     * Pairs a machine directly from its pairing link (or the text of its QR
     * code) and connects it. Cancelling stops the wait, not a pairing the
     * machine already granted.
     */
    pair: command({
      payload: Schema.Struct({
        link: Schema.String,
        /** Empty keeps the machine's own name. */
        label: Schema.String,
      }),
      result: Schema.Struct({ environmentId: Schema.String, label: Schema.String }),
      errors: ["invalid-link", "unreachable", "timed-out", "refused", "failed", "not-stored"],
    }),
    /** Drops the machine's connection and makes a new one. */
    reconnect: command({
      payload: MachineReference,
      result: Empty,
      errors: ["unreachable", "timed-out", "refused", "failed"],
    }),
    /** Forgets the machine: its credential, its saved record and its chats on this phone. */
    remove: command({ payload: MachineReference, result: Empty }),
  },
});
