import { ENVIRONMENT_MACHINE_KINDS } from "@ryco/contracts/environment";
import * as Schema from "effect/Schema";

import { command, defineFeature, Empty, list, topic } from "../../bridge/define.ts";
import { Anchor, Commenting, Diff, DiffLabels, Side } from "../review/diffSchema.ts";

const Text = Schema.NullOr(Schema.String);

const View = Schema.Struct({ viewId: Schema.String });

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

/** The colour roles of both screens; Swift picks the colours. */
const Tone = Schema.Literals([
  "neutral",
  "success",
  "warning",
  "danger",
  "progress",
  "merged",
]).annotate({ identifier: "Tone" });

/** A pull request's state as a picture. */
const Glyph = Schema.Struct({
  symbol: Schema.String,
  tone: Tone,
  label: Schema.String,
}).annotate({ identifier: "Glyph" });

const Label = Schema.Struct({
  name: Schema.String,
  /** `#rrggbb`; null without one. */
  color: Text,
}).annotate({ identifier: "Label" });

const CheckCounts = Schema.Struct({
  total: Schema.Int,
  passed: Schema.Int,
  failed: Schema.Int,
  running: Schema.Int,
  /** "7 of 9 checks passed, 2 running". */
  description: Schema.String,
}).annotate({ identifier: "CheckCounts" });

const DiffStats = Schema.Struct({
  additions: Schema.Int,
  deletions: Schema.Int,
  /** "18 additions, 4 deletions". */
  accessibilityLabel: Schema.String,
}).annotate({ identifier: "DiffStats" });

/** A line that says why something is not current, with a button that acts on it. */
const Notice = Schema.Struct({
  text: Schema.String,
  action: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literals(["retry", "use-latest"]).annotate({ identifier: "NoticeActionKind" }),
      label: Schema.String,
    }).annotate({ identifier: "NoticeAction" }),
  ),
}).annotate({ identifier: "Notice" });

// ── List ──────────────────────────────────────────────────────────────

const Segment = Schema.Literals(["mine", "review", "all"]).annotate({ identifier: "Segment" });

const SpineTone = Schema.Literals(["base", "landable", "merged"]).annotate({
  identifier: "SpineTone",
});

const ListRow = Schema.Struct({
  id: Schema.String,
  content: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("heading"),
      title: Schema.String,
      count: Schema.Int,
    }),
    Schema.Struct({
      kind: Schema.Literal("pull-request"),
      /** For the route. */
      number: Schema.String,
      /** "#42". */
      reference: Schema.String,
      /** "@octocat"; null for the reader's own. */
      author: Text,
      /** "3h". */
      time: Text,
      title: Schema.String,
      glyph: Glyph,
      conflict: Schema.Boolean,
      /** Its place in its stack, "2/3". */
      stack: Text,
      readiness: Schema.Struct({ label: Schema.String, tone: Tone }).annotate({
        identifier: "Readiness",
      }),
      labels: Schema.Array(Label),
      /** "+2" for the labels left out. */
      moreLabels: Text,
      comments: Text,
      checks: Schema.NullOr(CheckCounts),
      review: Schema.NullOr(Glyph),
      diff: Schema.NullOr(DiffStats),
      /** The line that joins the layers of a stack; null outside one. */
      spine: Schema.NullOr(
        Schema.Struct({ up: Schema.NullOr(SpineTone), down: SpineTone }).annotate({
          identifier: "Spine",
        }),
      ),
      url: Schema.String,
      branch: Schema.String,
      /** Opens New task with it chosen; null when it is not open any more. */
      startChatLabel: Text,
      accessibilityLabel: Schema.String,
    }),
    /** The branch a stack lands on. */
    Schema.Struct({
      kind: Schema.Literal("foot"),
      base: Schema.String,
      parts: Schema.Array(
        Schema.Struct({ text: Schema.String, tone: Tone }).annotate({ identifier: "FootPart" }),
      ),
    }),
  ]).annotate({ identifier: "ListContent" }),
}).annotate({ identifier: "ListRow" });

