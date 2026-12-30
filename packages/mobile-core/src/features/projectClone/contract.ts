import * as Schema from "effect/Schema";
import { command, defineFeature, topic } from "../../bridge/define.ts";

const Draft = { environmentId: Schema.String, remoteUrl: Schema.String };
const Text = Schema.NullOr(Schema.String);

export const projectCloneContract = defineFeature("projectClone", {
  topics: {
    /** Null parent asks the machine where new projects usually go. The URL stays in the input. */
    form: topic({
      params: Schema.Struct({ ...Draft, parent: Text }),
      state: Schema.Struct({
        title: Schema.String,
        machine: Schema.String,
        repository: Schema.String,
        hint: Schema.String,
        folder: Schema.String,
        choose: Schema.String,
        cancel: Schema.String,
        parent: Schema.String,
        destination: Text,
        canBrowse: Schema.Boolean,
        loading: Text,
        unavailable: Text,
        problem: Text,
        busy: Schema.Boolean,
        action: Schema.String,
        canStart: Schema.Boolean,
      }),
      lists: {},
    }),
  },
  commands: {
    /** Echo both paths from the form. Open the existing copy page with the returned IDs. */
    start: command({
      payload: Schema.Struct({ ...Draft, parent: Schema.String, destination: Schema.String }),
      result: Schema.Struct({
        environmentId: Schema.String,
        projectId: Schema.String,
        copyId: Schema.String,
      }),
      errors: ["failed", "tracking"],
    }),
  },
});
