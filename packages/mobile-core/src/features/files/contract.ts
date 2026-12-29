import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

/** Whose folder is shown: a chat's workspace, or a project's own folder. */
export const FilesScope = {
  environmentId: Schema.String,
  /** Null for a project's folder. */
  threadId: Schema.NullOr(Schema.String),
  /** Null for a chat's workspace. */
  projectId: Schema.NullOr(Schema.String),
};

const Message = Schema.Struct({
  title: Schema.String,
  detail: Schema.String,
  /** The button that sends `refresh`; null when trying again changes nothing. */
  retry: Schema.NullOr(Schema.String),
}).annotate({ identifier: "Message" });

/** A part of a name that the search matched, in UTF-16 units. */
const Match = Schema.Struct({ start: Schema.Int, length: Schema.Int }).annotate({
  identifier: "Match",
});

const Row = Schema.Struct({
  /** The path inside the folder. */
  id: Schema.String,
  name: Schema.String,
  /** The folder it is in, for a search result; null in the tree. */
  folder: Schema.NullOr(Schema.String),
  isFolder: Schema.Boolean,
  depth: Schema.Int,
  isExpanded: Schema.Boolean,
  /** In `name`. */
  matches: Schema.Array(Match),
  accessibilityLabel: Schema.String,
  accessibilityValue: Schema.String,
}).annotate({ identifier: "Row" });

const BrowserTexts = Schema.Struct({
  title: Schema.String,
  search: Schema.String,
  clearSearch: Schema.String,
  recent: Schema.String,
  all: Schema.String,
  collapseAll: Schema.String,
  copyPath: Schema.String,
  copied: Schema.String,
  mention: Schema.String,
}).annotate({ identifier: "BrowserTexts" });

const FileTexts = Schema.Struct({
  copyPath: Schema.String,
  copied: Schema.String,
  copyText: Schema.String,
  textCopied: Schema.String,
  mention: Schema.String,
  share: Schema.String,
  shareFailed: Schema.String,
  find: Schema.String,
  wrap: Schema.String,
  raw: Schema.String,
  rendered: Schema.String,
  more: Schema.String,
  openDocument: Schema.String,
  documentDetail: Schema.String,
  bytesFailed: Schema.String,
  /** The bytes came, and the system cannot draw them. */
  imageUnreadable: Schema.String,
  retry: Schema.String,
}).annotate({ identifier: "FileTexts" });

const FileContent = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("loading") }),
  Schema.Struct({ kind: Schema.Literal("message"), message: Message }),
  /** Its text is in `pages`. */
  Schema.Struct({
    kind: Schema.Literal("text"),
    /** What the highlighter calls it; null for plain text. */
    language: Schema.NullOr(Schema.String),
    /** It is markdown, which can also be shown rendered, and is at first. */
    canRender: Schema.Boolean,
    lineCount: Schema.Int,
    /** "240 lines". */
    summary: Schema.String,
    /** The line a link asked for, from 1. */
    line: Schema.NullOr(Schema.Int),
  }),
  /** `bytes` has it. */
  Schema.Struct({
    kind: Schema.Literal("image"),
    /** Another one means other bytes. */
    version: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("document"), version: Schema.String }),
]).annotate({ identifier: "Content" });

export const filesContract = defineFeature("files", {
  topics: {
    /** The folder as a tree, or what the search finds. Which folders are open lives here. */
    browser: topic({
      params: Schema.Struct(FilesScope),
      state: Schema.Struct({
        /** The folder's own name. */
        folder: Schema.String,
        location: Schema.String,
        loading: Schema.Boolean,
        /** In place of the rows. */
        message: Schema.NullOr(Message),
        /** Above them: not connected, or the last refresh failed. */
        notice: Schema.NullOr(Schema.String),
        /** The rows are search results. */
        searching: Schema.Boolean,
        /** A search is on its way; the rows are those of the last one. */
        searchBusy: Schema.Boolean,
        canCollapse: Schema.Boolean,
        /** Below the rows: how many files, or that the list is cut. */
        footer: Schema.NullOr(Schema.String),
        texts: BrowserTexts,
      }),
      lists: {
        rows: list(Row),
        /** Opened since the app started, the newest first. Empty while searching. */
        recent: list(
          Schema.Struct({
            id: Schema.String,
            path: Schema.String,
            name: Schema.String,
            folder: Schema.String,
            accessibilityLabel: Schema.String,
          }).annotate({ identifier: "Recent" }),
        ),
      },
    }),
    /** One file, read again when it changes on the machine. */
    file: topic({
      params: Schema.Struct({
        ...FilesScope,
        /** Inside the folder, or whole as an agent writes it. */
        path: Schema.String,
        line: Schema.NullOr(Schema.String),
      }),
      state: Schema.Struct({
        name: Schema.String,
        /** Inside the folder; what `mention` and `bytes` take. */
        path: Schema.String,
        folder: Schema.String,
        notice: Schema.NullOr(Schema.String),
        content: FileContent,
        texts: FileTexts,
      }),
      lists: {
        /** The text in parts, so that a change sends only what differs. */
        pages: list(
          Schema.Struct({
            id: Schema.String,
            /** From 1. */
            firstLine: Schema.Int,
            /** Without the last line's break. */
            text: Schema.String,
          }).annotate({ identifier: "Page" }),
        ),
      },
    }),
  },
  commands: {
    toggleFolder: command({
      payload: Schema.Struct({ ...FilesScope, path: Schema.String }),
      result: Empty,
    }),
    collapseAll: command({ payload: Schema.Struct(FilesScope), result: Empty }),
    /** An empty query shows the tree again. */
    search: command({
      payload: Schema.Struct({ ...FilesScope, query: Schema.String }),
      result: Empty,
    }),
    /** Reads the list, or with a path one file, again. Ends when the answer is there. */
    refresh: command({
      payload: Schema.Struct({ ...FilesScope, path: Schema.NullOr(Schema.String) }),
      result: Empty,
    }),
    /** An image's or a document's content. Nothing of it is kept in storage. */
    bytes: command({
      payload: Schema.Struct({ ...FilesScope, path: Schema.String }),
      result: Schema.Struct({ base64: Schema.String, mimeType: Schema.String }),
      errors: ["failed"],
    }),
    /** Puts the file into the chat's draft, as the composer's own mentions are. */
    mention: command({
      payload: Schema.Struct({ ...FilesScope, path: Schema.String }),
      result: Schema.Struct({
        /** For a project's folder: the form of a new chat, which has the file in its draft. */
        newChatFormId: Schema.NullOr(Schema.String),
      }),
    }),
  },
});
