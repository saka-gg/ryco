import { ENVIRONMENT_MACHINE_KINDS } from "@ryco/contracts/environment";
import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Form = Schema.Struct({ formId: Schema.String });
const Launch = Schema.Struct({ environmentId: Schema.String, threadId: Schema.String });

/** False: it was not possible any more. */
const Done = Schema.Struct({ done: Schema.Boolean });

const MachineKind = Schema.Literals(ENVIRONMENT_MACHINE_KINDS).annotate({
  identifier: "MachineKind",
});

const LocationKind = Schema.Literals(["root", "new-worktree", "worktree"]).annotate({
  identifier: "LocationKind",
});

const Machine = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: MachineKind,
  tone: Schema.Literals(["connected", "connecting", "offline"]).annotate({
    identifier: "MachineTone",
  }),
  status: Schema.String,
  detail: Schema.String,
  /** It takes the task, now or once it is back. */
  selectable: Schema.Boolean,
}).annotate({ identifier: "Machine" });

/** Which picture a project has; `chats.projectIcon` reads it. */
const ProjectIcon = Schema.Struct({
  environmentId: Schema.String,
  projectId: Schema.String,
  revision: Schema.NullOr(Schema.String),
  readable: Schema.Boolean,
}).annotate({ identifier: "ProjectIcon" });

const SourceKind = Schema.Literals(["branch", "pr", "issue", "workItem"]).annotate({
  identifier: "SourceKind",
});

const SourceRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Schema.NullOr(Schema.String),
  selected: Schema.Boolean,
}).annotate({ identifier: "SourceRow" });

const Notice = Schema.Struct({
  id: Schema.Literals(["task", "preferences", "usage-limit", "link", "share"]).annotate({
    identifier: "NoticeId",
  }),
  title: Schema.NullOr(Schema.String),
  text: Schema.String,
  isError: Schema.Boolean,
  /** The button that acts on it, for `answerNotice` with `accept`. */
  action: Schema.NullOr(Schema.String),
  dismissable: Schema.Boolean,
}).annotate({ identifier: "Notice" });

const FormState = Schema.Struct({
  /** Without a machine there is nothing to choose. */
  hasMachines: Schema.Boolean,
  /** The environment the form's composer is addressed with, beside `formId` as its thread. */
  composerEnvironmentId: Schema.String,
  title: Schema.String,
  machine: Schema.NullOr(Machine),
  project: Schema.Struct({
    /** `new`: it does not exist yet. `none`: nothing is chosen. */
    kind: Schema.Literals(["project", "new", "chat", "none"]).annotate({
      identifier: "ProjectKind",
    }),
    title: Schema.String,
    /** Under a chat without a project. */
    hint: Schema.NullOr(Schema.String),
    icon: Schema.NullOr(ProjectIcon),
  }).annotate({ identifier: "ProjectChoice" }),
  /** Where the task works in its project; null for a chat without one. */
  location: Schema.NullOr(
    Schema.Struct({
      kind: LocationKind,
      /** The `worktrees` row it is, for `worktree`. */
      worktreeId: Schema.NullOr(Schema.String),
      label: Schema.String,
      /** The branch it works on; for a new worktree the one it starts from. */
      branch: Schema.NullOr(Schema.String),
      newBranch: Schema.String,
      baseBranch: Schema.String,
      /** In the empty field for the branch a new worktree starts from. */
      basePlaceholder: Schema.String,
      /** Under "Project root". */
      rootDetail: Schema.String,
      /** The pull request, issue or work item it starts from: it gets a worktree of its own. */
      source: Schema.NullOr(
        Schema.Struct({
          label: Schema.String,
          detail: Schema.String,
          /** Its worktree is being made; nothing about the task changes meanwhile. */
          busy: Schema.Boolean,
        }).annotate({ identifier: "ChosenSource" }),
      ),
      /** The way to the `sources` picker; null without a project to look in. */
      sourceEntry: Schema.NullOr(
        Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
          identifier: "SourceEntry",
        }),
      ),
    }).annotate({ identifier: "Location" }),
  ),
  /** The project to create first. */
  newProject: Schema.NullOr(
    Schema.Struct({
      prompt: Schema.String,
      path: Schema.String,
      title: Schema.String,
      titlePlaceholder: Schema.String,
    }).annotate({ identifier: "NewProject" }),
  ),
  /** The machine can hold a chat without a project. */
  offersChat: Schema.Boolean,
  notices: Schema.Array(Notice),
  /** The task was sent, or is kept for its machine: open this chat in place of the screen. */
  started: Schema.NullOr(Launch.annotate({ identifier: "StartedChat" })),
});