/** What the list says that is the same for every repository. */
const ListWords = Schema.Struct({
  title: Schema.String,
  search: Schema.String,
  cancel: Schema.String,
  segments: Schema.String,
  loading: Schema.String,
  searchRepositories: Schema.String,
  rowHint: Schema.String,
  openOnHost: Schema.String,
  copyLink: Schema.String,
  copyBranch: Schema.String,
  copied: Schema.String,
  filters: Schema.String,
  filterState: Schema.String,
  filterSort: Schema.String,
  filterShow: Schema.String,
  failingOnly: Schema.String,
  hideDrafts: Schema.String,
  labels: Schema.String,
  reset: Schema.String,
}).annotate({ identifier: "ListWords" });

const FilterOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  selected: Schema.Boolean,
}).annotate({ identifier: "FilterOption" });

const Filters = Schema.Struct({
  /** How many are off their defaults. */
  active: Schema.Int,
  states: Schema.Array(FilterOption),
  sorts: Schema.Array(FilterOption),
  failingOnly: Schema.Boolean,
  /** Why "Failing checks only" cannot be turned on; null when it can. */
  failingOnlyBlocked: Text,
  hideDrafts: Schema.Boolean,
  labels: Schema.Array(
    Schema.Struct({ name: Schema.String, color: Text, selected: Schema.Boolean }).annotate({
      identifier: "LabelOption",
    }),
  ),
}).annotate({ identifier: "Filters" });

const FilterChange = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("state"), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("sort"), id: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("failing-only"), on: Schema.Boolean }),
  Schema.Struct({ kind: Schema.Literal("hide-drafts"), on: Schema.Boolean }),
  /** Adds the label, or takes it away. */
  Schema.Struct({ kind: Schema.Literal("label"), name: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("reset") }),
]).annotate({ identifier: "FilterChange" });

// ── One pull request ──────────────────────────────────────────────────

const Tab = Schema.Literals(["conversation", "commits", "checks", "files"]).annotate({
  identifier: "Tab",
});

const Comment = Schema.Struct({
  id: Schema.String,
  /** "@octocat". */
  author: Text,
  time: Text,
  /** Markdown. */
  body: Schema.String,
}).annotate({ identifier: "Comment" });

/** A line of one side of the diff: `left` is the file before the change. */
const Thread = Schema.Struct({
  id: Schema.String,
  /** "src/a.ts:12", or "Lines 24–26" among the file's own lines. */
  location: Schema.String,
  /** The lines it is about, for the file's route; null where they are on screen. */
  opens: Schema.NullOr(
    Schema.Struct({ path: Schema.String, line: Text, side: Schema.NullOr(Side) }).annotate({
      identifier: "ThreadPlace",
    }),
  ),
  /** "Resolved". */
  resolved: Text,
  /** "Outdated". */
  outdated: Text,
  comments: Schema.Array(Comment),
  /** "2 more replies on the host". */
  more: Text,
  /** The button that answers it; null when the reader may not. */
  replyLabel: Text,
  /** The button that resolves or reopens it; null when the reader may not. */
  resolve: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      resolves: Schema.Boolean,
      enabled: Schema.Boolean,
    }).annotate({
      identifier: "ResolveAction",
    }),
  ),
}).annotate({ identifier: "Thread" });

/** Who did what, and when. */
const Actor = Schema.Struct({
  author: Text,
  text: Schema.String,
  tone: Tone,
  time: Text,
}).annotate({ identifier: "Actor" });

/** The box that says the reader is through with a file. */
const Viewed = Schema.Struct({
  label: Schema.String,
  on: Schema.Boolean,
  enabled: Schema.Boolean,
}).annotate({ identifier: "Viewed" });

/** A comment on lines, written here and not sent yet. */
const Draft = Schema.Struct({
  commentId: Schema.String,
  /** "In your review". */
  label: Schema.String,
  /** "Line 24", or why it is not sent. */
  detail: Schema.String,
  body: Schema.String,
  /** "Edit comment"; null while the review cannot be written. */
  editLabel: Text,
}).annotate({ identifier: "Draft" });

