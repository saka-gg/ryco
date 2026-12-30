import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Chat = Schema.Struct({ environmentId: Schema.String, threadId: Schema.String });

const inChat = <const Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct({ ...Chat.fields, ...fields });

/** Whether it went through. When it did not, the reason is among the chat's `notices`. */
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
}).annotate({ identifier: "Choice" });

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
]).annotate({ identifier: "EffortTone" });

const Speed = Schema.Literals(["standard", "fast", "ultrafast"]).annotate({
  identifier: "Speed",
});

const Button = Schema.Literals(["send", "queue", "steer", "stop"]).annotate({
  identifier: "Button",
});

const ButtonState = Schema.Struct({ kind: Button, enabled: Schema.Boolean }).annotate({
  identifier: "ButtonState",
});

const OptionChoice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  selected: Schema.Boolean,
}).annotate({ identifier: "OptionChoice" });

/** The tuning dial. Every change goes back through `setTuning` with an id from here. */
const Dial = Schema.Struct({
  /** Null: this model has neither effort levels nor a thinking switch. */
  scale: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literals(["effort", "thinking"]).annotate({ identifier: "ScaleKind" }),
      /** Weakest first. */
      stops: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          label: Schema.String,
          isDefault: Schema.Boolean,
          tone: Schema.NullOr(Tone),
        }).annotate({ identifier: "DialStop" }),
      ),
      /** The stop it is on. */
      index: Schema.Int,
      lockedReason: Schema.NullOr(Schema.String),
    }).annotate({ identifier: "Scale" }),
  ),
  /** A thinking switch beside the effort levels; null where there is none. */
  thinking: Schema.NullOr(Schema.Boolean),
  /** Null: the model runs at one speed only. */
  speed: Schema.NullOr(
    Schema.Struct({ value: Speed, label: Schema.String, next: Speed }).annotate({
      identifier: "DialSpeed",
    }),
  ),
  /** What `contextWindow` chooses. */
  contextWindowTitle: Schema.String,
  /** Empty: not a choice for this model. */
  contextWindow: Schema.Array(OptionChoice),
  /** Everything is as the model ships: there is nothing to reset. */
  isDefault: Schema.Boolean,
}).annotate({ identifier: "Dial" });

const ModelControl = Schema.Struct({
  /** The tab of the picker that lists the model. */
  tab: Schema.String,
  label: Schema.String,
  /** The driver, for its logo; null while no model is chosen. */
  provider: Schema.NullOr(Schema.String),
  accessibilityLabel: Schema.String,
  effort: Schema.NullOr(
    Schema.Struct({ label: Schema.String, tone: Tone }).annotate({ identifier: "Effort" }),
  ),
  speed: Speed,
  /** What the provider reports about its fast mode, when that differs from what was asked. */
  speedNotice: Schema.NullOr(
    Schema.Struct({
      symbol: Schema.NullOr(Schema.String),
      muted: Schema.Boolean,
      label: Schema.String,
    }).annotate({ identifier: "SpeedNotice" }),
  ),
  contextWindow: Schema.NullOr(Schema.String),
  dial: Schema.NullOr(Dial),
  /** Options the model declares beyond the dial. */
  options: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      kind: Schema.Literals(["select", "boolean"]).annotate({ identifier: "OptionKind" }),
      /** `boolean` only. */
      enabled: Schema.Boolean,
      /** `select` only. */
      choices: Schema.Array(OptionChoice),
    }).annotate({ identifier: "ModelOption" }),
  ),
}).annotate({ identifier: "ModelControl" });

/** Whose model a picker is about: the chat's next message, or its side chat. */
const Place = Schema.Literals(["chat", "side-chat"]).annotate({ identifier: "ModelPlace" });

