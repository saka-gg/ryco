import * as Schema from "effect/Schema";

import { command, defineFeature, Empty } from "../../bridge/define.ts";

export const diagnosticsContract = defineFeature("diagnostics", {
  topics: {},
  commands: {
    /** What happened to the connections since the start: no address, name, id or token in it. */
    readConnectionLog: command({
      payload: Empty,
      result: Schema.Struct({ text: Schema.String }),
    }),
  },
});
