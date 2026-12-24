import * as Schema from "effect/Schema";

import { defineFeature, list, topic } from "../../bridge/define.ts";
import { CHATS_FILTERS } from "./model/chatsListModel.ts";

const Filter = Schema.Literals(CHATS_FILTERS).annotate({ identifier: "Filter" });

const Chip = Schema.Struct({
  filter: Filter,
  label: Schema.String,
  /** Null when the chip carries no count. */
  count: Schema.NullOr(Schema.Int),
  selected: Schema.Boolean,
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "Chip" });

/** A run of `rows`: sections list them in order, each `rowCount` long. */
const Section = Schema.Struct({
  id: Schema.Literals([
    "pinned",
    "active",
    "needs-you",
    "working",
    "recent",
    "settled",
    "snoozed",
    "hidden",
  ]).annotate({ identifier: "SectionKind" }),
  title: Schema.String,
  /** Chats in the section, without the delegated ones under them. */
  count: Schema.Int,
  rowCount: Schema.Int,
}).annotate({ identifier: "Section" });

const EmptyState = Schema.Struct({
  /** What its button does. */
  action: Schema.Literals(["connect-node", "add-project", "new-task", "clear-filter"]).annotate({
    identifier: "EmptyAction",
  }),
  title: Schema.String,
  detail: Schema.String,
  actionLabel: Schema.String,
}).annotate({ identifier: "EmptyState" });

const Row = Schema.Struct({
  id: Schema.String,
  environmentId: Schema.String,
  threadId: Schema.String,
  /** The row this delegated chat folds under; it follows that row directly. */
  parentId: Schema.NullOr(Schema.String),
  title: Schema.String,
  /** Machine, project and workspace in one line. */
  context: Schema.String,
  machineLabel: Schema.String,
  projectLabel: Schema.String,
  state: Schema.Literals([
    "needs-input",
    "delivery-unknown",
    "working",
    "connecting",
    "limited",
    "error",
    "reconnecting",
    "offline",
    "idle",
    "settled",
  ]).annotate({ identifier: "RowState" }),
  statusLabel: Schema.String,
  /** ISO instant. */
  updatedAt: Schema.String,
  pinned: Schema.Boolean,
  /** It woke from its snooze and has not been opened since. */
  woke: Schema.Boolean,
  /** "3 delegated · 2 working", on a row with delegated chats under it. */
  delegatedSummary: Schema.NullOr(Schema.String),
  /** "2 queued", when follow-ups wait on the machine. */
  queueLabel: Schema.NullOr(Schema.String),
  providerDriver: Schema.NullOr(Schema.String),
  providerLabel: Schema.NullOr(Schema.String),
}).annotate({ identifier: "Row" });

export const chatsContract = defineFeature("chats", {
  topics: {
    /** The chats of every connected machine, grouped by what they need. */
    list: topic({
      params: Schema.Struct({
        filter: Filter,
        /** One machine's chats, or null for all of them. */
        environmentId: Schema.NullOr(Schema.String),
        /** One project's chats (a project key), or null for all of them. */
        projectKey: Schema.NullOr(Schema.String),
      }),
      state: Schema.Struct({
        /** Some machine's first list is still on its way. */
        loading: Schema.Boolean,
        chips: Schema.Array(Chip),
        sections: Schema.Array(Section),
        /** Null while there is something to list. */
        emptyState: Schema.NullOr(EmptyState),
      }),
      lists: { rows: list(Row) },
    }),
  },
  commands: {},
});
