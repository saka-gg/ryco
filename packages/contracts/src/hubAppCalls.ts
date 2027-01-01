/**
 * How the Hub hands a connected app's request to a node, and the node's answer
 * (`docs/hub-apps.md`; what an app may do is in `hubApps.ts`).
 *
 * The Hub is the MCP server, so unlike relay channels it reads these requests and answers. A node
 * takes part only after its owner turned connected apps on there, and applies its own ceilings and
 * checks to every request; the Hub's access is never more than what the node also allows.
 *
 * - The node lists {@link NODE_HUB_APPS_FEATURE} in its relay `auth`. A Hub that serves apps
 *   acknowledges it in `ready`; the node then sends its {@link HubAppNodePolicy} in
 *   `node.hub-apps.policy`, and again whenever it changes.
 * - Hub → node: the relay control frame `node.hub-apps.call` carries one {@link HubAppCall} as
 *   UTF-8 JSON.
 * - Node → Hub: `POST /api/node/hub-apps/results` carries the {@link HubAppCallResultInput}. The
 *   call's single-use `replyToken`, which only that node's connection received, authenticates it,
 *   so an answer costs no node proof challenge.
 *
 * Nothing of a call or its answer is stored or logged by the Hub.
 */
import * as Schema from "effect/Schema";

import { MessageId, ProjectId, ThreadId } from "./baseSchemas.ts";
import { HubAppCommandLine } from "./hubAppCommandLine.ts";
import {
  HubAppApprovals,
  HubAppBrand,
  HubAppConnectionId,
  HubAppMorePermissions,
  HubAppPermission,
  HubAppProjectId,
  HUB_APP_NAME_MAX_CHARS,
  HUB_APP_PERMISSIONS,
  HUB_APP_PROJECTS_PER_NODE_MAX,
} from "./hubApps.ts";
import { RELAY_HUB_APPS_CALL_MAX_BYTES } from "./relayConstants.ts";
import { RuntimeMode } from "./runtimeMode.ts";
import { SpaceRole } from "./spaceRole.ts";

/** The relay node feature of a node that takes connected apps' requests. */
export const NODE_HUB_APPS_FEATURE = "hub-apps";

/** The largest encoded {@link HubAppCall}, in UTF-8 bytes. It leaves room in a control frame. */
export const HUB_APP_CALL_MAX_BYTES = RELAY_HUB_APPS_CALL_MAX_BYTES;
/** The largest encoded {@link HubAppCallResultInput}, in UTF-8 bytes. */
export const HUB_APP_RESULT_MAX_BYTES = 512 * 1_024;
/** The longest a `threads.wait` or `events.wait` may hold; every other request answers well within it. */
export const HUB_APP_WAIT_MAX_SECONDS = 45;
/** The Hub gives up on a call this long after it sent it. */
export const HUB_APP_CALL_TIMEOUT_MS = 55_000;
/** Requests one node works on at once; the Hub refuses more until one is answered. */
export const HUB_APP_NODE_CONCURRENT_CALLS_MAX = 16;
/** The most text of one message in a `threads.read` answer. */
export const HUB_APP_MESSAGE_TEXT_MAX_CHARS = 40_000;
/** The most files or folders one `threads.changes` may name. */
export const HUB_APP_CHANGES_PATHS_MAX = 64;
/** The most messages a thread's queue holds (`MAX_FOLLOW_UP_QUEUE_ENTRIES`). */
export const HUB_APP_QUEUED_MESSAGES_MAX = 20;
/** The watches one `events.wait` carries, and the threads or requests one of them may name. */
export const HUB_APP_WATCHES_MAX = 10;
export const HUB_APP_WATCHED_IDS_MAX = 8;
/** The most events one watch answers with; more at once is a gap (`truncated`). */
export const HUB_APP_WATCH_EVENTS_MAX = 20;
/**
 * The largest cursor of a watch: a few bytes for each thread that works or waits. Every watch at its
 * largest still fits into one call, and with its events into one answer.
 */
export const HUB_APP_WATCH_CURSOR_MAX_CHARS = 8_192;
/** The most text a title or a message takes of an event. */
export const HUB_APP_EVENT_TEXT_MAX_CHARS = 100;

// --- Node → Hub: what this node allows ------------------------------------------------

