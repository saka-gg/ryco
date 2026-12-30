import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Project = { environmentId: Schema.String, projectId: Schema.String };
const Read = Schema.Struct({ ...Project, attempt: Schema.Number.check(Schema.isInt()) });
// Edits name the precise reading on which the person made their choice.
const Edit = { ...Project, revision: Schema.String };
const Panel = {
  title: Schema.String,
  loading: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  retry: Schema.NullOr(Schema.String),
  revision: Schema.NullOr(Schema.String),
  saving: Schema.NullOr(Schema.String),
  cancel: Schema.String,
};

const Choice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  selected: Schema.Boolean,
}).annotate({ identifier: "Choice" });

const Row = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["select", "text", "model"]).annotate({ identifier: "RowKind" }),
  label: Schema.String,
  value: Schema.String,
  source: Schema.String,
  detail: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
  placeholder: Schema.NullOr(Schema.String),
  choices: Schema.Array(Choice),
  reset: Schema.NullOr(Schema.String),
}).annotate({ identifier: "Row" });

const Model = Schema.Struct({
  ...Choice.fields,
  disabled: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
}).annotate({ identifier: "Model" });

const Group = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  models: Schema.Array(Model),
  legacy: Schema.Array(Model),
  notice: Schema.NullOr(Schema.String),
}).annotate({ identifier: "Group" });

const Option = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  choices: Schema.Array(Choice),
}).annotate({ identifier: "Option" });

const Fields = Schema.Struct({
  jiraConnectionValue: Schema.String,
  jiraProjectKeys: Schema.String,
  bitbucketConnectionValue: Schema.String,
  bitbucketWorkspace: Schema.String,
  bitbucketRepoSlug: Schema.String,
  defaultIssueTypeName: Schema.String,
  branchNameTemplate: Schema.String,
  commitMessageTemplate: Schema.String,
  pullRequestTitleTemplate: Schema.String,
  smartLinkingEnabled: Schema.Boolean,
  autoAttachWorkItems: Schema.Boolean,
}).annotate({ identifier: "Fields" });

const LinkTexts = Schema.Struct({
  jira: Schema.String,
  jiraDetail: Schema.String,
  jiraPicker: Schema.String,
  keys: Schema.String,
  keysHint: Schema.String,
  bitbucket: Schema.String,
  bitbucketDetail: Schema.String,
  bitbucketPicker: Schema.String,
  workspace: Schema.String,
  slug: Schema.String,
  advanced: Schema.String,
  hideAdvanced: Schema.String,
  issueType: Schema.String,
  issueTypeHint: Schema.String,
  branch: Schema.String,
  commit: Schema.String,
  pullRequest: Schema.String,
  templatesHint: Schema.String,
  smartLinks: Schema.String,
  smartDetail: Schema.String,
  attach: Schema.String,
  attachDetail: Schema.String,
  footer: Schema.String,
  save: Schema.String,
}).annotate({ identifier: "LinkTexts" });

export const projectNodeSettingsContract = defineFeature("projectNodeSettings", {
  topics: {
    defaults: topic({
      params: Read,
      state: Schema.Struct({
        ...Panel,
        submodules: Schema.NullOr(
          Schema.Struct({
            label: Schema.String,
            value: Schema.String,
            detail: Schema.String,
          }).annotate({ identifier: "Submodules" }),
        ),
      }),
      lists: { rows: list(Row) },
    }),
    /** Uses the open defaults panel. A search never rereads the machine. */
    models: topic({
      params: Schema.Struct({ ...Edit, query: Schema.String }),
      state: Schema.Struct({
        title: Schema.String,
        search: Schema.String,
        legacy: Schema.String,
        hideLegacy: Schema.String,
        notice: Schema.NullOr(Schema.String),
        options: Schema.Array(Option),
      }),
      lists: { groups: list(Group) },
    }),
    /** Keep local text edits until save succeeds. Never rebase a draft onto a newer revision. */
    link: topic({
      params: Read,
      state: Schema.Struct({
        ...Panel,
        fields: Schema.NullOr(Fields),
        jira: Schema.Array(Choice),
        bitbucket: Schema.Array(Choice),
        jiraLabel: Schema.String,
        bitbucketLabel: Schema.String,
        unlink: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            detail: Schema.String,
            confirm: Schema.String,
            label: Schema.String,
          }).annotate({ identifier: "Unlink" }),
        ),
        texts: LinkTexts,
      }),
      lists: {},
    }),
  },
  commands: {
    /** A row choice id, the typed prefix, a model key, or a model option choice id. */
    saveDefault: command({
      payload: Schema.Struct({
        ...Edit,
        kind: Schema.Literals(["select", "text", "reset", "model", "option"]).annotate({
          identifier: "EditKind",
        }),
        row: Schema.String,
        value: Schema.String,
      }),
      result: Empty,
      errors: ["failed"],
    }),
    saveLink: command({
      payload: Schema.Struct({ ...Edit, fields: Fields }),
      result: Empty,
      errors: ["failed"],
    }),
    /** Only after the person accepted the panel's unlink question. */
    unlinkJira: command({ payload: Schema.Struct(Edit), result: Empty, errors: ["failed"] }),
  },
});
