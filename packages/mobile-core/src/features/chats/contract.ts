import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";
import { CHATS_FILTERS } from "./model/chatsListModel.ts";
import { MACHINE_KIND_SYMBOL } from "./model/machineKindModel.ts";
import { CUSTOM_SNOOZE_EDITS } from "./model/customSnoozeDraft.ts";

const Filter = Schema.Literals(CHATS_FILTERS).annotate({ identifier: "Filter" });

const Chip = Schema.Struct({
  filter: Filter,
  label: Schema.String,
  /** The chats its list holds; null when the chip carries no count. */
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
  /** Under its name: "Laptop". */
  kindLabel: Schema.String,
  state: Schema.Literals(["online", "reconnecting", "offline"]).annotate({
    identifier: "MachineState",
  }),
  stateLabel: Schema.String,
}).annotate({ identifier: "Machine" });

/** The control at the top left: what the list shows, and how it is reached. */
const MachineControl = Schema.Struct({
  /** "3 machines", or the name of the one machine. */
  title: Schema.String,
  /** "All online", "2 of 3 online". */
  detail: Schema.String,
  /** Null for several machines. */
  kind: Schema.NullOr(MachineKind),
  /** Some machine it speaks for is not online. */
  warns: Schema.Boolean,
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "MachineControl" });

const MachinePicker = Schema.Struct({
  /** Null while there is only one machine. */
  all: Schema.NullOr(
    Schema.Struct({ label: Schema.String, detail: Schema.String }).annotate({
      identifier: "AllMachines",
    }),
  ),
  machines: Schema.Array(Machine),
  /** "Try again", for `retryConnections`; null while every machine is online. */
  retryLabel: Schema.NullOr(Schema.String),
  manageLabel: Schema.String,
}).annotate({ identifier: "MachinePicker" });

const ProjectMenu = Schema.Struct({
  title: Schema.String,
  /** What VoiceOver reads for the button that opens it. */
  buttonLabel: Schema.String,
  choices: Schema.Array(
    Schema.Struct({
      /** For `selectProject`; null for all projects. */
      id: Schema.NullOr(Schema.String),
      title: Schema.String,
      /** Null for all projects. */
      count: Schema.NullOr(Schema.Int),
      /** "No project": its chats have no folder of a project. */
      isChat: Schema.Boolean,
    }).annotate({ identifier: "ProjectChoice" }),
  ),
}).annotate({ identifier: "ProjectMenu" });

const Words = Schema.Struct({
  /** What VoiceOver reads for the chips. */
  filters: Schema.String,
  search: Schema.String,
  /** In the empty search field. */
  searchPrompt: Schema.String,
  clearSearch: Schema.String,
  /** For VoiceOver: a swipe's button has more under a hold. */
  holdForMore: Schema.String,
  cancelSearch: Schema.String,
  /** Leads from the search among chats to the one over messages, pull requests and tasks. */
  searchEverything: Schema.String,
  newTask: Schema.String,
  newTaskDetail: Schema.String,
  newChat: Schema.String,
  newChatDetail: Schema.String,
  automations: Schema.String,
  automationsDetail: Schema.String,
  /** Over the times that holding Snooze offers. */
  snoozeUntil: Schema.String,
  /** What a long press does, for VoiceOver. */
  showDetails: Schema.String,
  /** What a tap on a work group does, for VoiceOver. */
  showsChats: Schema.String,
  expanded: Schema.String,
  collapsed: Schema.String,
}).annotate({ identifier: "Words" });

/** The one slim line over the list, while something needs saying. */
const Line = Schema.Struct({
  icon: Schema.NullOr(
    Schema.Literals(["disconnected", "limit"]).annotate({ identifier: "LineIcon" }),
  ),
  /** The words it starts with, in bold: "MacBook Pro". Empty when there are none. */
  strong: Schema.String,
  text: Schema.String,
  /** What a tap does; null for a line that only says something. */
  action: Schema.NullOr(
    Schema.Literals(["retry", "open-usage"]).annotate({ identifier: "LineAction" }),
  ),
  /** "Try again"; null for a line that leads somewhere. */
  actionLabel: Schema.NullOr(Schema.String),
}).annotate({ identifier: "Line" });