const AccessControl = Schema.Struct({
  /** Full access is on: the control takes the caution colour. */
  caution: Schema.Boolean,
  label: Schema.String,
  symbol: Schema.String,
  accessibilityLabel: Schema.String,
  access: Schema.Array(Choice),
  /** Empty: this provider has one mode. */
  mode: Schema.Array(Choice),
  /** Empty: the machine's token saving is off. */
  tokens: Schema.Array(Choice),
}).annotate({ identifier: "AccessControl" });

const UsageLimitAction = Schema.Literals(["handoff", "resume", "configure", "snooze"]).annotate({
  identifier: "UsageLimitAction",
});

const HandoffModel = Schema.Struct({
  label: Schema.String,
  /** The driver, for its logo. */
  provider: Schema.String,
}).annotate({ identifier: "HandoffModel" });

const ChatState = Schema.Struct({
  /** `missing`: the machine no longer has the chat. */
  phase: Schema.Literals(["loading", "ready", "missing"]).annotate({
    identifier: "Phase",
  }),
  placeholder: Schema.String,
  /**
   * The round button for each thing the field can hold: nothing, a message, or what `suggest`
   * called a goal. Only the field knows which it is, since typing does not wait for the core.
   */
  buttons: Schema.Struct({
    empty: ButtonState,
    message: ButtonState,
    goal: ButtonState,
  }).annotate({ identifier: "Buttons" }),
  /** The lines over the card, in order. */
  notices: Schema.Array(
    Schema.Struct({
      /**
       * `storage`: what this phone kept of earlier launches cannot be read, so it is missing here
       * and what is written now is not kept either. Says so until the storage answers.
       * `error` is the last thing that did not work, until the next action or `dismissError`.
       */
      kind: Schema.Literals(["storage", "note", "blocked", "error"]).annotate({
        identifier: "NoticeKind",
      }),
      text: Schema.String,
    }).annotate({ identifier: "Notice" }),
  ),
  /** What becomes of a message sent now. `later`: kept on this iPhone until the machine is back. */
  delivery: Schema.Literals(["now", "queue", "later"]).annotate({ identifier: "Delivery" }),
  /** A send whose answer decides whether the text stays. What is typed meanwhile stays anyway. */
  sending: Schema.Boolean,
  running: Schema.Boolean,
  /** The field holds a queued message being edited; a send saves it, `cancelEdit` leaves it. */
  editingQueued: Schema.Boolean,
  /** The next message carries the conversation to another model or a fresh session. */
  handoff: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      accessibilityLabel: Schema.String,
      /** Null for a fork, whose model stays. */
      models: Schema.NullOr(
        Schema.Struct({ from: HandoffModel, to: HandoffModel }).annotate({
          identifier: "HandoffModels",
        }),
      ),
    }).annotate({ identifier: "Handoff" }),
  ),
  /** Null while the machine's models have not arrived. */
  model: Schema.NullOr(ModelControl),
  access: Schema.NullOr(AccessControl),
  /** How full the context window is. */
  contextUse: Schema.Struct({
    /** 0 to 100; null while nobody knows it, which is not 0. */
    percent: Schema.NullOr(Schema.Int),
    accessibilityLabel: Schema.String,
  }).annotate({ identifier: "ContextUse" }),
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
          identifier: "UsageLimitButton",
        }),
      ),
    }).annotate({ identifier: "UsageLimit" }),
  ),
});

const AttachmentKind = Schema.Literals(["image", "file"]).annotate({
  identifier: "AttachmentKind",
});

const CopiedFile = Schema.Struct({
  reference: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Int,
}).annotate({ identifier: "CopiedFile" });

