import * as Schema from "effect/Schema";
import { PositiveInt } from "./baseSchemas.ts";

export const GitHubProjectBoardInput = Schema.Struct({
  viewUrl: Schema.String,
  priorityField: Schema.optional(Schema.String),
  dateField: Schema.optional(Schema.String),
});
export type GitHubProjectBoardInput = typeof GitHubProjectBoardInput.Type;

const strings = Schema.Array(Schema.String);
const optionalValue = Schema.NullOr(Schema.String);
export const GitHubProjectBoardCard = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["issue", "pr"]),
  repository: Schema.String,
  number: PositiveInt,
  title: Schema.String,
  url: Schema.String,
  status: optionalValue,
  priority: optionalValue,
  dueDate: optionalValue,
  labels: strings,
  assignees: strings,
  linkedPullRequests: Schema.Array(Schema.Struct({ number: PositiveInt, url: Schema.String })),
});
export type GitHubProjectBoardCard = typeof GitHubProjectBoardCard.Type;

export const GitHubProjectBoardSnapshot = Schema.Struct({
  title: Schema.String,
  viewTitle: Schema.String,
  viewer: Schema.String,
  syncedAt: Schema.String,
  url: Schema.String,
  columns: strings,
  priorities: strings,
  singleSelectFields: strings,
  dateFields: strings,
  notices: strings,
  cards: Schema.Array(GitHubProjectBoardCard),
});
export type GitHubProjectBoardSnapshot = typeof GitHubProjectBoardSnapshot.Type;
