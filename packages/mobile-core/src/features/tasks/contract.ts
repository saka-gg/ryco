import { ENVIRONMENT_MACHINE_KINDS } from "@ryco/contracts/environment";
import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";
import { TASKS_WORDS } from "./words.ts";

/** One task, on the machine that keeps it. */
const Task = { environmentId: Schema.String, taskId: Schema.String };
const Target = Schema.Struct(Task);
const Capture = { captureId: Schema.String };

/** What a capture was opened from. It starts on that machine, and only a task there has the link. */
const CaptureOrigin = Schema.Struct({
  environmentId: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  link: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("thread"),
      threadId: Schema.String,
      /** The chat's, as it shows there. */
      title: Schema.String,
    }),
    Schema.Struct({
      kind: Schema.Literal("pull-request"),
      number: Schema.Int,
      title: Schema.String,
      url: Schema.NullOr(Schema.String),
    }),
  ]).annotate({ identifier: "CaptureLink" }),
}).annotate({ identifier: "CaptureOrigin" });

const Machine = Schema.Struct({
  /** The machine's environment id. */
  id: Schema.String,
  label: Schema.String,
  kind: Schema.Literals(ENVIRONMENT_MACHINE_KINDS).annotate({ identifier: "MachineKind" }),
  tone: Schema.Literals(["connected", "connecting", "offline"]).annotate({
    identifier: "MachineTone",
  }),
  status: Schema.String,
  detail: Schema.String,
}).annotate({ identifier: "Machine" });

const Choice = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  selected: Schema.Boolean,
}).annotate({ identifier: "Choice" });

const ProjectChoice = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** The machine it is on, while the list shows several. */
  machine: Schema.NullOr(Schema.String),
}).annotate({ identifier: "ProjectChoice" });

const Mode = Schema.Literals(["list", "groups"]).annotate({ identifier: "Mode" });

const Priority = Schema.Literals(["low", "normal", "high", "urgent"]).annotate({
  identifier: "Priority",
});

const PriorityChoice = Schema.Struct({
  priority: Priority,
  label: Schema.String,
}).annotate({ identifier: "PriorityChoice" });

const TextField = Schema.Literals(["title", "notes"]).annotate({ identifier: "TextField" });

/** "Needs you", "Running": how one of the task's chats is. */
const ChatStatus = Schema.Struct({
  label: Schema.String,
  tone: Schema.Literals([
    "needs-you",
    "starting",
    "running",
    "failed",
    "review",
    "unavailable",
  ]).annotate({ identifier: "ChatTone" }),
}).annotate({ identifier: "ChatStatus" });

const Chat = Schema.Struct({
  environmentId: Schema.String,
  threadId: Schema.String,
}).annotate({ identifier: "ChatTarget" });

/** The New Task screen for the task. */
const Start = Schema.Struct({
  ...Task,
  projectId: Schema.NullOr(Schema.String),
}).annotate({ identifier: "ChatStart" });

const TaskRow = Schema.Struct({
  kind: Schema.Literal("task"),
  ...Task,
  title: Schema.String,
  /** As its box shows it: a task just checked stays in place for a moment. */
  checked: Schema.Boolean,
  /** The section it is in. */
  done: Schema.Boolean,
  readOnly: Schema.Boolean,
  /** Its real priority, for the menu; `priority` is what the row marks. */
  priorityLevel: Priority,
  priority: Schema.NullOr(
    Schema.Struct({
      /** "!!" beside the title. */
      mark: Schema.String,
      isUrgent: Schema.Boolean,
    }).annotate({ identifier: "PriorityMark" }),
  ),
  /** "Studio · ryco"; empty for a task that is nowhere in particular. */
  place: Schema.String,
  due: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      tone: Schema.Literals(["overdue", "soon", "later"]).annotate({ identifier: "DueTone" }),
    }).annotate({ identifier: "RowDue" }),
  ),
  chips: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals([
        "pr",
        "issue",
        "workItem",
        "branch",
        "url",
        "chats",
        "files",
      ]).annotate({ identifier: "ChipKind" }),
      label: Schema.String,
    }).annotate({ identifier: "Chip" }),
  ),
  /** "+2": the chips the row has no room for. */
  moreChips: Schema.NullOr(Schema.String),
  status: Schema.NullOr(ChatStatus),
  /** The button that opens the task's chat or starts its first. */
  button: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      accessibilityLabel: Schema.String,
      opens: Schema.NullOr(Chat),
      starts: Schema.NullOr(Start),
    }).annotate({ identifier: "ChatButton" }),
  ),
  /** A new chat for the task, the first or another; null while none can start. */
  start: Schema.NullOr(Start),
  checkLabel: Schema.String,
  accessibilityLabel: Schema.String,
  isFirst: Schema.Boolean,
  isLast: Schema.Boolean,
});

