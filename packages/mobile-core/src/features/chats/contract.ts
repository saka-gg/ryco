import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";
import { CHATS_FILTERS } from "./model/chatsListModel.ts";
import { MACHINE_KIND_SYMBOL } from "./model/machineKindModel.ts";
import { CUSTOM_SNOOZE_EDITS } from "./model/customSnoozeDraft.ts";

const Filter = Schema.Literals(CHATS_FILTERS).annotate({ identifier: "Filter" });

const Chip = Schema.Struct({
  filter: Filter,
  label: Schema.String,
  /** Null when the chip carries no count. */
  count: Schema.NullOr(Schema.Int),
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "Chip" });

const MACHINE_KINDS = Object.keys(
  MACHINE_KIND_SYMBOL,
) as unknown as readonly (keyof typeof MACHINE_KIND_SYMBOL)[];
const MachineKind = Schema.Literals(MACHINE_KINDS).annotate({ identifier: "MachineKind" });

const Machine = Schema.Struct({
  /** The machine's environment id. */
  id: Schema.String,
  label: Schema.String,
  kind: MachineKind,
  tone: Schema.Literals(["connected", "connecting", "offline"]).annotate({
    identifier: "MachineTone",
  }),
  /** Under its name on the button: "Connected". */
  status: Schema.String,
  /** In the picker: how it is reached, or when it was last seen. */
  detail: Schema.String,
}).annotate({ identifier: "Machine" });

const ProjectChoice = Schema.Struct({
  /** A project key, for `selectProject`. */
  id: Schema.String,
  title: Schema.String,
}).annotate({ identifier: "ProjectChoice" });

/** The line over the list while the workspace is not live. */
const ConnectionNotice = Schema.Struct({
  label: Schema.String,
  busy: Schema.Boolean,
  /** It offers "Try again", which sends `retryConnections`. */
  canRetry: Schema.Boolean,
}).annotate({ identifier: "ConnectionNotice" });

/** The Hub's machines whose chats stay away until they are verified. */
const NeedsVerification = Schema.Struct({
  title: Schema.String,
  machines: Schema.Array(
    Schema.Struct({
      nodeId: Schema.String,
      environmentId: Schema.String,
      label: Schema.String,
      /** "Not verified · Online · Operator". */
      detail: Schema.String,
      /** Why chats seen before are gone; null when there were none to lose. */
      warning: Schema.NullOr(Schema.String),
      accessibilityLabel: Schema.String,
    }).annotate({ identifier: "UnverifiedMachine" }),
  ),
}).annotate({ identifier: "NeedsVerification" });

const EmptyState = Schema.Struct({
  /** What its button does. */
  action: Schema.Literals([
    "connect-node",
    "add-project",
    "show-projects",
    "clear-filter",
  ]).annotate({ identifier: "EmptyAction" }),
  title: Schema.String,
  detail: Schema.String,
  actionLabel: Schema.String,
}).annotate({ identifier: "EmptyState" });

const RowAction = Schema.Struct({
  /** For `runAction`. */
  id: Schema.String,
  title: Schema.String,
  enabled: Schema.Boolean,
  /** The row leaves where it is listed: it slides out before the command is sent. */
  dismisses: Schema.Boolean,
}).annotate({ identifier: "RowAction" });

/** What a row's menu and swipes offer now. Many rows share one. */
const RowActions = Schema.Struct({
  id: Schema.String,
  menu: Schema.Array(RowAction),
  /** The swipe's Snooze menu; empty when the row has no such swipe. */
  snooze: Schema.Array(RowAction),
  /** Archive, for the swipe; null when the row has no such swipe. */
  archive: Schema.NullOr(RowAction),
  /** Pin or unpin, for the leading swipe. */
  pin: RowAction,
  pinned: Schema.Boolean,
}).annotate({ identifier: "RowActions" });

const RowState = Schema.Literals([
  "needs-input",
  "delivery-unknown",
  "working",
  "connecting",
  "limited",
  "error",
  "reconnecting",
  "offline",
  "idle",
  "settled",
]).annotate({ identifier: "RowState" });

/** Which picture a project has. `projectIcon` reads it. */
const ProjectIcon = Schema.Struct({
  environmentId: Schema.String,
  projectId: Schema.String,
  /** Names a custom picture's content; null for the one found in the project. */
  revision: Schema.NullOr(Schema.String),
  /** The machine can be asked for it now. */
  readable: Schema.Boolean,
}).annotate({ identifier: "ProjectIcon" });

