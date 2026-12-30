import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";
import { THREAD_WORDS } from "./words.ts";

// The chat screen: the conversation, what waits on the reader, and the header. Every text is
// worded here and every `can…` is the answer to "may this be offered right now"; the commands
// check again when they run. What is open or folded on screen is the app's own state.

const Text = Schema.NullOr(Schema.String);

const ThreadReference = Schema.Struct({
  environmentId: Schema.String,
  threadId: Schema.String,
});
const inThread = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct({ ...ThreadReference.fields, ...fields });

// ---------------------------------------------------------------------------
// The conversation
// ---------------------------------------------------------------------------

const StatusTone = Schema.Literals(["working", "attention", "ready", "muted"]).annotate({
  identifier: "StatusTone",
});

const Attachment = Schema.Struct({
  id: Schema.String,
  /** The message that brought it: a reply also lists the pages of its turn, which came before it. */
  messageId: Schema.String,
  /** `page` is an HTML page the agent made; `unknown` a kind this build cannot show. */
  kind: Schema.Literals(["image", "video", "audio", "file", "page", "unknown"]).annotate({
    identifier: "AttachmentKind",
  }),
  name: Schema.String,
  mimeType: Schema.String,
  /** "application/pdf · 12 KB". */
  detail: Schema.String,
  sizeBytes: Schema.Int,
  /** Pixels, when the machine measured them: the slot can be laid out before the image loads. */
  width: Schema.NullOr(Schema.Number),
  height: Schema.NullOr(Schema.Number),
  /** Small enough to load without asking. */
  autoLoad: Schema.Boolean,
  /**
   * How tall a page's frame in the conversation is, by its width in points: the first step whose
   * `maxWidth` is not below it. Null for what is not shown in place.
   */
  frames: Schema.NullOr(
    Schema.Array(
      Schema.Struct({ maxWidth: Schema.Int, height: Schema.Number }).annotate({
        identifier: "PageFrame",
      }),
    ),
  ),
}).annotate({ identifier: "Attachment" });

/** A page wants to write to the chat. The reader sees all of the text before they can send it. */
const PageAsk = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** Which page asks, and that an agent made it. */
  detail: Schema.String,
  /** Exactly what is sent. */
  text: Schema.String,
  /** "3 lines, 42 characters". */
  caption: Schema.String,
  cancelLabel: Schema.String,
  sendLabel: Schema.String,
  /** How long after the question appears a yes begins to count. */
  delayMs: Schema.Int,
}).annotate({ identifier: "PageAsk" });

const MessageContext = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["browser", "file", "terminal"]).annotate({
    identifier: "MessageContextKind",
  }),
  label: Schema.String,
  /** The long form, for a screen reader or a long press. */
  title: Schema.String,
  comment: Text,
}).annotate({ identifier: "MessageContext" });

const Message = Schema.Struct({
  messageId: Schema.String,
  /** Sent into a turn that was already running. */
  steered: Schema.Boolean,
  /** What is said under a steered message until the turn it joined goes on; null after that. */
  pickupLabel: Schema.NullOr(Schema.String),
  /** "Started by Claude", over the message with which an app outside Ryco started the chat. */
  startedBy: Schema.NullOr(Schema.String),
  /** On its way: the machine has not confirmed it yet. */
  sending: Schema.Boolean,
  /** A message another chat's agent sent folds behind this line. */
  fold: Schema.NullOr(
    Schema.Struct({ label: Schema.String, summary: Schema.String }).annotate({
      identifier: "MessageFold",
    }),
  ),
  contexts: Schema.Array(MessageContext),
  attachments: Schema.Array(Attachment),
  /**
   * `text` is only the start of a very long message: this is the button that shows all of it
   * (`showWholeMessage`).
   */
  wholeTextLabel: Text,
  /** Shows a copy button. Of a turn's replies only the last does, once the turn has ended. */
  canCopy: Schema.Boolean,
  /** "Edit from here": back to before this message, with its text in the composer. */
  canEdit: Schema.Boolean,
  /** "Undo file changes" of the turn this reply ended. */
  canUndoFiles: Schema.Boolean,
  /** The files the turn this reply ended changed; `scope` opens them in the review. */
  changes: Schema.NullOr(
    Schema.Struct({ scope: Schema.String, label: Schema.String }).annotate({
      identifier: "MessageChanges",
    }),
  ),
  /** "Fork from here" forks from this message; null while the chat cannot be forked at this row. */
  forkMessageId: Text,
}).annotate({ identifier: "Message" });

const Work = Schema.Struct({
  running: Schema.Boolean,
  /** What the row says, longest first: the first that fits on its line. */
  labels: Schema.Array(Schema.String),
  /** "12s", or "3 steps" when the label does not say how much it was. */
  trailingLabel: Schema.String,
  accessibilityLabel: Schema.String,
  /** "Agents", on the button to what the steps that set agents working started. */
  agentsLabel: Text,
  /** The agent's latest thought, above the step it belongs to (or last). */
  thought: Schema.NullOr(
    Schema.Struct({ text: Schema.String, beforeStepId: Text }).annotate({
      identifier: "WorkThought",
    }),
  ),
}).annotate({ identifier: "Work" });

const Plan = Schema.Struct({
  planId: Schema.String,
  title: Schema.String,
  /** Markdown for the folded card; null when the plan is short enough to show whole. */
  preview: Text,
  implemented: Schema.Boolean,
  canImplement: Schema.Boolean,
}).annotate({ identifier: "Plan" });

const ExchangeQuestion = Schema.Struct({
  id: Schema.String,
  header: Schema.String,
  question: Schema.String,
  optionsLabel: Text,
  answer: Text,
}).annotate({ identifier: "ExchangeQuestion" });

