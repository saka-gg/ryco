import * as Schema from "effect/Schema";

// One file's diff on the wire. A chat's changes, a workspace's and a pull request's are the same
// to the viewer.

const Text = Schema.NullOr(Schema.String);

const Section = Schema.Struct({
  /** The line it stands before, or the separator itself. */
  line: Schema.Int,
  oldLine: Schema.Int,
  newLine: Schema.Int,
  heading: Schema.String,
  /** What a separator says. */
  label: Schema.String,
  /** For `expand`; null when nothing hides here. */
  gap: Text,
}).annotate({ identifier: "Section" });

/** `kinds` has one character per line: a space, `+`, `-`, `@` for a separator, `!` for a remark. */
export const Diff = Schema.Struct({
  /** Another one when anything in it changed. */
  revision: Schema.String,
  language: Schema.String,
  kinds: Schema.String,
  text: Schema.String,
  sections: Schema.Array(Section),
  longestLine: Schema.Int,
}).annotate({ identifier: "Diff" });

export const DiffLabels = Schema.Struct({
  previous: Schema.String,
  next: Schema.String,
  wrap: Schema.String,
  share: Schema.String,
  shareFailed: Schema.String,
  copyPath: Schema.String,
  copyLine: Schema.String,
  copyBlock: Schema.String,
  more: Schema.String,
  expandHint: Schema.String,
}).annotate({ identifier: "FileLabels" });
