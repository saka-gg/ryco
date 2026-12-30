import * as Schema from "effect/Schema";
import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Project = { environmentId: Schema.String, projectId: Schema.String };
const Read = { ...Project, attempt: Schema.Int };
const Edit = { ...Project, revision: Schema.String, key: Schema.String };
const Text = Schema.NullOr(Schema.String);
const Filter = Schema.Literals(["open", "in_progress", "done", "all"]).annotate({
  identifier: "Filter",
});
const Tone = Schema.Literals(["open", "progress", "done", "closed", "unknown"]).annotate({
  identifier: "Tone",
});
const Row = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  stateLabel: Schema.String,
  tone: Tone,
  issueType: Text,
  assignee: Text,
  priority: Text,
  labels: Schema.Array(Schema.String),
  moreLabels: Schema.Int,
  updated: Text,
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "Row" });
const Header = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  stateLabel: Schema.String,
  tone: Tone,
  labels: Schema.Array(Schema.String),
  fields: Schema.Array(
    Schema.Struct({ label: Schema.String, value: Schema.String }).annotate({ identifier: "Field" }),
  ),
  url: Text,
  open: Text,
}).annotate({ identifier: "Header" });
const DetailRow = Schema.Struct({
  id: Schema.String,
  content: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("description"), body: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("section"), title: Schema.String, detail: Schema.String }),
    Schema.Struct({
      kind: Schema.Literal("comment"),
      author: Schema.String,
      time: Text,
      body: Schema.String,
    }),
    Schema.Struct({
      kind: Schema.Literal("linked"),
      number: Schema.String,
      title: Schema.String,
      status: Schema.String,
      url: Text,
    }),
    Schema.Struct({ kind: Schema.Literal("note"), text: Schema.String }),
  ]).annotate({ identifier: "DetailContent" }),
}).annotate({ identifier: "DetailRow" });
const Transition = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  question: Schema.String,
  detail: Schema.String,
  confirm: Schema.String,
}).annotate({ identifier: "Transition" });

export const projectWorkItemsContract = defineFeature("projectWorkItems", {
  topics: {
    /** A query change or filter change starts with searchAll false. Increment attempt to refresh. */
    list: topic({
      params: Schema.Struct({
        ...Read,
        state: Filter,
        query: Schema.String,
        searchAll: Schema.Boolean,
      }),
      state: Schema.Struct({
        title: Schema.String,
        linked: Schema.Boolean,
        filters: Schema.Array(
          Schema.Struct({ id: Filter, label: Schema.String, selected: Schema.Boolean }).annotate({
            identifier: "FilterChoice",
          }),
        ),
        search: Schema.String,
        searchAll: Text,
        notice: Text,
        loading: Text,
        problem: Text,
        retry: Text,
        empty: Schema.NullOr(
          Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
            identifier: "EmptyList",
          }),
        ),
      }),
      lists: { rows: list(Row) },
    }),
    /** Commands echo this reading's revision, including after a move confirmation. */
    detail: topic({
      params: Schema.Struct({ ...Read, key: Schema.String }),
      state: Schema.Struct({
        title: Schema.String,
        header: Schema.NullOr(Header),
        revision: Text,
        loading: Text,
        problem: Text,
        retry: Text,
        busy: Text,
        moveTo: Text,
        transitions: Schema.Array(Transition),
        comment: Text,
        draft: Schema.String,
        send: Schema.String,
        cancel: Schema.String,
        task: Text,
      }),
      lists: { rows: list(DetailRow) },
    }),
  },
  commands: {
    comment: command({
      payload: Schema.Struct({ ...Edit, body: Schema.String }),
      result: Empty,
      errors: ["failed"],
    }),
    transition: command({
      payload: Schema.Struct({ ...Edit, transitionId: Schema.String }),
      result: Empty,
      errors: ["failed"],
    }),
    addTask: command({
      payload: Schema.Struct(Edit),
      result: Schema.Struct({ taskId: Text }),
      errors: ["failed"],
    }),
  },
});
