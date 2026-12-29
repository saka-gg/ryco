import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

/** A chat and the path that opens it, without the app's scheme. */
const Chat = Schema.Struct({
  id: Schema.String,
  environmentId: Schema.String,
  title: Schema.String,
  path: Schema.String,
});

/**
 * What iOS may show of the workspace outside the app: the quick actions on its icon and the chats
 * Shortcuts offers to open. Titles only, and nothing once the workspace is locked.
 */
export const shortcutsContract = defineFeature("shortcuts", {
  topics: {
    outside: topic({
      params: Empty,
      state: Schema.Struct({
        /** `starting`: leave what the last run saved. `locked`: remove it. */
        status: Schema.Literals(["starting", "open", "locked"]).annotate({ identifier: "Status" }),
        /**
         * While `starting`: the machines whose saved chats may stay, or null while nobody knows. One
         * that was removed, or belonged to an account that signed out, is not among them.
         */
        machines: Schema.NullOr(Schema.Array(Schema.String)),
        /** The chat that waits for the person most; it has its title only where alerts show theirs. */
        needsYou: Schema.NullOr(
          Schema.Struct({ ...Chat.fields, reason: Schema.NullOr(Schema.String) }).annotate({
            identifier: "WaitingChat",
          }),
        ),
      }),
      lists: { chats: list(Chat.annotate({ identifier: "Chat" })) },
    }),
  },
  commands: {
    /** Whether iOS ever shows what a notification says ("Show Previews"), as far as the app knows. */
    reportPreviews: command({ payload: Schema.Struct({ shown: Schema.Boolean }), result: Empty }),
  },
});