const DetailRow = Schema.Struct({
  id: Schema.String,
  content: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("section"), title: Schema.String, detail: Text }),
    Schema.Struct({ kind: Schema.Literal("description"), body: Schema.String }),
    /** A comment, a review with its line comments, or one line's own thread. */
    Schema.Struct({
      kind: Schema.Literal("post"),
      actor: Actor,
      body: Text,
      threads: Schema.Array(Thread),
    }),
    Schema.Struct({
      kind: Schema.Literal("event"),
      actor: Actor,
      commits: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          shortId: Schema.String,
          title: Schema.String,
          checks: Schema.NullOr(Glyph),
        }).annotate({ identifier: "PushedCommit" }),
      ),
    }),
    Schema.Struct({
      kind: Schema.Literal("check"),
      state: Glyph,
      title: Schema.String,
      detail: Schema.String,
      url: Text,
    }),
    Schema.Struct({
      kind: Schema.Literal("commit"),
      title: Schema.String,
      shortId: Schema.String,
      author: Text,
      id: Schema.String,
      copyLabel: Schema.String,
      /** Its own changes can be read. */
      opens: Schema.Boolean,
    }),
    Schema.Struct({
      kind: Schema.Literal("file"),
      name: Schema.String,
      directory: Text,
      /** What happened to it; null while only its name is known. */
      status: Schema.NullOr(
        Schema.Struct({
          kind: Schema.Literals(["added", "deleted", "modified", "renamed"]).annotate({
            identifier: "FileStatus",
          }),
          label: Schema.String,
        }).annotate({ identifier: "FileChange" }),
      ),
      additions: Schema.NullOr(Schema.Int),
      deletions: Schema.NullOr(Schema.Int),
      /** In place of the counts, for a file without lines. */
      binaryLabel: Text,
      /** The reader's own mark on the host; null where there is none. */
      viewed: Schema.NullOr(Viewed),
      /** "2 comments · 1 in your review". */
      comments: Text,
      path: Schema.String,
      copyLabel: Schema.String,
    }),
    /** On a file whose lines are not shown any more, which has no other place for it. */
    Schema.Struct({ kind: Schema.Literal("draft"), value: Draft }),
    Schema.Struct({ kind: Schema.Literal("note"), text: Schema.String }),
  ]).annotate({ identifier: "DetailContent" }),
}).annotate({ identifier: "DetailRow" });

const Header = Schema.Struct({
  /** "acme/app". */
  repository: Text,
  reference: Schema.String,
  title: Schema.String,
  glyph: Glyph,
  /** "feature → main". */
  branches: Schema.String,
  headBranch: Schema.String,
  baseBranch: Schema.String,
  diff: Schema.NullOr(DiffStats),
  /** "4 files". */
  files: Text,
  /** "by @octocat". */
  author: Text,
  url: Text,
  /** "Open on GitHub". */
  openLabel: Schema.String,
  /** The menu beside the title, for VoiceOver: "Actions for #51". */
  menuLabel: Schema.String,
  /** The link for the Ryco web app, as the menu and as VoiceOver say it; null without one. */
  copyWebLink: Schema.NullOr(
    Schema.Struct({ label: Schema.String, accessibilityLabel: Schema.String }).annotate({
      identifier: "CopyWebLink",
    }),
  ),
  /** Opens New task with this pull request chosen; null when it is not open any more. */
  startChatLabel: Text,
  /** Opens the task capture, linked to this pull request. */
  addTaskLabel: Schema.String,
  copyBranchLabel: Schema.String,
  copyLinkLabel: Schema.String,
  copiedLabel: Schema.String,
  /** "Edit title and description"; null when the reader may not. */
  editLabel: Text,
  nextStep: Schema.NullOr(
    Schema.Struct({ label: Schema.String, reason: Text, tone: Tone }).annotate({
      identifier: "NextStep",
    }),
  ),
}).annotate({ identifier: "Header" });