const Row = Schema.Struct({
  id: Schema.String,
  content: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("heading"),
      title: Schema.String,
      count: Schema.Int,
      isToday: Schema.Boolean,
    }),
    TaskRow,
    /** Shows every done task, or the latest few. */
    Schema.Struct({ kind: Schema.Literal("more"), label: Schema.String }),
    /** A task whose chats show together. */
    Schema.Struct({
      kind: Schema.Literal("group"),
      ...Task,
      title: Schema.String,
      info: Schema.String,
      attention: Schema.NullOr(Schema.String),
      /** "Saved 10/20/2026, 9:41:00 AM". */
      saved: Schema.NullOr(Schema.String),
      expanded: Schema.Boolean,
      /** In an open group without a chat. */
      emptyNote: Schema.NullOr(Schema.String),
      /** "Pin group"; null while the group cannot change. */
      pinLabel: Schema.NullOr(Schema.String),
    }),
    Schema.Struct({
      kind: Schema.Literal("member"),
      title: Schema.String,
      detail: Schema.String,
      status: Schema.NullOr(ChatStatus),
      isLast: Schema.Boolean,
    }),
  ]).annotate({ identifier: "RowContent" }),
}).annotate({ identifier: "Row" });

const DetailChat = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** Its branch, or why it did not start. */
  detail: Schema.NullOr(Schema.String),
  status: ChatStatus,
  linked: Schema.Boolean,
  /** Null for a chat this phone cannot see any more. */
  chat: Schema.NullOr(Chat),
}).annotate({ identifier: "DetailChat" });

const Link = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["pr", "issue", "workItem", "branch", "url", "thread"]).annotate({
    identifier: "LinkKind",
  }),
  label: Schema.String,
  detail: Schema.NullOr(Schema.String),
  /** What a tap opens: a page, a chat, or neither. */
  url: Schema.NullOr(Schema.String),
  chat: Schema.NullOr(Chat),
  removeLabel: Schema.String,
}).annotate({ identifier: "Link" });

const File = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  detail: Schema.String,
  state: Schema.Literals(["image", "file", "uploading", "failed"]).annotate({
    identifier: "FileState",
  }),
  /** "Remove plan.pdf"; null while it uploads. */
  removeLabel: Schema.NullOr(Schema.String),
}).annotate({ identifier: "File" });

const GroupMember = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  canMoveUp: Schema.Boolean,
  canMoveDown: Schema.Boolean,
  moveUpLabel: Schema.String,
  moveDownLabel: Schema.String,
  unlinkLabel: Schema.String,
}).annotate({ identifier: "GroupMember" });

const GroupSuggestion = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "GroupSuggestion" });

const ThreadGroup = Schema.Literals(["off", "listed", "pinned"]).annotate({
  identifier: "ThreadGroup",
});

const LinkPrompt = Schema.Struct({
  kind: Schema.Literals(["paste", "branch"]).annotate({ identifier: "LinkPromptKind" }),
  menu: Schema.String,
  title: Schema.String,
  message: Schema.String,
}).annotate({ identifier: "LinkPrompt" });

