import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, topic } from "../../bridge/define.ts";

const ChatReference = { environmentId: Schema.String, threadId: Schema.String };
const Chat = Schema.Struct(ChatReference);
const Text = Schema.NullOr(Schema.String);

/** The reply being read aloud. */
const Reply = Schema.Struct({
  ...ChatReference,
  messageId: Schema.String,
  phase: Schema.Literals(["loading", "speaking", "paused"]).annotate({ identifier: "ReadPhase" }),
  /** From 0 to 1. */
  progress: Schema.Number,
  /** How it begins, to tell its language by. */
  sample: Schema.String,
}).annotate({ identifier: "Reply" });

/** What the app's synthesizer says now. A new id is a new piece; the same one goes on. */
const Utterance = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
  /** An `AVSpeechUtterance` rate. */
  rate: Schema.Number,
  /** An installed voice; null leaves it to the app, which picks one for the text's language. */
  voice: Text,
  isPaused: Schema.Boolean,
}).annotate({ identifier: "Utterance" });

const Rate = Schema.Struct({
  rate: Schema.Number,
  label: Schema.String,
  isSelected: Schema.Boolean,
}).annotate({ identifier: "Rate" });

const DictationDraft = Schema.Struct({
  /** Counts up with every text this chat's dictation writes. */
  revision: Schema.Int,
  text: Schema.String,
  /** In UTF-16 units. */
  cursor: Schema.Int,
}).annotate({ identifier: "DictationDraft" });

const DictationFailure = Schema.Literals([
  "aborted",
  "no-speech",
  "not-allowed",
  "audio-capture",
  "service-not-allowed",
  "unknown",
]).annotate({ identifier: "DictationFailure" });

const DictationEvent = Schema.Union([
  /** The microphone is open. */
  Schema.Struct({ kind: Schema.Literal("listening") }),
  /** The words since the last final piece; the next ones start a new piece after a final one. */
  Schema.Struct({
    kind: Schema.Literal("heard"),
    text: Schema.String,
    isFinal: Schema.Boolean,
  }),
  /** Why it stops; `ended` still follows. */
  Schema.Struct({ kind: Schema.Literal("failed"), reason: DictationFailure }),
  Schema.Struct({ kind: Schema.Literal("ended") }),
]).annotate({ identifier: "DictationEvent" });

/** Replies read aloud, words dictated into the composer, and the feel of a reply that arrives. */
export const voiceContract = defineFeature("voice", {
  topics: {
    /** The app's one reader. */
    reader: topic({
      params: Empty,
      state: Schema.Struct({
        reply: Schema.NullOr(Reply),
        utterance: Schema.NullOr(Utterance),
        /** The synthesizer failed; until the next reply is read. */
        error: Text,
        /** What the reader's controls are called. */
        labels: Schema.Struct({
          start: Schema.String,
          stop: Schema.String,
          pause: Schema.String,
          resume: Schema.String,
          title: Schema.String,
          show: Schema.String,
          speed: Schema.String,
          failed: Schema.String,
        }).annotate({ identifier: "ReaderLabels" }),
        rates: Schema.Array(Rate),
      }),
      lists: {},
    }),
    /** Dictation into one chat's composer. */
    dictation: topic({
      params: Chat,
      state: Schema.Struct({
        phase: Schema.Literals(["idle", "preparing", "listening", "finishing", "error"]).annotate({
          identifier: "DictationPhase",
        }),
        /** The recording the app has to run now; it is over when this changes. */
        run: Text,
        /** The text for the field, and the caret behind what was said. */
        draft: Schema.NullOr(DictationDraft),
        /** The phase in words, or what went wrong. */
        message: Schema.String,
        /** The way to the system's settings, when only they can help. */
        settingsLabel: Text,
        labels: Schema.Struct({
          start: Schema.String,
          startHint: Schema.String,
          finish: Schema.String,
          cancel: Schema.String,
          dismiss: Schema.String,
        }).annotate({ identifier: "DictationLabels" }),
      }),
      lists: {},
    }),
    /** Rises each time an arriving reply should be felt. Follows the setting. */
    streamTicks: topic({
      params: Chat,
      state: Schema.Struct({ count: Schema.Int }),
      lists: {},
    }),
  },
  commands: {
    /** Reads a reply, or stops when it is the one being read. Null is the chat's last reply. */
    toggleReading: command({
      payload: Schema.Struct({ ...ChatReference, messageId: Text }),
      result: Empty,
      errors: ["nothing-to-read", "dictating"],
    }),
    pauseReading: command({ payload: Empty, result: Empty }),
    resumeReading: command({ payload: Empty, result: Empty }),
    stopReading: command({ payload: Empty, result: Empty }),
    /** The chat is closed: its reply is no longer read, and nothing is dictated into it. */
    leaveChat: command({ payload: Chat, result: Empty }),
    /** Also the speed on the appearance page. */
    setReadingRate: command({ payload: Schema.Struct({ rate: Schema.Number }), result: Empty }),
    /** How a piece ended by itself. */
    reportUtterance: command({
      payload: Schema.Struct({ id: Schema.String, finished: Schema.Boolean }),
      result: Empty,
    }),
    /** What iOS did to the sound of the app. */
    reportAudio: command({
      payload: Schema.Struct({
        event: Schema.Literals([
          "interruption-began",
          "interruption-ended",
          "interruption-ended-resume",
          "route-lost",
        ]).annotate({ identifier: "AudioEvent" }),
      }),
      result: Empty,
    }),

    /** The composer's text and selection, where the words go. */
    startDictation: command({
      payload: Schema.Struct({
        ...ChatReference,
        text: Schema.String,
        start: Schema.Int,
        end: Schema.Int,
      }),
      result: Empty,
    }),
    /** Which language to listen for. Null: none can be, and the topic says so. */
    chooseDictationLanguage: command({
      payload: Schema.Struct({
        run: Schema.String,
        /** The keyboard's, while one is up. */
        keyboard: Text,
        /** The person's own, best first. */
        preferred: Schema.Array(Schema.String),
        /** Those this phone can recognize without a server. */
        onDevice: Schema.Array(Schema.String),
      }),
      result: Schema.Struct({ locale: Text }),
    }),
    reportDictation: command({
      payload: Schema.Struct({ run: Schema.String, event: DictationEvent }),
      result: Empty,
    }),
    /** Ends listening. `finish` keeps what is still being worked out, `keep` only what shows. */
    endDictation: command({
      payload: Schema.Struct({
        ...ChatReference,
        how: Schema.Literals(["finish", "keep", "cancel", "dismiss"]).annotate({
          identifier: "DictationEnd",
        }),
      }),
      result: Empty,
    }),
  },
});

export type DictationEvent =
  (typeof voiceContract)["commands"]["reportDictation"]["payload"]["Type"];