/** `node.hub-apps.policy`: the node's own say. `enabled: false` keeps every app out. */
export const HubAppNodePolicy = Schema.Struct({
  enabled: Schema.Boolean,
  maxRuntimeMode: RuntimeMode,
  approvals: HubAppApprovals,
});
export type HubAppNodePolicy = typeof HubAppNodePolicy.Type;

// --- Hub → node: one request ----------------------------------------------------------

export const HubAppCallId = Schema.String.check(Schema.isPattern(/^hcl_[A-Za-z0-9_-]{22}$/u));
export type HubAppCallId = typeof HubAppCallId.Type;
/** 32 random bytes, unpadded base64url. */
export const HubAppReplyToken = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));

/** The connection's access on this node: what the Hub granted, before the node's own ceilings. */
export const HubAppCallAccess = Schema.Struct({
  /** The account's role on this node. A viewer's app only reads, whatever it was given. */
  role: SpaceRole,
  permissions: Schema.Array(HubAppPermission).check(Schema.isMaxLength(HUB_APP_PERMISSIONS.length)),
  /** `HUB_APP_LATER_PERMISSIONS` it has; a node ignores those it does not know. */
  morePermissions: Schema.optionalKey(HubAppMorePermissions),
  maxRuntimeMode: RuntimeMode,
  approvals: HubAppApprovals,
  /** The only projects it may use, or `null` for every project. */
  projectIds: Schema.NullOr(
    Schema.Array(HubAppProjectId).check(Schema.isMaxLength(HUB_APP_PROJECTS_PER_NODE_MAX)),
  ),
});
export type HubAppCallAccess = typeof HubAppCallAccess.Type;

export const HubAppCall = Schema.Struct({
  version: Schema.Literal(1),
  callId: HubAppCallId,
  replyToken: HubAppReplyToken,
  /** Unix milliseconds. The node starts nothing after it, and gives up a wait before it. */
  expiresAt: Schema.Int,
  connection: Schema.Struct({
    connectionId: HubAppConnectionId,
    /** The name the account gave the app, shown beside what it does in Ryco. */
    name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(HUB_APP_NAME_MAX_CHARS)),
    /** For the app's logo there; absent for any other app, and from an older Hub. */
    brand: Schema.optionalKey(HubAppBrand),
  }),
  access: HubAppCallAccess,
  /** One of {@link HUB_APP_OPERATIONS}; a node answers `unsupported` to one it does not know. */
  operation: Schema.String.check(Schema.isMaxLength(64)),
  /** The operation's input, checked against its own schema by the node. */
  input: Schema.Unknown,
});
export type HubAppCall = typeof HubAppCall.Type;

// --- Node → Hub: the answer -----------------------------------------------------------

export const HUB_APP_RESULTS_PATH = "/api/node/hub-apps/results";

export const HubAppCallErrorCode = Schema.Literals([
  /** The input does not fit the operation. */
  "invalid",
  /** No such project, thread, model or request, or it is outside the app's access. */
  "not-found",
  /** The name fits several; the message lists them. */
  "ambiguous",
  /** The app's access, or this node's ceilings, do not allow it. */
  "refused",
  /** Connected apps are off on this node, or this app was blocked there. */
  "off",
  /** This node's Ryco does not know the operation. */
  "unsupported",
  "rate-limited",
  /** The node could not do it. */
  "failed",
]);
export type HubAppCallErrorCode = typeof HubAppCallErrorCode.Type;

export const HubAppCallOutcome = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("ok"), value: Schema.Unknown }),
  Schema.Struct({
    kind: Schema.Literal("error"),
    code: HubAppCallErrorCode,
    /** One or two plain sentences for the app and its person: what is wrong and what to do. */
    message: Schema.String.check(Schema.isMaxLength(1_000)),
  }),
]);
export type HubAppCallOutcome = typeof HubAppCallOutcome.Type;

/** `POST` here answers `204`, or `404` for a call the Hub no longer waits for. */
export const HubAppCallResultInput = Schema.Struct({
  callId: HubAppCallId,
  replyToken: HubAppReplyToken,
  outcome: HubAppCallOutcome,
});
export type HubAppCallResultInput = typeof HubAppCallResultInput.Type;

// --- Operations ------------------------------------------------------------------------

/**
 * What each operation needs, any one of them. The Hub checks it before it asks; the node checks it
 * again.
 */