const Chat = Schema.Struct({
  kind: Schema.Literal("chat"),
  environmentId: Schema.String,
  threadId: Schema.String,
  /** A delegated chat inside its parent's open group: indented. */
  nested: Schema.Boolean,
  /** The `actionSets` entry with its menu and swipes. */
  actionsId: Schema.String,
  /** Changes when an action landed on the chat: a row that slid out comes back. */
  resetKey: Schema.String,
  title: Schema.String,
  /** "5m". */
  timeLabel: Schema.String,
  state: RowState,
  /** The state in words; null where the section says it already. */
  status: Schema.NullOr(Schema.String),
  /** It woke from its snooze and has not been opened since. */
  woke: Schema.Boolean,
  /** The chat that delegated this one, while it is listed on its own. */
  parentTitle: Schema.NullOr(Schema.String),
  /** "Viewer", on a machine this phone may only read. */
  roleLabel: Schema.NullOr(Schema.String),
  queue: Schema.NullOr(
    Schema.Struct({ label: Schema.String, held: Schema.Boolean }).annotate({
      identifier: "QueueMark",
    }),
  ),
  /** "Until Mon, 9:00 AM". */
  snoozed: Schema.NullOr(Schema.String),
  projectLabel: Schema.String,
  /** Null for a chat without a project. */
  projectIcon: Schema.NullOr(ProjectIcon),
  changeRequest: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literals(["pull-request", "issue", "work-item"]).annotate({
        identifier: "ChangeRequestKind",
      }),
      label: Schema.String,
      tone: Schema.Literals(["open", "draft", "merged", "closed", "neutral"]).annotate({
        identifier: "ChangeRequestTone",
      }),
      accessibilityLabel: Schema.String,
    }).annotate({ identifier: "ChangeRequest" }),
  ),
  providerDriver: Schema.NullOr(Schema.String),
  workspace: Schema.Literals(["folder", "worktree", "original"]).annotate({
    identifier: "WorkspaceKind",
  }),
  workspaceLabel: Schema.String,
  machineKind: MachineKind,
  machineLabel: Schema.String,
  accessibilityLabel: Schema.String,
});

const Shelf = Schema.Literals(["snoozed", "settled", "hidden"]).annotate({ identifier: "Shelf" });

const RowContent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("section"),
    title: Schema.String,
    count: Schema.Int,
    pinned: Schema.Boolean,
  }),
  /** A section that folds. */
  Schema.Struct({
    kind: Schema.Literal("shelf"),
    shelf: Shelf,
    title: Schema.String,
    count: Schema.Int,
    expanded: Schema.Boolean,
  }),
  Chat,
  /** The line under a chat that folds the ones it delegated. */
  Schema.Struct({
    kind: Schema.Literal("delegated"),
    /** The delegating chat's row. */
    hostId: Schema.String,
    /** "3 delegated · 2 working". */
    summary: Schema.String,
    accessibilityLabel: Schema.String,
    expanded: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("show-more"), label: Schema.String }),
]).annotate({ identifier: "RowContent" });

const Row = Schema.Struct({ id: Schema.String, content: RowContent }).annotate({
  identifier: "Row",
});

const ProjectRow = Schema.Struct({
  id: Schema.String,
  /** The project a tap opens: `icon.environmentId` and `icon.projectId`. */
  icon: ProjectIcon,
  title: Schema.String,
  path: Schema.String,
  /** "2 worktrees". */
  worktrees: Schema.String,
  /** "5 tasks". */
  tasks: Schema.String,
  machines: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      kind: MachineKind,
      /** What to say beside its name: "Offline", "Viewer". */
      notes: Schema.Array(Schema.String),
    }).annotate({ identifier: "ProjectMachine" }),
  ),
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "ProjectRow" });

const ArchivedRow = Schema.Struct({
  id: Schema.String,
  content: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("section"),
      title: Schema.String,
      detail: Schema.String,
    }),
    Schema.Struct({
      kind: Schema.Literal("chat"),
      environmentId: Schema.String,
      threadId: Schema.String,
      title: Schema.String,
      /** "Archived 2h". */
      archived: Schema.String,
      canRestore: Schema.Boolean,
      accessibilityLabel: Schema.String,
      accessibilityHint: Schema.NullOr(Schema.String),
    }),
  ]).annotate({ identifier: "ArchivedContent" }),
}).annotate({ identifier: "ArchivedRow" });