const ActionBar = Schema.Struct({
  review: Schema.NullOr(
    Schema.Struct({ label: Schema.String, enabled: Schema.Boolean }).annotate({
      identifier: "BarButton",
    }),
  ),
  approve: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      enabled: Schema.Boolean,
      /** It is the bar's main button: there is no merge to offer. */
      prominent: Schema.Boolean,
    }).annotate({ identifier: "ApproveButton" }),
  ),
  merge: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      enabled: Schema.Boolean,
      /** What VoiceOver calls the menu, and its heading. */
      menuLabel: Schema.String,
      menuTitle: Schema.String,
      menu: Schema.Array(
        Schema.Struct({
          /** For `selectMergeOption`. */
          id: Schema.String,
          title: Schema.String,
          subtitle: Text,
          checked: Schema.Boolean,
          disabled: Schema.Boolean,
        }).annotate({ identifier: "MergeOption" }),
      ),
    }).annotate({ identifier: "MergeButton" }),
  ),
}).annotate({ identifier: "ActionBar" });

const SheetKind = Schema.Literals([
  "review",
  "merge",
  "edit",
  "reviewers",
  "labels",
  "comment",
  "reply",
  "line-comment",
]).annotate({ identifier: "SheetKind" });

/** The form over the pull request. What its button does is not sent before it is pressed. */
const Sheet = Schema.Struct({
  kind: SheetKind,
  /** Counts the sheets opened: a new one starts with its own text. */
  id: Schema.Int,
  title: Schema.String,
  /** "Submit", "Post", "Sending…". */
  submitLabel: Schema.String,
  canSubmit: Schema.Boolean,
  busy: Schema.Boolean,
  /** Why it cannot be sent now, and what else goes out with it. */
  notes: Schema.Array(Schema.String),
  error: Text,
  /** The lines a comment is about. */
  quote: Schema.NullOr(
    Schema.Struct({
      /** "filter.ts · Lines 24–26". */
      label: Schema.String,
      /** One mark per line, as in a diff. */
      kinds: Schema.String,
      text: Schema.String,
    }).annotate({ identifier: "Quote" }),
  ),
  /** The title field; null for a form without one. */
  titleText: Text,
  titleLabel: Schema.String,
  /** The text field; null for a form without one. */
  bodyText: Text,
  bodyPlaceholder: Schema.String,
  /** The fields take text. */
  editable: Schema.Boolean,
  /** What a review says, or how a merge is made. */
  options: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      detail: Text,
      selected: Schema.Boolean,
      disabled: Schema.Boolean,
    }).annotate({ identifier: "SheetOption" }),
  ),
  /** "Delete the branch after merging"; null when it does not apply. */
  deleteBranch: Schema.NullOr(
    Schema.Struct({ label: Schema.String, on: Schema.Boolean }).annotate({
      identifier: "DeleteBranch",
    }),
  ),
  /** The merge's own button under its choices. */
  confirmLabel: Text,
  /** Makes an older draft without an account this review's. */
  adoptLabel: Text,
  /** Throws this phone's draft, or the comment on screen, away after a question. */
  discardLabel: Text,
  /** The reviewers' or labels' search; null for a form without a list. */
  search: Schema.NullOr(
    Schema.Struct({
      placeholder: Schema.String,
      /** In place of the rows. */
      message: Text,
    }).annotate({ identifier: "SheetSearch" }),
  ),
}).annotate({ identifier: "Sheet" });

const Confirmation = Schema.Struct({
  /** For `confirm`: only the question on screen is answered. */
  id: Schema.Int,
  title: Schema.String,
  message: Text,
  confirm: Schema.String,
  cancel: Schema.String,
  destructive: Schema.Boolean,
}).annotate({ identifier: "Confirmation" });

const Blocked = Schema.Struct({
  title: Schema.String,
  detail: Schema.String,
  /** It is still being checked. */
  busy: Schema.Boolean,
  /** "Use current pull request", for `openCurrent`. */
  openCurrentLabel: Text,
  retryLabel: Text,
}).annotate({ identifier: "Blocked" });