const Project = Schema.Struct({
  id: Schema.String,
  icon: ProjectIcon,
  title: Schema.String,
  machine: Schema.String,
  selected: Schema.Boolean,
  selectable: Schema.Boolean,
}).annotate({ identifier: "Project" });

const Worktree = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  detail: Schema.String,
}).annotate({ identifier: "Worktree" });

const Step = Schema.Struct({
  id: Schema.String,
  /** With how far it is. */
  label: Schema.String,
  status: Schema.Literals(["pending", "running", "done", "skipped", "failed"]).annotate({
    identifier: "StepStatus",
  }),
}).annotate({ identifier: "Step" });

const Waiting = Schema.Struct({
  id: Schema.String,
  environmentId: Schema.String,
  threadId: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  failed: Schema.Boolean,
}).annotate({ identifier: "WaitingTask" });

/**
 * Starting a task or a chat. The screen names its form with a new UUID; the composer on it is the
 * ordinary one, for the chat `{ environmentId: composerEnvironmentId, threadId: formId }`, and its
 * `send` starts the task.
 */
export const newTaskContract = defineFeature("newTask", {
  topics: {
    /**
     * One New Task screen. The form exists while this is subscribed; a short interruption keeps
     * it. The parameters beside `formId` count once, when it opens.
     */
    form: topic({
      params: Schema.Struct({
        ...Form.fields,
        environmentId: Schema.NullOr(Schema.String),
        projectId: Schema.NullOr(Schema.String),
        worktreeId: Schema.NullOr(Schema.String),
        /** A waiting task to write again, as `launch.editKey` names it. */
        editLaunchKey: Schema.NullOr(Schema.String),
        /** A chat without a project. */
        chat: Schema.Boolean,
        /** The task of `environmentId`, as `tasks` names it, that this starts a chat for. */
        localTaskId: Schema.NullOr(Schema.String),
        /** A prompt link's parts, as they stand in the link. */
        prompt: Schema.NullOr(Schema.String),
        repo: Schema.NullOr(Schema.String),
        pr: Schema.NullOr(Schema.String),
        provider: Schema.NullOr(Schema.String),
        model: Schema.NullOr(Schema.String),
        /** The number and title of a pull request of this project to start from. */
        sourcePullRequest: Schema.NullOr(Schema.String),
        sourceTitle: Schema.NullOr(Schema.String),
      }),
      state: FormState,
      lists: { machines: list(Machine), projects: list(Project), worktrees: list(Worktree) },
    }),
    /** What the form's task can start from, while its picker is open; one kind at a time. */
    sources: topic({
      params: Form,
      state: Schema.Struct({
        title: Schema.String,
        kinds: Schema.Array(
          Schema.Struct({ kind: SourceKind, label: Schema.String }).annotate({
            identifier: "SourceTab",
          }),
        ),
        kind: SourceKind,
        /** Beside every row of this kind. */
        symbol: Schema.String,
        searchPrompt: Schema.String,
        loading: Schema.Boolean,
        /** The rows are the last known ones, and why. */
        note: Schema.NullOr(Schema.String),
        empty: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            detail: Schema.String,
            retry: Schema.NullOr(Schema.String),
          }).annotate({ identifier: "SourcesEmpty" }),
        ),
      }),
      lists: { rows: list(SourceRow) },
    }),
    /** What a chat's screen shows in place of the conversation until its first message is there. */
    launch: topic({
      params: Launch,
      state: Schema.Struct({
        /** Null: there is nothing on its way, show the chat. */
        card: Schema.NullOr(
          Schema.Struct({
            prompt: Schema.String,
            /** "2 images". */
            attachments: Schema.NullOr(Schema.String),
            title: Schema.String,
            status: Schema.String,
            waiting: Schema.Boolean,
            steps: Schema.Array(Step),
            failure: Schema.NullOr(Schema.String),
            canRetry: Schema.Boolean,
            /** For a New Task screen that brings it back; null when it cannot be edited. */
            editKey: Schema.NullOr(Schema.String),
            canRemove: Schema.Boolean,
          }).annotate({ identifier: "LaunchCard" }),
        ),
      }),
      lists: {},
    }),
    /** Tasks kept on this iPhone: waiting for their machine, or not started. */
    waiting: topic({ params: Empty, state: Empty, lists: { rows: list(Waiting) } }),
  },
  commands: {
    selectMachine: command({
      payload: Schema.Struct({ ...Form.fields, environmentId: Schema.String }),
      result: Done,
    }),
    selectProject: command({
      payload: Schema.Struct({
        ...Form.fields,
        /** Null starts a project that does not exist yet. */
        project: Schema.NullOr(
          Schema.Struct({ environmentId: Schema.String, projectId: Schema.String }).annotate({
            identifier: "ProjectTarget",
          }),
        ),
      }),
      result: Done,
    }),
    selectChat: command({ payload: Form, result: Done }),
    selectLocation: command({
      payload: Schema.Struct({
        ...Form.fields,
        kind: LocationKind,
        worktreeId: Schema.NullOr(Schema.String),
      }),
      result: Done,
    }),
    /** Another kind in the open `sources` picker; its search starts empty. */
    showSourceKind: command({
      payload: Schema.Struct({ ...Form.fields, kind: SourceKind }),
      result: Empty,
    }),
    searchSources: command({
      payload: Schema.Struct({ ...Form.fields, query: Schema.String }),
      result: Empty,
    }),
    refreshSources: command({ payload: Form, result: Empty }),
    /** Starts from this `sources` row; another location starts without it again. */
    pickSource: command({
      payload: Schema.Struct({ ...Form.fields, id: Schema.String }),
      result: Done,
    }),
    /** The text of one of the form's own fields. */
    setField: command({
      payload: Schema.Struct({
        ...Form.fields,
        field: Schema.Literals([
          "new-branch",
          "base-branch",
          "project-path",
          "project-title",
        ]).annotate({ identifier: "Field" }),
        text: Schema.String,
      }),
      result: Empty,
    }),
    answerNotice: command({
      payload: Schema.Struct({ ...Form.fields, notice: Notice.fields.id, accept: Schema.Boolean }),
      result: Empty,
    }),
    /**
     * What the share sheet or Shortcuts left for this form, which the app has copied. It joins
     * what is written already, and nothing is sent. Null: it is not on this iPhone any more.
     */
    receiveShare: command({
      payload: Schema.Struct({
        ...Form.fields,
        share: Schema.NullOr(
          Schema.Struct({
            /** What the person wrote beside it. */
            note: Schema.String,
            texts: Schema.Array(Schema.String),
            files: Schema.Array(
              Schema.Struct({
                name: Schema.String,
                isImage: Schema.Boolean,
                /** The app's copy; null when the other app did not hand it over. */
                copy: Schema.NullOr(
                  Schema.Struct({
                    reference: Schema.String,
                    name: Schema.String,
                    mimeType: Schema.String,
                    sizeBytes: Schema.Int,
                  }).annotate({ identifier: "SharedCopy" }),
                ),
              }).annotate({ identifier: "SharedFile" }),
            ),
          }).annotate({ identifier: "Share" }),
        ),
      }),
      /** False: the form is gone, sends already, or has no room. The share is still to be taken. */
      result: Done,
    }),
    /** Again from the step that failed, or once the machine is back. */
    retryLaunch: command({ payload: Launch, result: Done }),
    removeLaunch: command({ payload: Launch, result: Done }),
  },
});
