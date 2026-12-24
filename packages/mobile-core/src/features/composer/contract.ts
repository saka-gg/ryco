import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Chat = Schema.Struct({ environmentId: Schema.String, threadId: Schema.String });

const inChat = <const Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct({ ...Chat.fields, ...fields });

/** Whether it went through. When it did not, the reason is in the chat's `error`. */
const Done = Schema.Struct({ done: Schema.Boolean });

/** One entry of a menu. `disabledReason` set: shown, but not to be picked. */
const Choice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** For a tight row. */
  shortLabel: Schema.String,
  detail: Schema.String,
  /** SF Symbol. */
  symbol: Schema.String,
  /** Drawn in the caution colour, like Full access. */
  caution: Schema.Boolean,
  selected: Schema.Boolean,
  disabledReason: Schema.NullOr(Schema.String),
}).annotate({ identifier: "ComposerChoice" });

const Tone = Schema.Literals([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "ultracode",
  "thinking",
  "off",
]).annotate({ identifier: "ComposerEffortTone" });

const Speed = Schema.Literals(["standard", "fast", "ultrafast"]).annotate({
  identifier: "ComposerSpeed",
});

const Button = Schema.Literals(["send", "queue", "steer", "stop"]).annotate({
  identifier: "ComposerButton",
});

const OptionChoice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  selected: Schema.Boolean,
}).annotate({ identifier: "ComposerOptionChoice" });

/** The tuning dial. Every change goes back through `setTuning` with an id from here. */
const Dial = Schema.Struct({
  /** Null: this model has neither effort levels nor a thinking switch. */
  scale: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literals(["effort", "thinking"]).annotate({ identifier: "ComposerScaleKind" }),
      /** Weakest first. */
      stops: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          label: Schema.String,
          isDefault: Schema.Boolean,
          tone: Schema.NullOr(Tone),
        }).annotate({ identifier: "ComposerDialStop" }),
      ),
      /** The stop it is on. */
      index: Schema.Int,
      lockedReason: Schema.NullOr(Schema.String),
    }).annotate({ identifier: "ComposerScale" }),
  ),
  /** Null: the model runs at one speed only. */
  speed: Schema.NullOr(
    Schema.Struct({ value: Speed, label: Schema.String, next: Speed }).annotate({
      identifier: "ComposerDialSpeed",
    }),
  ),
  /** Empty: not a choice for this model. */
  contextWindow: Schema.Array(OptionChoice),
  /** Everything is as the model ships: there is nothing to reset. */
  isDefault: Schema.Boolean,
}).annotate({ identifier: "ComposerDial" });

const ModelControl = Schema.Struct({
  label: Schema.String,
  /** The driver, for its logo; null while no model is chosen. */
  provider: Schema.NullOr(Schema.String),
  accessibilityLabel: Schema.String,
  effort: Schema.NullOr(
    Schema.Struct({ label: Schema.String, tone: Tone }).annotate({ identifier: "ComposerEffort" }),
  ),
  speed: Speed,
  /** What the provider reports about its fast mode, when that differs from what was asked. */
  speedNotice: Schema.NullOr(
    Schema.Struct({
      symbol: Schema.NullOr(Schema.String),
      muted: Schema.Boolean,
      label: Schema.String,
    }).annotate({ identifier: "ComposerSpeedNotice" }),
  ),
  contextWindow: Schema.NullOr(Schema.String),
  dial: Schema.NullOr(Dial),
  /** Options the model declares beyond the dial. */
  options: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      kind: Schema.Literals(["select", "boolean"]).annotate({ identifier: "ComposerOptionKind" }),
      /** `boolean` only. */
      enabled: Schema.Boolean,
      /** `select` only. */
      choices: Schema.Array(OptionChoice),
    }).annotate({ identifier: "ComposerModelOption" }),
  ),
}).annotate({ identifier: "ComposerModelControl" });

const AccessControl = Schema.Struct({
  /** Full access is on: the control takes the caution colour. */
  caution: Schema.Boolean,
  label: Schema.String,
  symbol: Schema.String,
  accessibilityLabel: Schema.String,
  access: Schema.Array(Choice),
  /** Empty: this provider has one mode. */
  mode: Schema.Array(Choice),
  tokens: Schema.Array(Choice),
}).annotate({ identifier: "ComposerAccessControl" });

const UsageLimitAction = Schema.Literals(["handoff", "resume", "configure", "snooze"]).annotate({
  identifier: "ComposerUsageLimitAction",
});

