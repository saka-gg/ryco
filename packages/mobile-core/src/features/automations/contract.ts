import { ENVIRONMENT_MACHINE_KINDS } from "@ryco/contracts/environment";
import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";

const Reference = Schema.Struct({
  environmentId: Schema.String,
  projectId: Schema.String,
  automationId: Schema.String,
}).annotate({ identifier: "Reference" });

const Choice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** A quieter line under it. */
  detail: Schema.NullOr(Schema.String),
  isSelected: Schema.Boolean,
}).annotate({ identifier: "Choice" });

const Machine = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  kind: Schema.Literals(ENVIRONMENT_MACHINE_KINDS).annotate({ identifier: "MachineKind" }),
  tone: Schema.Literals(["connected", "connecting", "offline"]).annotate({
    identifier: "MachineTone",
  }),
  status: Schema.String,
  detail: Schema.String,
}).annotate({ identifier: "Machine" });

/** Where a new automation starts out; its form can still change the project. */
const Place = Schema.Struct({
  environmentId: Schema.String,
  projectId: Schema.String,
}).annotate({ identifier: "Place" });

const Tone = Schema.Literals(["quiet", "plain", "attention", "danger"]).annotate({
  identifier: "Tone",
});

/** The two answers to something that waits, for `decide`. */
const Decision = Schema.Struct({
  proposalId: Schema.String,
  /** "Pause waiting for your approval". */
  title: Schema.String,
  approve: Schema.String,
  reject: Schema.String,
  isEnabled: Schema.Boolean,
}).annotate({ identifier: "Decision" });

const Row = Schema.Struct({
  id: Schema.String,
  reference: Reference,
  /** The project above it, on the first of its rows. */
  heading: Schema.NullOr(Schema.String),
  isFirst: Schema.Boolean,
  isLast: Schema.Boolean,
  title: Schema.String,
  /** "Every weekday at 09:00". */
  cadence: Schema.String,
  /** When it runs next, or why it does not. */
  next: Schema.String,
  nextTone: Tone,
  last: Schema.NullOr(Schema.String),
  lastTone: Tone,
  isOn: Schema.Boolean,
  /** False: there is nothing to turn on, as for a finished one. */
  hasSwitch: Schema.Boolean,
  canSwitch: Schema.Boolean,
  switchLabel: Schema.String,
  /** A change of it that waits. */
  decision: Schema.NullOr(Decision),
}).annotate({ identifier: "Row" });

const DueRun = Schema.Struct({
  /** The proposal, for `decide`. */
  id: Schema.String,
  reference: Reference,
  title: Schema.String,
  place: Schema.NullOr(Schema.String),
  detail: Schema.String,
  approve: Schema.String,
  reject: Schema.String,
  isEnabled: Schema.Boolean,
}).annotate({ identifier: "DueRun" });

/** What one machine did not run while it was off. */
const Missed = Schema.Struct({
  /** The machine's environment id. */
  id: Schema.String,
  title: Schema.String,
  text: Schema.String,
  dismiss: Schema.String,
  /** The runs it tells of, for `dismissMissed`. */
  proposalIds: Schema.Array(Schema.String),
  /** The one run that can still be started from here, for `decide`. */
  run: Schema.NullOr(
    Schema.Struct({
      proposalId: Schema.String,
      reference: Reference,
      label: Schema.String,
      isEnabled: Schema.Boolean,
    }).annotate({ identifier: "MissedRun" }),
  ),
}).annotate({ identifier: "Missed" });

/** A line of the Tasks tab's section. */
const Preview = Schema.Struct({
  id: Schema.String,
  reference: Reference,
  title: Schema.String,
  /** "Every weekday at 09:00 · ryco". */
  detail: Schema.String,
  next: Schema.String,
  nextTone: Tone,
  /** An SF Symbol. */
  icon: Schema.String,
}).annotate({ identifier: "Preview" });

const Card = Schema.Struct({
  id: Schema.String,
  symbol: Schema.String,
  title: Schema.String,
  text: Schema.String,
  isError: Schema.Boolean,
  changes: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      before: Schema.NullOr(Schema.String),
      after: Schema.String,
    }).annotate({ identifier: "Change" }),
  ),
  buttons: Schema.Array(
    Schema.Struct({
      action: Schema.Literals(["approve", "reject", "dismiss", "repropose"]).annotate({
        identifier: "CardAction",
      }),
      label: Schema.String,
      isPrimary: Schema.Boolean,
      isEnabled: Schema.Boolean,
    }).annotate({ identifier: "CardButton" }),
  ),
}).annotate({ identifier: "Card" });

