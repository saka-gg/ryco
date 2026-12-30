import * as Schema from "effect/Schema";
import { defineFeature, topic } from "../../bridge/define.ts";

const Tab = Schema.Struct({
  value: Schema.Literals(["issues", "actions", "jira"]).annotate({ identifier: "Destination" }),
  label: Schema.String,
}).annotate({ identifier: "Tab" });

export const projectExplorerContract = defineFeature("projectExplorer", {
  topics: {
    page: topic({
      params: Schema.Struct({ environmentId: Schema.String, projectId: Schema.String }),
      state: Schema.Struct({
        title: Schema.String,
        action: Schema.String,
        tabs: Schema.Array(Tab),
        problem: Schema.NullOr(Schema.String),
        retry: Schema.String,
        taskHint: Schema.String,
      }),
      lists: {},
    }),
  },
  commands: {},
});