const ChatState = Schema.Struct({
  /** `missing`: the machine no longer has the chat. */
  phase: Schema.Literals(["loading", "ready", "missing"]).annotate({
    identifier: "ComposerPhase",
  }),
  placeholder: Schema.String,
  /** What the round button does. Which one applies is the field's to know: it holds the text. */
  buttonWhenEmpty: Button,
  buttonWithContent: Button,
  /** Why nothing can be sent now, whatever is typed. Stop is not affected. */
  blocked: Schema.NullOr(
    Schema.Struct({
      reason: Schema.Literals([
        "missing",
        "loading",
        "read-only",
        "unavailable",
        "files-arriving",
        "reverting",
        "attachments",
        "no-model",
        "handoff",
      ]).annotate({ identifier: "ComposerBlockReason" }),
      message: Schema.String,
    }).annotate({ identifier: "ComposerBlock" }),
  ),
  /** What becomes of a message sent now. `later`: kept on this iPhone until the machine is back. */
  delivery: Schema.Struct({
    route: Schema.Literals(["now", "queue", "later"]).annotate({ identifier: "ComposerRoute" }),
    note: Schema.NullOr(Schema.String),
  }).annotate({ identifier: "ComposerDelivery" }),
  /** A send whose answer decides whether the text stays: hold the field and the button. */
  sending: Schema.Boolean,
  running: Schema.Boolean,
  /** Stop was asked for and the turn has not ended yet. */
  stopping: Schema.Boolean,
  canStop: Schema.Boolean,
  /** The last thing that did not work, until the next action or `dismissError`. */
  error: Schema.NullOr(Schema.String),
  /** The field holds a queued message being edited; a send saves it, `cancelEdit` leaves it. */
  editingQueued: Schema.Boolean,
  /** The next message carries the conversation to another model or a fresh session. */
  handoff: Schema.NullOr(Schema.String),
  /** Null while the machine's models have not arrived. */
  model: Schema.NullOr(ModelControl),
  access: Schema.NullOr(AccessControl),
  /** Model and access can be changed now. */
  controlsEnabled: Schema.Boolean,
  usageLimit: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      detail: Schema.String,
      error: Schema.NullOr(Schema.String),
      busy: Schema.Boolean,
      actions: Schema.Array(
        Schema.Struct({ id: UsageLimitAction, label: Schema.String }).annotate({
          identifier: "ComposerUsageLimitButton",
        }),
      ),
    }).annotate({ identifier: "ComposerUsageLimit" }),
  ),
});

const Attachment = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["image", "file"]).annotate({ identifier: "ComposerAttachmentKind" }),
  name: Schema.String,
  sizeBytes: Schema.NullOr(Schema.Int),
  /** The app's own reference to the file, for a thumbnail; null when this phone has none. */
  reference: Schema.NullOr(Schema.String),
  /** Already stored with the queued message being edited. */
  kept: Schema.Boolean,
  status: Schema.Literals(["ready", "waiting", "uploading", "failed", "attach-again"]).annotate({
    identifier: "ComposerAttachmentStatus",
  }),
  /** 0 to 1 while it uploads. */
  progress: Schema.NullOr(Schema.Number),
  problem: Schema.NullOr(Schema.String),
  canRetry: Schema.Boolean,
}).annotate({ identifier: "ComposerAttachment" });

const QueueRow = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  /** `queuing`: on its way to the machine's queue, nothing can be done to it yet. */
  status: Schema.Literals(["queued", "queuing", "sending", "steering", "failed"]).annotate({
    identifier: "ComposerQueueStatus",
  }),
  /** Kept on this iPhone rather than on the machine. */
  onThisPhone: Schema.Boolean,
  editing: Schema.Boolean,
  /** Why it waits for the person, with the button `retry` names. */
  problem: Schema.NullOr(Schema.String),
  retry: Schema.NullOr(
    Schema.Literals(["retry", "review", "send-again"]).annotate({
      identifier: "ComposerQueueRetry",
    }),
  ),
  /** Null: it can be steered, or edited, now. */
  steerUnavailable: Schema.NullOr(Schema.String),
  editUnavailable: Schema.NullOr(Schema.String),
  canMoveUp: Schema.Boolean,
  canMoveDown: Schema.Boolean,
  canRemove: Schema.Boolean,
}).annotate({ identifier: "ComposerQueueRow" });

