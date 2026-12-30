import * as Schema from "effect/Schema";

import { defineFeature, list, topic } from "../../bridge/define.ts";

const Action = Schema.Literals([
  "new-task",
  "search",
  "back",
  "chat",
  "files",
  "terminal",
  "review",
]).annotate({ identifier: "Action" });

const Chat = Schema.Struct({ environmentId: Schema.String, threadId: Schema.String }).annotate({
  identifier: "Chat",
});

const Shortcut = Schema.Struct({
  id: Schema.String,
  /** The key pressed together with Command. */
  key: Schema.String,
  /** Shift as well. */
  shift: Schema.Boolean,
  /** What iOS lists while Command is held. */
  title: Schema.String,
  action: Action,
  /** The chat's place in the list, from 0; only for `chat`. */
  position: Schema.NullOr(Schema.Int),
}).annotate({ identifier: "KeyCommand" });

export const keyboardContract = defineFeature("keyboard", {
  topics: {
    /** What a hardware keyboard can do where the app is. */
    shortcuts: topic({
      params: Schema.Struct({
        /** The tab, by `model/mainTabs.ts`. */
        tab: Schema.String,
        /** The screen beneath any sheet, by `model/routeTable.ts`; null for the tab's first one. */
        screen: Schema.NullOr(Schema.String),
        /** The same for the screen in front, sheets included. */
        front: Schema.NullOr(Schema.String),
        /** A sheet covers the tab. */
        inSheet: Schema.Boolean,
        /** The chat in front; its files, terminal and changes are opened from its own screen only. */
        chat: Schema.NullOr(Chat),
      }),
      state: Schema.Struct({}),
      lists: { shortcuts: list(Shortcut) },
    }),
  },
  commands: {},
});
