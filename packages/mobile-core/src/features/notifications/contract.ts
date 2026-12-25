import * as Schema from "effect/Schema";

import { command, defineFeature, Empty } from "../../bridge/define.ts";

const Chat = Schema.Struct({
  environmentId: Schema.String,
  threadId: Schema.String,
}).annotate({ identifier: "Chat" });

/** What the notification says of the chat it is about; the parts its sender left out are null. */
const Subject = {
  environmentId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
};

export const notificationsContract = defineFeature("notifications", {
  topics: {},
  commands: {
    /** The chat in front, or null. Its notifications stay quiet. */
    showChat: command({
      payload: Schema.Struct({ chat: Schema.NullOr(Chat) }),
      result: Empty,
    }),
    /** Whether a notification that arrives while the app is in front shows. */
    presentation: command({
      payload: Schema.Struct({
        ...Subject,
        /** It came through APNs; the app posts the others itself. */
        remote: Schema.Boolean,
      }),
      result: Schema.Struct({ shows: Schema.Boolean }),
    }),
    /**
     * A person tapped a notification or one of its buttons. Only this starts an action, never a
     * link. The core carries it out when the chat is ready for it.
     */
    respond: command({
      payload: Schema.Struct({
        ...Subject,
        /**
         * Names the response, so that it counts once. A chat's alerts reuse one identifier: it
         * takes the notification's delivery date too.
         */
        responseId: Schema.String,
        /** The button, or null for a tap on the notification itself. */
        actionId: Schema.NullOr(Schema.String),
        text: Schema.NullOr(Schema.String),
        turnId: Schema.NullOr(Schema.String),
        requestId: Schema.NullOr(Schema.String),
        /** What stood on it: nothing is approved that was not shown in full. */
        shown: Schema.Struct({
          title: Schema.String,
          body: Schema.String,
          /** iOS shows the text also while the phone is locked ("Show Previews: Always"). */
          previewsAlways: Schema.Boolean,
        }).annotate({ identifier: "ShownText" }),
      }),
      result: Schema.Struct({
        /** The app link to open; null when the notification names no chat. */
        link: Schema.NullOr(Schema.String),
      }),
    }),
  },
});