const ModelRow = Schema.Struct({
  id: Schema.String,
  /** `legacy` is the fold over a provider's older models: a tap toggles it in `expandedLegacy`. */
  kind: Schema.Literals(["model", "legacy"]).annotate({ identifier: "ComposerModelRowKind" }),
  label: Schema.String,
  detail: Schema.NullOr(Schema.String),
  /** The driver, for its logo; null where every row has the same. */
  provider: Schema.NullOr(Schema.String),
  active: Schema.Boolean,
  favorite: Schema.Boolean,
  expanded: Schema.Boolean,
  disabledReason: Schema.NullOr(Schema.String),
}).annotate({ identifier: "ComposerModelRow" });

const Suggestion = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["file", "folder", "chat", "command", "skill"]).annotate({
    identifier: "ComposerSuggestionKind",
  }),
  label: Schema.String,
  detail: Schema.String,
}).annotate({ identifier: "ComposerSuggestion" });

const Question = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  message: Schema.String,
  choices: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      role: Schema.Literals(["default", "cancel", "destructive"]).annotate({
        identifier: "ComposerQuestionRole",
      }),
    }).annotate({ identifier: "ComposerQuestionChoice" }),
  ),
}).annotate({ identifier: "ComposerQuestion" });

/**
 * The composer of a chat. The text field lives in the app and never waits for the core: it shows
 * what is typed at once and hands its text over with `setDraft` when typing pauses, and with
 * `send`. The core only answers with text when it changed it itself, which `draft.revision` says.
 */
