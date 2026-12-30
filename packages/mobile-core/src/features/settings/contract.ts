import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";
import { Confirmation } from "../connection/contract.ts";

/** The pages this feature shows. All of them are lists of rows, drawn by one view. */
export const SETTINGS_PAGES = [
  "root",
  "appearance",
  /** A sheet: the voice replies are read in. */
  "voices",
  "notifications",
  "workspace",
  /** A sheet: the model new tasks of `environmentId` (and `projectId`) start with. */
  "new-task-model",
  "inbox",
  "storage",
  "about",
  "diagnostics",
  "accounts",
  /** One machine's own settings, each about `environmentId`. */
  "machine-providers",
  /** One of them, `instanceId`. */
  "machine-provider",
  "machine-agents",
  /**
   * A sheet: an MCP server of the agent configuration `instanceId`; `itemId` is its name, and
   * without one it adds a server.
   */
  "machine-mcp-server",
  /**
   * A sheet: the ACP registry of a machine. What is picked becomes the agent of the provider
   * `instanceId`, or a new provider without one.
   */
  "machine-acp-agent",
  "machine-work",
  /** The prices a machine counts usage with. */
  "machine-usage-prices",
  /** A sheet: the price of the model `itemId`, or a new one without it. */
  "machine-usage-price",
  /** Brings conversations of Codex, Claude Code and Pi on a machine into Ryco. */
  "machine-import",
  "machine-system",
  /** A sheet: "Update everything", for every machine. */
  "updates",
  /** Which Hub this phone uses. */
  "hub",
] as const;

/** The app's own screens a row leads to. */
const Route = Schema.Literals([
  "hub",
  "machines",
  "appearance",
  "notifications",
  "inbox",
  "provider-accounts",
  "workspace",
  "archived",
  "storage",
  "diagnostics",
  "about",
  "licenses",
  "automations",
]).annotate({ identifier: "RouteId" });

const Page = Schema.Literals(SETTINGS_PAGES).annotate({ identifier: "PageId" });

const PageReference = {
  page: Page,
  /** For a page about one machine; null for the others. */
  environmentId: Schema.NullOr(Schema.String),
  projectId: Schema.NullOr(Schema.String),
  /** For the page of one of a machine's providers. */
  instanceId: Schema.optionalKey(Schema.String),
  /** For the page of one thing among several. */
  itemId: Schema.optionalKey(Schema.String),
};

const Target = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("route"), route: Route }),
  /** Opens `settings.page` in a sheet. */
  Schema.Struct({ kind: Schema.Literal("sheet"), ...PageReference }),
  /** Opens `settings.signIn` in a sheet. */
  Schema.Struct({
    kind: Schema.Literal("sign-in"),
    environmentId: Schema.String,
    instanceId: Schema.String,
  }),
  /** Pushes the page of one of a machine's providers. */
  Schema.Struct({
    kind: Schema.Literal("provider"),
    environmentId: Schema.String,
    instanceId: Schema.String,
  }),
  /** Pushes a machine's usage prices. */
  Schema.Struct({ kind: Schema.Literal("usage-prices"), environmentId: Schema.String }),
  /** Opens a web page, `https:` only. */
  Schema.Struct({ kind: Schema.Literal("web"), url: Schema.String }),
  /** Opens what the system lets this app notify about, in its own settings. */
  Schema.Struct({ kind: Schema.Literal("system-notifications") }),
]).annotate({ identifier: "Target" });

const Choice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  isSelected: Schema.Boolean,
}).annotate({ identifier: "Choice" });

const PromptField = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  placeholder: Schema.String,
  /** What it starts with. Never a secret: a stored one only shows as set. */
  text: Schema.String,
  /** Typed hidden, and never kept by the app. */
  isSecret: Schema.Boolean,
  isMultiline: Schema.Boolean,
  isNumeric: Schema.Boolean,
}).annotate({ identifier: "PromptField" });

const AppIcon = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  accessibilityLabel: Schema.String,
  /** Colors as `#rrggbb`. */
  tile: Schema.String,
  mark: Schema.String,
  /** The icon set's name; null for the app's own icon. */
  iconName: Schema.NullOr(Schema.String),
}).annotate({ identifier: "AppIcon" });

