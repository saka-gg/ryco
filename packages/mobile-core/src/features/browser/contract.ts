import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Text = Schema.NullOr(Schema.String);

const Chat = { environmentId: Schema.String, threadId: Schema.String };

const Server = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  url: Schema.String,
  /** The machine's browser can show it. */
  canPreview: Schema.Boolean,
  /** "Stop", or "Stopping…"; null where a machine cannot stop servers. */
  stopLabel: Text,
  stopAccessibilityLabel: Schema.String,
  canStop: Schema.Boolean,
}).annotate({ identifier: "Server" });

const ServersState = Schema.Struct({
  title: Schema.String,
  sectionTitle: Schema.String,
  /** The machine's browser cannot run, and why. */
  notice: Text,
  /** What went wrong with the last stop. */
  failure: Text,
  /** Stands where the servers would: looking, none, or an older machine. */
  empty: Schema.NullOr(
    Schema.Struct({ loading: Schema.Boolean, title: Schema.String, detail: Text }).annotate({
      identifier: "ServersEmpty",
    }),
  ),
  /** Any other address of the machine; null where its browser cannot run. */
  preview: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      fieldLabel: Schema.String,
      placeholder: Schema.String,
      actionLabel: Schema.String,
      footnote: Schema.String,
    }).annotate({ identifier: "PreviewForm" }),
  ),
});

const Page = { streamId: Schema.String };

const PageState = Schema.Struct({
  title: Schema.String,
  /** A tab the agent handed over: it stays the desktop's, so it has no address and no tab strip. */
  isHandoff: Schema.Boolean,
  tabs: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      selected: Schema.Boolean,
      closeLabel: Schema.String,
    }).annotate({ identifier: "Tab" }),
  ),
  /** The shown page's address; empty without one. */
  address: Schema.String,
  hasPage: Schema.Boolean,
  canGoBack: Schema.Boolean,
  canGoForward: Schema.Boolean,
  loading: Schema.Boolean,
  /** The tab it is about. Another one ends what the reader was typing or scrolling. */
  tabId: Text,
  /** Taps, typing and the address bar reach the machine. */
  canAct: Schema.Boolean,
  /** One line above the page: what went wrong, or that it can only be looked at. */
  banner: Schema.NullOr(
    Schema.Struct({ text: Schema.String, failed: Schema.Boolean }).annotate({
      identifier: "PageBanner",
    }),
  ),
  /** The page asks something (`alert`, `confirm`, `prompt`) and waits for the answer. */
  dialog: Schema.NullOr(
    Schema.Struct({
      /** Another one for each time it asks, also when an answer did not arrive. */
      id: Schema.Int,
      /** Says that the page asks and not this app. */
      title: Schema.String,
      message: Schema.String,
      /** The text a `prompt` starts with; null for the others. */
      promptText: Text,
      acceptLabel: Schema.String,
      dismissLabel: Text,
    }).annotate({ identifier: "PageDialog" }),
  ),
  /** Stands in place of the page, or over the last picture of it while it is `busy`. */
  cover: Schema.NullOr(
    Schema.Struct({
      busy: Schema.Boolean,
      title: Schema.String,
      detail: Text,
      action: Schema.NullOr(
        Schema.Struct({
          id: Schema.Literals(["reload", "leave"]).annotate({ identifier: "CoverActionId" }),
          label: Schema.String,
        }).annotate({ identifier: "CoverAction" }),
      ),
    }).annotate({ identifier: "PageCover" }),
  ),
  pageLabel: Schema.String,
  labels: Schema.Struct({
    address: Schema.String,
    addressPlaceholder: Schema.String,
    back: Schema.String,
    forward: Schema.String,
    reload: Schema.String,
    stop: Schema.String,
    keyboard: Schema.String,
    typing: Schema.String,
    tab: Schema.String,
    done: Schema.String,
    fit: Schema.String,
    hint: Schema.String,
  }).annotate({ identifier: "PageLabels" }),
});

/** The servers a chat started, and pages in the machine's own browser. */
export const browserContract = defineFeature("browser", {
  topics: {
    servers: topic({
      params: Schema.Struct(Chat),
      state: ServersState,
      lists: { servers: list(Server) },
    }),
    /**
     * A page running in the machine's browser. The pictures go to the view that made up
     * `streamId` (`remoteScreens/remoteFrames.ts`), and only while this topic is open and the app
     * in front.
     */
    page: topic({
      params: Schema.Struct({
        ...Chat,
        ...Page,
        /** The address to open first; null for the chat's open tabs. */
        url: Text,
        /** A desktop tab the agent handed over, shown alone. */
        tabId: Text,
      }),
      state: PageState,
      lists: {},
    }),
  },
  commands: {
    stopServer: command({
      payload: Schema.Struct({ ...Chat, id: Schema.String }),
      result: Empty,
    }),
    /** The address typed, as the browser opens it. */
    checkAddress: command({
      payload: Schema.Struct({ text: Schema.String }),
      result: Schema.Struct({ url: Schema.String }),
      errors: ["invalid"],
    }),
    /** The size the page may take, in points: it lays out for the phone while it shows here. */
    setViewport: command({
      payload: Schema.Struct({ ...Page, width: Schema.Number, height: Schema.Number }),
      result: Empty,
    }),
    /** For the tab that shows; another one that came in between goes nowhere. */
    openAddress: command({
      payload: Schema.Struct({ ...Page, tabId: Text, text: Schema.String }),
      result: Empty,
      errors: ["invalid"],
    }),
    selectTab: command({
      payload: Schema.Struct({ ...Page, tabId: Schema.String }),
      result: Empty,
    }),
    closeTab: command({
      payload: Schema.Struct({ ...Page, tabId: Schema.String }),
      result: Empty,
    }),
    act: command({
      payload: Schema.Struct({
        ...Page,
        action: Schema.Literals(["back", "forward", "reload", "stop"]).annotate({
          identifier: "PageAction",
        }),
      }),
      result: Empty,
    }),
    /** `id` is the question's: an answer never reaches another one. */
    answerDialog: command({
      payload: Schema.Struct({
        ...Page,
        id: Schema.Int,
        accept: Schema.Boolean,
        promptText: Text,
      }),
      result: Empty,
    }),
    /** A click: `x` and `y` run from 0 to 1 over the page's picture, here and below. */
    tap: command({
      payload: Schema.Struct({ ...Page, x: Schema.Number, y: Schema.Number }),
      result: Empty,
    }),
    /** A finger dragged over the page by this share of its picture. */
    scroll: command({
      payload: Schema.Struct({
        ...Page,
        x: Schema.Number,
        y: Schema.Number,
        dx: Schema.Number,
        dy: Schema.Number,
      }),
      result: Empty,
    }),
    /** Typed text, straight into the page. Never logged and never kept. */
    type: command({
      payload: Schema.Struct({ ...Page, text: Schema.String }),
      result: Empty,
    }),
    key: command({
      payload: Schema.Struct({
        ...Page,
        key: Schema.Literals(["backspace", "return", "tab"]).annotate({ identifier: "Key" }),
      }),
      result: Empty,
    }),
  },
});