export const HUB_APP_OPERATIONS = {
  "projects.list": ["projects:read"],
  "models.list": ["projects:read"],
  "threads.list": ["threads:read"],
  "threads.read": ["threads:read"],
  "threads.search": ["threads:read"],
  "threads.wait": ["threads:read"],
  "threads.changes": ["changes:read"],
  /** A watch of requests also needs what `requests.read` does. */
  "events.wait": ["threads:read"],
  "threads.start": ["threads:write"],
  "threads.send": ["threads:write"],
  "threads.stop": ["threads:write"],
  "threads.update": ["threads:write"],
  /** For messages the app did not queue itself, also the later permission `queue:write`. */
  "threads.queue.clear": ["threads:write"],
  /** Running one also needs the later permission `commands:run`, and that the node allows it. */
  "commands.run": ["threads:write"],
  "commands.read": ["threads:write"],
  "commands.stop": ["threads:write"],
  "projects.create": ["projects:write"],
  "projects.update": ["projects:write"],
  "requests.read": ["threads:write", "projects:write"],
} as const satisfies Record<string, ReadonlyArray<HubAppPermission>>;
export type HubAppOperation = keyof typeof HUB_APP_OPERATIONS;

const Name = Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(256));
const Title = Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(200));
const Text = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(100_000));
const Cursor = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(1_024));
const Limit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }));
/** Names one change, so a retry after a lost answer never does it twice. */
const RequestId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/u));
/**
 * How a person says it: a project's id, title or folder name; a model's slug or name ("fable
 * 5.2"); an effort level ("high"). The node matches it ignoring case and punctuation, takes the
 * one it fits, and answers `ambiguous` or `not-found` with the choices otherwise.
 */
const Spoken = Name;

/**
 * The speed tier a model runs at. `fast` and `ultrafast` answer sooner and cost more; a model
 * offers them or not ({@link HubAppModelsListResult}).
 */
export const HubAppSpeed = Schema.Literals(["standard", "fast", "ultrafast"]);
export type HubAppSpeed = typeof HubAppSpeed.Type;
/** A tier above `standard`. */
export const HubAppFasterSpeed = Schema.Literals(["fast", "ultrafast"]);
export type HubAppFasterSpeed = typeof HubAppFasterSpeed.Type;

export const HubAppProject = Schema.Struct({
  projectId: ProjectId,
  title: Schema.String,
  /** The last part of its path. */
  folder: Schema.NullOr(Schema.String),
  /** Whether threads can work in their own Git worktree. */
  isRepository: Schema.Boolean,
  defaultModel: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
export type HubAppProject = typeof HubAppProject.Type;

export const HubAppProjectsListInput = Schema.Struct({
  query: Schema.optionalKey(Spoken),
  limit: Schema.optionalKey(Limit),
  cursor: Schema.optionalKey(Cursor),
});
export type HubAppProjectsListInput = typeof HubAppProjectsListInput.Type;
export const HubAppProjectsListResult = Schema.Struct({
  projects: Schema.Array(HubAppProject),
  nextCursor: Schema.NullOr(Schema.String),
});
export type HubAppProjectsListResult = typeof HubAppProjectsListResult.Type;

export const HubAppModelsListInput = Schema.Struct({ query: Schema.optionalKey(Spoken) });
export type HubAppModelsListInput = typeof HubAppModelsListInput.Type;
export const HubAppModelsListResult = Schema.Struct({
  agents: Schema.Array(
    Schema.Struct({
      /** The provider instance: "Claude", "Codex (work)". */
      agent: Schema.String,
      instanceId: Schema.String,
      available: Schema.Boolean,
      models: Schema.Array(
        Schema.Struct({
          model: Schema.String,
          name: Schema.String,
          efforts: Schema.Array(Schema.String),
          defaultEffort: Schema.NullOr(Schema.String),
          /** The faster tiers it offers; absent when it has none, and from an older node. */
          speeds: Schema.optionalKey(Schema.Array(HubAppFasterSpeed)),
        }),
      ),
    }),
  ),
});
export type HubAppModelsListResult = typeof HubAppModelsListResult.Type;

/** `waiting`: it needs its person, to approve something or answer a question in Ryco. */
export const HubAppThreadStatus = Schema.Literals(["idle", "working", "waiting", "failed"]);
export type HubAppThreadStatus = typeof HubAppThreadStatus.Type;

/** Opaque turn or start generation, scoped to the thread. Pass it back unchanged. */
const RunId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._:-]{1,256}$/u));