const Fact = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  value: Schema.String,
}).annotate({ identifier: "Fact" });

const Chat = Schema.Struct({ environmentId: Schema.String, threadId: Schema.String }).annotate({
  identifier: "Chat",
});

const Run = Schema.Struct({
  id: Schema.String,
  status: Schema.String,
  tone: Tone,
  when: Schema.String,
  detail: Schema.String,
  isUnread: Schema.Boolean,
  /** The chat it started. */
  chat: Schema.NullOr(Chat),
  /** The button that asks for it again. */
  retry: Schema.NullOr(Schema.String),
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "Run" });

const Detail = Schema.Struct({
  title: Schema.String,
  place: Schema.String,
  /** "Every weekday at 09:00, Berlin time". */
  cadence: Schema.String,
  state: Schema.NullOr(Schema.String),
  readOnly: Schema.NullOr(Schema.String),
  cards: Schema.Array(Card),
  isOn: Schema.Boolean,
  hasSwitch: Schema.Boolean,
  canSwitch: Schema.Boolean,
  switchLabel: Schema.String,
  when: Schema.Array(Fact),
  eachRun: Schema.String,
  prompt: Schema.String,
  facts: Schema.Array(Fact),
  /** The one chat every run continues. */
  chat: Schema.NullOr(Chat),
  openChatLabel: Schema.String,
  /** A webhook starts it: the `webhook` topic says how it is called. */
  hasWebhook: Schema.Boolean,
  canChange: Schema.Boolean,
  editLabel: Schema.String,
  /** Null for one that is not there yet. */
  cancel: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      title: Schema.String,
      message: Schema.String,
      confirm: Schema.String,
      keep: Schema.String,
    }).annotate({ identifier: "CancelWords" }),
  ),
  footer: Schema.String,
  runsTitle: Schema.String,
  noRuns: Schema.String,
}).annotate({ identifier: "Detail" });

const Field = Schema.Literals(["title", "start", "interval", "end", "prompt", "model"]).annotate({
  identifier: "Field",
});
const Repeat = Schema.Literals(["days", "interval", "once", "webhook"]).annotate({
  identifier: "Repeat",
});
const Unit = Schema.Literals(["minutes", "hours", "days"]).annotate({ identifier: "Unit" });

const Option = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  value: Schema.String,
  choices: Schema.Array(Choice),
}).annotate({ identifier: "ModelOption" });

