import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";
import { Anchor, Commenting, Diff, DiffLabels } from "./diffSchema.ts";

// The files something changed and one file's diff. What changed them is a chat (all of it, or one
// turn) or a workspace's uncommitted work; both screens read either.

const Text = Schema.NullOr(Schema.String);

/** A chat when `threadId` is there, else the workspace of a project. */
const target = {
  environmentId: Schema.String,
  threadId: Text,
  projectId: Text,
  worktreeId: Text,
  /** `all`, a turn's number, `staged` or `unstaged`; one that is not there means the first. */
  scope: Schema.String,
};
const Changes = Schema.Struct(target);
const File = Schema.Struct({ ...target, file: Schema.String });

const Lines = Schema.Struct({ ...File.fields, from: Anchor, to: Anchor });

const Status = Schema.Literals(["added", "deleted", "modified", "renamed"]).annotate({
  identifier: "FileStatus",
});

const Message = Schema.Struct({
  title: Schema.String,
  detail: Schema.String,
  /** The button that asks again; null when that cannot help. */
  retryLabel: Text,
}).annotate({ identifier: "Message" });

const Scope = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.String,
}).annotate({ identifier: "Scope" });

const ChangedFile = Schema.Struct({
  /** Its path; what `file` is asked for. */
  id: Schema.String,
  name: Schema.String,
  /** The folder with its last slash; empty at the top. */
  folder: Schema.String,
  status: Status,
  statusLabel: Schema.String,
  /** Null while only the saved list is here and it does not say. */
  additions: Schema.NullOr(Schema.Int),
  deletions: Schema.NullOr(Schema.Int),
  /** In place of the counts, for a file without lines. */
  binaryLabel: Text,
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "ChangedFile" });

export const reviewContract = defineFeature("review", {
  topics: {
    changes: topic({
      params: Changes,
      state: Schema.Struct({
        title: Schema.String,
        loading: Schema.Boolean,
        /** "7 files changed"; empty without any. */
        summary: Schema.String,
        additions: Schema.NullOr(Schema.Int),
        deletions: Schema.NullOr(Schema.Int),
        scope: Schema.String,
        scopeTitle: Schema.String,
        scopeLabel: Schema.String,
        /** In place of the list. */
        empty: Schema.NullOr(Message),
        /** Above the list. */
        notice: Text,
        searchPlaceholder: Schema.String,
        noMatch: Message,
      }),
      lists: { files: list(ChangedFile), scopes: list(Scope) },
    }),
    file: topic({
      params: File,
      state: Schema.Struct({
        name: Schema.String,
        path: Schema.String,
        /** "3 of 9 · Renamed from a.ts". */
        detail: Schema.String,
        additions: Schema.NullOr(Schema.Int),
        deletions: Schema.NullOr(Schema.Int),
        previousFile: Text,
        nextFile: Text,
        loading: Schema.Boolean,
        /** In place of the diff. */
        message: Schema.NullOr(Message),
        canShare: Schema.Boolean,
        labels: DiffLabels,
        /** Lines can be picked, and what is said about them goes into a message to the agent. */
        commenting: Schema.NullOr(Commenting),
        commentForm: Schema.Struct({
          title: Schema.String,
          note: Schema.String,
          prompt: Schema.String,
          add: Schema.String,
          added: Schema.String,
          /** Leads to the chat. */
          open: Schema.String,
        }).annotate({ identifier: "CommentForm" }),
      }),
      // One row at most: a diff is large, and the state around it changes more often.
      lists: { diff: list(Schema.Struct({ id: Schema.String, value: Diff })) },
    }),
  },
  commands: {
    /** Asks the machine again; answers when it did. */
    refresh: command({ payload: Changes, result: Empty }),
    retryFile: command({ payload: File, result: Empty }),
    expand: command({
      payload: Schema.Struct({ ...File.fields, gap: Schema.String }),
      result: Empty,
      errors: ["unavailable"],
    }),
    patch: command({
      payload: File,
      result: Schema.Struct({ fileName: Schema.String, text: Schema.String }),
      errors: ["unavailable"],
    }),
    /** The picked lines, for the form over them. */
    quote: command({
      payload: Lines,
      result: Schema.Struct({
        /** "store.ts · Lines 3–5". */
        label: Schema.String,
        kinds: Schema.String,
        text: Schema.String,
      }),
      errors: ["unavailable"],
    }),
    /**
     * Puts a comment with its lines into the chat's draft: the lines `quote` answered with, which
     * can have changed on the machine since.
     */
    comment: command({
      payload: Schema.Struct({
        ...Lines.fields,
        kinds: Schema.String,
        text: Schema.String,
        body: Schema.String,
      }),
      result: Schema.Struct({
        /** The form of the new chat the text waits in; null when it went to the chat itself. */
        newChatFormId: Text,
      }),
    }),
    setHidesWhitespace: command({
      payload: Schema.Struct({ hides: Schema.Boolean }),
      result: Empty,
    }),
    setWrapsLines: command({ payload: Schema.Struct({ wraps: Schema.Boolean }), result: Empty }),
  },
});