const UndoNotice = Schema.Struct({
  id: Schema.Int,
  message: Schema.String,
  detail: Schema.NullOr(Schema.String),
  /** What VoiceOver reads for the button: "Undo archive Fix login". */
  undoLabel: Schema.String,
  undoDisabled: Schema.Boolean,
}).annotate({ identifier: "UndoNotice" });

/** An alert to show. */
const Failure = Schema.Struct({ title: Schema.String, message: Schema.String }).annotate({
  identifier: "Failure",
});

const SnoozeDraft = Schema.Struct({
  mode: Schema.Literals(["date", "duration"]).annotate({ identifier: "SnoozeMode" }),
  /** The local day, `YYYY-MM-DD`. */
  date: Schema.String,
  /** The local time, `HH:MM`. */
  time: Schema.String,
  /** As typed. */
  amount: Schema.String,
  unit: Schema.Literals(["minutes", "hours", "days"]).annotate({ identifier: "SnoozeUnit" }),
}).annotate({ identifier: "SnoozeDraft" });

const RowReference = Schema.Struct({ rowId: Schema.String });
const FailureResult = Schema.Struct({ failure: Schema.NullOr(Failure) });

export const chatsContract = defineFeature("chats", {
  topics: {
    /**
     * The Chats tab: the chats of every connected machine grouped by what they
     * need, or its projects. The filter, the open shelves and the machine in
     * view live here too, changed by the commands below.
     */
    list: topic({
      params: Empty,
      state: Schema.Struct({
        /** Some machine's first list is still on its way. */
        loading: Schema.Boolean,
        /** The list of another filter is another list: it has its own scroll position. */
        listKey: Schema.String,
        filter: Filter,
        chips: Schema.Array(Chip),
        machines: Schema.Array(Machine),
        /** Under "All machines" on the button: "2 online", "Reconnecting…". */
        machinesStatus: Schema.String,
        /** Under it in the picker: "2 of 4 online". */
        machinesDetail: Schema.String,
        /** Null for all machines. */
        selectedMachineId: Schema.NullOr(Schema.String),
        projectChoices: Schema.Array(ProjectChoice),
        /** Null for all projects. */
        selectedProjectId: Schema.NullOr(Schema.String),
        connection: Schema.NullOr(ConnectionNotice),
        /** Above the list, whatever is in it; null when no machine waits. */
        needsVerification: Schema.NullOr(NeedsVerification),
        /** The menus and swipes the listed rows name. */
        actionSets: Schema.Array(RowActions),
        /** A pin that lands above the rows in view scrolls the list up. */
        pinnedCount: Schema.Int,
        /** Chats behind the "Archived" line; 0 hides it. */
        archivedCount: Schema.Int,
        /** Null while there is something to list. */
        emptyState: Schema.NullOr(EmptyState),
      }),
      lists: {
        rows: list(Row),
        /** Filled while the filter is "by-project". */
        projects: list(ProjectRow),
      },
    }),
    /** Archived chats by project, newest first. */
    archived: topic({
      params: Schema.Struct({
        /** Matches a title, a project or a machine. */
        query: Schema.String,
        machineId: Schema.NullOr(Schema.String),
      }),
      state: Schema.Struct({
        /** Empty while there is only one machine to choose. */
        machines: Schema.Array(
          Schema.Struct({ id: Schema.String, label: Schema.String, kind: MachineKind }).annotate({
            identifier: "ArchivedMachine",
          }),
        ),
        emptyState: Schema.NullOr(
          Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
            identifier: "ArchivedEmptyState",
          }),
        ),
      }),
      lists: { rows: list(ArchivedRow) },
    }),
    /** The newest action that can still be undone. */
    undo: topic({
      params: Empty,
      state: Schema.Struct({ notice: Schema.NullOr(UndoNotice) }),
      lists: {},
    }),
  },
  commands: {
    selectFilter: command({ payload: Schema.Struct({ filter: Filter }), result: Empty }),
    /** Null shows every machine. Another machine drops the project. */
    selectMachine: command({
      payload: Schema.Struct({ machineId: Schema.NullOr(Schema.String) }),
      result: Empty,
    }),
    selectProject: command({
      payload: Schema.Struct({ projectId: Schema.NullOr(Schema.String) }),
      result: Empty,
    }),
    clearFilters: command({ payload: Empty, result: Empty }),
    toggleShelf: command({ payload: Schema.Struct({ shelf: Shelf }), result: Empty }),
    toggleGroup: command({ payload: Schema.Struct({ hostId: Schema.String }), result: Empty }),
    showMore: command({ payload: Empty, result: Empty }),
    /** Asks at once for every machine that is not connected. */
    retryConnections: command({ payload: Empty, result: Empty }),
    /** The tab is in front, or not: only then its clock runs and the top chats are fetched. */
    setFocused: command({ payload: Schema.Struct({ focused: Schema.Boolean }), result: Empty }),
    /** A finger went down on a row: its chat may be about to open. */
    pressIn: command({ payload: RowReference, result: Empty }),
    /** The row's chat was opened: it no longer says "Woke". */
    opened: command({ payload: RowReference, result: Empty }),
    /** The same for the chat at a place of the list, from 0: Command-1 to Command-9. */
    openAt: command({
      payload: Schema.Struct({ position: Schema.Int }),
      result: Schema.Struct({
        /** Null when the list is shorter. */
        chat: Schema.NullOr(
          Schema.Struct({ environmentId: Schema.String, threadId: Schema.String }).annotate({
            identifier: "OpenedChat",
          }),
        ),
      }),
    }),
    /** Runs one entry of a row's `actionSets`, by the row as it is now. */
    runAction: command({
      payload: Schema.Struct({ rowId: Schema.String, actionId: Schema.String }),
      result: Schema.Struct({
        outcome: Schema.Union([
          Schema.Struct({ kind: Schema.Literal("done") }),
          Schema.Struct({ kind: Schema.Literal("pin-changed") }),
          /** Put this on the clipboard. */
          Schema.Struct({ kind: Schema.Literal("copy"), text: Schema.String }),
          /** Ask for a time, then `snoozeUntil`. */
          Schema.Struct({ kind: Schema.Literal("ask-snooze-time") }),
          Schema.Struct({ kind: Schema.Literal("failed"), failure: Failure }),
        ]).annotate({ identifier: "ActionOutcome" }),
      }),
    }),
    /** Snoozes a chat until an instant from `resolveSnooze`. */
    snoozeUntil: command({
      payload: Schema.Struct({ rowId: Schema.String, until: Schema.String }),
      result: FailureResult,
    }),
    /** The custom snooze form: a new one without a draft, else the draft after an edit. */
    editSnooze: command({
      payload: Schema.Struct({
        draft: Schema.NullOr(SnoozeDraft),
        edit: Schema.NullOr(
          Schema.Literals(CUSTOM_SNOOZE_EDITS).annotate({ identifier: "SnoozeEdit" }),
        ),
      }),
      result: Schema.Struct({
        draft: SnoozeDraft,
        /** "Tomorrow". */
        dayLabel: Schema.String,
        canStepDayBack: Schema.Boolean,
      }),
    }),
    /** The instant the form means, or what to fix. */
    resolveSnooze: command({
      payload: Schema.Struct({ draft: SnoozeDraft }),
      result: Schema.Struct({
        until: Schema.NullOr(Schema.String),
        error: Schema.NullOr(Schema.String),
      }),
    }),
    /** Brings an archived chat back. */
    restore: command({ payload: RowReference, result: FailureResult }),
    undo: command({ payload: Schema.Struct({ noticeId: Schema.Int }), result: FailureResult }),
    dismissUndo: command({ payload: Schema.Struct({ noticeId: Schema.Int }), result: Empty }),
    /**
     * A project's picture as a data URL; null when it has none. `current` is false for one that
     * may have changed since it was read: ask again, without `acceptsSaved`, once it is readable.
     */
    projectIcon: command({
      payload: Schema.Struct({
        environmentId: Schema.String,
        projectId: Schema.String,
        revision: Schema.NullOr(Schema.String),
        /** Answer with the one this device has, if any, before asking the machine. */
        acceptsSaved: Schema.Boolean,
      }),
      result: Schema.Struct({
        source: Schema.NullOr(Schema.String),
        current: Schema.Boolean,
      }),
      errors: ["unavailable"],
    }),
  },
});
