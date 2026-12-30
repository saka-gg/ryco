import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Project = { environmentId: Schema.String, projectId: Schema.String };
const Target = { ...Project, worktreeId: Schema.String };
const Text = Schema.NullOr(Schema.String);
const Workspace = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Text,
  value: Text,
  busy: Schema.Boolean,
  archive: Text,
  restore: Text,
  reviewDelete: Text,
}).annotate({ identifier: "Workspace" });

const Review = Schema.Struct({
  title: Schema.String,
  name: Schema.String,
  branch: Text,
  close: Schema.String,
  loading: Text,
  effect: Text,
  loss: Text,
  facts: Text,
  summary: Text,
  blockers: Text,
  conversations: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      detail: Schema.String,
      deleting: Schema.Boolean,
    }).annotate({ identifier: "Conversations" }),
  ),
  failure: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      detail: Text,
      partial: Schema.Boolean,
    }).annotate({ identifier: "Failure" }),
  ),
  retry: Text,
  applying: Schema.Boolean,
  /** Pass this token back unchanged. A new preview invalidates the previous token. */
  confirmation: Schema.NullOr(
    Schema.Struct({
      token: Schema.String,
      label: Schema.String,
      question: Text,
      warning: Text,
    }).annotate({ identifier: "Confirmation" }),
  ),
}).annotate({ identifier: "Review" });

export const projectWorkspacesContract = defineFeature("projectWorkspaces", {
  topics: {
    section: topic({
      params: Schema.Struct(Project),
      state: Schema.Struct({
        title: Schema.String,
        disk: Schema.String,
        total: Schema.String,
        measuring: Schema.Boolean,
        measure: Text,
        diskError: Text,
        footer: Schema.String,
        status: Text,
        error: Text,
        retry: Text,
        unavailable: Text,
        cancel: Schema.String,
        review: Schema.NullOr(Review),
      }),
      lists: { workspaces: list(Workspace) },
    }),
  },
  commands: {
    refresh: command({ payload: Schema.Struct(Project), result: Empty, errors: [] }),
    measure: command({ payload: Schema.Struct(Project), result: Empty, errors: [] }),
    archive: command({ payload: Schema.Struct(Target), result: Empty, errors: [] }),
    restore: command({ payload: Schema.Struct(Target), result: Empty, errors: [] }),
    reviewDelete: command({ payload: Schema.Struct(Target), result: Empty, errors: [] }),
    deleteConversations: command({
      payload: Schema.Struct({ ...Project, deleting: Schema.Boolean }),
      result: Empty,
      errors: [],
    }),
    retryReview: command({ payload: Schema.Struct(Project), result: Empty, errors: [] }),
    closeReview: command({ payload: Schema.Struct(Project), result: Empty, errors: [] }),
    confirmDelete: command({
      payload: Schema.Struct({ ...Project, token: Schema.String, confirmedLoss: Schema.Boolean }),
      result: Empty,
      errors: [],
    }),
  },
});
