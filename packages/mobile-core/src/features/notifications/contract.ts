import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";
import { ALERT_OPTIONS } from "./settings.ts";

const OptionId = Schema.Literals(ALERT_OPTIONS).annotate({ identifier: "OptionId" });

const Chat = Schema.Struct({
  environmentId: Schema.String,
  threadId: Schema.String,
}).annotate({ identifier: "Chat" });

const SettingsSection = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  rows: Schema.Array(
    Schema.Struct({
      id: OptionId,
      title: Schema.String,
      detail: Schema.NullOr(Schema.String),
      isOn: Schema.Boolean,
      /** One that is off for a reason `detail` names cannot be turned on. */
      enabled: Schema.Boolean,
    }).annotate({ identifier: "SettingsRow" }),
  ),
}).annotate({ identifier: "SettingsSection" });

/** What the notification says of the chat it is about; the parts its sender left out are null. */
const Subject = {
  environmentId: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(Schema.String),
};

export const notificationsContract = defineFeature("notifications", {
  topics: {
    /** What alerts this phone. Every row is a switch: `setOption`. */
    settings: topic({
      params: Empty,
      state: Schema.Struct({
        /** The button to the system's settings while notifications are off there; else null. */
        openSettingsLabel: Schema.NullOr(Schema.String),
      }),
      lists: { sections: list(SettingsSection) },
    }),
  },
  commands: {
    /** Asks for the system's permission first where the option needs it. */
    setOption: command({
      payload: Schema.Struct({ id: OptionId, isOn: Schema.Boolean }),
      result: Empty,
    }),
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