/** The Hub's machines whose chats stay away until they are verified. */
const NeedsVerification = Schema.Struct({
  title: Schema.String,
  /** Over what went wrong when one could not be reached. */
  failureTitle: Schema.String,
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
  action: Schema.Literals(["connect-node", "add-project", "new-chat", "retry"]).annotate({
    identifier: "EmptyAction",
  }),
  title: Schema.String,
  detail: Schema.String,
  actionLabel: Schema.String,
}).annotate({ identifier: "EmptyState" });

const RowAction = Schema.Struct({
  /** For `runAction`. */
  id: Schema.String,
  title: Schema.String,
  /** On the narrow button behind the row: "Snooze". */
  shortTitle: Schema.String,
  /** What it does, under its title. */
  detail: Schema.NullOr(Schema.String),
  icon: Schema.Literals([
    "pin",
    "clock",
    "check",
    "eye",
    "archive",
    "copy",
    "approval",
    "pencil",
    "undo",
  ]).annotate({ identifier: "ActionIcon" }),
  enabled: Schema.Boolean,
  /** The row leaves where it is listed: it slides out before the command is sent. */
  dismisses: Schema.Boolean,
}).annotate({ identifier: "RowAction" });

/** What a row offers behind it and under a long press. Many rows share one. */
const RowActions = Schema.Struct({
  id: Schema.String,
  menu: Schema.Array(RowAction),
  /** Pin or unpin, behind the leading edge. */
  pin: RowAction,
  /** Until tomorrow; null when the row cannot be snoozed now. */
  snooze: Schema.NullOr(RowAction),
  /** The other times to snooze until, for whoever holds Snooze. */
  snoozeTimes: Schema.Array(RowAction),
  /** Null when the row cannot be archived now. */
  archive: Schema.NullOr(RowAction),
}).annotate({ identifier: "RowActions" });

/** Which picture a project has. `projectIcon` reads it. */
const ProjectIcon = Schema.Struct({
  environmentId: Schema.String,
  projectId: Schema.String,
  /** Names a custom picture's content; null for the one found in the project. */
  revision: Schema.NullOr(Schema.String),
  /** The machine can be asked for it now. */
  readable: Schema.Boolean,
}).annotate({ identifier: "ProjectIcon" });

const Tone = Schema.Literals(["plain", "accent", "warning", "danger", "open", "merged"]).annotate({
  identifier: "Tone",
});

const RowIcon = Schema.Literals([
  "approval",
  "question",
  "plan",
  "delivery",
  "pinned",
  "queued",
  "pull-request",
  "pull-request-draft",
  "pull-request-merged",
  "pull-request-closed",
  "group",
  "temporary",
]).annotate({ identifier: "RowIcon" });

/** What a chat does now, at the end of its title's line. */
const RowNow = Schema.Struct({
  icon: Schema.NullOr(RowIcon),
  /** "Approval"; empty where the running time says it. */
  label: Schema.String,
  tone: Tone,
  /** How long it has waited: "12 min". */
  waited: Schema.NullOr(Schema.String),
  /** Since when it works: Swift counts the time on. */
  startedAt: Schema.NullOr(Schema.String),
}).annotate({ identifier: "RowNow" });

/** A piece of a row's second line. */
const RowPart = Schema.Struct({
  text: Schema.String,
  tone: Tone,
  icon: Schema.NullOr(RowIcon),
  iconTone: Tone,
  /** It belongs to the piece before it: a space stands between them, not a dot. */
  joined: Schema.Boolean,
  /** A running time follows the text. */
  startedAt: Schema.NullOr(Schema.String),
  /** The text is on its way: its place is kept. */
  loading: Schema.Boolean,
  /** The words of `text` a search found. */
  hit: Schema.NullOr(Schema.String),
}).annotate({ identifier: "RowPart" });

const Chat = Schema.Struct({
  kind: Schema.Literal("chat"),
  environmentId: Schema.String,
  threadId: Schema.String,
  /** A delegated chat inside its parent's open group: indented. */
  nested: Schema.Boolean,
  /** A chat inside its open work group: a lower row, of one line where one is enough. */
  member: Schema.Boolean,
  /** It works: the row is a little lower than the others. */
  compact: Schema.Boolean,
  /** The `actionSets` entry with its menu and swipes. */
  actionsId: Schema.String,
  /** Changes when an action landed on the chat: a row that slid out comes back. */
  resetKey: Schema.String,
  title: Schema.String,
  /** The words of the title a search found. */
  titleHit: Schema.NullOr(Schema.String),
  now: Schema.NullOr(RowNow),
  /** The second line, the most important first: it is cut at its end. */
  parts: Schema.Array(RowPart),
  /** Everything about the chat, also what the row does not show. */
  accessibilityLabel: Schema.String,
});