const Attachment = Schema.Struct({
  id: Schema.String,
  kind: AttachmentKind,
  name: Schema.String,
  sizeBytes: Schema.NullOr(Schema.Int),
  /** The app's own reference to the file, for a thumbnail; null when this phone has none. */
  reference: Schema.NullOr(Schema.String),
  /** Already stored with the queued message being edited. */
  kept: Schema.Boolean,
  /** `copying`: the app has not finished taking it over, and nothing can be sent until it has. */
  status: Schema.Literals([
    "copying",
    "ready",
    "waiting",
    "uploading",
    "failed",
    "attach-again",
  ]).annotate({ identifier: "AttachmentStatus" }),
  /** 0 to 1 while it uploads, 1 once it did; null for what is not uploaded ahead of the message. */
  progress: Schema.NullOr(Schema.Number),
  problem: Schema.NullOr(Schema.String),
  canRetry: Schema.Boolean,
}).annotate({ identifier: "Attachment" });

const QueueRow = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  /** `queuing`: on its way to the machine's queue, nothing can be done to it yet. */
  status: Schema.Literals(["queued", "queuing", "sending", "steering", "failed"]).annotate({
    identifier: "QueueStatus",
  }),
  /** Kept on this iPhone rather than on the machine. */
  onThisPhone: Schema.Boolean,
  editing: Schema.Boolean,
  /** Why it waits for the person, with the button `retry` names. */
  problem: Schema.NullOr(Schema.String),
  retry: Schema.NullOr(
    Schema.Literals(["retry", "review", "send-again"]).annotate({
      identifier: "QueueRetry",
    }),
  ),
  /** Null: it can be steered, or edited, now. */
  steerUnavailable: Schema.NullOr(Schema.String),
  editUnavailable: Schema.NullOr(Schema.String),
  canMoveUp: Schema.Boolean,
  canMoveDown: Schema.Boolean,
  canRemove: Schema.Boolean,
}).annotate({ identifier: "QueueRow" });

const ModelRow = Schema.Struct({
  id: Schema.String,
  /** `legacy` is the fold over a provider's older models: a tap toggles it in `expandedLegacy`. */
  kind: Schema.Literals(["model", "legacy"]).annotate({ identifier: "ModelRowKind" }),
  label: Schema.String,
  detail: Schema.NullOr(Schema.String),
  /** The driver, for its logo; null where every row has the same. */
  provider: Schema.NullOr(Schema.String),
  active: Schema.Boolean,
  favorite: Schema.Boolean,
  expanded: Schema.Boolean,
  disabledReason: Schema.NullOr(Schema.String),
}).annotate({ identifier: "ModelRow" });

const Suggestion = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["file", "folder", "chat", "command", "skill"]).annotate({
    identifier: "SuggestionKind",
  }),
  label: Schema.String,
  detail: Schema.String,
}).annotate({ identifier: "Suggestion" });

const Chip = Schema.Struct({
  kind: Schema.Literals(["file", "chat", "skill"]).annotate({ identifier: "ChipKind" }),
  /** In UTF-16 units, as `NSRange` counts. */
  start: Schema.Int,
  end: Schema.Int,
  label: Schema.String,
}).annotate({ identifier: "Chip" });

const Question = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  message: Schema.String,
  choices: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      role: Schema.Literals(["default", "cancel", "destructive"]).annotate({
        identifier: "QuestionRole",
      }),
    }).annotate({ identifier: "QuestionChoice" }),
  ),
}).annotate({ identifier: "Question" });

const SideDraft = Schema.Struct({ text: Schema.String, revision: Schema.Int }).annotate({
  identifier: "SideDraft",
});