const Exchange = Schema.Struct({
  questions: Schema.Array(ExchangeQuestion),
  cancelledLabel: Text,
}).annotate({ identifier: "Exchange" });

const ModelEndpoint = Schema.Struct({
  /** The provider's driver, for its icon. */
  driver: Schema.String,
  label: Schema.String,
}).annotate({ identifier: "ModelEndpoint" });

const MarkerTask = Schema.Struct({
  taskId: Schema.String,
  text: Schema.String,
  /** The machine it opens on; null while that machine cannot be reached. */
  environmentId: Text,
  offlineLabel: Text,
}).annotate({ identifier: "MarkerTask" });

const Marker = Schema.Struct({
  /**
   * `handoff` moved the conversation to another model, `resumed` and `relocated` to a fresh
   * session, `fork-session` a fork's first one; `fork-origin` is where a fork came from.
   */
  kind: Schema.Literals([
    "compaction",
    "model-switch",
    "handoff",
    "resumed",
    "relocated",
    "fork-session",
    "fork-origin",
  ]).annotate({ identifier: "MarkerKind" }),
  tone: Schema.Literals(["normal", "warning", "failed"]).annotate({ identifier: "MarkerTone" }),
  /** "Failed", "Delivery uncertain". */
  statusLabel: Text,
  /** Smaller lines under the row's text. */
  lines: Schema.Array(Schema.String),
  /** `from → to`, for a changed model. */
  from: Schema.NullOr(ModelEndpoint),
  /** "+2" when the conversation came from more models than `from`. */
  moreSourcesLabel: Text,
  to: Schema.NullOr(ModelEndpoint),
  /** The chat this one was forked from, while it can be opened. */
  link: Schema.NullOr(
    Schema.Struct({ threadId: Schema.String, messageId: Text }).annotate({
      identifier: "MarkerLink",
    }),
  ),
  tasks: Schema.Array(MarkerTask),
  accessibilityLabel: Schema.String,
  /** Why the conversation moved to a fresh session. */
  accessibilityHint: Text,
}).annotate({ identifier: "Marker" });

const Row = Schema.Struct({
  id: Schema.String,
  /** ISO instant. */
  createdAt: Schema.String,
  /** Which of the parts below is set; `user`, `assistant` and `system` carry `message`. */
  kind: Schema.Literals([
    "user",
    "assistant",
    "system",
    "work",
    "plan",
    "exchange",
    "marker",
  ]).annotate({ identifier: "RowKind" }),
  /**
   * Markdown for assistant messages and plans, plain text otherwise: the message, the work's one
   * line, the marker's headline. Grows while a reply streams.
   */
  text: Schema.String,
  /** More of this row is on its way. */
  streaming: Schema.Boolean,
  message: Schema.NullOr(Message),
  work: Schema.NullOr(Work),
  plan: Schema.NullOr(Plan),
  exchange: Schema.NullOr(Exchange),
  marker: Schema.NullOr(Marker),
}).annotate({ identifier: "Row" });

const Step = Schema.Struct({
  id: Schema.String,
  /** The `work` row it belongs to. */
  rowId: Schema.String,
  heading: Schema.String,
  /** One line under the heading: the command it ran, or a detail. */
  subtitle: Text,
  subtitleIsCommand: Schema.Boolean,
  tone: Schema.Literals(["thinking", "tool", "info", "error"]).annotate({
    identifier: "StepTone",
  }),
  running: Schema.Boolean,
  failed: Schema.Boolean,
  /** "running", "exit 1". */
  statusLabel: Text,
  /** It has output or changed files to open (`step`). */
  expandable: Schema.Boolean,
}).annotate({ identifier: "Step" });

// ---------------------------------------------------------------------------
// What waits on the reader
// ---------------------------------------------------------------------------

const Approval = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** "Run command", "Read file", "Change file". */
  kindLabel: Schema.String,
  /** "Requested by the app …", when an app asked and not the agent. */
  originLabel: Text,
  /** The command or path. */
  detail: Text,
  reasonLabel: Schema.String,
  reason: Text,
  canAnswer: Schema.Boolean,
  allowLabel: Schema.String,
  denyLabel: Schema.String,
  /** What was chosen, from the tap on: shown instead of the buttons. */
  chosenLabel: Text,
  note: Text,
  error: Text,
}).annotate({ identifier: "Approval" });

const QuestionOption = Schema.Struct({
  label: Schema.String,
  description: Schema.String,
  selected: Schema.Boolean,
}).annotate({ identifier: "QuestionOption" });

const QuestionField = Schema.Struct({
  id: Schema.String,
  header: Schema.String,
  question: Schema.String,
  multiSelect: Schema.Boolean,
  options: Schema.Array(QuestionOption),
  /** The written answer so far; null when this question takes none. */
  customAnswer: Text,
  customPlaceholder: Schema.String,
  /** A web address the question is about, opened only when pressed. */
  link: Text,
}).annotate({ identifier: "QuestionField" });

const Question = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  hint: Text,
  fields: Schema.Array(QuestionField),
  editable: Schema.Boolean,
  canSubmit: Schema.Boolean,
  submitting: Schema.Boolean,
  /** Only an optional question can be dismissed. */
  canDismiss: Schema.Boolean,
  note: Text,
  error: Text,
}).annotate({ identifier: "Question" });

const SecretRequest = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** "The agent asks for API_KEY". */
  heading: Schema.String,
  purpose: Schema.String,
  destination: Schema.String,
  placeholder: Schema.String,
  privacyNote: Schema.String,
  canAnswer: Schema.Boolean,
  disabledReason: Text,
  sending: Schema.Boolean,
  /** "Saved API_KEY to .env", once answered. */
  outcome: Text,
  error: Text,
}).annotate({ identifier: "SecretRequest" });