/** A work group in place of its chats, whose rows follow while it is open. */
const Group = Schema.Struct({
  kind: Schema.Literal("group"),
  title: Schema.String,
  titleHit: Schema.NullOr(Schema.String),
  expanded: Schema.Boolean,
  /** Something in it works: the row is a little lower than the others. */
  compact: Schema.Boolean,
  /** The button of a group in which chats wait: it opens the one that has waited the longest. */
  waiting: Schema.NullOr(
    Schema.Struct({
      icon: RowIcon,
      /** "Approval", "2 waiting". */
      label: Schema.String,
      accessibilityLabel: Schema.String,
      environmentId: Schema.String,
      threadId: Schema.String,
      /** The chat's own row, for `opened`. */
      rowId: Schema.String,
    }).annotate({ identifier: "GroupWaiting" }),
  ),
  /** Null while one waits, and once nothing works. */
  now: Schema.NullOr(RowNow),
  parts: Schema.Array(RowPart),
  /** For `runAction`, like a chat's. */
  menu: Schema.Array(RowAction),
  /** The swipes; null for one it does not offer now. */
  pin: Schema.NullOr(RowAction),
  settle: Schema.NullOr(RowAction),
  archive: Schema.NullOr(RowAction),
  accessibilityLabel: Schema.String,
});

const Shelf = Schema.Literals(["snoozed", "settled", "hidden"]).annotate({ identifier: "Shelf" });

const RowContent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("section"),
    title: Schema.String,
    /** Null where the chips say it. */
    count: Schema.NullOr(Schema.Int),
    /** The project a tap opens; null for a section, and for chats without a project. */
    project: Schema.NullOr(ProjectIcon),
  }),
  /** The heading of Working, which folds it to this one line. */
  Schema.Struct({
    kind: Schema.Literal("working"),
    title: Schema.String,
    count: Schema.Int,
    expanded: Schema.Boolean,
    /** "longest", before the running time of the chat that has worked the longest. */
    longestLabel: Schema.String,
    longestStartedAt: Schema.NullOr(Schema.String),
    accessibilityLabel: Schema.String,
  }),
  Chat,
  Group,
  /** The end of a long open group. */
  Schema.Struct({
    kind: Schema.Literal("group-more"),
    /** The group's row, for `toggleWorkGroup` and `showWholeGroup`. */
    groupId: Schema.String,
    /** "Show 15 finished"; null once they show. */
    moreLabel: Schema.NullOr(Schema.String),
    closeLabel: Schema.String,
    closeAccessibilityLabel: Schema.String,
  }),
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
  /** Chats that wait on another machine or in another project; `clearScope` shows them. */
  Schema.Struct({
    kind: Schema.Literal("outside"),
    label: Schema.String,
    actionLabel: Schema.String,
  }),
  /** A chip without a chat. */
  Schema.Struct({ kind: Schema.Literal("note"), text: Schema.String }),
  /** Chats out of the way, folded to one line. */
  Schema.Struct({
    kind: Schema.Literal("shelf"),
    shelf: Shelf,
    label: Schema.String,
    accessibilityLabel: Schema.String,
    expanded: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("show-more"), label: Schema.String }),
  /** Leads to the archived chats. */
  Schema.Struct({
    kind: Schema.Literal("archived"),
    label: Schema.String,
    accessibilityLabel: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("add-project"), label: Schema.String }),
]).annotate({ identifier: "RowContent" });

const Row = Schema.Struct({
  id: Schema.String,
  /** Inside the card of Needs you. */
  card: Schema.Boolean,
  /** The first and the last of the rows that stand together: a line parts the others. */
  first: Schema.Boolean,
  last: Schema.Boolean,
  content: RowContent,
}).annotate({ identifier: "Row" });

const DetailsFact = Schema.Struct({ label: Schema.String, value: Schema.String }).annotate({
  identifier: "DetailsFact",
});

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
      /** "Archived 2 h ago". */
      archived: Schema.String,
      canRestore: Schema.Boolean,
      accessibilityLabel: Schema.String,
      accessibilityHint: Schema.NullOr(Schema.String),
      restoreLabel: Schema.String,
    }),
  ]).annotate({ identifier: "ArchivedContent" }),
}).annotate({ identifier: "ArchivedRow" });