export const HubAppThread = Schema.Struct({
  /** For a start or send receipt this identifies precisely that operation, also on replay. */
  latestTurnId: Schema.optionalKey(RunId),
  threadId: ThreadId,
  title: Schema.String,
  project: Schema.Struct({ projectId: ProjectId, title: Schema.String }),
  status: HubAppThreadStatus,
  /** What it waits for, in a few words, while `waiting`. */
  waitingFor: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  /** The faster tier its next turn runs at; absent at standard speed, and from an older node. */
  speed: Schema.optionalKey(HubAppFasterSpeed),
  branch: Schema.NullOr(Schema.String),
  archived: Schema.Boolean,
  /** How many messages wait in its queue; absent when none does, and from an older node. */
  queued: Schema.optionalKey(Schema.Int),
  updatedAt: Schema.String,
});
export type HubAppThread = typeof HubAppThread.Type;

export const HubAppThreadsListInput = Schema.Struct({
  project: Schema.optionalKey(Spoken),
  /** `active` (the default): not archived. `working`: only threads that work or wait now. */
  filter: Schema.optionalKey(Schema.Literals(["active", "working", "archived"])),
  limit: Schema.optionalKey(Limit),
  cursor: Schema.optionalKey(Cursor),
});
export type HubAppThreadsListInput = typeof HubAppThreadsListInput.Type;
export const HubAppThreadsListResult = Schema.Struct({
  threads: Schema.Array(HubAppThread),
  nextCursor: Schema.NullOr(Schema.String),
});
export type HubAppThreadsListResult = typeof HubAppThreadsListResult.Type;

export const HubAppMessage = Schema.Struct({
  messageId: Schema.String,
  role: Schema.Literals(["user", "assistant", "system"]),
  text: Schema.String,
  /** `text` is only its beginning. */
  truncated: Schema.Boolean,
  at: Schema.String,
});
export type HubAppMessage = typeof HubAppMessage.Type;

export const HubAppThreadsReadInput = Schema.Struct({
  /** Read just this turn or generation. Older nodes ignore it and omit run from their reply. */
  turnId: Schema.optionalKey(RunId),
  includeReply: Schema.optionalKey(Schema.Boolean),
  threadId: ThreadId,
  messageLimit: Schema.optionalKey(Limit),
  /** Older messages, from an earlier answer's `nextCursor`. */
  cursor: Schema.optionalKey(Cursor),
  /** The most text one message takes; a longer one is cut and says so. Absent: the node's own. */
  maxCharsPerMessage: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: HUB_APP_MESSAGE_TEXT_MAX_CHARS })),
  ),
});
export type HubAppThreadsReadInput = typeof HubAppThreadsReadInput.Type;
export const HubAppThreadRun = Schema.Struct({
  timestamp: Schema.optionalKey(Schema.String),
  turnId: RunId,
  status: Schema.Literals([
    "queued",
    "running",
    "awaiting_input",
    "completed",
    "failed",
    "cancelled",
    "unknown",
  ]),
  /** At most 8,000 characters, only on request, only from this completed turn. */
  reply: Schema.NullOr(HubAppMessage),
});
export type HubAppThreadRun = typeof HubAppThreadRun.Type;
/** Who queued a message. `this-app`: the app that asks. `app`: another one. */
export const HubAppQueuedBy = Schema.Literals(["this-app", "person", "agent", "app", "automation"]);
export type HubAppQueuedBy = typeof HubAppQueuedBy.Type;
export const HubAppQueuedMessage = Schema.Struct({
  messageId: Schema.String,
  text: Schema.String,
  /** `text` is only its beginning. */
  truncated: Schema.Boolean,
  attachments: Schema.Int,
  queuedBy: HubAppQueuedBy,
  /** `sending`: on its way into the running turn. `failed`: it waits for its person in Ryco. */
  state: Schema.Literals(["queued", "sending", "failed"]),
  at: Schema.String,
});
export type HubAppQueuedMessage = typeof HubAppQueuedMessage.Type;
export const HubAppQueue = Schema.Struct({
  /** Why nothing is sent until its person goes on in Ryco, in a few words; `null`: it goes on. */
  heldFor: Schema.NullOr(Schema.String),
  /** In the order they are sent. */
  messages: Schema.Array(HubAppQueuedMessage),
});
export type HubAppQueue = typeof HubAppQueue.Type;
export const HubAppThreadsReadResult = Schema.Struct({
  run: Schema.optionalKey(HubAppThreadRun),
  thread: HubAppThread,
  /**
   * What waits to be sent, on a first page. Absent on any other and from an older node, which does
   * not mean that nothing waits.
   */
  queue: Schema.optionalKey(HubAppQueue),
  /** Oldest first within the page; the first page holds the newest. */
  messages: Schema.Array(HubAppMessage),
  nextCursor: Schema.NullOr(Schema.String),
});
export type HubAppThreadsReadResult = typeof HubAppThreadsReadResult.Type;