const ActionLink = Schema.Struct({
  url: Schema.String,
  /** The real host, shown beside the link. */
  host: Schema.String,
  /** Set for a host that may imitate another. */
  warning: Text,
}).annotate({ identifier: "ActionLink" });

const UserAction = Schema.Struct({
  id: Schema.String,
  surface: Schema.Literals(["browser", "terminal"]).annotate({ identifier: "ActionSurface" }),
  /** "Sign in in the browser". */
  title: Schema.String,
  message: Schema.String,
  codes: Schema.Array(Schema.String),
  links: Schema.Array(ActionLink),
  /** Opens the handed-over terminal; null for what this app cannot show. */
  show: Schema.NullOr(
    Schema.Struct({ label: Schema.String, terminalId: Schema.String }).annotate({
      identifier: "ActionTerminal",
    }),
  ),
  /** Where to do it, then what Done means. */
  hints: Schema.Array(Schema.String),
  /** The handed-over tab can be opened here, in the machine's browser. */
  openTab: Schema.NullOr(
    Schema.Struct({ tabId: Schema.String, label: Schema.String }).annotate({
      identifier: "ActionOpenTab",
    }),
  ),
  doneLabel: Schema.String,
  declineLabel: Schema.String,
  canAnswer: Schema.Boolean,
  disabledReason: Text,
  /** "Finishing…", "Declining…". */
  sendingLabel: Text,
  outcome: Text,
  error: Text,
}).annotate({ identifier: "UserAction" });

const DetailSection = Schema.Struct({
  heading: Schema.String,
  lines: Schema.Array(Schema.String),
}).annotate({ identifier: "DetailSection" });

const ProposalFact = Schema.Struct({
  label: Schema.String,
  value: Schema.String,
  format: Schema.Literals(["text", "code", "path"]).annotate({ identifier: "FactFormat" }),
}).annotate({ identifier: "ProposalFact" });

/** Where approving puts a project copy, as its machine answers before Approve. */
const CopyPreview = Schema.Struct({
  /** "On Mac mini", or that the machine is asked. */
  title: Schema.String,
  path: Text,
  /** "new folder", "existing checkout". */
  tag: Text,
  lines: Schema.Array(Schema.String),
  /** Why approving would fail now. */
  problem: Text,
}).annotate({ identifier: "CopyPreview" });

const Proposal = Schema.Struct({
  id: Schema.String,
  /** "Agent Control · Waiting for approval". */
  title: Schema.String,
  tone: Schema.Literals(["pending", "info", "success", "danger", "muted"]).annotate({
    identifier: "ProposalTone",
  }),
  heading: Schema.String,
  destructive: Schema.Boolean,
  warning: Text,
  origin: Schema.String,
  summary: Text,
  facts: Schema.Array(ProposalFact),
  details: Schema.Array(DetailSection),
  copyPreview: Schema.NullOr(CopyPreview),
  canApprove: Schema.Boolean,
  /** Shown in place of Approve when this app cannot carry the plan out. */
  approveUnavailableLabel: Text,
  canReject: Schema.Boolean,
  sending: Schema.Boolean,
  error: Text,
}).annotate({ identifier: "Proposal" });

// ---------------------------------------------------------------------------
// Agents, artifacts and forks
// ---------------------------------------------------------------------------

const AgentDetails = Schema.Struct({
  /** The agent's task in full, when its row leads with a shorter label. */
  title: Text,
  /** Model, tokens and tool calls. */
  facts: Schema.Array(Schema.String),
  /** What it did most recently, oldest first. */
  recent: Schema.Array(Schema.String),
  outcome: Text,
  outcomeFailed: Schema.Boolean,
}).annotate({ identifier: "AgentDetails" });

const Agent = Schema.Struct({
  id: Schema.String,
  /** The section of the topic's state it belongs to. */
  sectionId: Schema.String,
  label: Schema.String,
  role: Text,
  statusLabel: Schema.String,
  tone: Schema.Literals(["working", "attention", "done", "failed", "muted"]).annotate({
    identifier: "AgentTone",
  }),
  /** What it is doing now, or how it ended. */
  activity: Text,
  activityFailed: Schema.Boolean,
  /** When it started, for a running clock; null once it settled. */
  runningSince: Text,
  /** How long it ran, once it settled. */
  elapsedLabel: Text,
  /** A delegated task's own chat, which the row opens; the others unfold `details`. */
  threadId: Text,
  details: Schema.NullOr(AgentDetails),
  /** What its Stop says to VoiceOver; null while the agent cannot be stopped by itself. */
  stopLabel: Text,
  stopping: Schema.Boolean,
  /** What went wrong with the last Stop. */
  note: Text,
  /** It reads messages at its next step. */
  takesMessages: Schema.Boolean,
}).annotate({ identifier: "Agent" });

const AgentSection = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** "2 working · 1 failed". */
  status: Text,
}).annotate({ identifier: "AgentSection" });

const Artifact = Schema.Struct({
  id: Schema.String,
  messageId: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  /** What its menu is called. */
  moreLabel: Schema.String,
  /** Small pictures of a page, as base64; null when the machine made none. */
  darkThumbnail: Text,
  lightThumbnail: Text,
  attachment: Attachment,
}).annotate({ identifier: "Artifact" });

const ForkOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  /** What it does, or why it cannot be chosen. */
  detail: Schema.String,
  /** An SF Symbol. */
  icon: Text,
  selected: Schema.Boolean,
  enabled: Schema.Boolean,
}).annotate({ identifier: "ForkOption" });

// ---------------------------------------------------------------------------
// The header
// ---------------------------------------------------------------------------