const Detail = Schema.Struct({
  title: Schema.String,
  notes: Schema.String,
  notesPlaceholder: Schema.String,
  notesMaxLength: Schema.Int,
  titleMaxLength: Schema.Int,
  done: Schema.Boolean,
  checkLabel: Schema.String,
  /** A change is on its way to the machine. */
  saving: Schema.Boolean,
  /** Why nothing here can change now; null while it can. */
  readOnly: Schema.NullOr(Schema.String),
  /** The chat "Open chat" opens. */
  opens: Schema.NullOr(Chat),
  canStart: Schema.Boolean,
  /** The line under the chat button. */
  hint: Schema.NullOr(Schema.String),
  priority: Priority,
  priorities: Schema.Array(PriorityChoice),
  /** Null when the task has none and cannot get one here. */
  assignee: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      detail: Schema.String,
      canEdit: Schema.Boolean,
      /** The edit under way. */
      edit: Schema.NullOr(
        Schema.Struct({
          /** What the field starts with. */
          text: Schema.String,
          maxLength: Schema.Int,
          saving: Schema.Boolean,
          canSave: Schema.Boolean,
          canClear: Schema.Boolean,
          problem: Schema.NullOr(Schema.String),
        }).annotate({ identifier: "AssigneeEdit" }),
      ),
    }).annotate({ identifier: "Assignee" }),
  ),
  due: Schema.Struct({
    label: Schema.String,
    /** For `setDue`. */
    choices: Schema.Array(Choice),
    day: Schema.NullOr(
      Schema.Struct({ year: Schema.Int, month: Schema.Int, day: Schema.Int }).annotate({
        identifier: "Day",
      }),
    ),
  }).annotate({ identifier: "Due" }),
  project: Schema.Struct({
    label: Schema.String,
    /** Empty id: no project. */
    choices: Schema.Array(Choice),
    /** Why it is fixed; null while it can change. */
    locked: Schema.NullOr(Schema.String),
  }).annotate({ identifier: "Project" }),
  group: Schema.NullOr(
    Schema.Struct({
      choice: ThreadGroup,
      choices: Schema.Array(
        Schema.Struct({ choice: ThreadGroup, label: Schema.String }).annotate({
          identifier: "GroupChoice",
        }),
      ),
      detail: Schema.String,
      canEdit: Schema.Boolean,
      /** "Manage threads"; null while the group is off. */
      editorLabel: Schema.NullOr(Schema.String),
      editor: Schema.NullOr(
        Schema.Struct({
          /** Over the threads, when some of them cannot be moved. */
          note: Schema.NullOr(Schema.String),
          /** Under the search field; with `full` in its place. */
          searchNote: Schema.String,
          full: Schema.Boolean,
          emptyNote: Schema.NullOr(Schema.String),
        }).annotate({ identifier: "GroupEditor" }),
      ),
    }).annotate({ identifier: "Group" }),
  ),
  chatsTitle: Schema.String,
  linksNote: Schema.String,
  linkPrompts: Schema.Array(LinkPrompt),
  /** Chats `linkChat` takes. */
  linkableChats: Schema.Array(
    Schema.Struct({ id: Schema.String, title: Schema.String }).annotate({
      identifier: "LinkableChat",
    }),
  ),
  filesNote: Schema.String,
  /** How many more files it holds. */
  freeFileSlots: Schema.Int,
  /** The machine takes other files than images. */
  acceptsFiles: Schema.Boolean,
}).annotate({ identifier: "Detail" });

const PickedFile = Schema.Struct({
  reference: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Int,
}).annotate({ identifier: "PickedFile" });

const Words = Schema.Struct(
  Object.fromEntries(TASKS_WORDS.map((word) => [word, Schema.String])) as Record<
    (typeof TASKS_WORDS)[number],
    typeof Schema.String
  >,
);

/**
 * The person's own tasks, which their machines keep: the Tasks tab, one task's sheet and the
 * quick "New task" capture. An agent's runs are not these.
 */
