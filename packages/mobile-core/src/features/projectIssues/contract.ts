import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Project = { environmentId: Schema.String, projectId: Schema.String };
const Read = { ...Project, attempt: Schema.Int };
const Edit = { ...Project, revision: Schema.String };
const EditIssue = { ...Edit, number: Schema.String };
const Text = Schema.NullOr(Schema.String);
const Panel = { title: Schema.String, loading: Text, problem: Text, retry: Text };
const Filter = Schema.Literals(["open", "closed", "all"]).annotate({ identifier: "Filter" });
const Chip = {
  name: Schema.String,
  colors: Schema.NullOr(
    Schema.Struct({
      backgroundColor: Schema.String,
      borderColor: Schema.String,
      color: Schema.String,
    }).annotate({ identifier: "Colors" }),
  ),
};
const Issue = {
  number: Schema.String,
  title: Schema.String,
  author: Text,
  updated: Text,
  state: Schema.Literals(["open", "closed"]).annotate({ identifier: "IssueState" }),
  stateLabel: Schema.String,
  labels: Schema.Array(Schema.Struct(Chip).annotate({ identifier: "Label" })),
};
const Row = Schema.Struct({
  id: Schema.String,
  ...Issue,
  moreLabels: Schema.Int,
  comments: Schema.Int,
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "Row" });
const Header = Schema.Struct({
  ...Issue,
  assigned: Text,
  linked: Text,
  linkedPullRequests: Schema.Array(Schema.String),
  url: Text,
  open: Text,
}).annotate({ identifier: "Header" });
const DetailRow = Schema.Struct({
  id: Schema.String,
  content: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("body"), body: Schema.String }),
    Schema.Struct({ kind: Schema.Literal("section"), title: Schema.String, detail: Schema.String }),
    Schema.Struct({
      kind: Schema.Literal("comment"),
      author: Schema.String,
      time: Text,
      body: Schema.String,
    }),
    Schema.Struct({ kind: Schema.Literal("note"), text: Schema.String }),
  ]).annotate({ identifier: "DetailContent" }),
}).annotate({ identifier: "DetailRow" });
const Draft = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  labels: Schema.Array(Schema.String),
  assignees: Schema.Array(Schema.String),
}).annotate({ identifier: "Draft" });
const EditDraft = Schema.Struct({ ...Edit, draft: Draft });

export const projectIssuesContract = defineFeature("projectIssues", {
  topics: {
    /** Reset searchAll when state or query changes. Increment attempt to refresh. */
    list: topic({
      params: Schema.Struct({
        ...Read,
        state: Filter,
        query: Schema.String,
        searchAll: Schema.Boolean,
      }),
      state: Schema.Struct({
        ...Panel,
        search: Schema.String,
        searchAll: Text,
        notice: Text,
        newIssue: Text,
        filters: Schema.Array(
          Schema.Struct({
            id: Filter,
            label: Schema.String,
            selected: Schema.Boolean,
          }).annotate({ identifier: "FilterChoice" }),
        ),
        empty: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            detail: Schema.String,
          }).annotate({ identifier: "EmptyList" }),
        ),
      }),
      lists: { rows: list(Row) },
    }),
    /** Echo the displayed number and revision when sending a comment or adding a task. */
    detail: topic({
      params: Schema.Struct({ ...Read, number: Schema.String }),
      state: Schema.Struct({
        ...Panel,
        header: Schema.NullOr(Header),
        revision: Text,
        busy: Text,
        task: Text,
        comment: Text,
        draft: Schema.String,
        send: Schema.String,
        cancel: Schema.String,
      }),
      lists: { rows: list(DetailRow) },
    }),
    /** Keep draft edits on the phone. Only send them for an explicit create or polish. */
    newIssue: topic({
      params: Schema.Struct(Read),
      state: Schema.Struct({
        ...Panel,
        revision: Text,
        busy: Text,
        notice: Text,
        subject: Schema.String,
        titleHint: Schema.String,
        body: Schema.String,
        bodyHint: Schema.String,
        labels: Schema.String,
        assignees: Schema.String,
        create: Text,
        polish: Text,
        cancel: Schema.String,
      }),
      lists: {
        labels: list(
          Schema.Struct({ id: Schema.String, ...Chip }).annotate({ identifier: "LabelChoice" }),
        ),
        assignees: list(
          Schema.Struct({ id: Schema.String, label: Schema.String }).annotate({
            identifier: "Assignee",
          }),
        ),
      },
    }),
  },
  commands: {
    comment: command({
      payload: Schema.Struct({ ...EditIssue, body: Schema.String }),
      result: Empty,
      errors: ["failed"],
    }),
    addTask: command({
      payload: Schema.Struct(EditIssue),
      result: Schema.Struct({ taskId: Text }),
      errors: ["failed"],
    }),
    create: command({
      payload: EditDraft,
      result: Schema.Struct({ number: Schema.String }),
      errors: ["failed"],
    }),
    polish: command({
      payload: EditDraft,
      result: Schema.Struct({ draft: Draft }),
      errors: ["failed"],
    }),
  },
});