export const HubAppThreadsSearchInput = Schema.Struct({
  query: Name,
  project: Schema.optionalKey(Spoken),
  limit: Schema.optionalKey(Limit),
});
export type HubAppThreadsSearchInput = typeof HubAppThreadsSearchInput.Type;
export const HubAppThreadsSearchResult = Schema.Struct({
  matches: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      title: Schema.NullOr(Schema.String),
      snippet: Schema.String,
      at: Schema.String,
    }),
  ),
});
export type HubAppThreadsSearchResult = typeof HubAppThreadsSearchResult.Type;

export const HubAppThreadsWaitInput = Schema.Struct({
  threadIds: Schema.Array(ThreadId).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
  timeoutSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: HUB_APP_WAIT_MAX_SECONDS })),
  ),
  /**
   * An earlier answer's `asOf`: a `lastReply` that did not change since is left out (`null`), so
   * a caller that waits again does not get the same text twice.
   */
  since: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(64))),
});
export type HubAppThreadsWaitInput = typeof HubAppThreadsWaitInput.Type;
/** Answers as soon as one of them stops working, with where each stands and what it said last. */
export const HubAppThreadsWaitResult = Schema.Struct({
  threads: Schema.Array(
    Schema.Struct({ thread: HubAppThread, lastReply: Schema.NullOr(HubAppMessage) }),
  ),
  /** Every one of them still works. */
  timedOut: Schema.Boolean,
  /** This node's time just before it read the replies, for the next wait's `since`. */
  asOf: Schema.optionalKey(Schema.String),
});
export type HubAppThreadsWaitResult = typeof HubAppThreadsWaitResult.Type;

export const HubAppThreadsChangesInput = Schema.Struct({
  threadId: ThreadId,
  /** Only the files and their line counts, without the patch. */
  summary: Schema.optionalKey(Schema.Boolean),
  /**
   * Only these files: a path as `files` lists it, or a folder that ends in `/`. It also reaches
   * files the whole patch has no room for.
   */
  paths: Schema.optionalKey(
    Schema.Array(Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(4_096))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(HUB_APP_CHANGES_PATHS_MAX),
    ),
  ),
});
export type HubAppThreadsChangesInput = typeof HubAppThreadsChangesInput.Type;
export const HubAppThreadsChangesResult = Schema.Struct({
  thread: HubAppThread,
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      additions: Schema.NullOr(Schema.Int),
      deletions: Schema.NullOr(Schema.Int),
    }),
  ),
  /** A unified diff, cut at a line when it is long. */
  patch: Schema.String,
  truncated: Schema.Boolean,
});
export type HubAppThreadsChangesResult = typeof HubAppThreadsChangesResult.Type;

/**
 * What an app can be told of by itself. `thread.finished`: it stopped working. `thread.needs_you`:
 * it waits for its person. `request.decided`: a change that waited for a person went one way or
 * the other.
 */
export const HUB_APP_EVENTS = ["thread.finished", "thread.needs_you", "request.decided"] as const;
export const HubAppEventName = Schema.Literals(HUB_APP_EVENTS);
export type HubAppEventName = typeof HubAppEventName.Type;

const WatchId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/u));
const watchedIds = <S extends Schema.Top>(id: S) =>
  Schema.optionalKey(
    Schema.Array(id).check(Schema.isMinLength(1), Schema.isMaxLength(HUB_APP_WATCHED_IDS_MAX)),
  );

/**
 * One subscription, on one node. It names threads, a project or requests, exactly one of them.
 *
 * The node keeps nothing between two waits: the cursor holds where each thread stood. Without one,
 * named threads and requests answer at once if there is something to tell, so nothing that happened
 * between starting a thread and watching it is missed; a project tells what happens from now on.
 */