const BannerAction = Schema.Struct({
  id: Schema.Literals([
    "continue",
    "dismiss",
    "handoff",
    "resume",
    "auto-resume",
    "cancel-auto-resume",
    "snooze",
    "keep",
  ]).annotate({ identifier: "BannerActionKind" }),
  label: Schema.String,
  primary: Schema.Boolean,
  enabled: Schema.Boolean,
}).annotate({ identifier: "BannerAction" });

const Banner = Schema.Struct({
  id: Schema.String,
  /** `temporary`: when its machine deletes the chat, with Keep. */
  kind: Schema.Literals([
    "temporary",
    "cached",
    "error",
    "failed-turn",
    "restarted",
    "usage-limit",
  ]).annotate({ identifier: "BannerKind" }),
  tone: Schema.Literals(["info", "warning", "danger"]).annotate({ identifier: "BannerTone" }),
  /** `composer` banners sit above the composer, the others under the header. */
  placement: Schema.Literals(["top", "composer"]).annotate({ identifier: "BannerPlacement" }),
  title: Text,
  text: Schema.String,
  /** A smaller line under the text. */
  hint: Text,
  error: Text,
  actions: Schema.Array(BannerAction),
}).annotate({ identifier: "Banner" });

const MenuItem = Schema.Struct({
  id: Schema.Literals([
    "find",
    "artifacts",
    "side-chat",
    "fork",
    "rename",
    "add-task",
    "copy-reference",
    "copy-task-id",
    "compact",
    "stop-session",
    "settle",
    "unsettle",
    "archive",
    "unarchive",
    "delete",
    "read-aloud",
    "device",
    "devices",
    "servers",
    "scripts",
    "notes",
    "continue-elsewhere",
    "copy-project",
    "keep-temporary",
  ]).annotate({ identifier: "MenuItemKind" }),
  title: Schema.String,
  /** Why it is disabled. */
  subtitle: Text,
  /** An SF Symbol. */
  icon: Schema.String,
  destructive: Schema.Boolean,
  enabled: Schema.Boolean,
}).annotate({ identifier: "MenuItem" });

const MenuSection = Schema.Struct({
  id: Schema.Literals(["chat", "state", "workspace"]).annotate({ identifier: "MenuSectionKind" }),
  items: Schema.Array(MenuItem),
  /** Rarer items, behind one "More" row at the end. */
  more: Schema.Array(MenuItem),
}).annotate({ identifier: "MenuSection" });

const RevertOption = Schema.Struct({
  /** `keep-files` rewinds the chat alone, `restore-files` both, `keep-chat` the files alone. */
  mode: Schema.Literals(["keep-files", "restore-files", "keep-chat"]).annotate({
    identifier: "RevertMode",
  }),
  label: Schema.String,
  destructive: Schema.Boolean,
}).annotate({ identifier: "RevertOption" });

const RevertNotice = Schema.Struct({
  /** Worth an alert: what the machine said about the revert. */
  notice: Schema.NullOr(
    Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
      identifier: "RevertNotice",
    }),
  ),
});

const RevertTarget = Schema.Literals(["edit", "undo-files"]).annotate({
  identifier: "RevertTarget",
});

/** `not-ready`: it cannot be done now, and the message says why. `failed`: it did not work. */
const ACTION_ERRORS = ["not-ready", "failed"] as const;

/** False when the machine did not take it: the card or banner says so and offers it again. */
const Delivered = Schema.Struct({ delivered: Schema.Boolean });

const Words = Schema.Struct(
  Object.fromEntries(THREAD_WORDS.map((word) => [word, Schema.String])) as Record<
    (typeof THREAD_WORDS)[number],
    typeof Schema.String
  >,
);

const GoalAction = Schema.Literals(["pause", "resume", "retry", "clear"]).annotate({
  identifier: "GoalAction",
});
export type GoalAction = typeof GoalAction.Type;

const WatchAction = Schema.Literals(["auto-fix-on", "auto-fix-off", "resume", "stop"]).annotate({
  identifier: "WatchAction",
});

const Goal = Schema.Struct({
  objective: Schema.String,
  /** "Pursuing goal". */
  heading: Schema.String,
  tone: StatusTone,
  /** From when a clock counts its whole time; null while it stands still. */
  runningSince: Text,
  elapsedLabel: Text,
  /** "12k tokens", "2 unmet checks". */
  facts: Schema.Array(Schema.String),
  /** Why the agent's own check found it unmet the last time. */
  lastCheck: Text,
  note: Text,
  /** The note says what went wrong. */
  failed: Schema.Boolean,
  actions: Schema.Array(
    Schema.Struct({
      id: GoalAction,
      label: Schema.String,
      enabled: Schema.Boolean,
    }).annotate({ identifier: "GoalButton" }),
  ),
}).annotate({ identifier: "Goal" });