export const tasksContract = defineFeature("tasks", {
  topics: {
    /** The fixed labels of the feature's screens, in the person's language. */
    words: topic({ params: Empty, state: Words, lists: {} }),
    list: topic({
      params: Empty,
      state: Schema.Struct({
        /** Changes when another list is shown, which starts at its top. */
        listKey: Schema.String,
        mode: Mode,
        /** Empty without a machine. */
        modes: Schema.Array(
          Schema.Struct({ mode: Mode, label: Schema.String }).annotate({
            identifier: "ModeChoice",
          }),
        ),
        machines: Schema.Array(Machine),
        selectedMachineId: Schema.NullOr(Schema.String),
        /** What "All machines" says of them, in two lengths. */
        machinesStatus: Schema.String,
        machinesDetail: Schema.String,
        pickerTitle: Schema.String,
        projects: Schema.Array(ProjectChoice),
        selectedProjectId: Schema.NullOr(Schema.String),
        projectFilterLabel: Schema.String,
        searchPlaceholder: Schema.String,
        /** Whose automations show over the tasks; null while they do not, as in a search. */
        scheduled: Schema.NullOr(
          Schema.Struct({
            environmentId: Schema.NullOr(Schema.String),
            projectId: Schema.NullOr(Schema.String),
          }).annotate({ identifier: "Scheduled" }),
        ),
        canAdd: Schema.Boolean,
        /** Nothing was read yet, and an answer is on its way. */
        loading: Schema.Boolean,
        offlineNotice: Schema.NullOr(Schema.String),
        groupNotice: Schema.NullOr(Schema.String),
        readError: Schema.NullOr(Schema.String),
        /** In place of the rows. */
        empty: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            detail: Schema.String,
            /** Something went wrong, rather than there being nothing. */
            isProblem: Schema.Boolean,
            /** Its one button: opens the capture, the machines, or reads again. */
            action: Schema.NullOr(
              Schema.Struct({
                kind: Schema.Literals(["add", "connect", "retry"]).annotate({
                  identifier: "EmptyActionKind",
                }),
                label: Schema.String,
              }).annotate({ identifier: "EmptyAction" }),
            ),
          }).annotate({ identifier: "EmptyState" }),
        ),
        /** The days a row's Due menu offers, for `setDue`. */
        dueChoices: Schema.Array(Choice),
        /** Those a row's menu offers, for `setPriority`. */
        priorities: Schema.Array(PriorityChoice),
      }),
      lists: { rows: list(Row) },
    }),
    /** One task's sheet. Text typed on it is saved when this ends, at the latest. */
    detail: topic({
      params: Target,
      state: Schema.Struct({
        task: Schema.NullOr(Detail),
        /** Without a task: why. */
        missing: Schema.NullOr(
          Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
            identifier: "MissingTask",
          }),
        ),
      }),
      lists: {
        chats: list(DetailChat),
        links: list(Link),
        files: list(File),
        groupMembers: list(GroupMember),
        groupSuggestions: list(GroupSuggestion),
      },
    }),
    /** The quick capture, named with a new UUID; it exists while this is subscribed. */
    capture: topic({
      params: Schema.Struct({
        ...Capture,
        /** Null for the list's own, which starts where the list is narrowed to. */
        origin: Schema.NullOr(CaptureOrigin),
      }),
      state: Schema.Struct({
        /** No machine takes a task (the app says why): close it. */
        isUnavailable: Schema.Boolean,
        placeholder: Schema.String,
        maxLength: Schema.Int,
        canAdd: Schema.Boolean,
        machine: Schema.String,
        /** Empty while there is nothing to choose. */
        machines: Schema.Array(Choice),
        project: Schema.NullOr(Schema.String),
        projects: Schema.Array(Choice),
        due: Schema.String,
        hasDue: Schema.Boolean,
        dueChoices: Schema.Array(Choice),
        priority: Priority,
        priorityLabel: Schema.String,
        priorities: Schema.Array(PriorityChoice),
        /** What the tasks will be linked to: "Chat: Fix the login". */
        link: Schema.NullOr(Schema.String),
        /** "2 tasks added". */
        added: Schema.NullOr(Schema.String),
      }),
      lists: {},
    }),
    /** The newest change that can be taken back, for a few seconds. */
    undo: topic({
      params: Empty,
      state: Schema.Struct({
        notice: Schema.NullOr(
          Schema.Struct({
            id: Schema.Int,
            message: Schema.String,
            undoLabel: Schema.String,
          }).annotate({ identifier: "UndoNotice" }),
        ),
      }),
      lists: {},
    }),
  },
  commands: {
    /** The tab is in front: the Hub's machines are asked for, and days pass. */
    setFocused: command({ payload: Schema.Struct({ focused: Schema.Boolean }), result: Empty }),
    selectMode: command({ payload: Schema.Struct({ mode: Mode }), result: Empty }),
    /** Null shows every machine's. */
    selectMachine: command({
      payload: Schema.Struct({ machineId: Schema.NullOr(Schema.String) }),
      result: Empty,
    }),
    /** Null shows every project's. A project also picks its machine. */
    selectProject: command({
      payload: Schema.Struct({ projectId: Schema.NullOr(Schema.String) }),
      result: Empty,
    }),
    /** Null ends the search. */
    search: command({
      payload: Schema.Struct({ query: Schema.NullOr(Schema.String) }),
      result: Empty,
    }),
    /** Answers once the connected machines did. */
    refresh: command({ payload: Empty, result: Empty }),
    toggleAllDone: command({ payload: Empty, result: Empty }),
    toggleRow: command({ payload: Schema.Struct({ rowId: Schema.String }), result: Empty }),
    toggleGroup: command({ payload: Schema.Struct({ rowId: Schema.String }), result: Empty }),
    togglePinned: command({ payload: Schema.Struct({ rowId: Schema.String }), result: Empty }),
    /** The chat to open; null once it cannot be opened any more. */
    openMember: command({
      payload: Schema.Struct({ rowId: Schema.String }),
      result: Schema.Struct({ chat: Schema.NullOr(Chat) }),
    }),
    /** A choice's id, with an Undo. */
    setRowDue: command({
      payload: Schema.Struct({ rowId: Schema.String, choice: Schema.String }),
      result: Empty,
    }),
    undo: command({ payload: Schema.Struct({ noticeId: Schema.Int }), result: Empty }),
    dismissUndo: command({ payload: Schema.Struct({ noticeId: Schema.Int }), result: Empty }),
    /** Asks first. */
    remove: command({ payload: Target, result: Schema.Struct({ removed: Schema.Boolean }) }),

    setDone: command({
      payload: Schema.Struct({ ...Task, done: Schema.Boolean }),
      result: Empty,
    }),
    /** Text as it is typed. Notes are saved a moment later, a title when its field is left. */
    write: command({
      payload: Schema.Struct({ ...Task, field: TextField, text: Schema.String }),
      result: Empty,
    }),
    /** The field is left: saves what was typed and answers with the text to show. */
    endEditing: command({
      payload: Schema.Struct({ ...Task, field: TextField }),
      result: Schema.Struct({ text: Schema.String }),
    }),
    setPriority: command({
      payload: Schema.Struct({ ...Task, priority: Priority }),
      result: Empty,
    }),
    setDue: command({ payload: Schema.Struct({ ...Task, choice: Schema.String }), result: Empty }),
    setDueDay: command({
      payload: Schema.Struct({
        ...Task,
        year: Schema.Int,
        month: Schema.Int,
        day: Schema.Int,
      }),
      result: Empty,
    }),
    /** A choice's id. */
    setProject: command({
      payload: Schema.Struct({ ...Task, project: Schema.String }),
      result: Empty,
    }),
    editAssignee: command({ payload: Target, result: Empty }),
    cancelAssignee: command({ payload: Target, result: Empty }),
    /** Empty text clears it. */
    saveAssignee: command({
      payload: Schema.Struct({ ...Task, text: Schema.String }),
      result: Empty,
    }),
    setThreadGroup: command({
      payload: Schema.Struct({ ...Task, choice: ThreadGroup }),
      result: Empty,
    }),
    toggleGroupEditor: command({ payload: Target, result: Empty }),
    searchGroupThreads: command({
      payload: Schema.Struct({ ...Task, query: Schema.String }),
      result: Empty,
    }),
    editGroup: command({
      payload: Schema.Struct({
        ...Task,
        /** A row of `groupSuggestions` for `add`, else of `groupMembers`. */
        id: Schema.String,
        edit: Schema.Literals(["add", "up", "down", "remove"]).annotate({
          identifier: "GroupEdit",
        }),
      }),
      result: Empty,
    }),
    /** What was typed into one of `linkPrompts`. */
    addLink: command({
      payload: Schema.Struct({ ...Task, kind: LinkPrompt.fields.kind, text: Schema.String }),
      result: Empty,
    }),
    linkChat: command({
      payload: Schema.Struct({ ...Task, chatId: Schema.String }),
      result: Empty,
    }),
    removeLink: command({
      payload: Schema.Struct({ ...Task, linkId: Schema.String }),
      result: Empty,
    }),
    addFiles: command({
      payload: Schema.Struct({ ...Task, files: Schema.Array(PickedFile) }),
      result: Empty,
    }),
    /** Asks first, unless the file never arrived. */
    removeFile: command({
      payload: Schema.Struct({ ...Task, fileId: Schema.String }),
      result: Empty,
    }),
    /** Saves what was typed. Open the New Task screen with the answer. */
    startChat: command({
      payload: Target,
      result: Schema.Struct({ start: Schema.NullOr(Start) }),
    }),

    captureText: command({
      payload: Schema.Struct({ ...Capture, text: Schema.String }),
      result: Empty,
    }),
    captureMachine: command({
      payload: Schema.Struct({ ...Capture, id: Schema.String }),
      result: Empty,
    }),
    captureProject: command({
      payload: Schema.Struct({ ...Capture, id: Schema.String }),
      result: Empty,
    }),
    captureDue: command({
      payload: Schema.Struct({ ...Capture, id: Schema.String }),
      result: Empty,
    }),
    capturePriority: command({
      payload: Schema.Struct({ ...Capture, priority: Priority }),
      result: Empty,
    }),
    captureDropLink: command({ payload: Schema.Struct(Capture), result: Empty }),
    /** Adds what the field says, one task per line of a pasted list. */
    captureAdd: command({
      payload: Schema.Struct({
        ...Capture,
        text: Schema.String,
        /** Adds one task and names it, to open its sheet in place of the capture. */
        openDetails: Schema.Boolean,
      }),
      result: Schema.Struct({
        added: Schema.Boolean,
        opens: Schema.NullOr(Target.annotate({ identifier: "TaskTarget" })),
        /** What the machine did not take, for the field to hold again. */
        restore: Schema.NullOr(Schema.String),
      }),
    }),
  },
});