export const HubAppWatch = Schema.Struct({
  /** The caller's own name for it, given back with its answer. */
  watchId: WatchId,
  threadIds: watchedIds(ThreadId),
  /** Every thread of the project, also ones that start later. */
  project: Schema.optionalKey(Spoken),
  /** The app's own changes, by their request ids. */
  requestIds: watchedIds(RequestId),
  /** Only these. Absent: all that fit what it watches. */
  events: Schema.optionalKey(
    Schema.Array(HubAppEventName).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(HUB_APP_EVENTS.length),
    ),
  ),
  /** The last answer's cursor; absent or `null`: from now. */
  cursor: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(HUB_APP_WATCH_CURSOR_MAX_CHARS))),
  ),
});
export type HubAppWatch = typeof HubAppWatch.Type;

/** `unknown`: it stopped, and nothing says how. */
export const HubAppFinishedAs = Schema.Literals(["completed", "failed", "stopped", "unknown"]);
export type HubAppFinishedAs = typeof HubAppFinishedAs.Type;

/** What happened, never what was said: an app that wants to know more reads the thread. */
export const HubAppEvent = Schema.Struct({
  /** The same whenever this event is told again. */
  eventId: Schema.String.check(Schema.isPattern(/^evt_[A-Za-z0-9_-]{22}$/u)),
  event: HubAppEventName,
  at: Schema.String,
  /** As it stands now. For a request, the thread it made or changed. */
  thread: Schema.NullOr(HubAppThread),
  finishedAs: Schema.optionalKey(HubAppFinishedAs),
  request: Schema.optionalKey(
    Schema.Struct({
      requestId: RequestId,
      state: Schema.Literals(["done", "refused", "failed"]),
      message: Schema.String,
    }),
  ),
});
export type HubAppEvent = typeof HubAppEvent.Type;

/**
 * Holds until something happened in one of the watches. The Hub sends one of these per app and node,
 * with every watch the app has there, and again with the new cursors as soon as it is answered.
 */
export const HubAppEventsWaitInput = Schema.Struct({
  watches: Schema.Array(HubAppWatch).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(HUB_APP_WATCHES_MAX),
  ),
  timeoutSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: HUB_APP_WAIT_MAX_SECONDS })),
  ),
});
export type HubAppEventsWaitInput = typeof HubAppEventsWaitInput.Type;
export const HubAppWatchAnswer = Schema.Struct({
  watchId: WatchId,
  /** Oldest first. */
  events: Schema.Array(HubAppEvent),
  /** For the next wait, also when nothing happened. */
  cursor: Schema.String,
  /** Something may be missing: the cursor could not be read, or too much happened at once. */
  truncated: Schema.Boolean,
});
export type HubAppWatchAnswer = typeof HubAppWatchAnswer.Type;
/** A watch that is over: the app may not see it, or it does not exist. Waiting again is of no use. */
export const HubAppWatchEnded = Schema.Struct({
  watchId: WatchId,
  error: Schema.Struct({
    code: HubAppCallErrorCode,
    message: Schema.String.check(Schema.isMaxLength(1_000)),
  }),
});
export const HubAppEventsWaitResult = Schema.Struct({
  /** One for each watch asked about, in that order. */
  watches: Schema.Array(Schema.Union([HubAppWatchAnswer, HubAppWatchEnded])),
});
export type HubAppEventsWaitResult = typeof HubAppEventsWaitResult.Type;

/**
 * How a change went. `waiting`: a person has to approve it in Ryco on the device first; ask again
 * with `requests.read`. `refused`: they declined it, or it ran out of time.
 */
export const HubAppRequestState = Schema.Literals(["done", "waiting", "refused", "failed"]);
export type HubAppRequestState = typeof HubAppRequestState.Type;