export const threadContract = defineFeature("thread", {
  topics: {
    /** The fixed labels of what opens from a chat, in the person's language. */
    words: topic({ params: Empty, state: Words, lists: {} }),
    /**
     * One chat's conversation, live while subscribed: the subscription is what keeps the machine
     * streaming it. `steps` lists the steps of all `work` rows, in order.
     */
    timeline: topic({
      params: ThreadReference,
      state: Schema.Struct({
        /** `missing`: the machine no longer has the chat. */
        phase: Schema.Literals(["loading", "ready", "missing"]).annotate({ identifier: "Phase" }),
        /** What to say while there are no rows or no chat; null while they are on their way. */
        emptyState: Schema.NullOr(
          Schema.Struct({ title: Schema.String, detail: Schema.String }).annotate({
            identifier: "EmptyState",
          }),
        ),
        older: Schema.Struct({
          available: Schema.Boolean,
          loading: Schema.Boolean,
          failed: Schema.Boolean,
          label: Schema.String,
        }).annotate({ identifier: "Older" }),
        /** What a list that follows the end needs. */
        live: Schema.Struct({
          /** The agent works on a turn. */
          working: Schema.Boolean,
          turnId: Text,
          /** When the turn started, for a clock beside "Working"; null while its start is unknown. */
          runningSince: Text,
          /** Text is arriving right now. */
          arriving: Schema.Boolean,
          /** The newest message the reader sent: a new one scrolls to the end again. */
          lastSentRowId: Text,
        }).annotate({ identifier: "Live" }),
      }),
      lists: { rows: list(Row, { appendable: ["text"] }), steps: list(Step) },
    }),
    /** One opened step: its whole output and the files it changed. */
    step: topic({
      params: inThread({ stepId: Schema.String }),
      state: Schema.Struct({
        output: Text,
        files: Schema.Array(Schema.String),
        loading: Schema.Boolean,
        /** What went wrong, or that the output is cut. */
        note: Text,
        /** The note is a failure `retryStep` can try again. */
        canRetry: Schema.Boolean,
      }),
      lists: {},
    }),
    /** The cards that wait on the reader, each list oldest first; show them in this order. */
    requests: topic({
      params: ThreadReference,
      state: Schema.Struct({
        /** What a collapsed hint over the composer says, or null when nothing waits. */
        attention: Schema.NullOr(
          Schema.Literals(["approval", "question"]).annotate({ identifier: "Attention" }),
        ),
        attentionLabel: Text,
      }),
      lists: {
        approvals: list(Approval),
        questions: list(Question),
        secrets: list(SecretRequest),
        userActions: list(UserAction),
        proposals: list(Proposal),
      },
    }),
    header: topic({
      params: ThreadReference,
      state: Schema.Struct({
        title: Schema.String,
        /** Machine and project. */
        subtitle: Schema.String,
        machineLabel: Schema.String,
        /** Which project it is, for its badge's color; null while the chat is not loaded. */
        projectId: Text,
        projectLabel: Schema.String,
        worktreeLabel: Schema.String,
        branchLabel: Text,
        statusLabel: Schema.String,
        statusTone: StatusTone,
        accessibilityLabel: Schema.String,
        /** The chat is the last saved copy: it can be read, not changed. A banner says why. */
        cached: Schema.Boolean,
        /** The machine answers: what could not be read before can be tried again. */
        online: Schema.Boolean,
        /** The pull request or issue the chat works on. */
        badge: Schema.NullOr(
          Schema.Struct({
            label: Schema.String,
            state: Schema.Literals(["open", "draft", "merged", "closed", "neutral"]).annotate({
              identifier: "BadgeState",
            }),
            accessibilityLabel: Schema.String,
          }).annotate({ identifier: "Badge" }),
        ),
        /** Its files can be browsed. */
        filesAvailable: Schema.Boolean,
        /** It has file changes to review. */
        reviewAvailable: Schema.Boolean,
        /** Whose Git state source control shows; null without a project. */
        sourceControl: Schema.NullOr(
          Schema.Struct({
            label: Schema.String,
            projectId: Schema.String,
            worktreeId: Schema.NullOr(Schema.String),
          }).annotate({ identifier: "SourceControl" }),
        ),
        /** Its project's scripts and commands can run in a terminal. */
        scriptsAvailable: Schema.Boolean,
        /** Its project keeps notes on the machine. */
        notesAvailable: Schema.Boolean,
        /** The worktree it works in, for the screens about its checkout. */
        worktreeId: Text,
        /** The button to its terminals; null when it has no folder to run them in. */
        terminalLabel: Text,
        menu: Schema.Array(MenuSection),
        /** The way to the agents and chats this one set working; null while there are none. */
        agents: Schema.NullOr(
          Schema.Struct({
            label: Schema.String,
            live: Schema.Boolean,
            accessibilityLabel: Schema.String,
          }).annotate({ identifier: "AgentsEntry" }),
        ),
        /** The goal the agent pursues; null while it has none. */
        goal: Schema.NullOr(
          Schema.Struct({
            label: Schema.String,
            live: Schema.Boolean,
            accessibilityLabel: Schema.String,
          }).annotate({ identifier: "GoalEntry" }),
        ),
        /** What the machine watches, or can watch, of the chat's pull request; null for nothing. */
        watch: Schema.NullOr(
          Schema.Struct({
            label: Schema.String,
            tone: StatusTone,
            /** It fixes, or waits for the person: worth a place under the header. */
            prominent: Schema.Boolean,
            accessibilityLabel: Schema.String,
          }).annotate({ identifier: "WatchEntry" }),
        ),
        /** The chat this one was started or forked from: the way back. */
        parent: Schema.NullOr(
          Schema.Struct({
            threadId: Schema.String,
            /** The message a fork was made at. */
            messageId: Text,
            label: Schema.String,
            accessibilityLabel: Schema.String,
          }).annotate({ identifier: "Parent" }),
        ),
        /** The reply "Fork from latest reply" forks from. */
        forkMessageId: Text,
        /** What the menu's copy items put on the clipboard. */
        copyReference: Schema.String,
        taskId: Schema.String,
        /** What deleting asks first. */
        deleteConfirmation: Schema.Struct({
          title: Schema.String,
          message: Schema.String,
        }).annotate({ identifier: "Confirmation" }),
      }),
      lists: { banners: list(Banner) },
    }),
    /**
     * Find in this chat, while its bar is open: `find` says what for. The search starts at the
     * newest match, and every match counts, also several in one message.
     */
    find: topic({
      params: ThreadReference,
      state: Schema.Struct({
        /** "3 of 12", "Searching…", "No results"; empty before anything is typed. */
        statusLabel: Schema.String,
        canStep: Schema.Boolean,
        /** The message with the match to show, and which of the matches in it that is. */
        messageId: Text,
        occurrence: Schema.Int,
        /** Its row shows the match; else, as with a link's address, the row itself is marked. */
        isShown: Schema.Boolean,
        /** Changes with every step: with a single match, a step goes back to it. */
        step: Schema.Int,
        /** What to mark in the messages: a regular expression, ignoring case. */
        pattern: Text,
      }),
      lists: {},
    }),
    /** Every agent and delegated chat this one set working. */
    agents: topic({
      params: ThreadReference,
      state: Schema.Struct({
        summary: Schema.String,
        sections: Schema.Array(AgentSection),
        stoppingLabel: Schema.String,
        messageHint: Schema.String,
      }),
      lists: { agents: list(Agent) },
    }),
    /** The goal the agent pursues over its turns (`/goal`), and what can be done with it. */
    goal: topic({
      params: ThreadReference,
      state: Schema.Struct({
        goal: Schema.NullOr(Goal),
        /** Another objective can be sent now. */
        canSet: Schema.Boolean,
        maxLength: Schema.Int,
        /** Why nothing can be changed now. */
        problem: Text,
      }),
      lists: {},
    }),
    /** What the machine does about the chat's pull request while nobody looks. */
    pullRequestWatch: topic({
      params: ThreadReference,
      state: Schema.Struct({
        watch: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            /** Auto-fix CI; null where it cannot run. */
            autoFix: Schema.NullOr(
              Schema.Struct({ label: Schema.String, isOn: Schema.Boolean }).annotate({
                identifier: "AutoFix",
              }),
            ),
            status: Schema.String,
            tone: StatusTone,
            detail: Text,
            actions: Schema.Array(
              Schema.Struct({
                id: WatchAction,
                label: Schema.String,
                detail: Schema.String,
              }).annotate({ identifier: "WatchButton" }),
            ),
            /** The switch and the buttons take a tap now. */
            enabled: Schema.Boolean,
            /** Why they do not, or why Auto-fix CI is not offered. */
            note: Text,
            error: Text,
          }).annotate({ identifier: "PullRequestWatch" }),
        ),
      }),
      lists: {},
    }),
    /**
     * The pages and files the agent published, newest first. Subscribing also reads the ones
     * before the messages held here.
     */
    artifacts: topic({
      params: ThreadReference,
      state: Schema.Struct({
        /** What to say while there are none. */
        emptyLabel: Schema.String,
        older: Schema.Struct({
          available: Schema.Boolean,
          loading: Schema.Boolean,
          failed: Schema.Boolean,
          label: Schema.String,
        }).annotate({ identifier: "Older" }),
      }),
      lists: { artifacts: list(Artifact) },
    }),
    /** The form that forks the chat at one reply. */
    fork: topic({
      params: inThread({ messageId: Schema.String }),
      state: Schema.Struct({
        title: Schema.String,
        description: Schema.String,
        sourceTitle: Schema.String,
        /** The reply it forks at. */
        excerpt: Schema.String,
        nameLabel: Schema.String,
        namePlaceholder: Schema.String,
        destinationLabel: Schema.String,
        destinations: Schema.Array(ForkOption),
        startLabel: Schema.String,
        /** Empty unless a new worktree is chosen. */
        starts: Schema.Array(ForkOption),
        /** The branch or commit a worktree starts from; null while that is not asked. */
        baseRef: Text,
        /** False while the machine may hold a request already. */
        editable: Schema.Boolean,
        canSubmit: Schema.Boolean,
        busy: Schema.Boolean,
        submitLabel: Schema.String,
        canDismiss: Schema.Boolean,
        notice: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            message: Schema.String,
            warning: Schema.Boolean,
          }).annotate({ identifier: "ForkNotice" }),
        ),
        /** Why it cannot be sent. */
        problem: Text,
        providerNote: Schema.String,
        /** The fork, once it can be opened. */
        forkedThreadId: Text,
        /** The fork is there, but its name is not. */
        nameProblem: Text,
      }),
      lists: {},
    }),
  },
  commands: {
    /**
     * Reads the messages before the oldest one held. Answers once they are in the timeline.
     * `start-reached` is the list arriving at its start by itself or by a scroll.
     */
    loadOlder: command({
      payload: inThread({
        trigger: Schema.Literals(["tap", "start-reached"]).annotate({
          identifier: "OlderTrigger",
        }),
        /** The reader has dragged the list since it opened. */
        readerDragged: Schema.Boolean,
      }),
      /** False when it did not work: the timeline's `older` says so and offers it again. */
      result: Schema.Struct({ loaded: Schema.Boolean }),
    }),
    /** Loads the history around a message a link names, and answers with the row showing it. */
    showMessage: command({
      payload: inThread({ messageId: Schema.String }),
      result: Schema.Struct({ rowId: Text }),
      errors: ["failed"],
    }),
    /** The message as it was written, whole, for the clipboard. */
    readMessageText: command({
      payload: inThread({ messageId: Schema.String }),
      result: Schema.Struct({
        text: Schema.String,
        /** Longer than the machine sends: only its start. */
        truncated: Schema.Boolean,
      }),
      errors: ["failed"],
    }),
    /** An attachment's bytes, read over the machine's connection. */
    readAttachment: command({
      payload: inThread({ messageId: Schema.String, attachmentId: Schema.String }),
      result: Schema.Struct({ base64: Schema.String }),
      errors: ["failed"],
    }),
    /**
     * What an image's tile shows: a small copy, or the original from a machine that makes none.
     * Null when only a large original is there and the reader has not asked for it.
     */
    readAttachmentPreview: command({
      payload: inThread({
        messageId: Schema.String,
        attachmentId: Schema.String,
        asked: Schema.Boolean,
      }),
      result: Schema.Struct({ base64: Text }),
      errors: ["failed"],
    }),
    /**
     * Where an image in a message's markdown comes from. Its text is the agent's, so the address
     * may be anyone's; `asked` once the reader tapped it.
     */
    loadImage: command({
      payload: inThread({ source: Schema.String, asked: Schema.Boolean }),
      result: Schema.Struct({
        image: Schema.Union([
          /** Read over the machine's connection. */
          Schema.Struct({ kind: Schema.Literal("data"), base64: Schema.String }),
          /** On the web, for the app to fetch without cookies, sign-ins or a referrer. */
          Schema.Struct({ kind: Schema.Literal("fetch"), url: Schema.String }),
          /** Not without a tap. */
          Schema.Struct({ kind: Schema.Literal("ask"), label: Schema.String }),
        ]).annotate({ identifier: "ImageOrigin" }),
      }),
      errors: ["failed"],
    }),
    /** Puts the whole of a very long message into its row. */
    showWholeMessage: command({
      payload: inThread({ messageId: Schema.String }),
      result: Empty,
      errors: ["failed"],
    }),
    retryStep: command({ payload: inThread({ stepId: Schema.String }), result: Empty }),

    /** Stops one agent; its chat goes on. The agent's row says how that goes. */
    stopAgent: command({
      payload: inThread({ agentId: Schema.String }),
      result: Empty,
      errors: ["not-ready"],
    }),
    /** Leaves an agent a message for its next step. The note says that, or the error why not. */
    messageAgent: command({
      payload: inThread({ agentId: Schema.String, text: Schema.String }),
      result: Schema.Struct({ note: Schema.String }),
      errors: ["not-ready", "failed"],
    }),

    /** Gives the agent this goal, a new one or in place of the one it has, and has it start. */
    setGoal: command({
      payload: inThread({ objective: Schema.String }),
      result: Empty,
      errors: ["not-ready", "failed"],
    }),
    changeGoal: command({
      payload: inThread({ action: GoalAction }),
      result: Empty,
      errors: ["not-ready", "failed"],
    }),

    /** What came of it shows on the topic, so a failure outlives a closed sheet. */
    setPullRequestWatch: command({
      payload: inThread({ action: WatchAction }),
      result: Empty,
      errors: ["not-ready"],
    }),

    answerApproval: command({
      payload: inThread({ requestId: Schema.String, allow: Schema.Boolean }),
      result: Delivered,
      errors: ["not-ready"],
    }),
    /** Taps one of a question's options. The draft is kept when the screen closes. */
    chooseAnswer: command({
      payload: inThread({
        requestId: Schema.String,
        questionId: Schema.String,
        option: Schema.String,
      }),
      result: Empty,
      errors: ["not-ready"],
    }),
    writeAnswer: command({
      payload: inThread({
        requestId: Schema.String,
        questionId: Schema.String,
        text: Schema.String,
      }),
      result: Empty,
      errors: ["not-ready"],
    }),
    submitAnswers: command({
      payload: inThread({ requestId: Schema.String }),
      result: Delivered,
      errors: ["not-ready"],
    }),
    dismissQuestion: command({
      payload: inThread({ requestId: Schema.String }),
      result: Delivered,
      errors: ["not-ready"],
    }),
    /** The value goes to the machine and nowhere else: it is never stored, logged or repeated. */
    answerSecret: command({
      payload: inThread({ requestId: Schema.String, value: Schema.String }),
      result: Delivered,
      errors: ["not-ready"],
    }),
    declineSecret: command({
      payload: inThread({ requestId: Schema.String }),
      result: Delivered,
      errors: ["not-ready"],
    }),
    finishUserAction: command({
      payload: inThread({ requestId: Schema.String, done: Schema.Boolean }),
      result: Delivered,
      errors: ["not-ready"],
    }),
    decideProposal: command({
      payload: inThread({ proposalId: Schema.String, approve: Schema.Boolean }),
      result: Delivered,
      errors: ["not-ready"],
    }),

    /** What to ask before "Edit from here" or "Undo file changes". */
    revertChoice: command({
      payload: inThread({ messageId: Schema.String, target: RevertTarget }),
      result: Schema.Struct({
        title: Schema.String,
        message: Schema.String,
        options: Schema.Array(RevertOption),
      }),
      errors: ["not-ready"],
    }),
    /** Carries the chosen option out and waits for the machine's verdict. */
    revert: command({
      payload: inThread({
        messageId: Schema.String,
        target: RevertTarget,
        mode: Schema.Literals(["keep-files", "restore-files", "keep-chat"]).annotate({
          identifier: "RevertMode",
        }),
      }),
      result: RevertNotice,
      errors: ACTION_ERRORS,
    }),
    /** Implements a plan here, or in a new chat whose id it answers with. */
    implementPlan: command({
      payload: inThread({ planId: Schema.String, inNewChat: Schema.Boolean }),
      result: Schema.Struct({ threadId: Text }),
      errors: ACTION_ERRORS,
    }),
    /** The plan as a Markdown file, to copy, share or save. */
    exportPlan: command({
      payload: inThread({ planId: Schema.String }),
      result: Schema.Struct({ filename: Schema.String, contents: Schema.String }),
      errors: ["not-ready"],
    }),
    /** Writes the plan into the chat's folder on its machine; `path` is relative to it. */
    savePlan: command({
      payload: inThread({ planId: Schema.String, path: Schema.String }),
      result: Empty,
      errors: ACTION_ERRORS,
    }),

    /** What the open find bar looks for; empty shows no matches. */
    find: command({ payload: inThread({ query: Schema.String }), result: Empty }),
    findStep: command({
      payload: inThread({
        /** `older` goes up the chat. Both go around at the end. */
        direction: Schema.Literals(["older", "newer"]).annotate({ identifier: "FindDirection" }),
      }),
      result: Empty,
    }),
    /** Reads artifacts further back, or again after a failure. */
    loadOlderArtifacts: command({ payload: ThreadReference, result: Empty }),
    /**
     * A page an agent made, as the document its web view shows. The page itself runs in a frame
     * with no origin inside it. The web view must have no cookies, no storage and no bridge but
     * those `pageSaid` reads.
     */
    readPage: command({
      payload: inThread({
        messageId: Schema.String,
        attachmentId: Schema.String,
        dark: Schema.Boolean,
        /** In the conversation, where it does not zoom, instead of over the screen. */
        inPlace: Schema.Boolean,
        /** What the app has behind the page, as `#rrggbb`: the page's own background is the same. */
        backgrounds: Schema.Struct({ dark: Schema.String, light: Schema.String }).annotate({
          identifier: "PageBackgrounds",
        }),
      }),
      result: Schema.Struct({
        html: Schema.String,
        /** Scripts for the page's view that change its colours while it runs. */
        darkTheme: Schema.String,
        lightTheme: Schema.String,
      }),
      errors: ["failed"],
    }),
    /**
     * What a page posted, and all that comes of it: an address to open, the frame's height, a
     * question for the reader, an answer for the page. Anything else it says is nothing.
     */
    pageSaid: command({
      payload: inThread({
        messageId: Schema.String,
        attachmentId: Schema.String,
        /** The view that shows the page, by a name no other view has. */
        pageId: Schema.String,
        message: Schema.String,
        /** It came right after the reader's own tap in the page, and this is the tap's only use. */
        tapped: Schema.Boolean,
        /** How wide its frame in the conversation is; null over the screen. */
        width: Schema.NullOr(Schema.Number),
      }),
      result: Schema.Struct({
        url: Text,
        frame: Schema.NullOr(
          Schema.Struct({
            height: Schema.Number,
            /** The page is taller than its frame. */
            scrolls: Schema.Boolean,
          }).annotate({ identifier: "PageSize" }),
        ),
        /** A script for the page's view. */
        reply: Text,
        ask: Schema.NullOr(PageAsk),
      }),
      errors: ["failed"],
    }),
    /**
     * The reader's answer to a page's question. Only `send` puts the text in the chat, as the
     * reader's own message. A yes that comes before `delayMs` asks again.
     */
    answerPage: command({
      payload: Schema.Struct({
        pageId: Schema.String,
        askId: Schema.String,
        send: Schema.Boolean,
      }),
      result: Schema.Struct({
        reply: Text,
        ask: Schema.NullOr(PageAsk),
        /** Why a text the reader said yes to did not go. */
        problem: Text,
      }),
    }),
    /** Changes the open fork form; null leaves a field as it is. */
    editFork: command({
      payload: inThread({
        messageId: Schema.String,
        destination: Text,
        start: Text,
        baseRef: Text,
      }),
      result: Empty,
    }),
    /** Forks, or asks again after an unclear answer. The `fork` topic says how it went. */
    submitFork: command({
      payload: inThread({
        messageId: Schema.String,
        /** What to call it; blank keeps the machine's own name. */
        name: Schema.String,
      }),
      result: Empty,
      errors: ["not-ready"],
    }),

    rename: command({
      payload: inThread({ title: Schema.String }),
      result: Empty,
      errors: ACTION_ERRORS,
    }),
    setSettled: command({
      payload: inThread({ settled: Schema.Boolean }),
      result: Empty,
      errors: ACTION_ERRORS,
    }),
    setArchived: command({
      payload: inThread({ archived: Schema.Boolean }),
      result: Empty,
      errors: ACTION_ERRORS,
    }),
    /** Moves the chat to its machine's trash. Its files stay. */
    deleteChat: command({ payload: ThreadReference, result: Empty, errors: ACTION_ERRORS }),
    compact: command({ payload: ThreadReference, result: Empty, errors: ACTION_ERRORS }),
    stopSession: command({ payload: ThreadReference, result: Empty, errors: ACTION_ERRORS }),
    runBannerAction: command({
      payload: inThread({
        banner: Banner.fields.kind,
        action: BannerAction.fields.id,
      }),
      result: Delivered,
      errors: ["not-ready"],
    }),
  },
});

