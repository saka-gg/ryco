import * as Schema from "effect/Schema";

import { defineFeature, Empty, list, topic } from "../../bridge/define.ts";

/** A chat and the path that opens it, without the app's scheme. */
const Chat = Schema.Struct({ id: Schema.String, title: Schema.String, path: Schema.String });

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
        /** The chat that waits for the person most. */
        needsYou: Schema.NullOr(
          Schema.Struct({ ...Chat.fields, reason: Schema.String }).annotate({
            identifier: "WaitingChat",
          }),
        ),
      }),
      lists: { chats: list(Chat.annotate({ identifier: "Chat" })) },
    }),
  },
  commands: {},
});