export const HubAppRequest = Schema.Struct({
  requestId: RequestId,
  state: HubAppRequestState,
  /** What happened, in a sentence. */
  message: Schema.String,
  /** The thread it made or changed, once it did. */
  thread: Schema.NullOr(HubAppThread),
  project: Schema.NullOr(HubAppProject),
  /** `threads.send`: the messages sent before this one, while it waits in the queue. */
  ahead: Schema.optionalKey(Schema.Int),
  /** `threads.queue.clear`: the messages it took out. */
  removedMessageIds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type HubAppRequest = typeof HubAppRequest.Type;

export const HubAppThreadsStartInput = Schema.Struct({
  requestId: RequestId,
  project: Spoken,
  prompt: Text,
  title: Schema.optionalKey(Title),
  /** Absent: the project's default model, then the device's. */
  model: Schema.optionalKey(Spoken),
  /** Which agent runs it when several offer the model: a provider instance's name or id. */
  agent: Schema.optionalKey(Spoken),
  effort: Schema.optionalKey(Spoken),
  /** Absent: what the project's default has when its model is the one used, else standard. */
  speed: Schema.optionalKey(HubAppSpeed),
  /** Absent: a new worktree in a Git repository, the project's own folder otherwise. */
  workspace: Schema.optionalKey(Schema.Literals(["worktree", "local"])),
  /** The branch a new worktree starts from; the project's current one when absent. */
  baseBranch: Schema.optionalKey(Name),
  /** Absent: the most the connection and the node allow. */
  runtimeMode: Schema.optionalKey(RuntimeMode),
});
export type HubAppThreadsStartInput = typeof HubAppThreadsStartInput.Type;

export const HubAppThreadsSendInput = Schema.Struct({
  requestId: RequestId,
  threadId: ThreadId,
  message: Text,
  /** `queue` (the default): after what it does now. `steer`: into the turn that runs. */
  delivery: Schema.optionalKey(Schema.Literals(["queue", "steer"])),
});
export type HubAppThreadsSendInput = typeof HubAppThreadsSendInput.Type;

export const HubAppThreadsStopInput = Schema.Struct({ requestId: RequestId, threadId: ThreadId });
export type HubAppThreadsStopInput = typeof HubAppThreadsStopInput.Type;

export const HubAppThreadsUpdateInput = Schema.Struct({
  requestId: RequestId,
  threadId: ThreadId,
  title: Schema.optionalKey(Title),
  archived: Schema.optionalKey(Schema.Boolean),
  model: Schema.optionalKey(Spoken),
  effort: Schema.optionalKey(Spoken),
  /** Absent: kept while the model stays the same. */
  speed: Schema.optionalKey(HubAppSpeed),
});
export type HubAppThreadsUpdateInput = typeof HubAppThreadsUpdateInput.Type;

export const HubAppThreadsQueueClearInput = Schema.Struct({
  requestId: RequestId,
  threadId: ThreadId,
  /** `own` (the default): what this app queued. `everyone`: anything that waits. */
  scope: Schema.optionalKey(Schema.Literals(["own", "everyone"])),
  /** Only these, as `threads.read` names them. Absent: all within the scope. */
  messageIds: Schema.optionalKey(
    Schema.Array(MessageId).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(HUB_APP_QUEUED_MESSAGES_MAX),
    ),
  ),
});
export type HubAppThreadsQueueClearInput = typeof HubAppThreadsQueueClearInput.Type;

/** The most text of a command's output in one answer. */
export const HUB_APP_COMMAND_OUTPUT_MAX_CHARS = 60_000;
const CommandOutput = {
  /** Wait this long for its end. */
  timeoutSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: HUB_APP_WAIT_MAX_SECONDS })),
  ),
  /** The output from this line on (1 is the first); absent: its end. */
  fromLine: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  maxChars: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: HUB_APP_COMMAND_OUTPUT_MAX_CHARS })),
  ),
};
export const HubAppCommandsRunInput = Schema.Struct({
  requestId: RequestId,
  /** It runs in this thread's folder, in a terminal the thread shows. */
  threadId: ThreadId,
  command: HubAppCommandLine,
  ...CommandOutput,
});
export type HubAppCommandsRunInput = typeof HubAppCommandsRunInput.Type;
/** `requestId` is the one the command was run with, here and in `commands.stop`. */
export const HubAppCommandsReadInput = Schema.Struct({ requestId: RequestId, ...CommandOutput });
export type HubAppCommandsReadInput = typeof HubAppCommandsReadInput.Type;
export const HubAppCommandsStopInput = Schema.Struct({ requestId: RequestId });
export type HubAppCommandsStopInput = typeof HubAppCommandsStopInput.Type;

/**
 * `waiting`: a person has to approve it first. `running`: it goes on, whoever asks. `done`: it ended,
 * with any exit code. `refused`: it did not run. `failed`: it could not start, or a restart of Ryco cut
 * it off; `message` says which. `lost`: it ran, and how it ended or what it printed is not known any
 * more. None of them runs it again.
 */