/** What a row does. Every change goes back through `change` with the row's id. */
const Control = Schema.Union([
  /** Shows a value and does nothing. */
  Schema.Struct({ kind: Schema.Literal("none") }),
  /** A line of text instead of a row. */
  Schema.Struct({
    kind: Schema.Literal("note"),
    tone: Schema.Literals(["muted", "plain", "danger"]).annotate({ identifier: "NoteTone" }),
    isBusy: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("open"), target: Target }),
  Schema.Struct({ kind: Schema.Literal("switch"), isOn: Schema.Boolean }),
  /** One of several rows; the chosen one shows its value. */
  Schema.Struct({ kind: Schema.Literal("choice"), isSelected: Schema.Boolean }),
  Schema.Struct({
    kind: Schema.Literal("step"),
    canDecrease: Schema.Boolean,
    canIncrease: Schema.Boolean,
    decreaseLabel: Schema.String,
    increaseLabel: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("button") }),
  /** Asks which of `choices`. */
  Schema.Struct({
    kind: Schema.Literal("menu"),
    message: Schema.NullOr(Schema.String),
    choices: Schema.Array(Choice),
  }),
  /** The choices side by side, in a line that scrolls. */
  Schema.Struct({ kind: Schema.Literal("chips"), choices: Schema.Array(Choice) }),
  /** Sent once the person is done typing, or with every letter when `isLive`. */
  Schema.Struct({
    kind: Schema.Literal("text"),
    text: Schema.String,
    placeholder: Schema.String,
    accessibilityLabel: Schema.String,
    /** Part of a form that holds what is typed until its `action`. */
    isLive: Schema.Boolean,
    isMultiline: Schema.Boolean,
    /** In the type of code, as names and paths are. */
    isCode: Schema.Boolean,
    keyboard: Schema.Literals(["text", "url", "decimal"]).annotate({ identifier: "Keyboard" }),
  }),
  /** Asks for `fields` in a sheet, which stays until the change worked. */
  Schema.Struct({
    kind: Schema.Literal("prompt"),
    title: Schema.String,
    message: Schema.NullOr(Schema.String),
    fields: Schema.Array(PromptField),
    /** A switch under the fields. */
    toggle: Schema.NullOr(
      Schema.Struct({ label: Schema.String, isOn: Schema.Boolean }).annotate({
        identifier: "PromptToggle",
      }),
    ),
    confirmLabel: Schema.String,
    /** Removes what the row stands for: a `tap`, asked about first with the row's `confirm`. */
    removeLabel: Schema.NullOr(Schema.String),
    /** False where the second button undoes something instead. */
    removeIsDestructive: Schema.Boolean,
    /** Whether changed texts too are only sent after the row's `confirm`. */
    asksFirst: Schema.Boolean,
  }),
  /** Copies `text`. It never leaves this device's pasteboard. */
  Schema.Struct({ kind: Schema.Literal("copy"), text: Schema.String }),
  /** The app's Home Screen icons. iOS changes the icon, so the app does, and knows which it is. */
  Schema.Struct({
    kind: Schema.Literal("app-icons"),
    icons: Schema.Array(AppIcon),
    /** An SVG path in a square of `gridSize`, over a tile inset by `tileInset`. */
    markPath: Schema.String,
    gridSize: Schema.Number,
    tileInset: Schema.Number,
    tileRadius: Schema.Number,
    changeFailed: Schema.String,
    /** Why, on a device without other icons. */
    unsupported: Schema.String,
  }),
]).annotate({ identifier: "Control" });

export const Row = Schema.Struct({
  /** Unique within its page. */
  id: Schema.String,
  label: Schema.String,
  detail: Schema.NullOr(Schema.String),
  value: Schema.NullOr(Schema.String),
  /** An SF Symbol. */
  symbol: Schema.NullOr(Schema.String),
  isEnabled: Schema.Boolean,
  isDestructive: Schema.Boolean,
  /** Asked before the row runs. */
  confirm: Schema.NullOr(Confirmation),
  control: Control,
}).annotate({ identifier: "Row" });

