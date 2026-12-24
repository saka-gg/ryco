import * as Schema from "effect/Schema";

import { defineFeature, Empty, topic } from "../../bridge/define.ts";

export const accessContract = defineFeature("access", {
  topics: {
    /** Whether this phone may enter the workspace: the one decision the app's root view follows. */
    gate: topic({
      params: Empty,
      state: Schema.Struct({
        /** `hydrating` until what this phone has saved was read; `locked` shows the first run. */
        status: Schema.Literals(["hydrating", "locked", "unlocked"]).annotate({
          identifier: "Status",
        }),
      }),
      lists: {},
    }),
  },
  commands: {},
});