export const HubAppCommandState = Schema.Literals([
  "waiting",
  "running",
  "done",
  "refused",
  "failed",
  "lost",
]);
export type HubAppCommandState = typeof HubAppCommandState.Type;
export const HubAppCommand = Schema.Struct({
  requestId: RequestId,
  state: HubAppCommandState,
  message: Schema.String,
  thread: Schema.NullOr(HubAppThread),
  /** Once `done`; `null` when it ended without one, as by a signal. */
  exitCode: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  /** What it stopped for while `running`. A person types it in Ryco; no app can. */
  waitsFor: Schema.optionalKey(Schema.Literals(["password", "input"])),
  output: Schema.optionalKey(
    Schema.Struct({
      text: Schema.String,
      /** Which lines `text` is, of how many; both 0 without output. */
      firstLine: Schema.Int,
      lastLine: Schema.Int,
      totalLines: Schema.Int,
      /** Its beginning is gone: it printed more than the terminal keeps. */
      startLost: Schema.Boolean,
    }),
  ),
});
export type HubAppCommand = typeof HubAppCommand.Type;

export const HubAppProjectsCreateInput = Schema.Struct({
  requestId: RequestId,
  /** An existing folder on the device, `~` allowed. A person always approves it there. */
  path: Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(4_096)),
  title: Schema.optionalKey(Title),
});
export type HubAppProjectsCreateInput = typeof HubAppProjectsCreateInput.Type;

export const HubAppProjectsUpdateInput = Schema.Struct({
  requestId: RequestId,
  project: Spoken,
  title: Schema.optionalKey(Title),
  defaultModel: Schema.optionalKey(Spoken),
  defaultEffort: Schema.optionalKey(Spoken),
  /** `standard` or `fast`: a default never holds `ultrafast`, and the node refuses it. */
  defaultSpeed: Schema.optionalKey(HubAppSpeed),
});
export type HubAppProjectsUpdateInput = typeof HubAppProjectsUpdateInput.Type;

/** `threads.start|send|stop|update|queue.clear`, `projects.create|update` and this all answer `HubAppRequest`. */
export const HubAppRequestsReadInput = Schema.Struct({
  requestId: RequestId,
  /** Wait this long for a person to decide. */
  timeoutSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: HUB_APP_WAIT_MAX_SECONDS })),
  ),
});
export type HubAppRequestsReadInput = typeof HubAppRequestsReadInput.Type;

export const HUB_APP_OPERATION_INPUTS = {
  "projects.list": HubAppProjectsListInput,
  "models.list": HubAppModelsListInput,
  "threads.list": HubAppThreadsListInput,
  "threads.read": HubAppThreadsReadInput,
  "threads.search": HubAppThreadsSearchInput,
  "threads.wait": HubAppThreadsWaitInput,
  "threads.changes": HubAppThreadsChangesInput,
  "events.wait": HubAppEventsWaitInput,
  "threads.start": HubAppThreadsStartInput,
  "threads.send": HubAppThreadsSendInput,
  "threads.stop": HubAppThreadsStopInput,
  "threads.update": HubAppThreadsUpdateInput,
  "threads.queue.clear": HubAppThreadsQueueClearInput,
  "commands.run": HubAppCommandsRunInput,
  "commands.read": HubAppCommandsReadInput,
  "commands.stop": HubAppCommandsStopInput,
  "projects.create": HubAppProjectsCreateInput,
  "projects.update": HubAppProjectsUpdateInput,
  "requests.read": HubAppRequestsReadInput,
} as const satisfies Record<HubAppOperation, unknown>;

export const HUB_APP_OPERATION_RESULTS = {
  "projects.list": HubAppProjectsListResult,
  "models.list": HubAppModelsListResult,
  "threads.list": HubAppThreadsListResult,
  "threads.read": HubAppThreadsReadResult,
  "threads.search": HubAppThreadsSearchResult,
  "threads.wait": HubAppThreadsWaitResult,
  "threads.changes": HubAppThreadsChangesResult,
  "events.wait": HubAppEventsWaitResult,
  "threads.start": HubAppRequest,
  "threads.send": HubAppRequest,
  "threads.stop": HubAppRequest,
  "threads.update": HubAppRequest,
  "threads.queue.clear": HubAppRequest,
  "commands.run": HubAppCommand,
  "commands.read": HubAppCommand,
  "commands.stop": HubAppCommand,
  "projects.create": HubAppRequest,
  "projects.update": HubAppRequest,
  "requests.read": HubAppRequest,
} as const satisfies Record<HubAppOperation, unknown>;
