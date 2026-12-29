import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Text = Schema.NullOr(Schema.String);

const ThreadReference = Schema.Struct({
  environmentId: Schema.String,
  threadId: Schema.String,
});

/** Everything about an open terminal names the session it is about; one of an ended session is dropped. */
const inSession = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct({ session: Schema.String, ...fields });

const Question = Schema.Struct({
  title: Schema.String,
  message: Schema.String,
  confirm: Schema.String,
}).annotate({ identifier: "Question" });

/** In place of the output: there is none, and why. */
const Placeholder = Schema.Struct({
  title: Schema.String,
  detail: Schema.String,
  /** The button that starts a terminal; null when none can be started now. */
  start: Text,
}).annotate({ identifier: "Placeholder" });

const Notice = Schema.Struct({
  text: Schema.String,
  /** The button that starts the ended shell again. */
  restart: Text,
}).annotate({ identifier: "Notice" });

const Failure = Schema.Struct({
  title: Schema.String,
  detail: Schema.String,
}).annotate({ identifier: "Failure" });

const Colors = Schema.Struct({
  foreground: Schema.String,
  background: Schema.String,
  cursor: Schema.String,
  selection: Schema.String,
  /** The sixteen ANSI colors, in their order. */
  ansi: Schema.Array(Schema.String),
}).annotate({ identifier: "Colors" });

/** The screen's fixed texts, in the app's language. */
const Labels = Schema.Struct({
  title: Schema.String,
  list: Schema.String,
  newTerminal: Schema.String,
  menu: Schema.String,
  reload: Schema.String,
  clear: Schema.String,
  restart: Schema.String,
  close: Schema.String,
  closeAndDelete: Schema.String,
  copy: Schema.String,
  copyAll: Schema.String,
  copied: Schema.String,
  paste: Schema.String,
  selectAll: Schema.String,
  largerText: Schema.String,
  smallerText: Schema.String,
  showKeyboard: Schema.String,
  hideKeyboard: Schema.String,
  toEnd: Schema.String,
  cancel: Schema.String,
  done: Schema.String,
  dismiss: Schema.String,
  type: Schema.String,
  output: Schema.String,
  noOutput: Schema.String,
  newOutput: Schema.String,
  covered: Schema.String,
  input: Schema.String,
  secretInput: Schema.String,
}).annotate({ identifier: "Labels" });

const Session = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  state: Schema.Literals(["starting", "idle", "working", "waiting", "ended", "failed"]).annotate({
    identifier: "SessionState",
  }),
  stateLabel: Schema.String,
  /** Shown on this screen. */
  isShown: Schema.Boolean,
  /** Asked before it closes; null when nothing would be lost. */
  closeQuestion: Schema.NullOr(Question),
  deleteQuestion: Question,
}).annotate({ identifier: "Session" });

/** What the emulator has to do next. Rows are in order and leave once `progress` named them. */
const Output = Schema.Struct({
  id: Schema.String,
  /** Counts up within a session. */
  number: Schema.Number,
  terminalId: Schema.String,
  kind: Schema.Literals([
    /** Start over with this scrollback; it answers nothing the scrollback asks. */
    "replace",
    "write",
    "clear",
    /** The terminal is gone. */
    "forget",
  ]).annotate({ identifier: "OutputKind" }),
  data: Schema.String,
}).annotate({ identifier: "Output" });

const Key = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals([
    "escape",
    "tab",
    "control",
    "option",
    "interrupt",
    "up",
    "down",
    "left",
    "right",
    "pipe",
    "slash",
    "hyphen",
    "tilde",
    "home",
    "end",
    "page-up",
    "page-down",
    "search",
    "end-of-input",
    "suspend",
    "clear-screen",
  ]).annotate({ identifier: "BarKeyKind" }),
  /** Read aloud. */
  name: Schema.String,
}).annotate({ identifier: "BarKey" });

export const terminalContract = defineFeature("terminal", {
  topics: {
    /** A chat's terminals and the one shown. It runs while subscribed; the shells run on after it. */
    screen: topic({
      params: ThreadReference,
      state: Schema.Struct({
        /** Changes when the emulators have to start over; `resize` answers it with their size. */
        session: Schema.String,
        /** The terminal shown, null while there is none. */
        terminalId: Text,
        title: Schema.String,
        placeholder: Schema.NullOr(Placeholder),
        /** What is being waited for, while there is no output to show yet. */
        loading: Text,
        notice: Schema.NullOr(Notice),
        failure: Schema.NullOr(Failure),
        /** The person may type into the shown terminal now. */
        writable: Schema.Boolean,
        /** A password or code is being asked for: nothing on the screen may be kept or shown elsewhere. */
        secretInput: Schema.Boolean,
        /** An agent handed the shown terminal over and waits for the person. */
        handedOver: Schema.Boolean,
        pasting: Schema.Boolean,
        /** The shown terminal can be cleared, restarted and closed now. */
        canChange: Schema.Boolean,
        canCreate: Schema.Boolean,
        /** Why there can be no further terminal, when there are too many. */
        createHint: Text,
        fontSize: Schema.Number,
        minFontSize: Schema.Number,
        maxFontSize: Schema.Number,
        colors: Colors,
        labels: Labels,
      }),
      lists: { terminals: list(Session), output: list(Output), keys: list(Key) },
    }),
  },
  commands: {
    /** Makes a terminal the one its chat's screen shows, also before that screen opens. */
    show: command({
      payload: Schema.Struct({ ...ThreadReference.fields, terminalId: Schema.String }),
      result: Empty,
    }),
    /** The size the shown terminal is drawn at. The first of a session says its emulators are ready. */
    resize: command({
      payload: inSession({ columns: Schema.Number, rows: Schema.Number }),
      result: Empty,
    }),
    /** Every output row up to `number` was read. */
    progress: command({ payload: inSession({ number: Schema.Number }), result: Empty }),
    /** What was typed, as the bytes a terminal sends for it. */
    type: command({
      payload: inSession({ terminalId: Schema.String, data: Schema.String }),
      result: Empty,
    }),
    /** Pastes text, or answers with what to ask first. */
    paste: command({
      payload: inSession({
        terminalId: Schema.String,
        text: Schema.String,
        /** The program takes a paste as one piece. */
        bracketed: Schema.Boolean,
        confirmed: Schema.Boolean,
      }),
      result: Schema.Struct({ question: Schema.NullOr(Question) }),
    }),
    start: command({ payload: inSession({}), result: Empty }),
    create: command({ payload: inSession({}), result: Empty }),
    reload: command({ payload: inSession({}), result: Empty }),
    clear: command({ payload: inSession({}), result: Empty }),
    restart: command({ payload: inSession({}), result: Empty }),
    close: command({
      payload: inSession({ terminalId: Schema.String, deleteOutput: Schema.Boolean }),
      result: Empty,
    }),
    dismissFailure: command({ payload: inSession({}), result: Empty }),
    /** Remembered for every terminal on this phone. Null goes back to the size that follows the app's text. */
    setFontSize: command({
      payload: Schema.Struct({ size: Schema.NullOr(Schema.Number) }),
      result: Empty,
    }),
  },
});

type Screen = (typeof terminalContract)["topics"]["screen"];
export type WireTerminalState = Screen["state"]["Type"];
export type WireTerminalSession = Screen["lists"]["terminals"]["item"]["Type"];
export type WireTerminalOutput = Screen["lists"]["output"]["item"]["Type"];
export type WireTerminalKey = Screen["lists"]["keys"]["item"]["Type"];