const DetailState = Schema.Struct({
  /** "#42". */
  title: Schema.String,
  /** In place of everything: the checkout is not known, or a link's revision is not this one. */
  blocked: Schema.NullOr(Blocked),
  notice: Schema.NullOr(Notice),
  header: Schema.NullOr(Header),
  loadError: Text,
  checks: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      counts: Schema.NullOr(CheckCounts),
      summary: Schema.String,
      accessibilityLabel: Schema.String,
      /** The first ones that failed, to read without opening the tab. */
      failing: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          title: Schema.String,
          detail: Schema.String,
          state: Glyph,
          url: Text,
        }).annotate({ identifier: "FailingCheck" }),
      ),
    }).annotate({ identifier: "ChecksSummary" }),
  ),
  people: Schema.NullOr(
    Schema.Struct({
      reviewers: Schema.Array(
        Schema.Struct({ login: Schema.String, state: Glyph }).annotate({ identifier: "Reviewer" }),
      ),
      labels: Schema.Array(Label),
      reviewersTitle: Schema.String,
      labelsTitle: Schema.String,
      noReviewers: Schema.String,
      noLabels: Schema.String,
      /** "Change the reviewers."; null when the reader may not. */
      editReviewers: Text,
      editLabels: Text,
    }).annotate({ identifier: "People" }),
  ),
  stack: Schema.NullOr(
    Schema.Struct({
      /** "Stack · 2 of 3". */
      title: Schema.String,
      /** "on main". */
      base: Schema.String,
      layers: Schema.Array(
        Schema.Struct({
          number: Schema.String,
          reference: Schema.String,
          title: Schema.String,
          glyph: Glyph,
          current: Schema.Boolean,
          accessibilityLabel: Schema.String,
        }).annotate({ identifier: "StackLayer" }),
      ),
    }).annotate({ identifier: "Stack" }),
  ),
  chatsTitle: Schema.String,
  /** The chats that work on it, the latest first. */
  chats: Schema.Array(
    Schema.Struct({
      environmentId: Schema.String,
      threadId: Schema.String,
      title: Schema.String,
      /** "Studio · 3h". */
      detail: Schema.String,
    }).annotate({ identifier: "LinkedChat" }),
  ),
  tab: Tab,
  tabs: Schema.Array(
    Schema.Struct({ tab: Tab, label: Schema.String, count: Schema.NullOr(Schema.Int) }).annotate({
      identifier: "TabChoice",
    }),
  ),
  /** "Write a comment…"; null when the reader cannot. */
  commentPrompt: Text,
  /** One commit's changes instead of the pull request: its files are all there is to see. */
  commit: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      /** "1a2b3c4d · @octocat". */
      detail: Schema.String,
      /** For `openCurrent`: the changes of the whole pull request. */
      allLabel: Schema.String,
    }).annotate({ identifier: "CommitHeader" }),
  ),
  /** What a link to a part of this pull request is pinned to; null until it is known. */
  revision: Schema.NullOr(
    Schema.Struct({ head: Schema.String, base: Text, target: Text }).annotate({
      identifier: "Revision",
    }),
  ),
  /** How far through the files the reader is, and the way on; null where no host keeps that. */
  progress: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      viewed: Schema.Int,
      total: Schema.Int,
      /** "Start with the first file"; null when every file is viewed. */
      openLabel: Text,
      path: Text,
    }).annotate({ identifier: "Progress" }),
  ),
  /** Above the files: why their marks are not here. */
  filesNote: Text,
  /** The copy of the changes that can be read without the machine; null where none can be kept. */
  offline: Schema.NullOr(
    Schema.Struct({
      text: Schema.String,
      saved: Schema.Boolean,
      /** For `keepPatch`: "Save", "Remove"; null when there is nothing to do now. */
      action: Schema.NullOr(
        Schema.Struct({
          label: Schema.String,
          keeps: Schema.Boolean,
          enabled: Schema.Boolean,
        }).annotate({ identifier: "OfflineAction" }),
      ),
    }).annotate({ identifier: "OfflineCopy" }),
  ),
  /** "Re-run failed jobs". */
  rerun: Schema.NullOr(
    Schema.Struct({ label: Schema.String, enabled: Schema.Boolean }).annotate({
      identifier: "Rerun",
    }),
  ),
  loading: Schema.Boolean,
  /** What the last change did, or why it or the next one is not possible. */
  message: Schema.NullOr(
    Schema.Struct({ text: Schema.String, tone: Tone }).annotate({ identifier: "Message" }),
  ),
  bar: Schema.NullOr(ActionBar),
  sheet: Schema.NullOr(Sheet),
  confirmation: Schema.NullOr(Confirmation),
}).annotate({ identifier: "DetailState" });

