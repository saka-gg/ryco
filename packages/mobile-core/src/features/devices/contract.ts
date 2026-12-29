import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Text = Schema.NullOr(Schema.String);

const Chat = { environmentId: Schema.String, threadId: Schema.String };

const Symbol = Schema.Literals(["iphone", "ipad"]).annotate({ identifier: "Symbol" });

const AttachedDevice = Schema.Struct({
  /** The device's udid. */
  id: Schema.String,
  name: Schema.String,
  /** "iOS 26.0 · Agent's device". */
  detail: Schema.String,
  symbol: Symbol,
  statusLabel: Schema.String,
  tone: Schema.Literals(["running", "busy", "stopped", "error"]).annotate({ identifier: "Tone" }),
  accessibilityLabel: Schema.String,
  /** Why it could not be attached, when it could not. */
  error: Text,
  /** An action on it is under way. */
  pending: Schema.Boolean,
  /** Install, Launch and Record act on this one, of several. */
  chosen: Schema.Boolean,
  canOpen: Schema.Boolean,
  canDetach: Schema.Boolean,
  canShutDown: Schema.Boolean,
}).annotate({ identifier: "Attached" });

const DeviceRow = Schema.Struct({
  id: Schema.String,
  /** The section it stands in, from `sections`. */
  sectionId: Schema.String,
  name: Schema.String,
  detail: Schema.String,
  symbol: Symbol,
  attached: Schema.Boolean,
  pending: Schema.Boolean,
  /** What a tap does: start or attach it, or open its picture. */
  action: Schema.Literals(["pick", "open"]).annotate({ identifier: "RowAction" }),
  enabled: Schema.Boolean,
}).annotate({ identifier: "Row" });

const Notice = Schema.Struct({
  /** Nothing to read yet: a spinner with the title. */
  loading: Schema.Boolean,
  title: Schema.String,
  detail: Schema.String,
  steps: Schema.Array(
    Schema.Struct({ label: Schema.String, detail: Text }).annotate({ identifier: "SetupStep" }),
  ),
  platforms: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      tone: Schema.Literals(["ready", "warn", "off"]).annotate({ identifier: "PlatformTone" }),
      summary: Schema.String,
    }).annotate({ identifier: "Platform" }),
  ),
  action: Schema.NullOr(
    Schema.Struct({
      id: Schema.Literals(["finish-setup", "turn-on"]).annotate({ identifier: "NoticeActionId" }),
      label: Schema.String,
      enabled: Schema.Boolean,
    }).annotate({ identifier: "NoticeAction" }),
  ),
  footnote: Text,
}).annotate({ identifier: "Notice" });

const AppTools = Schema.Struct({
  title: Schema.String,
  pathLabel: Schema.String,
  pathPlaceholder: Schema.String,
  bundleLabel: Schema.String,
  bundlePlaceholder: Schema.String,
  installLabel: Schema.String,
  launchLabel: Schema.String,
  working: Schema.NullOr(
    Schema.Literals(["install", "launch"]).annotate({ identifier: "AppWork" }),
  ),
  enabled: Schema.Boolean,
  /** Installed from this sheet, newest first. */
  recent: Schema.Array(Schema.String),
  /** What the last one came to, or what was wrong with what was typed. */
  message: Text,
  failed: Schema.Boolean,
}).annotate({ identifier: "AppTools" });

const Recording = Schema.Struct({
  title: Schema.String,
  name: Schema.String,
  text: Schema.String,
  recording: Schema.Boolean,
  actionLabel: Schema.String,
  enabled: Schema.Boolean,
  error: Text,
}).annotate({ identifier: "Recording" });

const BootLimit = Schema.Struct({
  title: Schema.String,
  text: Schema.String,
  candidates: Schema.Array(
    Schema.Struct({ udid: Schema.String, label: Schema.String }).annotate({
      identifier: "BootCandidate",
    }),
  ),
  cancelLabel: Schema.String,
}).annotate({ identifier: "BootLimit" });

const SheetState = Schema.Struct({
  title: Schema.String,
  /** "Starting iPhone 17 Pro… this can take a minute." */
  starting: Text,
  agentLine: Text,
  /** What went wrong with the last action, or with reading the list. */
  failure: Text,
  /** Stands in place of everything below. */
  notice: Schema.NullOr(Notice),
  attachedTitle: Schema.String,
  openLabel: Schema.String,
  detachLabel: Schema.String,
  shutDownLabel: Schema.String,
  refreshLabel: Schema.String,
  /** An action is under way; the others wait. */
  busy: Schema.Boolean,
  bootLimit: Schema.NullOr(BootLimit),
  apps: Schema.NullOr(AppTools),
  recording: Schema.NullOr(Recording),
  sections: Schema.Array(
    Schema.Struct({ id: Schema.String, title: Schema.String }).annotate({ identifier: "Section" }),
  ),
  empty: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      detail: Schema.String,
      actionLabel: Schema.String,
    }).annotate({ identifier: "Empty" }),
  ),
  footnote: Text,
});

const Viewer = { streamId: Schema.String };