const Form = Schema.Struct({
  words: Schema.Struct({
    name: Schema.String,
    namePlaceholder: Schema.String,
    prompt: Schema.String,
    promptPlaceholder: Schema.String,
    project: Schema.String,
    searchProjects: Schema.String,
    noProjects: Schema.String,
    when: Schema.String,
    start: Schema.String,
    end: Schema.String,
    every: Schema.String,
    shorter: Schema.String,
    longer: Schema.String,
    /** What the rows about each run are about, and where it goes. */
    eachRun: Schema.String,
    runsIn: Schema.String,
    branch: Schema.String,
    branchPlaceholder: Schema.String,
    branchNote: Schema.String,
    chat: Schema.String,
    searchChats: Schema.String,
    noChats: Schema.String,
    model: Schema.String,
    searchModels: Schema.String,
    noModels: Schema.String,
    permissions: Schema.String,
    tokens: Schema.String,
  }).annotate({ identifier: "EditorWords" }),
  /** What the fields open with; the person's typing is the screen's own. */
  title: Schema.String,
  prompt: Schema.String,
  projectLabel: Schema.String,
  /** A saved automation stays in its project. */
  canChangeProject: Schema.Boolean,
  repeat: Repeat,
  /** What a webhook that starts it does; null for the other kinds. */
  webhookNote: Schema.NullOr(Schema.String),
  /** What each run's worktree starts from; null where a run makes none. */
  branch: Schema.NullOr(Schema.String),
  repeats: Schema.Array(
    Schema.Struct({ id: Repeat, label: Schema.String }).annotate({ identifier: "RepeatChoice" }),
  ),
  /** Monday first. */
  weekdays: Schema.Array(
    Schema.Struct({
      day: Schema.Int,
      label: Schema.String,
      name: Schema.String,
      isOn: Schema.Boolean,
    }).annotate({ identifier: "Weekday" }),
  ),
  interval: Schema.Struct({
    value: Schema.String,
    unit: Unit,
    units: Schema.Array(
      Schema.Struct({ id: Unit, label: Schema.String }).annotate({ identifier: "UnitChoice" }),
    ),
    canShorten: Schema.Boolean,
    canLengthen: Schema.Boolean,
  }).annotate({ identifier: "Interval" }),
  /** Milliseconds since 1970. */
  startsAt: Schema.Number,
  endsAt: Schema.Number,
  latest: Schema.Number,
  /** The zone the times are read in, as the system names it. */
  timeZone: Schema.String,
  zoneNote: Schema.NullOr(Schema.String),
  ends: Schema.Array(Choice),
  /** "Every weekday at 09:00. 22 runs, the first tomorrow 09:00." */
  summary: Schema.String,
  places: Schema.Array(Choice),
  placeLabel: Schema.String,
  /** The chat of one that continues a chat, or the question for it. */
  chatLabel: Schema.NullOr(Schema.String),
  modelLabel: Schema.String,
  /** Whose icon the model has. */
  driver: Schema.NullOr(Schema.String),
  /** False: runs of a chat use that chat's model. */
  hasModel: Schema.Boolean,
  options: Schema.Array(Option),
  permission: Schema.String,
  permissions: Schema.Array(Choice),
  /** Null where the machine's token saving is off, and for runs of a chat, which use that chat's. */
  tokenMode: Schema.NullOr(
    Schema.Struct({ value: Schema.String, choices: Schema.Array(Choice) }).annotate({
      identifier: "TokenMode",
    }),
  ),
  /** The owner's standing approval; null where the machine knows none. */
  unattended: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      detail: Schema.String,
      isOn: Schema.Boolean,
    }).annotate({ identifier: "Unattended" }),
  ),
  problems: Schema.Array(
    Schema.Struct({
      field: Field,
      text: Schema.String,
      /** The button that puts it right, for `fix`. */
      fix: Schema.NullOr(Schema.String),
    }).annotate({ identifier: "Problem" }),
  ),
  /** Why the machine, or the form as a whole, did not take it. */
  refused: Schema.NullOr(Schema.String),
  note: Schema.String,
  /** Closing it would lose something. */
  isDirty: Schema.Boolean,
  /** The question before it does. */
  discard: Schema.Struct({
    title: Schema.String,
    message: Schema.String,
    confirm: Schema.String,
    keep: Schema.String,
  }).annotate({ identifier: "DiscardWords" }),
  isSaving: Schema.Boolean,
  canSave: Schema.Boolean,
}).annotate({ identifier: "Form" });

/** How an automation's webhook is called. The secret itself is never in here. */
const Webhook = Schema.Struct({
  note: Schema.String,
  addresses: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      /** The address, or what stands in for one this phone does not know. */
      value: Schema.NullOr(Schema.String),
      /** What the button puts on the pasteboard. */
      copy: Schema.NullOr(Schema.String),
      copyLabel: Schema.String,
      note: Schema.NullOr(Schema.String),
    }).annotate({ identifier: "WebhookAddress" }),
  ),
  secret: Schema.Struct({
    label: Schema.String,
    /** Dots, however long the secret is. */
    masked: Schema.String,
    hidden: Schema.String,
    show: Schema.String,
    showLabel: Schema.String,
    hide: Schema.String,
    hideLabel: Schema.String,
    copy: Schema.String,
    copyLabel: Schema.String,
    /** Why it cannot be shown now: the screen is shared or recorded. */
    blocked: Schema.NullOr(Schema.String),
    regenerate: Schema.String,
    isRegenerating: Schema.Boolean,
    /** The question before that. */
    question: Schema.Struct({
      title: Schema.String,
      message: Schema.String,
      confirm: Schema.String,
      keep: Schema.String,
    }).annotate({ identifier: "RegenerateWords" }),
  }).annotate({ identifier: "WebhookSecret" }),
  lastRequest: Schema.Struct({
    label: Schema.String,
    value: Schema.String,
    isRefused: Schema.Boolean,
  }).annotate({ identifier: "WebhookRequest" }),
}).annotate({ identifier: "Webhook" });

