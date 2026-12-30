import { ENVIRONMENT_MACHINE_KINDS } from "@ryco/contracts/environment";
import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Project = { environmentId: Schema.String, projectId: Schema.String };

const Icon = Schema.Struct({
  environmentId: Schema.String,
  projectId: Schema.String,
  revision: Schema.NullOr(Schema.String),
  readable: Schema.Boolean,
}).annotate({ identifier: "Icon" });

const Note = Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
  identifier: "Note",
});

const Chat = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  title: Schema.String,
  /** "Working", or null when there is nothing to say. */
  status: Schema.NullOr(Schema.String),
  tone: Schema.Literals(["working", "attention", "error", "quiet"]).annotate({
    identifier: "ChatTone",
  }),
  /** The worktree or branch it works in; null for the project's own folder. */
  workspace: Schema.NullOr(Schema.String),
  /** "5m". */
  time: Schema.String,
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "Chat" });

const PageTexts = Schema.Struct({
  newChat: Schema.String,
  browseFiles: Schema.String,
  pullRequests: Schema.String,
  notes: Schema.String,
  copyProject: Schema.String,
  chats: Schema.String,
  copyPath: Schema.String,
  copied: Schema.String,
  more: Schema.String,
  rename: Schema.String,
  save: Schema.String,
  name: Schema.String,
  remove: Schema.String,
  cancel: Schema.String,
}).annotate({ identifier: "PageTexts" });

const Folder = Schema.Struct({
  /** The whole path: what `browse` opens. */
  path: Schema.String,
  name: Schema.String,
}).annotate({ identifier: "Folder" });

const Listing = Schema.Struct({
  /** What `addFolder` adds. */
  path: Schema.String,
  /** Short, for the screen: "~/Code". */
  label: Schema.String,
  name: Schema.String,
  parent: Schema.NullOr(Schema.String),
  folders: Schema.Array(Folder),
  /** "Add “ryco”". */
  addLabel: Schema.String,
}).annotate({ identifier: "Listing" });

export const projectsContract = defineFeature("projects", {
  topics: {
    page: topic({
      params: Schema.Struct(Project),
      state: Schema.Struct({
        loading: Schema.Boolean,
        /** In place of the page: the project is gone. */
        missing: Schema.NullOr(Note),
        title: Schema.String,
        path: Schema.String,
        /** The same without "~", to copy. */
        fullPath: Schema.String,
        /** The branch its own folder is on; null while unknown and without git. */
        branch: Schema.NullOr(Schema.String),
        machine: Schema.String,
        icon: Icon,
        /** "8 chats · 2 working". */
        summary: Schema.String,
        notice: Schema.NullOr(Schema.String),
        /** The machine takes changes now. */
        canChange: Schema.Boolean,
        /** The machine keeps notes of it. */
        notesAvailable: Schema.Boolean,
        /** In place of the chats; null when there are some. */
        noChats: Schema.NullOr(Note),
        /** What to confirm before `remove`. */
        removal: Schema.Struct({
          title: Schema.String,
          detail: Schema.String,
          /** How many chats it says go along; `remove` takes it back. */
          chats: Schema.Number.check(Schema.isInt()),
        }).annotate({ identifier: "Removal" }),
        texts: PageTexts,
      }),
      lists: { chats: list(Chat) },
    }),
    /** The machines a folder can be added on. */
    add: topic({
      params: Empty,
      state: Schema.Struct({
        machines: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            label: Schema.String,
            kind: Schema.Literals(ENVIRONMENT_MACHINE_KINDS).annotate({
              identifier: "MachineKind",
            }),
            tone: Schema.Literals(["connected", "connecting", "offline"]).annotate({
              identifier: "MachineTone",
            }),
            status: Schema.String,
            detail: Schema.String,
          }).annotate({ identifier: "AddMachine" }),
        ),
        /** The one to start with. */
        firstMachineId: Schema.NullOr(Schema.String),
        /** While there is none. */
        noMachine: Note,
        texts: Schema.Struct({
          title: Schema.String,
          intro: Schema.String,
          machine: Schema.String,
          up: Schema.String,
          noFolders: Schema.String,
          /** While the filter matches none. */
          noMatches: Schema.String,
          filter: Schema.String,
          clearFilter: Schema.String,
          typePath: Schema.String,
          go: Schema.String,
          cancel: Schema.String,
          retry: Schema.String,
        }).annotate({ identifier: "AddTexts" }),
      }),
      lists: {},
    }),
  },
  commands: {
    rename: command({
      payload: Schema.Struct({ ...Project, title: Schema.String }),
      result: Empty,
      errors: ["failed"],
    }),
    /**
     * Takes the project and its chats out of Ryco, after the person confirmed `removal`. Refused
     * when there are more chats by now than it named.
     */
    remove: command({
      payload: Schema.Struct({ ...Project, chats: Schema.Number.check(Schema.isInt()) }),
      result: Empty,
      errors: ["failed"],
    }),
    /** The folders in one of a machine; null for where its code usually is. */
    browse: command({
      payload: Schema.Struct({
        environmentId: Schema.String,
        path: Schema.NullOr(Schema.String),
      }),
      result: Listing,
      errors: ["failed"],
    }),
    /** Adds a folder as a project; one that is a project already is only opened. */
    addFolder: command({
      payload: Schema.Struct({ environmentId: Schema.String, path: Schema.String }),
      result: Schema.Struct({ projectId: Schema.String }),
      errors: ["failed"],
    }),
  },
});
