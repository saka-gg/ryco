import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Chat = { environmentId: Schema.String, threadId: Schema.String };
const Run = { ...Chat, runId: Schema.String };
const Text = Schema.NullOr(Schema.String);

const Note = Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
  identifier: "Note",
});

const RunTone = Schema.Literals(["working", "ended", "failed"]).annotate({
  identifier: "RunTone",
});

const Script = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** The command, and that it also runs by itself on new worktrees. */
  detail: Schema.String,
  /** An SF Symbol. */
  symbol: Schema.String,
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "Script" });

const RunRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  /** "Running for 2m". */
  status: Schema.String,
  tone: RunTone,
}).annotate({ identifier: "RunRow" });

export const scriptsContract = defineFeature("scripts", {
  topics: {
    /** A chat's scripts, and what this phone started in it. */
    page: topic({
      params: Schema.Struct(Chat),
      state: Schema.Struct({
        /** In place of the page. */
        missing: Schema.NullOr(Note),
        project: Schema.String,
        /** Why nothing can be started now; null when it can. */
        blocked: Text,
        canRun: Schema.Boolean,
        /** Below the field: where a command runs. */
        place: Schema.String,
        /** In place of the scripts; null when there are some. */
        noScripts: Text,
        texts: Schema.Struct({
          title: Schema.String,
          runs: Schema.String,
          command: Schema.String,
          commandLabel: Schema.String,
          placeholder: Schema.String,
          run: Schema.String,
        }).annotate({ identifier: "PageTexts" }),
      }),
      lists: { scripts: list(Script), runs: list(RunRow) },
    }),
    /** What one run printed, as it comes. */
    output: topic({
      params: Schema.Struct(Run),
      state: Schema.Struct({
        /** In place of the output: this phone no longer knows the run. */
        missing: Schema.NullOr(Note),
        title: Schema.String,
        command: Schema.String,
        status: Schema.String,
        tone: RunTone,
        /** What went wrong, or that this is what was printed before the connection went. */
        notice: Text,
        /** Above the lines: older ones are not here. */
        cut: Text,
        /** In place of the lines; null when there are some. */
        empty: Text,
        canStop: Schema.Boolean,
        /** Control-C did not end it: closing the terminal does. */
        canForce: Schema.Boolean,
        canClose: Schema.Boolean,
        /** The chat's terminal it runs in; null when there is none to open. */
        terminalId: Text,
        texts: Schema.Struct({
          stop: Schema.String,
          force: Schema.String,
          close: Schema.String,
          copy: Schema.String,
          copied: Schema.String,
          more: Schema.String,
          newest: Schema.String,
          openTerminal: Schema.String,
          done: Schema.String,
        }).annotate({ identifier: "OutputTexts" }),
      }),
      lists: {
        lines: list(
          Schema.Struct({ id: Schema.String, text: Schema.String }).annotate({
            identifier: "OutputLine",
          }),
        ),
      },
    }),
  },
  commands: {
    /** Starts one of the project's scripts, or what was typed. Answers before it runs. */
    run: command({
      payload: Schema.Struct({ ...Chat, scriptId: Text, command: Text }),
      result: Schema.Struct({ runId: Schema.String }),
      errors: ["failed"],
    }),
    /** Asks the command to end, as Control-C does. */
    stop: command({ payload: Schema.Struct(Run), result: Empty, errors: ["failed"] }),
    /** Ends the terminal with what still runs in it, and forgets the run. */
    close: command({ payload: Schema.Struct(Run), result: Empty, errors: ["failed"] }),
  },
});
