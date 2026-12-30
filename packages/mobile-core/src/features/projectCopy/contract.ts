import * as Schema from "effect/Schema";

import {
  command,
  defineFeature,
  Empty,
  list,
  topic,
  type WireSchema,
} from "../../bridge/define.ts";

/** One page: the checkout to copy, or the copy that is shown. */
const Page = {
  environmentId: Schema.String,
  projectId: Schema.String,
  targetEnvironmentId: Schema.NullOr(Schema.String),
  /** Shows this copy, which runs or ended. */
  copyId: Schema.NullOr(Schema.String),
  /** Goes on with this copy, which stopped with the app. */
  resumeCopyId: Schema.NullOr(Schema.String),
};
const Text = Schema.NullOr(Schema.String);
const PageRef = Schema.Struct(Page).annotate({ identifier: "Page" });
const ProjectRef = Schema.Struct({
  environmentId: Schema.String,
  projectId: Schema.String,
}).annotate({ identifier: "Project" });

/** A part of a sentence; a path or a command is set in the code font. */
const Segment = Schema.Struct({ text: Schema.String, mono: Schema.Boolean }).annotate({
  identifier: "Segment",
});

const Choice = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** What it means, or why it cannot be picked. */
  detail: Schema.String,
  enabled: Schema.Boolean,
  selected: Schema.Boolean,
}).annotate({ identifier: "Choice" });

const OptionKind = Schema.Literals([
  "commits",
  "changes",
  "settings",
  "setup",
  "followUp",
]).annotate({ identifier: "OptionKind" });

const Option = Schema.Struct({
  id: Schema.String,
  kind: OptionKind,
  label: Schema.String,
  detail: Text,
  on: Schema.Boolean,
  enabled: Schema.Boolean,
}).annotate({ identifier: "Option" });

const Step = Schema.Struct({
  id: Schema.String,
  label: Schema.Array(Segment),
  status: Schema.Literals(["done", "running", "pending", "failed"]).annotate({
    identifier: "StepStatus",
  }),
  /** How it stands, for who cannot see the icon. */
  statusLabel: Schema.String,
  /** 0 to 100 while it can be counted. */
  percent: Schema.NullOr(Schema.Number),
  /** The last line it printed, or why it failed. */
  log: Text,
}).annotate({ identifier: "Step" });

const Form = Schema.Struct({
  /** Over a form that goes on with a stopped copy, or follows a cancelled one. */
  notice: Schema.NullOr(
    Schema.Struct({
      text: Schema.String,
      /** Gives the stopped copy up. */
      discard: Text,
    }).annotate({ identifier: "FormNotice" }),
  ),
  from: Schema.String,
  fromPath: Schema.String,
  sourcesTitle: Schema.String,
  targetsTitle: Schema.String,
  /** In place of the machines, and of everything below them. */
  noTargets: Text,
  alreadyOn: Text,
  folder: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      /** Null while the machine is asked. */
      path: Text,
      tag: Text,
      /** The tag says something the person may not expect. */
      tagStandsOut: Schema.Boolean,
      note: Schema.Array(Segment),
      isProblem: Schema.Boolean,
      /** Null when the folder cannot be changed. */
      change: Text,
      parentLabel: Schema.String,
      parentPlaceholder: Schema.String,
      /** The folder the project's own folder goes into, to start typing from. */
      parent: Schema.String,
      use: Schema.String,
      cancel: Schema.String,
      /** Back to the machine's own suggestion; null while that is what is used. */
      suggested: Text,
    }).annotate({ identifier: "Folder" }),
  ),
  modesTitle: Schema.String,
  bringTitle: Schema.String,
  afterTitle: Schema.String,
  setup: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      placeholder: Schema.String,
      command: Schema.String,
    }).annotate({ identifier: "Setup" }),
  ),
  followUp: Schema.NullOr(
    Schema.Struct({ label: Schema.String, prompt: Schema.String }).annotate({
      identifier: "FollowUp",
    }),
  ),
  /** What comes along in one line, or why it cannot start yet. */
  status: Text,
  statusIsProblem: Schema.Boolean,
  checkAgain: Text,
  start: Schema.String,
  canStart: Schema.Boolean,
}).annotate({ identifier: "Form" });

const Progress = Schema.Struct({
  heading: Schema.String,
  detail: Schema.String,
  percent: Schema.Number,
  hasFailed: Schema.Boolean,
  /** Whether the app has to stay open. */
  footer: Text,
  background: Text,
  cancel: Text,
  retry: Text,
  startTask: Text,
  openProject: Text,
  done: Text,
  /** The copied project, once it is there. */
  project: Schema.NullOr(ProjectRef),
}).annotate({ identifier: "Progress" });

const page = Schema.Struct(Page);
const change = <Payload extends WireSchema>(payload: Payload) =>
  command({ payload, result: Empty, errors: [] });

export const projectCopyContract = defineFeature("projectCopy", {
  topics: {
    /** Copying a project to another machine: the form, then how far the copy is. */
    page: topic({
      params: page,
      state: Schema.Struct({
        title: Schema.String,
        missing: Schema.NullOr(
          Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
            identifier: "Missing",
          }),
        ),
        /** Null while a copy is shown. */
        form: Schema.NullOr(Form),
        progress: Schema.NullOr(Progress),
      }),
      lists: {
        sources: list(Choice),
        targets: list(Choice),
        modes: list(Choice),
        bring: list(Option),
        after: list(Option),
        steps: list(Step),
      },
    }),
    /** The copy that goes on, ended or stopped while no page shows it. */
    notice: topic({
      params: Empty,
      state: Schema.Struct({
        notice: Schema.NullOr(
          Schema.Struct({
            copyId: Schema.String,
            kind: Schema.Literals(["running", "done", "failed", "cancelled", "stopped"]).annotate({
              identifier: "NoticeKind",
            }),
            title: Schema.String,
            detail: Schema.String,
            /** 0 to 1. */
            fraction: Schema.NullOr(Schema.Number),
            primary: Text,
            discard: Text,
            dismiss: Schema.String,
          }).annotate({ identifier: "Notice" }),
        ),
      }),
      lists: {},
    }),
    /** What a tap on the notice opens. */
    opening: topic({
      params: Empty,
      state: Schema.Struct({
        /** Changes with each of them. */
        count: Schema.Int,
        page: Schema.NullOr(PageRef),
        project: Schema.NullOr(ProjectRef),
      }),
      lists: {},
    }),
  },
  commands: {
    pickSource: change(Schema.Struct({ ...Page, id: Schema.String })),
    pickTarget: change(Schema.Struct({ ...Page, id: Schema.String })),
    pickMode: change(Schema.Struct({ ...Page, id: Schema.String })),
    setOption: change(Schema.Struct({ ...Page, option: OptionKind, on: Schema.Boolean })),
    /** The folder the project's own folder goes into; null for the machine's suggestion. */
    setParent: change(Schema.Struct({ ...Page, path: Text })),
    setSetupCommand: change(Schema.Struct({ ...Page, command: Schema.String })),
    setFollowUpPrompt: change(Schema.Struct({ ...Page, prompt: Schema.String })),
    checkAgain: change(page),
    discardStopped: change(page),
    start: change(page),
    cancel: change(page),
    retry: change(page),
    /** What the notice offers. */
    runNotice: command({
      payload: Schema.Struct({
        copyId: Schema.String,
        action: Schema.Literals(["primary", "discard", "dismiss"]).annotate({
          identifier: "NoticeAction",
        }),
      }),
      result: Empty,
      errors: [],
    }),
  },
});