/** Which pull request, and where in it a link leads. */
const detailParams = {
  viewId: Schema.String,
  environmentId: Schema.String,
  projectId: Schema.String,
  number: Schema.String,
  tab: Text,
  commit: Text,
  /** The file a screen for one file opened with; null on the pull request's own screen. */
  file: Text,
  line: Text,
  side: Text,
  reviewHead: Text,
  reviewBase: Text,
  reviewTarget: Text,
};

const FileComment = Schema.Struct({
  id: Schema.String,
  place: Schema.Literals(["top", "line", "end"]).annotate({ identifier: "CommentPlace" }),
  /** The line it stands under; null at the top and at the end. */
  anchor: Schema.NullOr(Anchor),
  content: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("thread"), value: Thread }),
    Schema.Struct({ kind: Schema.Literal("draft"), value: Draft }),
  ]).annotate({ identifier: "FileCommentContent" }),
}).annotate({ identifier: "FileComment" });

const FileState = Schema.Struct({
  title: Schema.String,
  name: Schema.String,
  path: Schema.String,
  /** "3 of 9 · Renamed from src/old.ts". */
  detail: Schema.String,
  additions: Schema.NullOr(Schema.Int),
  deletions: Schema.NullOr(Schema.Int),
  previousFile: Text,
  nextFile: Text,
  loading: Schema.Boolean,
  blocked: Schema.NullOr(Blocked),
  /** In place of the lines. */
  message: Schema.NullOr(
    Schema.Struct({
      title: Schema.String,
      detail: Schema.String,
      /** For `refresh`; null when that cannot help. */
      retryLabel: Text,
      open: Schema.NullOr(
        Schema.Struct({ label: Schema.String, url: Schema.String }).annotate({
          identifier: "HostLink",
        }),
      ),
    }).annotate({ identifier: "FileMessage" }),
  ),
  canShare: Schema.Boolean,
  labels: DiffLabels,
  viewed: Schema.NullOr(Viewed),
  /** "Viewed · Next": marks this file and goes on; null without marks. */
  advance: Schema.NullOr(
    Schema.Struct({
      label: Schema.String,
      marks: Schema.Boolean,
      /** The next file not viewed yet; null goes back to the list. */
      path: Text,
    }).annotate({ identifier: "Advance" }),
  ),
  /** The line a link names, for the first look at it. */
  linked: Schema.NullOr(Anchor),
  /** The words for lines the reader picks to comment on; null when that is not possible. */
  commenting: Schema.NullOr(Commenting),
  /** What was said about this file, and the button that goes from one to the next. */
  comments: Schema.NullOr(
    Schema.Struct({ count: Schema.Int, label: Schema.String }).annotate({
      identifier: "CommentCount",
    }),
  ),
  /** "Review · 2": opens the review once it has comments. */
  reviewLabel: Text,
  webLinkLabel: Text,
}).annotate({ identifier: "FileState" });

const PickerRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Text,
  color: Text,
  selected: Schema.Boolean,
}).annotate({ identifier: "PickerRow" });

const Suggestion = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  detail: Text,
  /** "Insert @octocat". */
  accessibilityLabel: Schema.String,
  /** The whole text with it filled in, and the cursor after it, in UTF-16 units. */
  text: Schema.String,
  cursor: Schema.Int,
}).annotate({ identifier: "Suggestion" });