const Section = Schema.Struct({
  id: Schema.String,
  title: Schema.NullOr(Schema.String),
  footer: Schema.NullOr(Schema.String),
  rows: Schema.Array(Row),
}).annotate({ identifier: "Section" });

const Change = Schema.Union([
  /** A button or a choice. */
  Schema.Struct({ kind: Schema.Literal("tap") }),
  Schema.Struct({ kind: Schema.Literal("switch"), isOn: Schema.Boolean }),
  Schema.Struct({
    kind: Schema.Literal("step"),
    direction: Schema.Literals(["decrease", "increase"]).annotate({ identifier: "StepDirection" }),
  }),
  Schema.Struct({ kind: Schema.Literal("choose"), choice: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("text"), text: Schema.String }),
  /** What was entered in a prompt: one text per field, in their order. */
  Schema.Struct({
    kind: Schema.Literal("prompt"),
    texts: Schema.Array(Schema.String),
    isOn: Schema.Boolean,
  }),
]).annotate({ identifier: "Change" });

const SignInReference = { environmentId: Schema.String, instanceId: Schema.String };

const SignInButton = Schema.Struct({
  label: Schema.String,
  isEnabled: Schema.Boolean,
  isBusy: Schema.Boolean,
}).annotate({ identifier: "SignInButton" });

/** A crash the host saw. The core redacts it before it is kept. */
const Crash = Schema.Struct({
  /** ISO time. */
  at: Schema.String,
  message: Schema.String,
  stack: Schema.NullOr(Schema.String),
});

const Voice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** The voice's language, named in the device's own. */
  language: Schema.String,
  quality: Schema.Literals(["default", "enhanced", "premium"]).annotate({
    identifier: "VoiceQuality",
  }),
}).annotate({ identifier: "Voice" });

