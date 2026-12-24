import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const ThreadReference = Schema.Struct({
  environmentId: Schema.String,
  threadId: Schema.String,
});

const Row = Schema.Struct({
  id: Schema.String,
  /** ISO instant. */
  createdAt: Schema.String,
  /**
   * `work` is one step of the agent (a command, an edit), `notice` a divider
   * the conversation carries (compacted context, a changed model).
   */
  kind: Schema.Literals([
    "user",
    "assistant",
    "system",
    "work",
    "notice",
    "plan",
    "question",
  ]).annotate({ identifier: "RowKind" }),
  /** Markdown for messages and plans, plain text otherwise. Grows while a reply streams. */
  text: Schema.String,
  /** A second line: what a step ran, or the answer to a question. */
  detail: Schema.NullOr(Schema.String),
  /** More of this message is on its way. */
  streaming: Schema.Boolean,
  /** The machine sent only the start of a very long message. */
  truncated: Schema.Boolean,
  failed: Schema.Boolean,
}).annotate({ identifier: "Row" });

export const threadContract = defineFeature("thread", {
  topics: {
    /**
     * One chat's conversation, live while subscribed: the subscription is what
     * keeps the machine streaming it.
     */
    timeline: topic({
      params: ThreadReference,
      state: Schema.Struct({
        /** `missing`: the machine no longer has the chat. */
        phase: Schema.Literals(["loading", "ready", "missing"]).annotate({ identifier: "Phase" }),
        title: Schema.String,
        /** Machine and project. */
        subtitle: Schema.String,
        statusLabel: Schema.String,
        working: Schema.Boolean,
        hasOlder: Schema.Boolean,
        loadingOlder: Schema.Boolean,
        /** Why older messages could not be read, once that failed. */
        olderError: Schema.NullOr(Schema.String),
      }),
      lists: { rows: list(Row, { appendable: ["text"] }) },
    }),
  },
  commands: {
    /** Reads the messages before the oldest one held. Answers once they are in the timeline. */
    loadOlder: command({
      payload: ThreadReference,
      result: Empty,
      errors: ["not-loaded"],
    }),
  },
});
