import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Chat = { environmentId: Schema.String, threadId: Schema.String };
const Text = Schema.NullOr(Schema.String);
const ChatRef = Schema.Struct(Chat).annotate({ identifier: "Chat" });

const Fact = Schema.Struct({
  id: Schema.Literals(["moves", "stays", "ends"]).annotate({ identifier: "FactKind" }),
  title: Schema.String,
  text: Schema.String,
}).annotate({ identifier: "Fact" });

const Target = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** What the chat continues with there, or why it cannot. */
  detail: Schema.String,
  enabled: Schema.Boolean,
  selected: Schema.Boolean,
  /** Only the project is missing there: the button that copies it first. */
  copyProject: Text,
}).annotate({ identifier: "Target" });

export const continueElsewhereContract = defineFeature("continueElsewhere", {
  topics: {
    /** Moving one chat to another machine: where to, what goes along, and how far it is. */
    page: topic({
      params: Schema.Struct(Chat),
      state: Schema.Struct({
        title: Schema.String,
        /** In place of the page. */
        missing: Schema.NullOr(
          Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
            identifier: "Missing",
          }),
        ),
        projectId: Text,
        intro: Schema.String,
        /** Why this chat cannot move now. */
        blocked: Text,
        /** The last attempt's end. */
        failure: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            message: Schema.String,
            detail: Text,
          }).annotate({ identifier: "Failure" }),
        ),
        targetsTitle: Schema.String,
        /** In place of the machines; null when there are some. */
        noTargets: Text,
        /** Why the picked machine cannot take what is in the checkout. */
        warning: Text,
        facts: Schema.Array(Fact),
        /** What happens now, while it moves. */
        progress: Schema.NullOr(
          Schema.Struct({
            label: Schema.String,
            /** 0 to 1; null while nothing can be counted. */
            fraction: Schema.NullOr(Schema.Number),
            hint: Schema.String,
          }).annotate({ identifier: "Progress" }),
        ),
        start: Schema.String,
        canStart: Schema.Boolean,
        /** Null once the other machine has begun: it cannot be stopped any more. */
        stop: Text,
      }),
      lists: { targets: list(Target) },
    }),
    /** The chat to show because a move opened it there or gave it back. */
    arrival: topic({
      params: Empty,
      state: Schema.Struct({
        /** Changes with each of them. */
        count: Schema.Int,
        chat: Schema.NullOr(ChatRef),
        /** Only while this chat is in front; null always. */
        from: Schema.NullOr(ChatRef),
      }),
      lists: {},
    }),
  },
  commands: {
    pick: command({
      payload: Schema.Struct({ ...Chat, targetId: Schema.String }),
      result: Empty,
      errors: [],
    }),
    start: command({ payload: Schema.Struct(Chat), result: Empty, errors: [] }),
    stop: command({ payload: Schema.Struct(Chat), result: Empty, errors: [] }),
  },
});