const SideExchange = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  /** Markdown; null while the machine answers. */
  answer: Schema.NullOr(Schema.String),
}).annotate({ identifier: "SideExchange" });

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
        /** The machine takes files too, not only images. */
        acceptsFiles: Schema.Boolean,
        /** How many more attachments fit into the message. */
        freeSlots: Schema.Int,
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
        place: Place,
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
          }).annotate({ identifier: "ModelTab" }),
        ),
        /** Null while a search spans every provider. */
        openTab: Schema.NullOr(Schema.String),
        /** Why only one provider is offered. */
        lockNotice: Schema.NullOr(Schema.String),
        /** Updates that unlock more models. */
        notices: Schema.Array(Schema.String),
        /** What Claude reused of the chat, which `context` tells whole. Null: nothing reported. */
        cache: Schema.NullOr(
          Schema.Struct({ title: Schema.String, summary: Schema.String }).annotate({
            identifier: "CacheNote",
          }),
        ),
        emptyMessage: Schema.NullOr(Schema.String),
      }),
      lists: { rows: list(ModelRow) },
    }),
    /**
     * Questions about the chat that do not become part of it. Kept in memory while the app runs;
     * the machine stores nothing of them.
     */
    sideChat: topic({
      params: Chat,
      state: Schema.Struct({
        /** The way back to it from the chat; null while there is nothing in it. */
        pill: Schema.NullOr(
          Schema.Struct({ label: Schema.String, live: Schema.Boolean }).annotate({
            identifier: "SidePill",
          }),
        ),
        /** The unsent question, whose revision works as the one of `draft` does. */
        draft: SideDraft,
        /** An answer is on its way: `stopSideQuestion` gives it up. */
        pending: Schema.Boolean,
        /** Besides, there has to be a question. */
        canAsk: Schema.Boolean,
        canClear: Schema.Boolean,
        /** Why the last question has no answer. */
        error: Schema.NullOr(Schema.String),
        /** Why nothing can be asked now. */
        note: Schema.NullOr(Schema.String),
        /** A question that failed while another was typed: `settleUnsentQuestion` ends it. */
        unsent: Schema.NullOr(Schema.String),
        model: Schema.NullOr(ModelControl),
      }),
      lists: { exchanges: list(SideExchange) },
    }),
    /** What fills the agent's context window, behind the ring. */
    context: topic({
      params: Chat,
      state: Schema.Struct({
        label: Schema.String,
        detail: Schema.NullOr(Schema.String),
        /** 0 to 1; null while the size or the use is not known. */
        fraction: Schema.NullOr(Schema.Number),
        parts: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            /** They add up to what is used; otherwise they are only what was last reported. */
            fills: Schema.Boolean,
            items: Schema.Array(
              Schema.Struct({
                id: Schema.Literals(["cached", "input", "output", "reasoning"]).annotate({
                  identifier: "ContextPartKind",
                }),
                label: Schema.String,
                tokens: Schema.String,
                /** Of all parts, 0 to 1. */
                share: Schema.Number,
              }).annotate({ identifier: "ContextPart" }),
            ),
          }).annotate({ identifier: "ContextParts" }),
        ),
        notes: Schema.Array(Schema.String),
        /** What Claude said about its prompt cache at its last request. */
        cache: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            headline: Schema.String,
            lastRequest: Schema.String,
            totals: Schema.NullOr(Schema.String),
            caveat: Schema.String,
          }).annotate({ identifier: "ContextCache" }),
        ),
        /** `thread.compact` does it; null where the agent cannot on request. */
        compact: Schema.NullOr(
          Schema.Struct({
            label: Schema.String,
            detail: Schema.String,
            enabled: Schema.Boolean,
          }).annotate({ identifier: "ContextCompact" }),
        ),
      }),
      lists: {},
    }),
    /** What `/`, `$` and `@` offer at the caret `suggest` last reported. */
    suggestions: topic({
      params: Chat,
      state: Schema.Struct({
        /** There is a list to show. */
        open: Schema.Boolean,
        loading: Schema.Boolean,
        title: Schema.NullOr(Schema.String),
        /** In place of the items when there are none. */
        emptyMessage: Schema.String,
        /**
         * The screen is shared, so private chats lose their names. When it changes, ask `suggest`
         * again: the field's chips may name one.
         */
        hidesNames: Schema.Boolean,
      }),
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
      /**
       * The draft after it. When `revision` is newer than the payload's, the core had replaced
       * the text: take over `text`, unless more was typed meanwhile; then push that first.
       */
      result: Schema.Struct({ text: Schema.String, revision: Schema.Int }),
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
         * goal. `side-chat`: the question went to the side chat, which opens now. `kept`: nothing was sent and the text stays, with the reason in `chat.notices`.
         */
        outcome: Schema.Literals([
          "sent",
          "queued",
          "steered",
          "saved",
          "edited",
          "goal-changed",
          "show-goal",
          "side-chat",
          "kept",
        ]).annotate({ identifier: "SendOutcome" }),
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
        ]).annotate({ identifier: "QueueAction" }),
      }),
      result: Done,
    }),
    pauseQueue: command({ payload: inChat({ paused: Schema.Boolean }), result: Done }),
    /** Leaves the queued message as it was and empties the field. */
    cancelEdit: command({ payload: Chat, result: Done }),
    pickModel: command({
      payload: inChat({ place: Place, rowId: Schema.String }),
      result: Done,
    }),
    toggleFavoriteModel: command({
      payload: inChat({ place: Place, rowId: Schema.String }),
      result: Done,
    }),
    setTuning: command({
      payload: inChat({
        place: Place,
        change: Schema.Literals(["scale", "speed", "thinking", "context-window", "reset"]).annotate(
          {
            identifier: "TuningChange",
          },
        ),
        /** The id of the stop, the speed or the context window; `on` or `off`; empty for `reset`. */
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
          identifier: "Policy",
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
      /** The mentions and skills in the text, in order, which the field draws as chips. */
      result: Schema.Struct({
        chips: Schema.Array(Chip),
        /** The text sets or changes the chat's goal instead of being a message. */
        goal: Schema.Boolean,
      }),
    }),
    /** What the field holds after picking a suggestion. A mode command is carried out as well. */
    acceptSuggestion: command({
      payload: inChat({ id: Schema.String, text: Schema.String, cursor: Schema.Int }),
      result: Schema.Struct({
        text: Schema.String,
        cursor: Schema.Int,
        opensModelPicker: Schema.Boolean,
        opensSideChat: Schema.Boolean,
      }),
      errors: ["out-of-date"],
    }),
    /** Opens the chat's side chat, on the chat's model when it is a new one. */
    openSideChat: command({ payload: Chat, result: Done }),
    /** The side chat's field, as `setDraft` does it: answers with the text to show. */
    setSideDraft: command({ payload: inChat({ ...SideDraft.fields }), result: SideDraft }),
    /** Asks the field's text. */
    askSideQuestion: command({ payload: inChat({ ...SideDraft.fields }), result: Done }),
    /** Gives the running question up; its text goes back into the field. */
    stopSideQuestion: command({ payload: Chat, result: Empty }),
    /** Forgets every question and answer. */
    clearSideChat: command({ payload: Chat, result: Empty }),
    settleUnsentQuestion: command({
      /** `restore`: behind what is typed; otherwise it is dropped. */
      payload: inChat({ restore: Schema.Boolean }),
      result: Empty,
    }),
    /**
     * Files were picked. Run it before copying them into the app's container: from here on they
     * show in the draft and hold a send back, and each ends with `finishAttachment`.
     */
    beginAttachments: command({
      payload: inChat({
        files: Schema.Array(
          Schema.Struct({ kind: AttachmentKind, name: Schema.String }).annotate({
            identifier: "PickedFile",
          }),
        ),
      }),
      /** One for each file, in order. */
      result: Schema.Struct({ ids: Schema.Array(Schema.String) }),
    }),
    /**
     * One is copied, or cannot be. What does not fit into the message is refused with an `error`
     * notice, and so is what could not be copied.
     */
    finishAttachment: command({
      payload: inChat({
        id: Schema.String,
        outcome: Schema.Union([
          Schema.Struct({ kind: Schema.Literal("copied"), file: CopiedFile }),
          Schema.Struct({ kind: Schema.Literal("failed"), problem: Schema.String }),
        ]).annotate({ identifier: "CopyOutcome" }),
      }),
      /** Whether the message carries it. Not when it was removed meanwhile. */
      result: Done,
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