const UndoNotice = Schema.Struct({
  id: Schema.Int,
  message: Schema.String,
  detail: Schema.NullOr(Schema.String),
  /** "Undo", or that it is on its way. */
  actionLabel: Schema.String,
  /** What VoiceOver reads for the button: "Undo. Archived: Fix login". */
  undoLabel: Schema.String,
  undoDisabled: Schema.Boolean,
}).annotate({ identifier: "UndoNotice" });

/** What the actions of a row say, wherever the row is. */
const ActionWords = Schema.Struct({
  /** Over an answer that is no alert of its own. */
  failed: Schema.String,
  cancel: Schema.String,
  snooze: Schema.String,
  snoozeTitle: Schema.String,
  snoozeDetail: Schema.String,
  date: Schema.String,
  duration: Schema.String,
  day: Schema.String,
  time: Schema.String,
  /** What VoiceOver reads for the amount of a duration. */
  snoozeFor: Schema.String,
  minutes: Schema.String,
  hours: Schema.String,
  days: Schema.String,
}).annotate({ identifier: "ActionWords" });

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

/** The form for a work group's name. */
const GroupName = Schema.Struct({
  title: Schema.String,
  detail: Schema.String,
  /** The name as it is. */
  name: Schema.String,
  maxLength: Schema.Int,
  saveLabel: Schema.String,
  /** "Use default title"; null while it shows. */
  defaultLabel: Schema.NullOr(Schema.String),
}).annotate({ identifier: "GroupName" });

/** What is asked before a group's finished chats are archived. */
const GroupArchive = Schema.Struct({
  title: Schema.String,
  message: Schema.String,
  confirmLabel: Schema.String,
  /** The chats it names, for `archiveGroup`. */
  chatIds: Schema.Array(Schema.String),
}).annotate({ identifier: "GroupArchive" });

const RowReference = Schema.Struct({ rowId: Schema.String });
const FailureResult = Schema.Struct({ failure: Schema.NullOr(Failure) });