type Topics = (typeof threadContract)["topics"];
export type ThreadParams = (typeof ThreadReference)["Type"];
export type WireRow = Topics["timeline"]["lists"]["rows"]["item"]["Type"];
export type WireStep = Topics["timeline"]["lists"]["steps"]["item"]["Type"];
export type WireBanner = Topics["header"]["lists"]["banners"]["item"]["Type"];
export type WireMenuSection = Topics["header"]["state"]["Type"]["menu"][number];
export type WireAttachment = NonNullable<WireRow["message"]>["attachments"][number];
export type WirePageAsk = typeof PageAsk.Type;
export type WireAgent = Topics["agents"]["lists"]["agents"]["item"]["Type"];
export type WireArtifact = Topics["artifacts"]["lists"]["artifacts"]["item"]["Type"];
export type WireForkOption = Topics["fork"]["state"]["Type"]["destinations"][number];
type RequestLists = Topics["requests"]["lists"];
export type WireApproval = RequestLists["approvals"]["item"]["Type"];
export type WireQuestion = RequestLists["questions"]["item"]["Type"];
export type WireSecretRequest = RequestLists["secrets"]["item"]["Type"];
export type WireUserAction = RequestLists["userActions"]["item"]["Type"];
export type WireProposal = RequestLists["proposals"]["item"]["Type"];