const ViewerButton = Schema.Struct({
  id: Schema.Literals(["home", "back", "recents", "rotate"]).annotate({ identifier: "ButtonId" }),
  label: Schema.String,
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "ViewerButton" });

const ViewerState = Schema.Struct({
  name: Schema.String,
  /** "Agent is using it", "Watching only", what went wrong: one line under the name. */
  status: Text,
  statusFailed: Schema.Boolean,
  screenLabel: Schema.String,
  /** Stands in place of the picture, or over the last one while it is `busy`. */
  cover: Schema.NullOr(
    Schema.Struct({
      busy: Schema.Boolean,
      title: Schema.String,
      detail: Text,
      /** Leads to the list of devices. */
      chooseLabel: Text,
    }).annotate({ identifier: "ViewerCover" }),
  ),
  /** Clockwise degrees the picture is turned by. */
  rotation: Schema.Int,
  /** Width over height of the unturned picture, before the first one says it itself. */
  aspect: Schema.NullOr(Schema.Number),
  /** The device it is about. Another one ends what the reader was typing or dragging. */
  udid: Text,
  /** Touches and typing reach the device. */
  canDrive: Schema.Boolean,
  buttons: Schema.Array(ViewerButton),
  /** The devices that run, when there are several to watch. */
  choices: Schema.Array(
    Schema.Struct({
      udid: Schema.String,
      label: Schema.String,
      accessibilityLabel: Schema.String,
      selected: Schema.Boolean,
    }).annotate({ identifier: "ViewerChoice" }),
  ),
  labels: Schema.Struct({
    done: Schema.String,
    keyboard: Schema.String,
    typing: Schema.String,
    tab: Schema.String,
    fit: Schema.String,
  }).annotate({ identifier: "ViewerLabels" }),
});

/** A machine's simulators and emulators, for one chat: the list, and one of them live. */
export const devicesContract = defineFeature("devices", {
  topics: {
    /** The device a chat has attached, for the button above its composer. */
    pill: topic({
      params: Schema.Struct(Chat),
      state: Schema.Struct({
        pill: Schema.NullOr(
          Schema.Struct({
            name: Schema.String,
            detail: Schema.String,
            accessibilityLabel: Schema.String,
          }).annotate({ identifier: "PillContent" }),
        ),
      }),
      lists: {},
    }),
    sheet: topic({
      params: Schema.Struct(Chat),
      state: SheetState,
      lists: { attached: list(AttachedDevice), devices: list(DeviceRow) },
    }),
    /**
     * The device a chat's agent uses, live. The pictures go to the view that made up `streamId`
     * (`remoteScreens/remoteFrames.ts`), and only while this topic is open and the app in front.
     */
    viewer: topic({
      params: Schema.Struct({ ...Chat, ...Viewer }),
      state: ViewerState,
      lists: {},
    }),
  },
  commands: {
    /** Everything a tap in the sheet does; what comes of it shows in the topic. */
    act: command({
      payload: Schema.Struct({
        ...Chat,
        action: Schema.Literals([
          "pick",
          "free-slot",
          "cancel-boot-limit",
          "detach",
          "shut-down",
          "choose",
          /** Before the live screen is opened from the sheet: the device to show there. */
          "open",
          "refresh",
          "finish-setup",
          "turn-on",
          "toggle-recording",
        ]).annotate({ identifier: "Action" }),
        /** The device it is about; null for the ones about none. */
        udid: Text,
      }),
      result: Empty,
    }),
    /** A built app's path on the machine. */
    install: command({
      payload: Schema.Struct({ ...Chat, path: Schema.String }),
      result: Schema.Struct({ bundleId: Text }),
    }),
    launch: command({
      payload: Schema.Struct({ ...Chat, bundleId: Schema.String }),
      result: Empty,
    }),
    watch: command({
      payload: Schema.Struct({ ...Viewer, udid: Schema.String }),
      result: Empty,
    }),
    /** A finger on the picture: `x` and `y` run from 0 to 1 over the unturned picture. */
    touch: command({
      payload: Schema.Struct({
        ...Viewer,
        phase: Schema.Literals(["down", "move", "up", "cancel"]).annotate({
          identifier: "TouchPhase",
        }),
        x: Schema.Number,
        y: Schema.Number,
      }),
      result: Empty,
    }),
    press: command({
      payload: Schema.Struct({ ...Viewer, button: ViewerButton.fields.id }),
      result: Empty,
    }),
    /** Typed text, straight to the device. Never logged and never kept. */
    type: command({
      payload: Schema.Struct({ ...Viewer, text: Schema.String }),
      result: Empty,
    }),
    key: command({
      payload: Schema.Struct({
        ...Viewer,
        key: Schema.Literals(["backspace", "return", "tab"]).annotate({ identifier: "Key" }),
      }),
      result: Empty,
    }),
    /** The view drew the first picture of a stream or a new size of it, or its decoder gave up. */
    drawn: command({
      payload: Schema.Struct({
        ...Viewer,
        event: Schema.Literals(["picture", "failed"]).annotate({ identifier: "DrawEvent" }),
        width: Schema.Number,
        height: Schema.Number,
      }),
      result: Empty,
    }),
  },
});
