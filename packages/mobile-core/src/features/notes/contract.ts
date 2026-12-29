import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, topic } from "../../bridge/define.ts";

const Project = {
  environmentId: Schema.String,
  projectId: Schema.String,
  /** The checkout whose notes are meant; null for the main one. */
  worktreeId: Schema.NullOr(Schema.String),
};
const Scope = Schema.Literals(["worktree", "project"]).annotate({ identifier: "Scope" });
const Document = { ...Project, scope: Scope };
const Text = Schema.NullOr(Schema.String);

const Choice = Schema.Struct({
  title: Schema.String,
  detail: Schema.String,
  /** The text the machine has. */
  other: Schema.String,
  otherTitle: Schema.String,
  keep: Schema.String,
  discard: Schema.String,
}).annotate({ identifier: "Choice" });

const DocumentState = Schema.Struct({
  scope: Scope,
  label: Schema.String,
  accessibilityLabel: Schema.String,
  placeholder: Schema.String,
  /** Null until the machine said what it has. */
  text: Text,
  /**
   * Rises when the text was replaced by anything but the field's own typing: the field takes
   * `text` over then, and only then.
   */
  textRevision: Schema.Int,
  canEdit: Schema.Boolean,
  /** Whether what is typed has reached the machine. */
  status: Schema.String,
  /** The status is about something that needs a look. */
  isProblem: Schema.Boolean,
  /** The notes changed elsewhere while this phone had unsaved text. */
  choice: Schema.NullOr(Choice),
  /** The button that runs `refresh`; null when nothing is to be tried again. */
  retry: Text,
}).annotate({ identifier: "Document" });

export const notesContract = defineFeature("notes", {
  topics: {
    /** The notes of a checkout and of its project, saved by themselves. */
    page: topic({
      params: Schema.Struct(Project),
      state: Schema.Struct({
        title: Schema.String,
        /** In place of the notes. */
        missing: Schema.NullOr(
          Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
            identifier: "Missing",
          }),
        ),
        /** The project and its machine. */
        place: Schema.String,
        documents: Schema.Array(DocumentState),
        /** Puts the keyboard away. */
        done: Schema.String,
      }),
      lists: {},
    }),
  },
  commands: {
    /**
     * What was typed on the text of `textRevision`. Answers once it is kept on the phone, with what
     * the field should show when the text was replaced meanwhile.
     */
    write: command({
      payload: Schema.Struct({ ...Document, text: Schema.String, textRevision: Schema.Int }),
      result: Schema.Struct({ text: Schema.String, textRevision: Schema.Int }),
    }),
    /** This phone's text goes over the machine's. */
    keepMine: command({ payload: Schema.Struct(Document), result: Empty }),
    /** The machine's text stays, and this phone's is gone. */
    discardMine: command({ payload: Schema.Struct(Document), result: Empty }),
    /** Reads the notes and sends unsaved text again. */
    refresh: command({ payload: Schema.Struct(Project), result: Empty }),
  },
});
