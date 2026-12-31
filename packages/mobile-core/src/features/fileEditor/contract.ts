import * as Schema from "effect/Schema";
import { command, defineFeature, Empty, topic } from "../../bridge/define.ts";
import { FilesScope } from "../files/contract.ts";

const Ref = { ...FilesScope, path: Schema.String, editorId: Schema.String };
const Text = Schema.NullOr(Schema.String);
const Draft = Schema.Struct({
  ...Ref,
  revision: Schema.String,
  sequence: Schema.Int,
  draft: Schema.String,
});
const Discard = Schema.Struct({
  token: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  discard: Schema.String,
  keep: Schema.String,
}).annotate({ identifier: "Discard" });

export const fileEditorContract = defineFeature("fileEditor", {
  topics: {
    /** One stable ID per editor presentation. Never replace local input with an older sequence. */
    page: topic({
      params: Schema.Struct(Ref),
      state: Schema.Struct({
        title: Schema.String,
        revision: Text,
        sequence: Schema.Int,
        draft: Text,
        dirty: Schema.Boolean,
        lines: Text,
        loading: Schema.Boolean,
        saving: Schema.Boolean,
        canSave: Schema.Boolean,
        problem: Text,
        error: Text,
        conflict: Text,
        latest: Text,
        discard: Schema.NullOr(Discard),
        save: Schema.String,
        saveLabel: Schema.String,
        copy: Schema.String,
        compare: Text,
        reload: Text,
        retry: Text,
        status: Text,
      }),
      lists: {},
    }),
  },
  commands: {
    /** Sequence increases with typing. The save also carries the most recent text and sequence. */
    edit: command({ payload: Draft, result: Empty, errors: ["failed"] }),
    save: command({
      payload: Draft,
      result: Schema.Struct({ saved: Schema.Boolean, dirty: Schema.Boolean }),
      errors: ["failed"],
    }),
    /** Compare against the machine without replacing the input. */
    refresh: command({ payload: Schema.Struct(Ref), result: Empty, errors: ["failed"] }),
    /** Echo the discard token when dirty. Fresh edits invalidate it, even while the read runs. */
    reload: command({
      payload: Schema.Struct({ ...Ref, revision: Schema.String, confirmToken: Text }),
      result: Empty,
      errors: ["failed"],
    }),
  },
});