export const composerContract = defineFeature("composer", {
  topics: {
    /** The unsent message. Kept per chat, over screens and launches. */
    draft: topic({
      params: Chat,
      state: Schema.Struct({
        /** False until the stored drafts were read: show the text field empty and take typing. */
        loaded: Schema.Boolean,
        text: Schema.String,
        /**
         * Rises when the core replaced the text: a send took it, a failed one gave it back, a
         * queued message is being edited. Take over `text` then, and only then; an equal revision
         * is an echo of the field's own typing. Goes back to the core with every text.
         */
        revision: Schema.Int,
        /** Offer photos and the camera. */
        acceptsImages: Schema.Boolean,
        /** Offer other files too: the machine takes uploads. */
        acceptsFiles: Schema.Boolean,
      }),
      lists: { attachments: list(Attachment) },
    }),
    /** What the composer shows and what its buttons do. Keeps the chat live while subscribed. */
    chat: topic({ params: Chat, state: ChatState, lists: {} }),
    /** Messages waiting for the running turn, on the machine and on this phone. */
    queue: topic({
      params: Chat,
      state: Schema.Struct({
        /** "Queued", or why the queue is held. */
        title: Schema.String,
        detail: Schema.NullOr(Schema.String),
        canPause: Schema.Boolean,
        canResume: Schema.Boolean,
        /** Steering stops the running turn and sends the message next, instead of joining it. */
        steerRestarts: Schema.Boolean,
      }),
      lists: { rows: list(QueueRow) },
    }),
    /** The model picker. Subscribe with other parameters when a tab, the search or a fold changes. */
    models: topic({
      params: inChat({
        /** A tab's id; null opens the one the current model belongs to. */
        tab: Schema.NullOr(Schema.String),
        query: Schema.String,
        /** Ids of the open `legacy` rows. */
        expandedLegacy: Schema.Array(Schema.String),
      }),
      state: Schema.Struct({
        loading: Schema.Boolean,
        tabs: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            label: Schema.String,
            /** The driver, for its logo; null for the favorites (a star). */
            provider: Schema.NullOr(Schema.String),
          }).annotate({ identifier: "ComposerModelTab" }),
        ),
        /** Null while a search spans every provider. */
        openTab: Schema.NullOr(Schema.String),
        /** Why only one provider is offered. */
        lockNotice: Schema.NullOr(Schema.String),
        /** Updates that unlock more models. */
        notices: Schema.Array(Schema.String),
        emptyMessage: Schema.NullOr(Schema.String),
      }),
      lists: { rows: list(ModelRow) },
    }),
    /** What `/`, `$` and `@` offer at the caret `suggest` last reported. */
    suggestions: topic({
      params: Chat,
      state: Schema.Struct({ open: Schema.Boolean, loading: Schema.Boolean }),
      lists: { items: list(Suggestion) },
    }),
    /** What the core has to ask before it goes on, for any chat. Show the first one. */
    questions: topic({ params: Empty, state: Empty, lists: { open: list(Question) } }),
  },
  commands: {
    /**
     * The field's text, when typing pauses and when the field goes away. Also right before
     * `changeQueued` with `edit` and before taking over a newer revision: the core replaces the
     * text it knows, so typing it never got would be lost.
     */
    setDraft: command({
      payload: inChat({ text: Schema.String, revision: Schema.Int }),
      result: Empty,
    }),
    /**
     * Sends the field's text and the attachments, saves the queued message being edited, or runs a
     * `/goal`. The core decides whether it starts a turn, queues, steers or waits on this phone.
     */
    send: command({
      payload: inChat({ text: Schema.String, revision: Schema.Int }),
      result: Schema.Struct({
        /**
         * `saved`: kept on this iPhone until the machine is back. `show-goal`: open the chat's
         * goal. `kept`: nothing was sent and the text stays, with the reason in `chat.error`.
         */
        outcome: Schema.Literals([
          "sent",
          "queued",
          "steered",
          "saved",
          "edited",
          "goal-changed",
          "show-goal",
          "kept",
        ]).annotate({ identifier: "ComposerSendOutcome" }),
      }),
    }),
    /** The field got focus: warms the chat's agent up, so the first send is faster. */
    prepare: command({ payload: Chat, result: Empty }),
    stop: command({ payload: Chat, result: Done }),
    dismissError: command({ payload: Chat, result: Empty }),
    changeQueued: command({
      payload: inChat({
        messageId: Schema.String,
        action: Schema.Literals([
          "steer",
          "edit",
          "remove",
          "retry",
          "move-up",
          "move-down",
        ]).annotate({ identifier: "ComposerQueueAction" }),
      }),
      result: Done,
    }),
    pauseQueue: command({ payload: inChat({ paused: Schema.Boolean }), result: Done }),
    /** Leaves the queued message as it was and empties the field. */
    cancelEdit: command({ payload: Chat, result: Done }),
    pickModel: command({ payload: inChat({ rowId: Schema.String }), result: Done }),
    toggleFavoriteModel: command({ payload: inChat({ rowId: Schema.String }), result: Done }),
    setTuning: command({
      payload: inChat({
        change: Schema.Literals(["scale", "speed", "context-window", "reset"]).annotate({
          identifier: "ComposerTuningChange",
        }),
        /** The id of the stop, the speed or the context window; empty for `reset`. */
        value: Schema.String,
      }),
      result: Done,
    }),
    setModelOption: command({
      payload: inChat({
        optionId: Schema.String,
        /** The choice's id, or `on` and `off` for a boolean option. */
        value: Schema.String,
      }),
      result: Done,
    }),
    setPolicy: command({
      payload: inChat({
        policy: Schema.Literals(["access", "mode", "tokens"]).annotate({
          identifier: "ComposerPolicy",
        }),
        /** The choice's id. */
        value: Schema.String,
      }),
      result: Done,
    }),
    usageLimitAction: command({ payload: inChat({ action: UsageLimitAction }), result: Done }),
    /** The text or the caret moved. Null: there is a selection, or the field lost focus. */
    suggest: command({
      payload: inChat({
        text: Schema.String,
        /** In UTF-16 units, as `NSRange` counts. */
        cursor: Schema.NullOr(Schema.Int),
      }),
      result: Empty,
    }),
    /** What the field holds after picking a suggestion. A mode command is carried out as well. */
    acceptSuggestion: command({
      payload: inChat({ id: Schema.String, text: Schema.String, cursor: Schema.Int }),
      result: Schema.Struct({
        text: Schema.String,
        cursor: Schema.Int,
        opensModelPicker: Schema.Boolean,
      }),
      errors: ["out-of-date"],
    }),
    /** Files the app copied into its container. What does not fit is refused in `chat.error`. */
    addAttachments: command({
      payload: inChat({
        files: Schema.Array(
          Schema.Struct({
            reference: Schema.String,
            name: Schema.String,
            mimeType: Schema.String,
            sizeBytes: Schema.Int,
          }).annotate({ identifier: "ComposerPickedFile" }),
        ),
      }),
      result: Schema.Struct({ added: Schema.Int }),
    }),
    removeAttachment: command({ payload: inChat({ id: Schema.String }), result: Done }),
    retryAttachment: command({ payload: inChat({ id: Schema.String }), result: Done }),
    /** Null, or a choice the question does not have, counts as its cancel choice. */
    answerQuestion: command({
      payload: Schema.Struct({ id: Schema.String, choice: Schema.NullOr(Schema.String) }),
      result: Empty,
    }),
  },
});
