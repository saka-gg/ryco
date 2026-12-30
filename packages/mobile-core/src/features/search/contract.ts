import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, topic } from "../../bridge/define.ts";
import { SEARCH_SCOPES } from "./model/searchModel.ts";

const Scope = Schema.Literals(SEARCH_SCOPES).annotate({ identifier: "Scope" });
const Filter = Schema.Literals(["everything", ...SEARCH_SCOPES]).annotate({ identifier: "Filter" });
const Repositories = Schema.Literals(["selected", "all"]).annotate({ identifier: "Repositories" });

/** Where a result leads. */
const Target = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("chat"),
    environmentId: Schema.String,
    threadId: Schema.String,
    /** The matched message, which the chat opens at. */
    messageId: Schema.NullOr(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("task"),
    environmentId: Schema.String,
    taskId: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("pull-request"),
    environmentId: Schema.String,
    projectId: Schema.String,
    number: Schema.String,
  }),
]).annotate({ identifier: "Target" });

const Result = Schema.Struct({
  id: Schema.String,
  /** An SF Symbol's name. */
  symbol: Schema.String,
  /** The query's words are highlighted in the title and the snippet. */
  title: Schema.String,
  snippet: Schema.NullOr(Schema.String),
  detail: Schema.NullOr(Schema.String),
  trailing: Schema.NullOr(Schema.String),
  /** What marks a temporary chat, or a message of one; null on every other result. */
  temporaryLabel: Schema.NullOr(Schema.String),
  accessibilityLabel: Schema.String,
  target: Target,
}).annotate({ identifier: "Result" });

const Section = Schema.Struct({
  scope: Scope,
  title: Schema.String,
  /** Still asking; what was found so far shows. */
  loading: Schema.Boolean,
  results: Schema.Array(Result),
  /** Chooses the scope alone, with everything it found. */
  showAllLabel: Schema.NullOr(Schema.String),
}).annotate({ identifier: "Section" });

const Copy = Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
  identifier: "Copy",
});

/**
 * One search across chats, message text, pull requests and tasks. A scope lists 20 results at
 * most; of messages, 20 from each machine.
 */
export const searchContract = defineFeature("search", {
  topics: {
    screen: topic({
      params: Empty,
      state: Schema.Struct({
        placeholder: Schema.String,
        fieldLabel: Schema.String,
        scopes: Schema.Array(Schema.Struct({ filter: Filter, label: Schema.String })),
        scopesLabel: Schema.String,
        repositories: Schema.Array(
          Schema.Struct({ repositories: Repositories, label: Schema.String }),
        ),
        repositoriesLabel: Schema.String,
        /** What the sections answer; null while nothing is searched. */
        query: Schema.NullOr(Schema.String),
        notice: Schema.NullOr(
          Schema.Struct({ text: Schema.String, actionLabel: Schema.NullOr(Schema.String) }),
        ),
        sections: Schema.Array(Section),
        /** In place of results. */
        empty: Schema.NullOr(
          Schema.Union([
            Schema.Struct({ kind: Schema.Literal("copy"), copy: Copy }),
            Schema.Struct({ kind: Schema.Literal("searching"), label: Schema.String }),
          ]).annotate({ identifier: "Empty" }),
        ),
      }),
      lists: {},
    }),
  },
  commands: {
    /** What the person asks now, all of it; a screen that opens says so first. */
    ask: command({
      payload: Schema.Struct({ text: Schema.String, filter: Filter, repositories: Repositories }),
      result: Empty,
    }),
    /** Whether the screen is in front: unfinished host answers are asked for again only then. */
    setFocused: command({ payload: Schema.Struct({ focused: Schema.Boolean }), result: Empty }),
    /** The person opened this result. */
    opened: command({ payload: Schema.Struct({ resultId: Schema.String }), result: Empty }),
    /** The notice's button. */
    refresh: command({ payload: Empty, result: Empty }),
  },
});