const FormId = { formId: Schema.String };

const Edit = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("text"),
    field: Schema.Literals(["title", "prompt", "branch"]).annotate({ identifier: "TextField" }),
    text: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("project"), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("repeat"), repeat: Repeat }),
  Schema.Struct({ kind: Schema.Literal("weekday"), day: Schema.Int }),
  Schema.Struct({ kind: Schema.Literal("start"), at: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("end"), at: Schema.Number }),
  Schema.Struct({ kind: Schema.Literal("end-after"), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("interval"), isLonger: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("unit"), unit: Unit }),
  Schema.Struct({ kind: Schema.Literal("place"), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("chat"), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("model"), id: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal("model-option"),
    option: Schema.String,
    choice: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("permission"), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("token-mode"), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("unattended"), isOn: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("fix"), field: Field }),
]).annotate({ identifier: "Edit" });
export type AutomationEdit = typeof Edit.Type;

/** The machine, or the core, said no; the message is a sentence for the person. */
const REFUSED = ["refused"] as const;

/** Work on a schedule. Every change and, unless its owner said otherwise, every run is approved. */
export const automationsContract = defineFeature("automations", {
  topics: {
    /** Every machine's automations, by project. While it is open they are kept up to date. */
    list: topic({
      params: Schema.Struct({
        /** Null for every machine. */
        environmentId: Schema.NullOr(Schema.String),
        projectId: Schema.NullOr(Schema.String),
      }),
      state: Schema.Struct({
        title: Schema.String,
        machinesTitle: Schema.String,
        /** Under "All machines" on the button: "2 online", "Reconnecting…". */
        machinesStatus: Schema.String,
        /** Under it in the picker: "2 of 4 online". */
        machinesDetail: Schema.String,
        machines: Schema.Array(Machine),
        selectedMachineId: Schema.NullOr(Schema.String),
        /** Nothing was read or saved yet. */
        loading: Schema.NullOr(Schema.String),
        waitingTitle: Schema.String,
        /** Runs that wait for the person, the one that expires first on top. */
        waiting: Schema.Array(DueRun),
        /** Approved, but the machine could not do it; `dismiss` takes one away. */
        failed: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            title: Schema.String,
            text: Schema.String,
            dismiss: Schema.String,
          }).annotate({ identifier: "Failure" }),
        ),
        /** What machines did not run while they were off. */
        missed: Schema.Array(Missed),
        notice: Schema.NullOr(Schema.String),
        empty: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            detail: Schema.String,
            action: Schema.Literals(["new", "machines", "refresh"]).annotate({
              identifier: "EmptyAction",
            }),
            actionLabel: Schema.String,
          }).annotate({ identifier: "Empty" }),
        ),
        newLabel: Schema.String,
        /** Null while no machine takes a new one. */
        newIn: Schema.NullOr(Place),
      }),
      lists: { rows: list(Row) },
    }),
    /** The Tasks tab's few lines of them, of the machine and project its list is narrowed to. */
    section: topic({
      params: Schema.Struct({
        environmentId: Schema.NullOr(Schema.String),
        projectId: Schema.NullOr(Schema.String),
      }),
      state: Schema.Struct({
        /** Null while no machine can have automations. */
        section: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            /** "2 waiting". */
            waitingCount: Schema.NullOr(Schema.String),
            missed: Schema.Array(Missed),
            waiting: Schema.Array(DueRun),
            rows: Schema.Array(Preview),
            /** The row to all of them, or to the first one. */
            all: Schema.Struct({
              label: Schema.String,
              /** "7 automations"; null when it has nothing to add. */
              value: Schema.NullOr(Schema.String),
              icon: Schema.String,
            }).annotate({ identifier: "AllRow" }),
          }).annotate({ identifier: "Section" }),
        ),
      }),
      lists: {},
    }),
    detail: topic({
      params: Reference,
      state: Schema.Struct({
        loading: Schema.NullOr(Schema.String),
        missing: Schema.NullOr(
          Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
            identifier: "Missing",
          }),
        ),
        detail: Schema.NullOr(Detail),
      }),
      lists: { runs: list(Run) },
    }),
    /** The webhook of an automation one starts; its machine is asked while this is open. */
    webhook: topic({
      params: Reference,
      state: Schema.Struct({
        title: Schema.String,
        /** Being read, not approved yet, or on a machine that is away. */
        notice: Schema.NullOr(Schema.String),
        /** It could not be read; `retry` reads it again. */
        failure: Schema.NullOr(
          Schema.Struct({ text: Schema.String, retry: Schema.String }).annotate({
            identifier: "WebhookFailure",
          }),
        ),
        webhook: Schema.NullOr(Webhook),
      }),
      lists: {},
    }),
    /**
     * One form, which exists while this is subscribed; a short interruption keeps it. The
     * parameters beside `formId` count once, when it opens.
     */
    editor: topic({
      params: Schema.Struct({
        ...FormId,
        environmentId: Schema.String,
        projectId: Schema.String,
        mode: Schema.Literals(["new", "edit", "repropose"]).annotate({ identifier: "EditorMode" }),
        automationId: Schema.NullOr(Schema.String),
      }),
      state: Schema.Struct({
        title: Schema.String,
        saveLabel: Schema.String,
        loading: Schema.NullOr(Schema.String),
        missing: Schema.NullOr(
          Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
            identifier: "Missing",
          }),
        ),
        form: Schema.NullOr(Form),
      }),
      lists: { projects: list(Choice), chats: list(Choice), models: list(Choice) },
    }),
  },
  commands: {
    /** Reads every open automation again. Answers once the machines have. */
    refresh: command({ payload: Empty, result: Empty }),
    /** Proposes turning one on or off; the opposite of a change that waits takes that back. */
    setOn: command({
      payload: Schema.Struct({ reference: Reference, isOn: Schema.Boolean }),
      result: Empty,
      errors: REFUSED,
    }),
    /** Answers a run or a change that waits. */
    decide: command({
      payload: Schema.Struct({
        reference: Reference,
        proposalId: Schema.String,
        isApproved: Schema.Boolean,
      }),
      result: Empty,
      errors: REFUSED,
    }),
    /** Takes a change that expired or failed out of sight. */
    dismiss: command({ payload: Schema.Struct({ proposalId: Schema.String }), result: Empty }),
    /** Takes a notice of missed runs out of sight: the runs it told of, not what came since. */
    dismissMissed: command({
      payload: Schema.Struct({ proposalIds: Schema.Array(Schema.String) }),
      result: Empty,
    }),
    readWebhook: command({ payload: Schema.Struct({ reference: Reference }), result: Empty }),
    /**
     * The secret of a webhook, for the tap that shows or copies it; the core does not keep it.
     * `show` is refused while the screen is shared or recorded.
     */
    webhookSecret: command({
      payload: Schema.Struct({
        reference: Reference,
        use: Schema.Literals(["show", "copy"]).annotate({ identifier: "SecretUse" }),
      }),
      result: Schema.Struct({ secret: Schema.String }),
      errors: REFUSED,
    }),
    /** Makes a new secret; the old one stops working. The screen asked before. */
    regenerateWebhookSecret: command({
      payload: Schema.Struct({ reference: Reference }),
      result: Empty,
      errors: REFUSED,
    }),
    /** Proposes to end one for good. The screen asked before. */
    cancel: command({
      payload: Schema.Struct({ reference: Reference }),
      result: Empty,
      errors: REFUSED,
    }),
    retryRun: command({
      payload: Schema.Struct({ reference: Reference, runId: Schema.String }),
      result: Empty,
      errors: REFUSED,
    }),
    /** Its chat was opened. */
    openedRun: command({
      payload: Schema.Struct({ reference: Reference, runId: Schema.String }),
      result: Empty,
    }),
    edit: command({ payload: Schema.Struct({ ...FormId, edit: Edit }), result: Empty }),
    /** False: the form says what is wrong. */
    save: command({
      payload: Schema.Struct(FormId),
      result: Schema.Struct({
        saved: Schema.Boolean,
        /** The first thing to put right, to lead the person to. */
        problem: Schema.NullOr(
          Schema.Struct({
            /** Null: it is said at the top. */
            field: Schema.NullOr(Field),
            text: Schema.String,
          }).annotate({ identifier: "SaveProblem" }),
        ),
      }),
    }),
  },
});