export const chatsContract = defineFeature("chats", {
  topics: {
    /**
     * The Chats tab: the chats of every machine by what they need. The chip, the machine and the
     * project it is narrowed to and what is folded live here too, changed by the commands below.
     */
    list: topic({
      params: Empty,
      state: Schema.Struct({
        /** Some machine's first list is still on its way. */
        loading: Schema.Boolean,
        /** The list of another filter is another list: it has its own scroll position. */
        listKey: Schema.String,
        filter: Filter,
        /** Empty while there is no chat to filter; nor can one search or pick a project then. */
        chips: Schema.Array(Chip),
        /** Null until a machine is known. */
        machineControl: Schema.NullOr(MachineControl),
        machinePicker: MachinePicker,
        /** Null for all machines. */
        selectedMachineId: Schema.NullOr(Schema.String),
        projectMenu: ProjectMenu,
        /** Null for all projects. */
        selectedProjectId: Schema.NullOr(Schema.String),
        /** The chip that says which project is shown, and drops it. */
        projectChip: Schema.NullOr(
          Schema.Struct({ label: Schema.String, accessibilityLabel: Schema.String }).annotate({
            identifier: "ProjectChip",
          }),
        ),
        line: Schema.NullOr(Line),
        /** Above the list, whatever is in it; null when no machine waits. */
        needsVerification: Schema.NullOr(NeedsVerification),
        /** The menus and swipes the listed rows name. */
        actionSets: Schema.Array(RowActions),
        words: Words,
        /** Null while there is something to list. */
        emptyState: Schema.NullOr(EmptyState),
      }),
      lists: { rows: list(Row) },
    }),
    /** The chats that wait for the person, everywhere: the number on the tab. */
    waiting: topic({
      params: Empty,
      state: Schema.Struct({ count: Schema.Int, accessibilityLabel: Schema.String }),
      lists: {},
    }),
    /** Every chat but the archived ones, by title, project and branch. */
    search: topic({
      params: Schema.Struct({ query: Schema.String }),
      state: Schema.Struct({
        /** "2 chats", or what can be searched. */
        heading: Schema.String,
        actionSets: Schema.Array(RowActions),
      }),
      lists: { rows: list(Row) },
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
        words: Schema.Struct({
          title: Schema.String,
          search: Schema.String,
          clearSearch: Schema.String,
          allMachines: Schema.String,
          restore: Schema.String,
          copyId: Schema.String,
        }).annotate({ identifier: "ArchivedWords" }),
      }),
      lists: { rows: list(ArchivedRow) },
    }),
    /** The newest action that can still be undone. */
    undo: topic({
      params: Empty,
      state: Schema.Struct({ notice: Schema.NullOr(UndoNotice), words: ActionWords }),
      lists: {},
    }),
  },
  commands: {
    selectFilter: command({ payload: Schema.Struct({ filter: Filter }), result: Empty }),
    /** Null shows every machine. The project stays. */
    selectMachine: command({
      payload: Schema.Struct({ machineId: Schema.NullOr(Schema.String) }),
      result: Empty,
    }),
    selectProject: command({
      payload: Schema.Struct({ projectId: Schema.NullOr(Schema.String) }),
      result: Empty,
    }),
    /** Every machine and project again; the chip stays. */
    clearScope: command({ payload: Empty, result: Empty }),
    /** Folds Working to one line, or unfolds it; remembered on this phone. */
    toggleWorking: command({ payload: Empty, result: Empty }),
    toggleShelf: command({ payload: Schema.Struct({ shelf: Shelf }), result: Empty }),
    toggleGroup: command({ payload: Schema.Struct({ hostId: Schema.String }), result: Empty }),
    /** Opens or closes a work group; it holds until the group finishes or goes on. */
    toggleWorkGroup: command({ payload: RowReference, result: Empty }),
    /** Also the finished chats that a long open group leaves out. */
    showWholeGroup: command({ payload: RowReference, result: Empty }),
    showMore: command({ payload: Empty, result: Empty }),
    /** Asks at once for every machine that is not connected. */
    retryConnections: command({
      payload: Empty,
      result: Schema.Struct({ message: Schema.String }),
    }),
    /** The same for a list that was pulled down; it says so for a moment. */
    checkMachines: command({ payload: Empty, result: Empty }),
    /** The tab is in front, or not: only then its clock runs and the top chats are fetched. */
    setFocused: command({ payload: Schema.Struct({ focused: Schema.Boolean }), result: Empty }),
    /** A finger went down on a row: its chat may be about to open. */
    pressIn: command({ payload: RowReference, result: Empty }),
    /** The row's chat was opened: it no longer says "Woke". */
    opened: command({ payload: RowReference, result: Empty }),
    /** What a long press shows of a chat or a work group; null once it is gone. */
    details: command({
      payload: RowReference,
      result: Schema.Struct({
        details: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            facts: Schema.Array(DetailsFact),
            actions: Schema.Array(RowAction),
          }).annotate({ identifier: "Details" }),
        ),
      }),
    }),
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
    /** Runs one entry of a row's menu or swipes, by the row as it is now. */
    runAction: command({
      payload: Schema.Struct({ rowId: Schema.String, actionId: Schema.String }),
      result: Schema.Struct({
        outcome: Schema.Union([
          Schema.Struct({ kind: Schema.Literal("done") }),
          /** Put `text` on the clipboard, and say `message`. */
          Schema.Struct({
            kind: Schema.Literal("copy"),
            text: Schema.String,
            message: Schema.String,
          }),
          /** Ask for a time, then `snoozeUntil`. */
          Schema.Struct({ kind: Schema.Literal("ask-snooze-time") }),
          Schema.Struct({
            kind: Schema.Literal("open-chat"),
            environmentId: Schema.String,
            threadId: Schema.String,
            /** For `opened`. */
            rowId: Schema.String,
          }),
          /** Ask for a name, then `renameGroup`. */
          Schema.Struct({ kind: Schema.Literal("ask-group-name"), form: GroupName }),
          /** Ask, then `archiveGroup`. */
          Schema.Struct({ kind: Schema.Literal("ask-archive"), question: GroupArchive }),
          Schema.Struct({ kind: Schema.Literal("failed"), failure: Failure }),
        ]).annotate({ identifier: "ActionOutcome" }),
      }),
    }),
    /** Null takes the default title. */
    renameGroup: command({
      payload: Schema.Struct({ rowId: Schema.String, name: Schema.NullOr(Schema.String) }),
      result: FailureResult,
    }),
    /** Archives the chats that were asked about, as far as they still can be. */
    archiveGroup: command({
      payload: Schema.Struct({ rowId: Schema.String, chatIds: Schema.Array(Schema.String) }),
      result: FailureResult,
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
        /** "18:42", or "6:42 PM" on a device that counts to twelve. */
        timeLabel: Schema.String,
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