/** A command that only changes what the topics say. */
const quiet = <Payload extends Schema.Codec<unknown, unknown>>(payload: Payload) =>
  command({ payload, result: Empty });

export const pullRequestsContract = defineFeature("pullRequests", {
  topics: {
    /**
     * One repository's pull requests. Without a project it is the tab's own
     * list, which picks among the repositories of every machine; the filters
     * are the tab's either way.
     */
    list: topic({
      params: Schema.Struct({
        viewId: Schema.String,
        environmentId: Text,
        projectId: Text,
      }),
      state: Schema.Struct({
        words: ListWords,
        machines: Schema.Array(Machine),
        selectedMachineId: Text,
        /** What "All machines" says of them, in two lengths. */
        machinesStatus: Schema.String,
        machinesDetail: Schema.String,
        pickerTitle: Schema.String,
        repositories: Schema.Array(
          Schema.Struct({ id: Schema.String, title: Schema.String, note: Text }).annotate({
            identifier: "Repository",
          }),
        ),
        repositoryId: Text,
        repositoryLabel: Schema.String,
        repositoryAccessibilityLabel: Schema.String,
        /** Empty when the host cannot tell them apart. */
        segments: Schema.Array(
          Schema.Struct({
            segment: Segment,
            label: Schema.String,
            count: Schema.NullOr(Schema.Int),
          }).annotate({ identifier: "SegmentChoice" }),
        ),
        segment: Segment,
        searchPlaceholder: Schema.String,
        filters: Filters,
        notice: Schema.NullOr(Notice),
        /** The reader may only look on this machine. */
        viewerNotice: Text,
        error: Text,
        paused: Text,
        empty: Schema.NullOr(
          Schema.Struct({
            kind: Schema.Literals(["loading-rows", "plain", "card"]).annotate({
              identifier: "EmptyKind",
            }),
            title: Schema.String,
            detail: Schema.String,
            resetLabel: Text,
            /** Reads the list again; null where that would not help. */
            retryLabel: Text,
          }).annotate({ identifier: "Empty" }),
        ),
        /** While the machine is away: changes kept on this phone that are not among the rows. */
        offline: Schema.NullOr(
          Schema.Struct({
            title: Schema.String,
            items: Schema.Array(
              Schema.Struct({
                id: Schema.String,
                environmentId: Schema.String,
                projectId: Schema.String,
                number: Schema.String,
                reference: Schema.String,
              }).annotate({ identifier: "OfflinePullRequest" }),
            ),
          }).annotate({ identifier: "OfflinePullRequests" }),
        ),
        /** Whose checkout a row opens through. */
        project: Schema.NullOr(
          Schema.Struct({ environmentId: Schema.String, projectId: Schema.String }).annotate({
            identifier: "Project",
          }),
        ),
      }).annotate({ identifier: "ListState" }),
      lists: { rows: list(ListRow) },
    }),
    /** One pull request, with the form and the question over it. */
    detail: topic({
      params: Schema.Struct(detailParams),
      state: DetailState,
      lists: { rows: list(DetailRow), picker: list(PickerRow) },
    }),
    /**
     * One file's changes, by the same view as its screen's `detail`, which has
     * the forms and questions over it.
     */
    file: topic({
      params: Schema.Struct({ ...detailParams, path: Schema.String }),
      state: FileState,
      lists: {
        diff: list(Schema.Struct({ id: Schema.String, value: Diff })),
        comments: list(FileComment),
      },
    }),
  },
  commands: {
    /** The screen is in front: what follows a run or a reconnect happens only then. */
    setOnScreen: quiet(Schema.Struct({ viewId: Schema.String, onScreen: Schema.Boolean })),
    /** Asks the host now; answers when the reads are back. */
    refresh: quiet(View),

    selectMachine: quiet(Schema.Struct({ environmentId: Text })),
    selectRepository: quiet(Schema.Struct({ repositoryId: Schema.String })),
    selectSegment: quiet(Schema.Struct({ segment: Segment })),
    changeFilter: quiet(Schema.Struct({ change: FilterChange })),
    /** Null while the reader is not searching. */
    search: quiet(Schema.Struct({ viewId: Schema.String, query: Text })),

    selectTab: quiet(Schema.Struct({ viewId: Schema.String, tab: Tab })),
    /** The notice's button. */
    answerNotice: quiet(View),
    /** Leaves the link's position for the pull request as it is now. */
    openCurrent: quiet(View),
    /** The link for the Ryco web app; null when there is none now. */
    webLink: command({
      payload: Schema.Struct({
        viewId: Schema.String,
        /** One file of it, and one line of that. */
        path: Text,
        line: Schema.NullOr(Schema.Int),
        side: Schema.NullOr(Side),
      }),
      result: Schema.Struct({ url: Text }),
    }),
    /** Marks a file viewed on the host, or takes the mark away. */
    setViewed: quiet(
      Schema.Struct({ viewId: Schema.String, path: Schema.String, viewed: Schema.Boolean }),
    ),
    /** Keeps the changes on this phone to read without the machine, or removes them. */
    keepPatch: quiet(Schema.Struct({ viewId: Schema.String, keep: Schema.Boolean })),
    /** One file's patch, to hand to another app. */
    patch: command({
      payload: Schema.Struct({ viewId: Schema.String, path: Schema.String }),
      result: Schema.Struct({ fileName: Schema.String, text: Schema.String }),
      errors: ["unavailable"],
    }),

    openSheet: quiet(
      Schema.Struct({
        viewId: Schema.String,
        kind: SheetKind,
        /** The review thread, for a reply. */
        threadId: Text,
      }),
    ),
    /** Opens the form for a comment on these lines, the first one first. */
    commentOnLines: quiet(
      Schema.Struct({ viewId: Schema.String, path: Schema.String, from: Anchor, to: Anchor }),
    ),
    /** Opens the form for a comment that was not sent yet. */
    editComment: quiet(Schema.Struct({ viewId: Schema.String, commentId: Schema.String })),
    closeSheet: quiet(View),
    /** What the form's fields hold now. */
    editSheet: quiet(Schema.Struct({ viewId: Schema.String, title: Text, body: Text })),
    selectSheetOption: quiet(Schema.Struct({ viewId: Schema.String, id: Schema.String })),
    setDeleteBranch: quiet(Schema.Struct({ viewId: Schema.String, on: Schema.Boolean })),
    searchPicker: quiet(Schema.Struct({ viewId: Schema.String, query: Schema.String })),
    togglePicked: quiet(Schema.Struct({ viewId: Schema.String, id: Schema.String })),
    adoptDraft: quiet(View),
    /** Sends the form as its fields are here. */
    submitSheet: quiet(Schema.Struct({ viewId: Schema.String, title: Text, body: Text })),

    /** Asks first; nothing is sent. */
    ask: quiet(
      Schema.Struct({
        viewId: Schema.String,
        about: Schema.Literals(["approve", "update-branch", "discard-draft"]).annotate({
          identifier: "Question",
        }),
      }),
    ),
    /** Yes to the question with this id. */
    confirm: quiet(Schema.Struct({ viewId: Schema.String, id: Schema.Int })),
    cancelQuestion: quiet(View),
    /** A merge method, or the branch update (which asks first). */
    selectMergeOption: quiet(Schema.Struct({ viewId: Schema.String, id: Schema.String })),
    resolveThread: quiet(
      Schema.Struct({
        viewId: Schema.String,
        threadId: Schema.String,
        resolved: Schema.Boolean,
      }),
    ),
    rerunFailedChecks: quiet(View),
    /** What `@` or `#` at the cursor could be; empty outside one. */
    complete: command({
      payload: Schema.Struct({ viewId: Schema.String, text: Schema.String, cursor: Schema.Int }),
      result: Schema.Struct({ suggestions: Schema.Array(Suggestion) }),
    }),
  },
});