export const settingsContract = defineFeature("settings", {
  topics: {
    page: topic({
      params: Schema.Struct(PageReference),
      state: Schema.Struct({
        /** Shown instead of the rows while the page has none to show yet. */
        loading: Schema.NullOr(Schema.String),
        title: Schema.String,
        intro: Schema.NullOr(Schema.String),
        footer: Schema.NullOr(Schema.String),
        /** The page has a search field; its text goes through `search`. */
        searchPlaceholder: Schema.NullOr(Schema.String),
        /** Pulling the page down asks its machines again (`refresh`). */
        canRefresh: Schema.Boolean,
        /** The page is a form, and this saves it: a `tap` on the row `action`. */
        action: Schema.NullOr(
          Schema.Struct({
            label: Schema.String,
            isEnabled: Schema.Boolean,
            isBusy: Schema.Boolean,
          }).annotate({ identifier: "PageAction" }),
        ),
        /** Asked before the page closes with something in it that is not saved. */
        leaving: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            message: Schema.String,
            leaveLabel: Schema.String,
            stayLabel: Schema.String,
          }).annotate({ identifier: "Leaving" }),
        ),
        /** The way out of a row's confirmation. */
        cancelLabel: Schema.String,
        /** The title over why a change did not work. */
        changeFailed: Schema.String,
      }),
      lists: { sections: list(Section) },
    }),
    /** How the whole app looks and feels. */
    look: topic({
      params: Empty,
      state: Schema.Struct({
        /** False until this phone's choices are read: the app then keeps the look it has. */
        isKnown: Schema.Boolean,
        theme: Schema.Literals(["system", "light", "dark"]).annotate({ identifier: "Theme" }),
        /** Points. */
        baseFontSize: Schema.Number,
        codeFontSize: Schema.Number,
        terminalFontSize: Schema.Number,
        wrapsCode: Schema.Boolean,
        /** Diffs leave out what changed in nothing but whitespace. */
        hidesWhitespace: Schema.Boolean,
        streamHaptics: Schema.Boolean,
        /** The interface language, as a tag. */
        language: Schema.String,
      }),
      lists: {},
    }),
    /** A provider's own login, running on its machine. */
    signIn: topic({
      params: Schema.Struct(SignInReference),
      state: Schema.Struct({
        title: Schema.String,
        subtitle: Schema.String,
        /** The next step, or how it ended. Null while a code or a terminal says it. */
        message: Schema.NullOr(Schema.String),
        /** Something to wait for: the message shows with a spinner. */
        isWorking: Schema.Boolean,
        /** A code to enter on a page. */
        code: Schema.NullOr(
          Schema.Struct({
            url: Schema.String,
            code: Schema.String,
            /** Whether the page may open from here: `https:` only. */
            opens: Schema.Boolean,
          }).annotate({ identifier: "SignInCode" }),
        ),
        /** The login asks in a terminal, whose text is in `output`. */
        terminal: Schema.NullOr(
          Schema.Struct({
            placeholder: Schema.String,
            /** The last page it printed; null for none. */
            link: Schema.NullOr(Schema.String),
          }).annotate({ identifier: "SignInTerminal" }),
        ),
        /** `m:ss` until the step expires. */
        expiresIn: Schema.NullOr(Schema.String),
        error: Schema.NullOr(Schema.String),
        start: Schema.NullOr(SignInButton),
        cancel: Schema.NullOr(SignInButton),
        footer: Schema.NullOr(Schema.String),
      }),
      lists: {
        /** The terminal's text, in one row that grows. */
        output: list(Schema.Struct({ id: Schema.String, text: Schema.String }), {
          appendable: ["text"],
        }),
      },
    }),
    /** Whether sharing mode hides an open chat (docs/sharing-mode.md). */
    chatPrivacy: topic({
      params: Schema.Struct({ environmentId: Schema.String, threadId: Schema.String }),
      state: Schema.Struct({
        hidden: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            detail: Schema.String,
            showLabel: Schema.String,
          }).annotate({ identifier: "HiddenChat" }),
        ),
      }),
      lists: {},
    }),
    /** The words of the license screens; the notices themselves ship with the app. */
    licenseTexts: topic({
      params: Empty,
      state: Schema.Struct({
        title: Schema.String,
        intro: Schema.String,
        searchPlaceholder: Schema.String,
        searchLabel: Schema.String,
        noMatch: Schema.String,
        noMatchDetail: Schema.String,
        unavailable: Schema.String,
        unavailableDetail: Schema.String,
        source: Schema.String,
        sourceHint: Schema.String,
      }),
      lists: {},
    }),
  },
  commands: {
    /** What the person did with a row. */
    change: command({
      payload: Schema.Struct({ ...PageReference, row: Schema.String, change: Change }),
      /** The page did its job: a sheet closes. */
      result: Schema.Struct({ isDone: Schema.Boolean }),
      errors: [
        /** The row is gone, switched off or of another kind by now. */
        "not-offered",
        "failed",
      ],
    }),
    /** Reads the page anew from its machines; ends when they answered. */
    refresh: command({ payload: Schema.Struct(PageReference), result: Empty, errors: ["failed"] }),
    search: command({
      payload: Schema.Struct({ ...PageReference, text: Schema.String }),
      result: Empty,
    }),
    /** Presses a button of `signIn`, or sends the terminal a line. */
    runSignIn: command({
      payload: Schema.Struct({
        ...SignInReference,
        action: Schema.Literals(["start", "cancel", "send"]).annotate({
          identifier: "SignInAction",
        }),
        /** The line to send; empty for the others. */
        text: Schema.String,
      }),
      result: Empty,
    }),
    /** Shows a hidden chat until sharing ends. */
    showHiddenChat: command({
      payload: Schema.Struct({ environmentId: Schema.String, threadId: Schema.String }),
      result: Empty,
    }),
    /** What the device says of itself. The app sends it again whenever it changes. */
    reportDevice: command({
      payload: Schema.Struct({
        /** Most preferred first, as tags. */
        languages: Schema.Array(Schema.String),
        /** The screen is recorded, mirrored or shared. */
        isScreenCaptured: Schema.Boolean,
      }),
      result: Empty,
    }),
    /** The voices replies can be read in, ordered by language. */
    reportVoices: command({
      payload: Schema.Struct({ voices: Schema.Array(Voice) }),
      result: Empty,
    }),
    recordCrash: command({ payload: Crash, result: Empty }),
  },
});
