import type {
  GitActionProgressEvent,
  GitResumeStackedActionInput,
  GitRunStackedActionInput,
  GitRunStackedActionOptions,
  GitRunStackedActionResult,
  VcsStatusResult,
  VcsStatusStreamEvent,
  WorktreeSetupSnapshot,
  LocalApi,
  OpinionatedPluginCheckInput,
  OpinionatedPluginInstallInput,
  ProjectFileChangeEvent,
  ThreadLocalServerList,
  ProviderSignInWireEvent,
  ServerSettingsPatch,
  TerminalRef,
  TerminalWireEvent,
} from "@ryco/contracts";
import { AGENT_CONTROL_WS_METHODS } from "@ryco/contracts/agent-control-constants";
import { isUnknownUnionMember } from "@ryco/contracts/base-schemas";
import {
  CONTEXT_HANDOFF_WS_METHODS,
  ORCHESTRATION_WS_METHODS,
  type OrchestrationShellSubscriptionItem,
  type OrchestrationThreadHistoryRecoveryMode,
  type OrchestrationThreadStreamItem,
  type OrchestrationThreadWindowStreamItem,
} from "@ryco/contracts/orchestration";
import { NODE_BROWSER_WS_METHODS } from "@ryco/contracts/node-browser";
import type { NODE_LINK_WS_METHODS } from "@ryco/contracts/node-links";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { DEFAULT_TERMINAL_ID } from "@ryco/contracts/terminal";
import {
  assertUsageContractVersion,
  isUsageContractRejection,
  UsageContractMismatchError,
} from "../usage/compatibility.ts";
import { applyGitStatusStreamEvent } from "@ryco/shared/git";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type { WsApplicationRpcGroup } from "@ryco/contracts/node-rpc";
import {
  AGENT_CONTROL_RPC_GROUP,
  NODE_SETTINGS_RPC_GROUP,
  WORK_TRACKING_RPC_GROUP,
  MCP_APP_RPC_GROUP,
  NODE_LINKS_RPC_GROUP,
} from "./domainRpcGroups.ts";
import { lazyRpcGroupView, type RpcGroupClient } from "./lazyRpcGroup.ts";
import { readClientVisibility, subscribeClientVisibility } from "./clientVisibility.ts";
import { createTerminalOutputScope } from "./terminalOutputScope.ts";
import { type SubscriptionFailureKind, WsTransport } from "./wsTransport.ts";
import type { DeviceRpcClient } from "./deviceRpcClient.ts";
import type { GuestShareRpcMethods } from "./guestShareRpcClient.ts";
import type { ProjectCopyRpcMethods } from "./projectCopyRpcClient.ts";
import type {
  NodeBrowserFrameRequest,
  NodeBrowserFrameSource,
  NodeBrowserFrameSourceHandlers,
} from "../connection/nodeBrowserFrameSource.ts";
import { createShellSnapshotAssembler } from "./shellSnapshotAssembly.ts";
import {
  providerCatalogCache,
  restoreSnapshotCatalogs,
  type ProviderCatalog,
} from "./providerCatalogCache.ts";
import {
  type ConfigSectionValue,
  configSectionCache,
  restoreSnapshotSections,
} from "./configSectionCache.ts";

/**
 * Every method the node serves, whichever group carries it: the core group's
 * calls go through the connection's own client, a domain group's through the
 * client its first call builds (`domainRpcGroups.ts`).
 */
type NodeRpcClient = RpcGroupClient<typeof WsApplicationRpcGroup>;
type RpcTag = keyof NodeRpcClient & string;
type RpcMethod<TTag extends RpcTag> = NodeRpcClient[TTag];
type RpcInput<TTag extends RpcTag> = Parameters<RpcMethod<TTag>>[0];

interface StreamSubscriptionOptions {
  readonly onResubscribe?: () => void;
  /** The subscription stopped for good; see the transport's `SubscribeOptions`. */
  readonly onError?: (kind?: SubscriptionFailureKind) => void;
  readonly classifyFailure?: (error: unknown) => SubscriptionFailureKind;
}

/**
 * Options for a stream the server can resume instead of resending a snapshot.
 * `resumeFromSequence` is read at every (re)subscription: the last sequence the
 * caller applied, or `null` to ask for a snapshot.
 */
export interface ResumableSubscriptionOptions extends StreamSubscriptionOptions {
  readonly resumeFromSequence?: () => number | null;
}
export interface ShellSubscriptionOptions extends ResumableSubscriptionOptions {
  /**
   * Ask for archived threads as stubs (`snapshot.archivedThreadStubs`). Only
   * for a listener whose store keeps stubs; older servers ignore it.
   */
  readonly archivedThreads?: "stub";
}

/**
 * Options for a thread subscription; see `OrchestrationThreadHistoryRecoveryMode`.
 * Its resume point may be a promise: the request then waits for it, read again
 * at every (re)subscription. A connection whose resume must wait for its session
 * to accept a fresh thread list (a Hub relay) answers that way; `signal` aborts
 * when the attempt is given up, and the promise must not reject.
 */
export interface ThreadSubscriptionOptions extends Omit<
  ResumableSubscriptionOptions,
  "resumeFromSequence"
> {
  readonly resumeFromSequence?: (signal: AbortSignal) => number | null | PromiseLike<number | null>;
  /** Read at every (re)subscription: whether an open view needs the thread now. */
  readonly historyRecovery?: () => OrchestrationThreadHistoryRecoveryMode;
}

/** What a reduced status snapshot does not say on its own. */
export interface VcsStatusStreamMeta {
  /**
   * The stream has delivered the remote half (upstream, ahead / behind, change
   * request). Until then those fields hold placeholders, not real values.
   */
  readonly remoteKnown: boolean;
}

/**
 * The linked-node method names, spelled here so boot never loads their schemas'
 * module (`@ryco/contracts/node-links`); `satisfies` keeps them in step.
 */
const NODE_LINK_METHODS = {
  list: "nodeLinks.list",
  prepareOutbound: "nodeLinks.prepareOutbound",
  prepareInbound: "nodeLinks.prepareInbound",
  addOutbound: "nodeLinks.addOutbound",
  updateOutbound: "nodeLinks.updateOutbound",
  remove: "nodeLinks.remove",
} as const satisfies typeof NODE_LINK_WS_METHODS;

const resumePointInput = (resumeFromSequence: number | null) =>
  resumeFromSequence !== null && resumeFromSequence > 0 ? { resumeFromSequence } : {};

const resumeInput = (options: ResumableSubscriptionOptions | undefined) =>
  resumePointInput(options?.resumeFromSequence?.() ?? null);

const isPromiseLike = <A>(value: A | PromiseLike<A>): value is PromiseLike<A> =>
  typeof value === "object" && value !== null && "then" in value;

/**
 * Opens a thread stream once its resume point is known: at once for a plain
 * value, after the promise settles otherwise. The history mode is read when
 * the request goes out.
 */
const threadSubscriptionStream = <A>(
  options: ThreadSubscriptionOptions | undefined,
  open: (input: {
    readonly resumeFromSequence?: number;
    readonly historyRecovery?: OrchestrationThreadHistoryRecoveryMode;
  }) => Stream.Stream<A, Error, never>,
): Stream.Stream<A, Error, never> => {
  const openFrom = (resumeFromSequence: number | null) => {
    const historyRecovery = options?.historyRecovery?.();
    return open({
      ...resumePointInput(resumeFromSequence),
      ...(historyRecovery === undefined ? {} : { historyRecovery }),
    });
  };
  const resumeFromSequence = options?.resumeFromSequence;
  if (resumeFromSequence === undefined) return openFrom(null);
  // A stream attempt that is given up interrupts the wait; the signal tells
  // the caller to stop waiting too.
  const controller = new AbortController();
  const point = resumeFromSequence(controller.signal);
  if (!isPromiseLike(point)) return openFrom(point);
  return Stream.unwrap(
    Effect.promise((signal) => {
      signal.addEventListener("abort", () => controller.abort(), { once: true });
      return point;
    }).pipe(Effect.map(openFrom)),
  );
};

const transportSubscribeOptions = (
  options: StreamSubscriptionOptions | undefined,
  tag: string,
) => ({
  ...(options?.onResubscribe === undefined ? {} : { onResubscribe: options.onResubscribe }),
  ...(options?.onError === undefined ? {} : { onError: options.onError }),
  ...(options?.classifyFailure === undefined ? {} : { classifyFailure: options.classifyFailure }),
  tag,
});

type RpcUnaryMethod<TTag extends RpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Effect.Effect<infer TSuccess, any, any>
    ? (input: RpcInput<TTag>) => Promise<TSuccess>
    : never;

type RpcUnaryNoArgMethod<TTag extends RpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Effect.Effect<infer TSuccess, any, any>
    ? () => Promise<TSuccess>
    : never;

type RpcStreamMethod<TTag extends RpcTag> =
  RpcMethod<TTag> extends (input: any, options?: any) => Stream.Stream<infer TEvent, any, any>
    ? (listener: (event: TEvent) => void, options?: StreamSubscriptionOptions) => () => void
    : never;

interface GitStackedActionProgressOptions {
  readonly onProgress?: (event: GitActionProgressEvent) => void;
}

/**
 * Follows one stacked-action stream to its result. The node reports the result
 * with `action_finished`; once it has, a failure after it (bookkeeping on an
 * older node, or a dropped connection) does not undo the action, so the result
 * stands. Without one, the stream's failure is the outcome. The result is kept
 * before the caller's progress handler runs, so a handler that throws cannot
 * lose it.
 */
async function collectStackedActionResult(
  follow: (listener: (event: GitActionProgressEvent) => void) => Promise<void>,
  options: GitStackedActionProgressOptions | undefined,
): Promise<GitRunStackedActionResult> {
  let result: GitRunStackedActionResult | null = null;
  try {
    await follow((event) => {
      if (event.kind === "action_finished") result = event.result;
      options?.onProgress?.(event);
    });
  } catch (error) {
    if (result) return result;
    throw error;
  }
  if (result) return result;
  throw new Error("Git action stream completed without a final result.");
}

export interface WsRpcClient {
  readonly dispose: () => Promise<void>;
  readonly reconnect: () => Promise<void>;
  /** Whether the server answered a heartbeat within `maxAgeMs` (15 s by default). */
  readonly isHeartbeatFresh: (maxAgeMs?: number) => boolean;
  /** Whether a socket opened at or after `sinceMs`: the connection has reconnected since. */
  readonly hasReopenedSince?: (sinceMs: number) => boolean;
  readonly device?: DeviceRpcClient;
  readonly terminal: {
    readonly open: RpcUnaryMethod<typeof WS_METHODS.terminalOpen>;
    readonly write: RpcUnaryMethod<typeof WS_METHODS.terminalWrite>;
    readonly resize: RpcUnaryMethod<typeof WS_METHODS.terminalResize>;
    readonly clear: RpcUnaryMethod<typeof WS_METHODS.terminalClear>;
    readonly restart: RpcUnaryMethod<typeof WS_METHODS.terminalRestart>;
    readonly close: RpcUnaryMethod<typeof WS_METHODS.terminalClose>;
    readonly onEvent: (
      listener: (event: TerminalWireEvent) => void,
      options?: StreamSubscriptionOptions,
    ) => () => void;
    /**
     * Shows `ref` on this connection until the returned release: `open` then attaches its output
     * before the snapshot, and a node that scopes output keeps sending it. Without a hold a
     * scoping node sends only the terminal's metadata.
     */
    readonly attachOutput: (ref: TerminalRef) => () => void;
    /**
     * Whether output of terminals nobody held may have stayed away: the node acknowledged scoped
     * output on this or an earlier connection to the environment.
     */
    readonly isOutputScoped: () => boolean;
  };
  readonly projects: {
    readonly listEntries: RpcUnaryMethod<typeof WS_METHODS.projectsListEntries>;
    readonly readFile: RpcUnaryMethod<typeof WS_METHODS.projectsReadFile>;
    readonly readIcon: RpcUnaryMethod<typeof WS_METHODS.projectsReadIcon>;
    readonly readFileBinary: RpcUnaryMethod<typeof WS_METHODS.projectsReadFileBinary>;
    readonly readFileChunk: RpcUnaryMethod<typeof WS_METHODS.projectsReadFileChunk>;
    /** Aborting `signal` withdraws the request; the node stops searching. */
    readonly searchEntries: (
      input: RpcInput<typeof WS_METHODS.projectsSearchEntries>,
      options?: { readonly signal?: AbortSignal | undefined },
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.projectsSearchEntries>>;
    /** Aborting `signal` withdraws the request; the node stops searching. */
    readonly searchContent: (
      input: RpcInput<typeof WS_METHODS.projectsSearchContent>,
      options?: { readonly signal?: AbortSignal | undefined },
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.projectsSearchContent>>;
    readonly writeFile: RpcUnaryMethod<typeof WS_METHODS.projectsWriteFile>;
    /** Only for nodes that advertise `projectFileWatch`; `watchProjectFile` shares and retries it. */
    readonly subscribeFileChanges: (
      input: RpcInput<typeof WS_METHODS.projectsSubscribeFileChanges>,
      listener: (event: ProjectFileChangeEvent) => void,
      options?: StreamSubscriptionOptions,
    ) => () => void;
    readonly stageFileReference: RpcUnaryMethod<typeof WS_METHODS.projectsStageFileReference>;
    readonly initializeGit: RpcUnaryMethod<typeof WS_METHODS.projectsInitializeGit>;
    readonly promoteChatPreview: RpcUnaryMethod<typeof WS_METHODS.projectsPromoteChatPreview>;
    readonly promoteChat: RpcUnaryMethod<typeof WS_METHODS.projectsPromoteChat>;
    readonly deleteChatFolder: RpcUnaryMethod<typeof WS_METHODS.projectsDeleteChatFolder>;
    // Cross-node project copy; nodes advertise them with `capabilities.projectCopy`. Their
    // RPC client and schemas load with the first call (`createProjectCopyRpcMethods`).
    readonly pathHints: ProjectCopyRpcMethods["pathHints"];
    readonly previewDestination: ProjectCopyRpcMethods["previewDestination"];
    readonly checkRemoteAccess: ProjectCopyRpcMethods["checkRemoteAccess"];
    readonly exportInspect: ProjectCopyRpcMethods["exportInspect"];
    readonly exportStart: ProjectCopyRpcMethods["exportStart"];
    readonly exportReadChunk: ProjectCopyRpcMethods["exportReadChunk"];
    readonly exportDispose: ProjectCopyRpcMethods["exportDispose"];
    readonly transferBegin: ProjectCopyRpcMethods["transferBegin"];
    readonly transferAppend: ProjectCopyRpcMethods["transferAppend"];
    readonly transferCommit: ProjectCopyRpcMethods["transferCommit"];
    readonly transferAbort: ProjectCopyRpcMethods["transferAbort"];
    readonly importStart: ProjectCopyRpcMethods["importStart"];
    readonly subscribeImport: ProjectCopyRpcMethods["subscribeImport"];
    readonly cancelImport: ProjectCopyRpcMethods["cancelImport"];
    readonly listImports: ProjectCopyRpcMethods["listImports"];
    readonly discardImport: ProjectCopyRpcMethods["discardImport"];
  };
  readonly sessionImport: {
    readonly sources: RpcUnaryMethod<typeof WS_METHODS.sessionImportSources>;
    readonly reconcile: RpcUnaryMethod<typeof WS_METHODS.sessionImportReconcile>;
    readonly adopt: RpcUnaryMethod<typeof WS_METHODS.sessionImportAdopt>;
    readonly discover: RpcUnaryMethod<typeof WS_METHODS.sessionImportDiscover>;
    readonly run: RpcUnaryMethod<typeof WS_METHODS.sessionImportRun>;
  };
  readonly filesystem: {
    readonly browse: RpcUnaryMethod<typeof WS_METHODS.filesystemBrowse>;
    /** Cross-node project copy, loaded like the `projects` copy calls. */
    readonly searchDirectories: ProjectCopyRpcMethods["searchDirectories"];
  };
  readonly sourceControl: {
    readonly lookupRepository: RpcUnaryMethod<typeof WS_METHODS.sourceControlLookupRepository>;
    readonly searchRepositories: RpcUnaryMethod<typeof WS_METHODS.sourceControlSearchRepositories>;
    readonly cloneRepository: RpcUnaryMethod<typeof WS_METHODS.sourceControlCloneRepository>;
    readonly publishRepository: RpcUnaryMethod<typeof WS_METHODS.sourceControlPublishRepository>;
    readonly getGitHubProjectBoard: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlGetGitHubProjectBoard
    >;
    readonly listIssues: RpcUnaryMethod<typeof WS_METHODS.sourceControlListIssues>;
    readonly getIssue: RpcUnaryMethod<typeof WS_METHODS.sourceControlGetIssue>;
    readonly searchIssues: RpcUnaryMethod<typeof WS_METHODS.sourceControlSearchIssues>;
    readonly listChangeRequests: RpcUnaryMethod<typeof WS_METHODS.sourceControlListChangeRequests>;
    readonly listInvolvedChangeRequests: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlListInvolvedChangeRequests
    >;
    readonly searchChangeRequests: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlSearchChangeRequests
    >;
    readonly getChangeRequestDetail: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlGetChangeRequestDetail
    >;
    readonly getChangeRequestFilesViewed: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlGetChangeRequestFilesViewed
    >;
    readonly setChangeRequestFileViewed: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlSetChangeRequestFileViewed
    >;
    readonly getChangeRequestDiff: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlGetChangeRequestDiff
    >;
    readonly mergeChangeRequest: RpcUnaryMethod<typeof WS_METHODS.sourceControlMergeChangeRequest>;
    readonly createIssue: RpcUnaryMethod<typeof WS_METHODS.sourceControlCreateIssue>;
    readonly addIssueComment: RpcUnaryMethod<typeof WS_METHODS.sourceControlAddIssueComment>;
    readonly addIssueCommentReaction: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlAddIssueCommentReaction
    >;
    readonly addChangeRequestComment: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlAddChangeRequestComment
    >;
    readonly addChangeRequestCommentReaction: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlAddChangeRequestCommentReaction
    >;
    readonly listIssueLabels: RpcUnaryMethod<typeof WS_METHODS.sourceControlListIssueLabels>;
    readonly listIssueAssignees: RpcUnaryMethod<typeof WS_METHODS.sourceControlListIssueAssignees>;
    readonly listWorkflowRuns: RpcUnaryMethod<typeof WS_METHODS.sourceControlListWorkflowRuns>;
    readonly getWorkflowRunJobs: RpcUnaryMethod<typeof WS_METHODS.sourceControlGetWorkflowRunJobs>;
    readonly getWorkflowJobLog: RpcUnaryMethod<typeof WS_METHODS.sourceControlGetWorkflowJobLog>;
    readonly rerunWorkflow: RpcUnaryMethod<typeof WS_METHODS.sourceControlRerunWorkflow>;
    readonly getChangeRequestActivity: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlGetChangeRequestActivity
    >;
    readonly getChangeRequestFileContents: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlGetChangeRequestFileContents
    >;
    readonly submitChangeRequestReview: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlSubmitChangeRequestReview
    >;
    readonly transferReviewDraft: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlTransferReviewDraft
    >;
    readonly replyToReviewThread: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlReplyToReviewThread
    >;
    readonly setReviewThreadResolved: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlSetReviewThreadResolved
    >;
    readonly updateChangeRequestComment: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlUpdateChangeRequestComment
    >;
    readonly updateChangeRequest: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlUpdateChangeRequest
    >;
    readonly createChangeRequest: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlCreateChangeRequest
    >;
    readonly listChangeRequestTemplates: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlListChangeRequestTemplates
    >;
    readonly linkWorktreePullRequest: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlLinkWorktreePullRequest
    >;
    readonly dismissWorktreePullRequest: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlDismissWorktreePullRequest
    >;
    readonly setPullRequestWatch: RpcUnaryMethod<
      typeof WS_METHODS.sourceControlSetPullRequestWatch
    >;
  };
  readonly textGeneration: {
    readonly askSideQuestion: RpcUnaryMethod<typeof WS_METHODS.textGenerationAskSideQuestion>;
    readonly cancelSideQuestion: RpcUnaryMethod<typeof WS_METHODS.textGenerationCancelSideQuestion>;
    readonly generateIssueContent: RpcUnaryMethod<
      typeof WS_METHODS.textGenerationGenerateIssueContent
    >;
    readonly generateBranchName: RpcUnaryMethod<typeof WS_METHODS.textGenerationGenerateBranchName>;
  };
  readonly voice: {
    readonly getStatus: RpcUnaryMethod<typeof WS_METHODS.voiceGetStatus>;
    readonly uploadChunk: RpcUnaryMethod<typeof WS_METHODS.voiceUploadChunk>;
    readonly transcribe: RpcUnaryMethod<typeof WS_METHODS.voiceTranscribe>;
    readonly cancelUpload: RpcUnaryMethod<typeof WS_METHODS.voiceCancelUpload>;
  };
  readonly atlassian: {
    readonly listConnections: RpcUnaryNoArgMethod<typeof WS_METHODS.atlassianListConnections>;
    readonly startOAuth: RpcUnaryMethod<typeof WS_METHODS.atlassianStartOAuth>;
    readonly disconnect: RpcUnaryMethod<typeof WS_METHODS.atlassianDisconnect>;
    readonly refresh: RpcUnaryMethod<typeof WS_METHODS.atlassianRefresh>;
    readonly listResources: RpcUnaryMethod<typeof WS_METHODS.atlassianListResources>;
    readonly getProjectLink: RpcUnaryMethod<typeof WS_METHODS.atlassianGetProjectLink>;
    readonly saveProjectLink: RpcUnaryMethod<typeof WS_METHODS.atlassianSaveProjectLink>;
    readonly saveManualBitbucketToken: RpcUnaryMethod<
      typeof WS_METHODS.atlassianSaveManualBitbucketToken
    >;
    readonly saveManualJiraToken: RpcUnaryMethod<typeof WS_METHODS.atlassianSaveManualJiraToken>;
  };
  readonly workItems: {
    readonly listProjects: RpcUnaryMethod<typeof WS_METHODS.workItemsListProjects>;
    readonly list: RpcUnaryMethod<typeof WS_METHODS.workItemsList>;
    readonly search: RpcUnaryMethod<typeof WS_METHODS.workItemsSearch>;
    readonly get: RpcUnaryMethod<typeof WS_METHODS.workItemsGet>;
    readonly addComment: RpcUnaryMethod<typeof WS_METHODS.workItemsAddComment>;
    readonly editComment: RpcUnaryMethod<typeof WS_METHODS.workItemsEditComment>;
    readonly update: RpcUnaryMethod<typeof WS_METHODS.workItemsUpdate>;
    readonly listTransitions: RpcUnaryMethod<typeof WS_METHODS.workItemsListTransitions>;
    readonly transition: RpcUnaryMethod<typeof WS_METHODS.workItemsTransition>;
  };
  /** Every tracker a project has (its repository host, Jira, Linear), as one list. */
  readonly issues: {
    readonly subscribeChanges: (
      input: RpcInput<typeof WS_METHODS.issuesSubscribeChanges>,
      ...args: Parameters<RpcStreamMethod<typeof WS_METHODS.issuesSubscribeChanges>>
    ) => () => void;
    readonly list: RpcUnaryMethod<typeof WS_METHODS.issuesList>;
    readonly get: RpcUnaryMethod<typeof WS_METHODS.issuesGet>;
    readonly addComment: RpcUnaryMethod<typeof WS_METHODS.issuesAddComment>;
  };
  /** An MCP app's own requests of its server (docs/mcp-apps.md). */
  readonly mcpApp: {
    /** Aborting `signal` withdraws the request; the node cancels the call after a short grace. */
    readonly call: (
      input: RpcInput<typeof WS_METHODS.mcpAppCall>,
      options?: { readonly signal?: AbortSignal | undefined },
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.mcpAppCall>>;
    readonly cancel: RpcUnaryMethod<typeof WS_METHODS.mcpAppCancel>;
  };
  /**
   * Linked nodes (`@ryco/contracts/node-links`), owner calls on nodes advertising
   * `capabilities.nodeLinks`. Their schemas load with the first call.
   */
  readonly nodeLinks: {
    readonly list: RpcUnaryNoArgMethod<typeof NODE_LINK_WS_METHODS.list>;
    readonly prepareOutbound: RpcUnaryMethod<typeof NODE_LINK_WS_METHODS.prepareOutbound>;
    readonly prepareInbound: RpcUnaryMethod<typeof NODE_LINK_WS_METHODS.prepareInbound>;
    readonly addOutbound: RpcUnaryMethod<typeof NODE_LINK_WS_METHODS.addOutbound>;
    readonly updateOutbound: RpcUnaryMethod<typeof NODE_LINK_WS_METHODS.updateOutbound>;
    readonly remove: RpcUnaryMethod<typeof NODE_LINK_WS_METHODS.remove>;
  };
  readonly linear: {
    readonly getConnection: RpcUnaryMethod<typeof WS_METHODS.linearGetConnection>;
    readonly saveApiKey: RpcUnaryMethod<typeof WS_METHODS.linearSaveApiKey>;
    readonly removeApiKey: RpcUnaryMethod<typeof WS_METHODS.linearRemoveApiKey>;
  };
  readonly chatAttachments: {
    readonly readChunk: RpcUnaryMethod<typeof WS_METHODS.chatAttachmentsReadChunk>;
    readonly createFileUpload: RpcUnaryMethod<typeof WS_METHODS.chatAttachmentsCreateFileUpload>;
  };
  readonly shell: {
    readonly openInEditor: (input: {
      readonly cwd: Parameters<LocalApi["shell"]["openInEditor"]>[0];
      readonly editor: Parameters<LocalApi["shell"]["openInEditor"]>[1];
    }) => ReturnType<LocalApi["shell"]["openInEditor"]>;
  };
  readonly vcs: {
    readonly readLineBlame: RpcUnaryMethod<typeof WS_METHODS.vcsReadLineBlame>;
    readonly readImageBlob: RpcUnaryMethod<typeof WS_METHODS.vcsReadImageBlob>;
    readonly readLocalChanges: RpcUnaryMethod<typeof WS_METHODS.vcsReadLocalChanges>;
    readonly applyIndexPatch: RpcUnaryMethod<typeof WS_METHODS.vcsApplyIndexPatch>;
    readonly readComparison: RpcUnaryMethod<typeof WS_METHODS.vcsReadComparison>;
    readonly pull: RpcUnaryMethod<typeof WS_METHODS.vcsPull>;
    readonly refreshStatus: RpcUnaryMethod<typeof WS_METHODS.vcsRefreshStatus>;
    readonly onStatus: (
      input: RpcInput<typeof WS_METHODS.subscribeVcsStatus>,
      // The client always passes `meta`; it is optional so status-only listeners and doubles fit.
      listener: (status: VcsStatusResult, meta?: VcsStatusStreamMeta) => void,
      options?: StreamSubscriptionOptions,
    ) => () => void;
    readonly listRefs: RpcUnaryMethod<typeof WS_METHODS.vcsListRefs>;
    readonly prefetchWorktreeBase: RpcUnaryMethod<typeof WS_METHODS.vcsPrefetchWorktreeBase>;
    readonly onWorktreeSetup: (
      input: RpcInput<typeof WS_METHODS.subscribeWorktreeSetup>,
      listener: (snapshot: WorktreeSetupSnapshot) => void,
      options?: StreamSubscriptionOptions,
    ) => () => void;
    readonly cancelWorktreeSetup: RpcUnaryMethod<typeof WS_METHODS.vcsCancelWorktreeSetup>;
    readonly createWorktree: RpcUnaryMethod<typeof WS_METHODS.vcsCreateWorktree>;
    readonly removeWorktree: RpcUnaryMethod<typeof WS_METHODS.vcsRemoveWorktree>;
    readonly createRef: RpcUnaryMethod<typeof WS_METHODS.vcsCreateRef>;
    readonly switchRef: RpcUnaryMethod<typeof WS_METHODS.vcsSwitchRef>;
    readonly init: RpcUnaryMethod<typeof WS_METHODS.vcsInit>;
  };
  /**
   * Git-specific workflows. Local repository mechanics live under `vcs`.
   */
  readonly git: {
    /**
     * One attempt on this connection. The connection's client wraps it with
     * `GitActionRecovery`, which reads `recoverable` and `onRecoveryState`;
     * here they are ignored.
     */
    readonly runStackedAction: (
      input: GitRunStackedActionInput,
      options?: GitRunStackedActionOptions,
    ) => Promise<GitRunStackedActionResult>;
    /** One attempt to follow a recoverable action again on this connection; never starts one. */
    readonly resumeStackedAction: (
      input: GitResumeStackedActionInput,
      options?: GitStackedActionProgressOptions,
    ) => Promise<GitRunStackedActionResult>;
    readonly cancelStackedAction: RpcUnaryMethod<typeof WS_METHODS.gitCancelStackedAction>;
    readonly resolvePullRequest: RpcUnaryMethod<typeof WS_METHODS.gitResolvePullRequest>;
    readonly preparePullRequestThread: RpcUnaryMethod<
      typeof WS_METHODS.gitPreparePullRequestThread
    >;
    readonly createWorktreeForProject: RpcUnaryMethod<
      typeof WS_METHODS.gitCreateWorktreeForProject
    >;
    readonly findWorktreeForOrigin: RpcUnaryMethod<typeof WS_METHODS.gitFindWorktreeForOrigin>;
    readonly archiveWorktree: RpcUnaryMethod<typeof WS_METHODS.gitArchiveWorktree>;
    readonly restoreWorktree: RpcUnaryMethod<typeof WS_METHODS.gitRestoreWorktree>;
    readonly deleteWorktree: RpcUnaryMethod<typeof WS_METHODS.gitDeleteWorktree>;
  };
  readonly lifecycle: {
    readonly listWorkspaces: RpcUnaryMethod<typeof WS_METHODS.lifecycleListWorkspaces>;
    readonly previewWorkspace: RpcUnaryMethod<typeof WS_METHODS.lifecyclePreviewWorkspace>;
    readonly applyWorkspace: RpcUnaryMethod<typeof WS_METHODS.lifecycleApplyWorkspace>;
    readonly suggestions: RpcUnaryMethod<typeof WS_METHODS.lifecycleSuggestions>;
    readonly listTrash: RpcUnaryMethod<typeof WS_METHODS.lifecycleListTrash>;
    readonly diskUsage: RpcUnaryMethod<typeof WS_METHODS.lifecycleDiskUsage>;
    readonly summarizeChanges: RpcUnaryMethod<typeof WS_METHODS.lifecycleSummarizeChanges>;
  };
  readonly storage: {
    readonly scan: RpcUnaryMethod<typeof WS_METHODS.storageScan>;
    readonly preview: RpcUnaryMethod<typeof WS_METHODS.storagePreview>;
    readonly execute: RpcUnaryMethod<typeof WS_METHODS.storageExecute>;
    readonly removeDatabaseBackup: RpcUnaryMethod<typeof WS_METHODS.storageRemoveDatabaseBackup>;
    readonly databaseCompactionStatus: RpcUnaryMethod<
      typeof WS_METHODS.storageDatabaseCompactionStatus
    >;
    readonly startDatabaseCompaction: RpcUnaryMethod<
      typeof WS_METHODS.storageStartDatabaseCompaction
    >;
  };
  readonly worktrees: {
    readonly setManualPosition: RpcUnaryMethod<typeof WS_METHODS.worktreesSetManualPosition>;
  };
  readonly threads: {
    readonly setManualBucket: RpcUnaryMethod<typeof WS_METHODS.threadsSetManualBucket>;
    readonly setManualPosition: RpcUnaryMethod<typeof WS_METHODS.threadsSetManualPosition>;
    readonly searchMessages: RpcUnaryMethod<typeof WS_METHODS.searchThreadMessages>;
    /** Idempotent per `forkKey`; never retried here (see `runThreadFork`). */
    readonly fork: RpcUnaryMethod<typeof WS_METHODS.threadsFork>;
    /** Only for nodes that advertise `threadTitleRegeneration`; never retried (a model call). */
    readonly regenerateTitle: RpcUnaryMethod<typeof WS_METHODS.threadsRegenerateTitle>;
    /** Idempotent per `forkKey`; never retried here (see `runCarriedFork`). */
    readonly forkCarried: RpcUnaryMethod<typeof WS_METHODS.threadsForkCarried>;
    /** Idempotent per `forkKey` once the files arrived. */
    readonly forkCarriedArrive: RpcUnaryMethod<typeof WS_METHODS.threadsForkCarriedArrive>;
    /** Only for nodes that advertise `threadLocalServers`; `watchThreadLocalServers` shares it. */
    readonly subscribeLocalServers: (
      input: RpcInput<typeof WS_METHODS.threadsSubscribeLocalServers>,
      listener: (list: ThreadLocalServerList) => void,
      options?: StreamSubscriptionOptions,
    ) => () => void;
    /** Only for nodes that advertise `threadLocalServerStop`; never retried (it signals). */
    readonly stopLocalServer: RpcUnaryMethod<typeof WS_METHODS.threadsStopLocalServer>;
    /** Only for nodes that advertise `secretRequests`; never retried (a repeat finds it answered). */
    readonly answerSecretRequest: RpcUnaryMethod<typeof WS_METHODS.secretsAnswerRequest>;
    /** Only for nodes that advertise `userActionRequests`; never retried (a repeat finds it resolved). */
    readonly answerUserActionRequest: RpcUnaryMethod<typeof WS_METHODS.userActionsAnswerRequest>;
  };
  readonly server: {
    readonly getConfig: RpcUnaryNoArgMethod<typeof WS_METHODS.serverGetConfig>;
    /** Only for nodes that advertise `secretReferences`: whether references resolve, never values. */
    readonly checkSecretReferences: RpcUnaryMethod<typeof WS_METHODS.secretsCheckReferences>;
    readonly getAdvertisedEndpoints: RpcUnaryNoArgMethod<
      typeof WS_METHODS.serverGetAdvertisedEndpoints
    >;
    /** Hub relay channels from a native device only; see `hubLinkedDirectAccess.ts`. */
    readonly issueLinkedDirectAccess: RpcUnaryMethod<typeof WS_METHODS.authIssueLinkedDirectAccess>;
    readonly getDiagnosticsMetrics: RpcUnaryNoArgMethod<
      typeof WS_METHODS.serverGetDiagnosticsMetrics
    >;
    /** No input: Ryco's own threads (`scope: "ryco"`). */
    readonly getStatistics: (
      input?: RpcInput<typeof WS_METHODS.serverGetStatistics>,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.serverGetStatistics>>;
    /** Aborting `signal` withdraws the request; the node stops a scan nobody else awaits. */
    readonly getUsageSummary: (
      input: RpcInput<typeof WS_METHODS.serverGetUsageSummary>,
      options?: { readonly signal?: AbortSignal | undefined },
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.serverGetUsageSummary>>;
    /**
     * Refresh provider snapshots. Pass `{ instanceId }` to refresh a single
     * configured instance; pass no argument (or `{}`) to refresh all.
     */
    readonly readCodexResetCredits: RpcUnaryMethod<typeof WS_METHODS.serverReadCodexResetCredits>;
    readonly consumeCodexResetCredit: RpcUnaryMethod<
      typeof WS_METHODS.serverConsumeCodexResetCredit
    >;
    readonly readCliProxyHubs: RpcUnaryMethod<typeof WS_METHODS.serverReadCliProxyHubs>;
    readonly testCliProxyHub: RpcUnaryMethod<typeof WS_METHODS.serverTestCliProxyHub>;
    readonly getKanban: RpcUnaryMethod<typeof WS_METHODS.serverGetKanban>;
    readonly saveKanban: RpcUnaryMethod<typeof WS_METHODS.serverSaveKanban>;
    readonly listLocalTasks: RpcUnaryMethod<typeof WS_METHODS.serverListLocalTasks>;
    readonly getLocalTask: RpcUnaryMethod<typeof WS_METHODS.serverGetLocalTask>;
    readonly createLocalTask: RpcUnaryMethod<typeof WS_METHODS.serverCreateLocalTask>;
    readonly updateLocalTask: RpcUnaryMethod<typeof WS_METHODS.serverUpdateLocalTask>;
    readonly deleteLocalTask: RpcUnaryMethod<typeof WS_METHODS.serverDeleteLocalTask>;
    readonly delegateLocalTask: RpcUnaryMethod<typeof WS_METHODS.serverDelegateLocalTask>;
    readonly createLocalTaskFileUpload: RpcUnaryMethod<
      typeof WS_METHODS.serverCreateLocalTaskFileUpload
    >;
    readonly addLocalTaskFile: RpcUnaryMethod<typeof WS_METHODS.serverAddLocalTaskFile>;
    readonly removeLocalTaskFile: RpcUnaryMethod<typeof WS_METHODS.serverRemoveLocalTaskFile>;
    readonly subscribeLocalTaskChanges: RpcStreamMethod<
      typeof WS_METHODS.serverSubscribeLocalTaskChanges
    >;
    /** Aborting `signal` withdraws the request. */
    readonly getDailyRecap: (
      input: RpcInput<typeof WS_METHODS.serverGetDailyRecap>,
      options?: { readonly signal?: AbortSignal | undefined },
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.serverGetDailyRecap>>;
    readonly prewarmProviderSession: RpcUnaryMethod<typeof WS_METHODS.providerPrewarmSession>;
    readonly releasePrewarmedProviderSession: RpcUnaryMethod<
      typeof WS_METHODS.providerReleasePrewarmedSession
    >;
    readonly readProjectProviderCommands: RpcUnaryMethod<
      typeof WS_METHODS.providerReadProjectCommands
    >;
    /** Ryco's own MCP servers and skills (`tools.list`); only on nodes with `agentTools`. */
    readonly listAgentTools: RpcUnaryMethod<typeof WS_METHODS.toolsList>;
    readonly refreshProviders: (
      input?: RpcInput<typeof WS_METHODS.serverRefreshProviders>,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.serverRefreshProviders>>;
    readonly searchAcpRegistry: RpcUnaryMethod<typeof WS_METHODS.serverSearchAcpRegistry>;
    readonly installAcpRegistry: RpcUnaryMethod<typeof WS_METHODS.serverInstallAcpRegistry>;
    readonly getAcpRegistryAuthMethods: RpcUnaryMethod<
      typeof WS_METHODS.serverGetAcpRegistryAuthMethods
    >;
    readonly authenticateAcpRegistry: RpcUnaryMethod<
      typeof WS_METHODS.serverAuthenticateAcpRegistry
    >;
    readonly updateProvider: RpcUnaryMethod<typeof WS_METHODS.serverUpdateProvider>;
    /**
     * Tells the node a person is using this client, so its unattended updates wait. Only for
     * nodes with `automaticUpdates` on; `createClientInteractionReporter` throttles it.
     */
    readonly noteClientInteraction: RpcUnaryNoArgMethod<
      typeof WS_METHODS.serverNoteClientInteraction
    >;
    readonly subscribeNodeUpdate: RpcStreamMethod<typeof WS_METHODS.serverSubscribeNodeUpdate>;
    readonly checkNodeUpdate: RpcUnaryNoArgMethod<typeof WS_METHODS.serverCheckNodeUpdate>;
    readonly updateNode: RpcUnaryMethod<typeof WS_METHODS.serverUpdateNode>;
    readonly upsertKeybinding: RpcUnaryMethod<typeof WS_METHODS.serverUpsertKeybinding>;
    readonly getProjectPreferences: RpcUnaryMethod<typeof WS_METHODS.serverGetProjectPreferences>;
    readonly getSettings: RpcUnaryNoArgMethod<typeof WS_METHODS.serverGetSettings>;
    readonly updateSettings: (
      patch: ServerSettingsPatch,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.serverUpdateSettings>>;
    readonly getResourceTelemetryHistory: RpcUnaryMethod<
      typeof WS_METHODS.serverGetResourceTelemetryHistory
    >;
    readonly retryResourceTelemetry: RpcUnaryNoArgMethod<
      typeof WS_METHODS.serverRetryResourceTelemetry
    >;
    readonly signalDiagnosticProcess: RpcUnaryMethod<
      typeof WS_METHODS.serverSignalDiagnosticProcess
    >;
    readonly getDiagnosticsSnapshot: RpcUnaryNoArgMethod<
      typeof WS_METHODS.serverGetDiagnosticsSnapshot
    >;
    readonly getHostResources: RpcUnaryNoArgMethod<typeof WS_METHODS.serverGetHostResources>;
    /**
     * Pass `{ cached: true }` for background revalidation to accept the
     * server's recent result; an explicit user refresh passes nothing.
     */
    readonly discoverSourceControl: (
      input?: RpcInput<typeof WS_METHODS.serverDiscoverSourceControl>,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.serverDiscoverSourceControl>>;
    readonly listOpinionatedPlugins: RpcUnaryNoArgMethod<
      typeof WS_METHODS.serverListOpinionatedPlugins
    >;
    readonly checkOpinionatedPlugins: (
      input?: OpinionatedPluginCheckInput,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.serverCheckOpinionatedPlugins>>;
    readonly installOpinionatedPlugin: (
      input: OpinionatedPluginInstallInput,
    ) => ReturnType<RpcUnaryMethod<typeof WS_METHODS.serverInstallOpinionatedPlugin>>;
    readonly subscribeConfig: RpcStreamMethod<typeof WS_METHODS.subscribeServerConfig>;
    readonly subscribeLifecycle: RpcStreamMethod<typeof WS_METHODS.subscribeServerLifecycle>;
    readonly subscribeAuthAccess: RpcStreamMethod<typeof WS_METHODS.subscribeAuthAccess>;
  };
  /**
   * The node's preview tunnel (`@ryco/shared/previewTunnel`): a fresh socket URL, with its own
   * short-lived token, for one forwarded connection to `port` on the node's loopback. Present
   * only on direct connections: a Hub relay channel carries RPC, never the node's sockets.
   */
  readonly previewTunnel?: {
    readonly socketUrl: (port: number) => Promise<string>;
  };
  /**
   * Browser tabs that run on the node (`ServerConfig.nodeBrowser`); operator sessions only.
   * `openFrameSource` exists on direct connections, whose clients can open the frame socket.
   * `openHandoffFrameSource` streams a handed-off desktop tab (`handoff-<32 hex>`, owner only)
   * on direct and hosted connections alike: the frame socket, or the relay frame tunnel.
   */
  /**
   * The owner's guest-sharing RPCs (owner-only on the node). Their RPC client and schemas load
   * with the first call (`createGuestShareRpcMethods`).
   */
  readonly guestShare: GuestShareRpcMethods;
  readonly nodeBrowser: {
    readonly read: RpcUnaryMethod<typeof NODE_BROWSER_WS_METHODS.read>;
    readonly command: RpcUnaryMethod<typeof NODE_BROWSER_WS_METHODS.command>;
    readonly input: RpcUnaryMethod<typeof NODE_BROWSER_WS_METHODS.input>;
    readonly subscribe: RpcStreamMethod<typeof NODE_BROWSER_WS_METHODS.subscribe>;
    readonly openFrameSource?: (
      request: NodeBrowserFrameRequest,
      handlers: NodeBrowserFrameSourceHandlers,
    ) => NodeBrowserFrameSource;
    /**
     * Only for `handoff-` tab ids; never used for ordinary node tabs, which stay on
     * `openFrameSource` (and so stay unavailable on hosted connections).
     */
    readonly openHandoffFrameSource?: (
      request: NodeBrowserFrameRequest,
      handlers: NodeBrowserFrameSourceHandlers,
    ) => NodeBrowserFrameSource;
  };
  /** Owner-only; a node without it answers "Unknown request tag" (`isUnsupportedRpcError`). */
  readonly providerSignIn: {
    readonly subscribe: (
      input: RpcInput<typeof WS_METHODS.providerSignInSubscribe>,
      listener: (event: ProviderSignInWireEvent) => void,
      options?: StreamSubscriptionOptions,
    ) => () => void;
    readonly start: RpcUnaryMethod<typeof WS_METHODS.providerSignInStart>;
    readonly respond: RpcUnaryMethod<typeof WS_METHODS.providerSignInRespond>;
  };
  readonly keybindings: {
    readonly replaceCustom: RpcUnaryMethod<typeof WS_METHODS.keybindingsReplaceCustom>;
  };
  readonly mcp: {
    readonly listWorkspaces: RpcUnaryNoArgMethod<typeof WS_METHODS.mcpListWorkspaces>;
    readonly listServers: RpcUnaryMethod<typeof WS_METHODS.mcpListServers>;
    readonly upsertServer: RpcUnaryMethod<typeof WS_METHODS.mcpUpsertServer>;
    readonly setServerEnabled: RpcUnaryMethod<typeof WS_METHODS.mcpSetServerEnabled>;
    readonly removeServer: RpcUnaryMethod<typeof WS_METHODS.mcpRemoveServer>;
    readonly reloadServers: RpcUnaryMethod<typeof WS_METHODS.mcpReloadServers>;
    readonly startOauthLogin: RpcUnaryMethod<typeof WS_METHODS.mcpStartOauthLogin>;
  };
  readonly orchestration: {
    readonly dispatchCommand: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.dispatchCommand>;
    readonly getTurnDiff: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.getTurnDiff>;
    readonly getWorkflowScript: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.getWorkflowScript>;
    readonly getTaskOutput: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.getTaskOutput>;
    readonly stopBackgroundTask: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.stopBackgroundTask>;
    readonly messageBackgroundTask: RpcUnaryMethod<
      typeof ORCHESTRATION_WS_METHODS.messageBackgroundTask
    >;
    readonly getFullThreadDiff: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.getFullThreadDiff>;
    readonly searchThreadMessages: RpcUnaryMethod<
      typeof ORCHESTRATION_WS_METHODS.searchThreadMessages
    >;
    readonly getThreadWindow?: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.getThreadWindow>;
    /** Full shells for archived stubs; older servers answer "Unknown request tag". */
    readonly getThreadShells?: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.getThreadShells>;
    readonly getThreadHistoryPage?: RpcUnaryMethod<
      typeof ORCHESTRATION_WS_METHODS.getThreadHistoryPage
    >;
    /** Only meaningful for an activity a server sent as a preview, which older servers never do. */
    readonly getActivityPayload?: RpcUnaryMethod<
      typeof ORCHESTRATION_WS_METHODS.getActivityPayload
    >;
    /** Only meaningful for a message a server sent as a preview, which older servers never do. */
    readonly getMessageText?: RpcUnaryMethod<typeof ORCHESTRATION_WS_METHODS.getMessageText>;
    /** Absent on clients built without it; older servers answer "Unknown request tag". */
    readonly setThreadHistoryRecovery?: RpcUnaryMethod<
      typeof ORCHESTRATION_WS_METHODS.setThreadHistoryRecovery
    >;
    /**
     * Snapshots arrive paged where the server supports it and are delivered
     * reassembled, as one `snapshot` item, either way.
     */
    readonly subscribeShell: (
      listener: (event: OrchestrationShellSubscriptionItem) => void,
      options?: ShellSubscriptionOptions,
    ) => () => void;
    readonly subscribeThread: (
      input: Omit<
        RpcInput<typeof ORCHESTRATION_WS_METHODS.subscribeThread>,
        "resumeFromSequence" | "historyRecovery"
      >,
      listener: (event: OrchestrationThreadStreamItem) => void,
      options?: ThreadSubscriptionOptions,
    ) => () => void;
    readonly subscribeThreadWindow?: (
      input: Omit<
        RpcInput<typeof ORCHESTRATION_WS_METHODS.subscribeThreadWindow>,
        "resumeFromSequence" | "historyRecovery"
      >,
      listener: (event: OrchestrationThreadWindowStreamItem) => void,
      options?: ThreadSubscriptionOptions,
    ) => () => void;
  };
  readonly contextHandoff: {
    readonly getInspectionSummary: RpcUnaryMethod<
      typeof CONTEXT_HANDOFF_WS_METHODS.getInspectionSummary
    >;
    readonly listInspectionEntries: RpcUnaryMethod<
      typeof CONTEXT_HANDOFF_WS_METHODS.listInspectionEntries
    >;
    readonly readRawPayloadChunk: RpcUnaryMethod<
      typeof CONTEXT_HANDOFF_WS_METHODS.readRawPayloadChunk
    >;
    readonly readExportChunk: RpcUnaryMethod<typeof CONTEXT_HANDOFF_WS_METHODS.readExportChunk>;
  };
  readonly automationCentre: {
    readonly snapshot: RpcUnaryMethod<typeof AGENT_CONTROL_WS_METHODS.automationCentre>;
    readonly command: RpcUnaryMethod<typeof AGENT_CONTROL_WS_METHODS.automationCommand>;
    readonly hook: RpcUnaryMethod<typeof AGENT_CONTROL_WS_METHODS.automationHook>;
  };
  readonly notes: {
    readonly list: RpcUnaryMethod<typeof WS_METHODS.notesList>;
    readonly command: RpcUnaryMethod<typeof WS_METHODS.notesCommand>;
  };
  /**
   * Background push alerts for this device (`docs/push-alerts.md`). The node
   * accepts them only on a Hub relay channel of an account-enrolled device, and
   * takes the device from that channel, never from the request.
   */
  readonly push: {
    readonly registerDevice: RpcUnaryMethod<typeof WS_METHODS.pushRegisterDevice>;
    readonly unregisterDevice: RpcUnaryMethod<typeof WS_METHODS.pushUnregisterDevice>;
    readonly setPresence: RpcUnaryMethod<typeof WS_METHODS.pushSetPresence>;
  };
  readonly agentControl: {
    readonly listProposals: RpcUnaryMethod<typeof AGENT_CONTROL_WS_METHODS.listProposals>;
    readonly getProposal: RpcUnaryMethod<typeof AGENT_CONTROL_WS_METHODS.getProposal>;
    readonly acceptProposal: RpcUnaryMethod<typeof AGENT_CONTROL_WS_METHODS.acceptProposal>;
    readonly rejectProposal: RpcUnaryMethod<typeof AGENT_CONTROL_WS_METHODS.rejectProposal>;
    readonly subscribeProposals: RpcStreamMethod<
      typeof AGENT_CONTROL_WS_METHODS.subscribeProposals
    >;
    /** Cross-node project copy's, loaded like the `projects` copy calls. */
    readonly publishNodeDirectory: ProjectCopyRpcMethods["publishNodeDirectory"];
    readonly reportClientExecution: ProjectCopyRpcMethods["reportClientExecution"];
    readonly listIntegrations: RpcUnaryNoArgMethod<
      typeof AGENT_CONTROL_WS_METHODS.listIntegrations
    >;
    readonly createIntegration: RpcUnaryMethod<typeof AGENT_CONTROL_WS_METHODS.createIntegration>;
    readonly updateIntegration: RpcUnaryMethod<typeof AGENT_CONTROL_WS_METHODS.updateIntegration>;
    readonly resumeIntegrationPairing: RpcUnaryMethod<
      typeof AGENT_CONTROL_WS_METHODS.resumeIntegrationPairing
    >;
    readonly revokeIntegration: RpcUnaryMethod<typeof AGENT_CONTROL_WS_METHODS.revokeIntegration>;
    readonly deleteIntegration: RpcUnaryMethod<typeof AGENT_CONTROL_WS_METHODS.deleteIntegration>;
    readonly listMcpInstallations: RpcUnaryNoArgMethod<
      typeof AGENT_CONTROL_WS_METHODS.listMcpInstallations
    >;
    readonly connectMcpInstallation: RpcUnaryMethod<
      typeof AGENT_CONTROL_WS_METHODS.connectMcpInstallation
    >;
    readonly repairMcpInstallation: RpcUnaryMethod<
      typeof AGENT_CONTROL_WS_METHODS.repairMcpInstallation
    >;
    readonly disconnectMcpInstallation: RpcUnaryMethod<
      typeof AGENT_CONTROL_WS_METHODS.disconnectMcpInstallation
    >;
  };
}

/**
 * The copy calls on `WsRpcClient.projects`, named once: the client builds them
 * from this list and `createEnvironmentApi` forwards them with it
 * (`pickProjectCopyCalls`). `filesystem.searchDirectories` is the other one.
 */
export const PROJECT_COPY_PROJECT_CALLS = [
  "pathHints",
  "previewDestination",
  "checkRemoteAccess",
  "exportInspect",
  "exportStart",
  "exportReadChunk",
  "exportDispose",
  "transferBegin",
  "transferAppend",
  "transferCommit",
  "transferAbort",
  "importStart",
  "subscribeImport",
  "cancelImport",
  "listImports",
  "discardImport",
] as const satisfies ReadonlyArray<keyof ProjectCopyRpcMethods>;

export type ProjectCopyProjectCalls = Pick<
  ProjectCopyRpcMethods,
  (typeof PROJECT_COPY_PROJECT_CALLS)[number]
>;

/** The copy calls of a `projects` API, for an API that forwards them. */
export const pickProjectCopyCalls = (projects: ProjectCopyProjectCalls): ProjectCopyProjectCalls =>
  Object.fromEntries(
    PROJECT_COPY_PROJECT_CALLS.map((name) => [name, projects[name]]),
  ) as unknown as ProjectCopyProjectCalls;

/**
 * The copy calls of one connection, with the Agent Control calls only copy
 * uses (`publishNodeDirectory`, `reportClientExecution`). The first one loads
 * the copy RPC client (`projectCopyRpcClient.ts`, with
 * `@ryco/contracts/project-copy-rpc`) and builds it on the connection's socket;
 * boot never loads either. A failed load fails that call and the next call
 * loads again.
 */
function lazyProjectCopyRpc(transport: WsTransport) {
  let loading: Promise<ProjectCopyRpcMethods> | null = null;
  const load = () =>
    (loading ??= import("./projectCopyRpcClient.ts").then(
      (module) => module.createProjectCopyRpcMethods(transport),
      (error: unknown) => {
        loading = null;
        throw error;
      },
    ));
  const call = (name: Exclude<keyof ProjectCopyRpcMethods, "subscribeImport">) => (input: never) =>
    load().then((methods) => (methods[name] as (input: never) => Promise<unknown>)(input));
  const subscribeImport: ProjectCopyRpcMethods["subscribeImport"] = (input, listener, options) => {
    let active = true;
    let unsubscribe: (() => void) | null = null;
    void load().then(
      (methods) => {
        if (active) unsubscribe = methods.subscribeImport(input, listener, options);
      },
      () => {
        if (active) options?.onError?.("failed");
      },
    );
    return () => {
      active = false;
      unsubscribe?.();
    };
  };
  return {
    projects: Object.fromEntries(
      PROJECT_COPY_PROJECT_CALLS.map((name) => [
        name,
        name === "subscribeImport" ? subscribeImport : call(name),
      ]),
    ) as unknown as ProjectCopyProjectCalls,
    searchDirectories: call("searchDirectories") as ProjectCopyRpcMethods["searchDirectories"],
    publishNodeDirectory: call(
      "publishNodeDirectory",
    ) as ProjectCopyRpcMethods["publishNodeDirectory"],
    reportClientExecution: call(
      "reportClientExecution",
    ) as ProjectCopyRpcMethods["reportClientExecution"],
  };
}

/**
 * The guest-sharing calls of one connection. The first one loads their RPC client
 * (`guestShareRpcClient.ts`, with `@ryco/contracts/guest-share`) and builds it on the
 * connection's socket; boot never loads either. A failed load fails that call and the next
 * call loads again.
 */
function lazyGuestShareRpc(transport: WsTransport): GuestShareRpcMethods {
  let loading: Promise<GuestShareRpcMethods> | null = null;
  const load = () =>
    (loading ??= import("./guestShareRpcClient.ts").then(
      (module) => module.createGuestShareRpcMethods(transport),
      (error: unknown) => {
        loading = null;
        throw error;
      },
    ));
  return {
    create: (input) => load().then((methods) => methods.create(input)),
    revoke: (input) => load().then((methods) => methods.revoke(input)),
    revokeAll: (input) => load().then((methods) => methods.revokeAll(input)),
    removeGuest: (input) => load().then((methods) => methods.removeGuest(input)),
    decideMessage: (input) => load().then((methods) => methods.decideMessage(input)),
    subscribe: (input, listener, options) => {
      let active = true;
      let unsubscribe: (() => void) | null = null;
      void load().then(
        (methods) => {
          if (active) unsubscribe = methods.subscribe(input, listener, options);
        },
        () => {
          if (active) options?.onError?.("failed");
        },
      );
      return () => {
        active = false;
        unsubscribe?.();
      };
    },
  };
}

export function createWsRpcClient(
  transport: WsTransport,
  device?: DeviceRpcClient,
  options?: {
    readonly openNodeBrowserFrameSource?: WsRpcClient["nodeBrowser"]["openFrameSource"];
    /** Frames of handed-off desktop tabs only (`nodeBrowser.openHandoffFrameSource`). */
    readonly openHandoffFrameSource?: WsRpcClient["nodeBrowser"]["openHandoffFrameSource"];
    /** Direct connections only (`WsRpcClient.previewTunnel`). */
    readonly previewTunnelSocketUrl?: (port: number) => Promise<string>;
  },
): WsRpcClient {
  const projectCopy = lazyProjectCopyRpc(transport);
  const agentControlRpc = lazyRpcGroupView(transport, AGENT_CONTROL_RPC_GROUP);
  const workTrackingRpc = lazyRpcGroupView(transport, WORK_TRACKING_RPC_GROUP);
  const mcpAppRpc = lazyRpcGroupView(transport, MCP_APP_RPC_GROUP);
  const nodeSettingsRpc = lazyRpcGroupView(transport, NODE_SETTINGS_RPC_GROUP);
  const nodeLinksRpc = lazyRpcGroupView(transport, NODE_LINKS_RPC_GROUP);
  const terminalOutput = createTerminalOutputScope({
    environmentId: () => transport.environmentId(),
    detach: (ref) => transport.request((client) => client[WS_METHODS.terminalDetachOutput](ref)),
    setVisibility: (visibility) =>
      transport.request((client) =>
        client[WS_METHODS.serverSetConnectionVisibility]({ visibility }),
      ),
    readVisibility: readClientVisibility,
  });
  const stopVisibility = subscribeClientVisibility(terminalOutput.visibilityChanged);
  return {
    dispose: async () => {
      stopVisibility();
      terminalOutput.dispose();
      await Promise.all([transport.dispose(), device?.dispose()]);
    },
    reconnect: async () => {
      await Promise.all([transport.reconnect(), device?.reconnect()]);
    },
    isHeartbeatFresh: (maxAgeMs) => transport.isHeartbeatFresh(maxAgeMs),
    hasReopenedSince: (sinceMs) => transport.hasReopenedSince(sinceMs),
    ...(device ? { device } : {}),
    terminal: {
      open: (input) =>
        transport.request((client) =>
          client[WS_METHODS.terminalOpen](
            !input.attachOutput &&
              terminalOutput.isAttached({
                threadId: input.threadId,
                terminalId: input.terminalId ?? DEFAULT_TERMINAL_ID,
              })
              ? { ...input, attachOutput: true }
              : input,
          ),
        ),
      write: (input) =>
        transport.request((client) => {
          const write = client[WS_METHODS.terminalWrite](input);
          // Interrupt the RPC wait as well as bounding the UI handoff. Input is
          // never retried: interruption cannot undo bytes already committed.
          return input.guard ? write.pipe(Effect.timeout("10 seconds")) : write;
        }),
      resize: (input) => transport.request((client) => client[WS_METHODS.terminalResize](input)),
      clear: (input) => transport.request((client) => client[WS_METHODS.terminalClear](input)),
      restart: (input) => transport.request((client) => client[WS_METHODS.terminalRestart](input)),
      close: (input) => transport.request((client) => client[WS_METHODS.terminalClose](input)),
      onEvent: (listener, options) =>
        transport.subscribe(
          // History stays on `terminal.open`; catch-up events only carry session metadata.
          // Output arrives only for terminals a surface holds (`attachOutput`).
          (client) => client[WS_METHODS.subscribeTerminalEvents](terminalOutput.subscribeInput()),
          (item) => {
            if (!isUnknownUnionMember(item) && item.type === "outputScope") {
              terminalOutput.acknowledge();
              return;
            }
            listener(item);
          },
          { ...options, tag: WS_METHODS.subscribeTerminalEvents },
        ),
      attachOutput: (ref) => terminalOutput.attach(ref),
      isOutputScoped: () => terminalOutput.mayHaveFilteredOutput(),
    },
    projects: {
      listEntries: (input) =>
        transport.request((client) => client[WS_METHODS.projectsListEntries](input)),
      readFile: (input) =>
        transport.request((client) => client[WS_METHODS.projectsReadFile](input)),
      readIcon: (input) =>
        transport.request((client) => client[WS_METHODS.projectsReadIcon](input)),
      readFileBinary: (input) =>
        transport.request((client) => client[WS_METHODS.projectsReadFileBinary](input)),
      readFileChunk: (input) =>
        transport.request((client) => client[WS_METHODS.projectsReadFileChunk](input)),
      searchEntries: (input, options) =>
        transport.request(
          (client) => client[WS_METHODS.projectsSearchEntries](input),
          options?.signal && { signal: options.signal },
        ),
      searchContent: (input, options) => {
        const signal = options?.signal;
        return transport.request(
          (client) => client[WS_METHODS.projectsSearchContent](input),
          signal === undefined ? undefined : { signal },
        );
      },
      writeFile: (input) =>
        transport.request((client) => client[WS_METHODS.projectsWriteFile](input)),
      subscribeFileChanges: (input, listener, options) =>
        transport.subscribe(
          (client) => client[WS_METHODS.projectsSubscribeFileChanges](input),
          listener,
          transportSubscribeOptions(options, WS_METHODS.projectsSubscribeFileChanges),
        ),
      stageFileReference: (input) =>
        transport.request((client) => client[WS_METHODS.projectsStageFileReference](input)),
      initializeGit: (input) =>
        transport.request((client) => client[WS_METHODS.projectsInitializeGit](input)),
      promoteChatPreview: (input) =>
        transport.request((client) => client[WS_METHODS.projectsPromoteChatPreview](input)),
      promoteChat: (input) =>
        transport.request((client) => client[WS_METHODS.projectsPromoteChat](input)),
      deleteChatFolder: (input) =>
        transport.request((client) => client[WS_METHODS.projectsDeleteChatFolder](input)),
      ...projectCopy.projects,
    },
    sessionImport: {
      sources: (input) =>
        transport.request((client) => client[WS_METHODS.sessionImportSources](input)),
      reconcile: (input) =>
        transport.request((client) => client[WS_METHODS.sessionImportReconcile](input)),
      adopt: (input) => transport.request((client) => client[WS_METHODS.sessionImportAdopt](input)),
      discover: (input) =>
        transport.request((client) => client[WS_METHODS.sessionImportDiscover](input)),
      run: (input) => transport.request((client) => client[WS_METHODS.sessionImportRun](input)),
    },
    filesystem: {
      browse: (input) => transport.request((client) => client[WS_METHODS.filesystemBrowse](input)),
      searchDirectories: projectCopy.searchDirectories,
    },
    sourceControl: {
      lookupRepository: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlLookupRepository](input)),
      searchRepositories: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlSearchRepositories](input)),
      cloneRepository: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlCloneRepository](input)),
      publishRepository: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlPublishRepository](input)),
      getGitHubProjectBoard: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlGetGitHubProjectBoard](input)),
      listIssues: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlListIssues](input)),
      getIssue: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlGetIssue](input)),
      searchIssues: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlSearchIssues](input)),
      listChangeRequests: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlListChangeRequests](input)),
      listInvolvedChangeRequests: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlListInvolvedChangeRequests](input),
        ),
      searchChangeRequests: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlSearchChangeRequests](input)),
      getChangeRequestDetail: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlGetChangeRequestDetail](input),
        ),
      getChangeRequestFilesViewed: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlGetChangeRequestFilesViewed](input),
        ),
      setChangeRequestFileViewed: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlSetChangeRequestFileViewed](input),
        ),
      getChangeRequestDiff: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlGetChangeRequestDiff](input)),
      mergeChangeRequest: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlMergeChangeRequest](input)),
      createIssue: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlCreateIssue](input)),
      addIssueComment: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlAddIssueComment](input)),
      addIssueCommentReaction: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlAddIssueCommentReaction](input),
        ),
      addChangeRequestComment: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlAddChangeRequestComment](input),
        ),
      addChangeRequestCommentReaction: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlAddChangeRequestCommentReaction](input),
        ),
      listIssueLabels: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlListIssueLabels](input)),
      listIssueAssignees: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlListIssueAssignees](input)),
      listWorkflowRuns: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlListWorkflowRuns](input)),
      getWorkflowRunJobs: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlGetWorkflowRunJobs](input)),
      getWorkflowJobLog: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlGetWorkflowJobLog](input)),
      rerunWorkflow: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlRerunWorkflow](input)),
      getChangeRequestActivity: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlGetChangeRequestActivity](input),
        ),
      getChangeRequestFileContents: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlGetChangeRequestFileContents](input),
        ),
      submitChangeRequestReview: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlSubmitChangeRequestReview](input),
        ),
      transferReviewDraft: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlTransferReviewDraft](input)),
      replyToReviewThread: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlReplyToReviewThread](input)),
      setReviewThreadResolved: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlSetReviewThreadResolved](input),
        ),
      updateChangeRequestComment: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlUpdateChangeRequestComment](input),
        ),
      updateChangeRequest: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlUpdateChangeRequest](input)),
      createChangeRequest: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlCreateChangeRequest](input)),
      listChangeRequestTemplates: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlListChangeRequestTemplates](input),
        ),
      linkWorktreePullRequest: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlLinkWorktreePullRequest](input),
        ),
      dismissWorktreePullRequest: (input) =>
        transport.request((client) =>
          client[WS_METHODS.sourceControlDismissWorktreePullRequest](input),
        ),
      setPullRequestWatch: (input) =>
        transport.request((client) => client[WS_METHODS.sourceControlSetPullRequestWatch](input)),
    },
    textGeneration: {
      askSideQuestion: (input) =>
        transport.request((client) => client[WS_METHODS.textGenerationAskSideQuestion](input)),
      cancelSideQuestion: (input) =>
        transport.request((client) => client[WS_METHODS.textGenerationCancelSideQuestion](input)),
      generateIssueContent: (input) =>
        transport.request((client) => client[WS_METHODS.textGenerationGenerateIssueContent](input)),
      generateBranchName: (input) =>
        transport.request((client) => client[WS_METHODS.textGenerationGenerateBranchName](input)),
    },
    voice: {
      getStatus: (input) => transport.request((client) => client[WS_METHODS.voiceGetStatus](input)),
      uploadChunk: (input) =>
        transport.request((client) => client[WS_METHODS.voiceUploadChunk](input)),
      transcribe: (input) =>
        transport.request((client) => client[WS_METHODS.voiceTranscribe](input)),
      cancelUpload: (input) =>
        transport.request((client) => client[WS_METHODS.voiceCancelUpload](input)),
    },
    atlassian: {
      listConnections: () =>
        workTrackingRpc.request((client) => client[WS_METHODS.atlassianListConnections]({})),
      startOAuth: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.atlassianStartOAuth](input)),
      disconnect: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.atlassianDisconnect](input)),
      refresh: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.atlassianRefresh](input)),
      listResources: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.atlassianListResources](input)),
      getProjectLink: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.atlassianGetProjectLink](input)),
      saveProjectLink: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.atlassianSaveProjectLink](input)),
      saveManualBitbucketToken: (input) =>
        workTrackingRpc.request((client) =>
          client[WS_METHODS.atlassianSaveManualBitbucketToken](input),
        ),
      saveManualJiraToken: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.atlassianSaveManualJiraToken](input)),
    },
    workItems: {
      listProjects: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.workItemsListProjects](input)),
      list: (input) => workTrackingRpc.request((client) => client[WS_METHODS.workItemsList](input)),
      search: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.workItemsSearch](input)),
      get: (input) => workTrackingRpc.request((client) => client[WS_METHODS.workItemsGet](input)),
      addComment: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.workItemsAddComment](input)),
      editComment: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.workItemsEditComment](input)),
      update: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.workItemsUpdate](input)),
      listTransitions: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.workItemsListTransitions](input)),
      transition: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.workItemsTransition](input)),
    },
    issues: {
      subscribeChanges: (input, listener, options) =>
        workTrackingRpc.subscribe(
          (client) => client[WS_METHODS.issuesSubscribeChanges](input),
          listener,
          transportSubscribeOptions(options, WS_METHODS.issuesSubscribeChanges),
        ),
      list: (input) => workTrackingRpc.request((client) => client[WS_METHODS.issuesList](input)),
      get: (input) => workTrackingRpc.request((client) => client[WS_METHODS.issuesGet](input)),
      addComment: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.issuesAddComment](input)),
    },
    mcpApp: {
      call: (input, options) =>
        mcpAppRpc.request(
          (client) => client[WS_METHODS.mcpAppCall](input),
          options?.signal === undefined ? undefined : { signal: options.signal },
        ),
      cancel: (input) => mcpAppRpc.request((client) => client[WS_METHODS.mcpAppCancel](input)),
    },
    nodeLinks: {
      list: () => nodeLinksRpc.request((client) => client[NODE_LINK_METHODS.list]({})),
      prepareOutbound: (input) =>
        nodeLinksRpc.request((client) => client[NODE_LINK_METHODS.prepareOutbound](input)),
      prepareInbound: (input) =>
        nodeLinksRpc.request((client) => client[NODE_LINK_METHODS.prepareInbound](input)),
      addOutbound: (input) =>
        nodeLinksRpc.request((client) => client[NODE_LINK_METHODS.addOutbound](input)),
      updateOutbound: (input) =>
        nodeLinksRpc.request((client) => client[NODE_LINK_METHODS.updateOutbound](input)),
      remove: (input) => nodeLinksRpc.request((client) => client[NODE_LINK_METHODS.remove](input)),
    },
    linear: {
      getConnection: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.linearGetConnection](input)),
      saveApiKey: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.linearSaveApiKey](input)),
      removeApiKey: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.linearRemoveApiKey](input)),
    },
    chatAttachments: {
      readChunk: (input) =>
        transport.request((client) => client[WS_METHODS.chatAttachmentsReadChunk](input)),
      createFileUpload: (input) =>
        transport.request((client) => client[WS_METHODS.chatAttachmentsCreateFileUpload](input)),
    },
    shell: {
      openInEditor: (input) =>
        transport.request((client) => client[WS_METHODS.shellOpenInEditor](input)),
    },
    vcs: {
      pull: (input) => transport.request((client) => client[WS_METHODS.vcsPull](input)),
      refreshStatus: (input) =>
        transport.request((client) => client[WS_METHODS.vcsRefreshStatus](input)),
      onStatus: (input, listener, options) => {
        let current: VcsStatusResult | null = null;
        let remoteKnown = false;
        return transport.subscribe(
          (client) => client[WS_METHODS.subscribeVcsStatus](input),
          (event: VcsStatusStreamEvent) => {
            current = applyGitStatusStreamEvent(current, event);
            // A snapshot (also after a resubscribe) may carry local status only;
            // a local update keeps whatever remote half the stream already had.
            if (event._tag === "snapshot") remoteKnown = event.remote !== null;
            else if (event._tag === "remoteUpdated") remoteKnown = true;
            listener(current, { remoteKnown });
          },
          { ...options, tag: WS_METHODS.subscribeVcsStatus },
        );
      },
      readLineBlame: (input) =>
        transport.request((client) => client[WS_METHODS.vcsReadLineBlame](input)),
      readImageBlob: (input) =>
        transport.request((client) => client[WS_METHODS.vcsReadImageBlob](input)),
      readLocalChanges: (input) =>
        transport.request((client) => client[WS_METHODS.vcsReadLocalChanges](input)),
      applyIndexPatch: (input) =>
        transport.request((client) => client[WS_METHODS.vcsApplyIndexPatch](input)),
      readComparison: (input) =>
        transport.request((client) => client[WS_METHODS.vcsReadComparison](input)),
      listRefs: (input) => transport.request((client) => client[WS_METHODS.vcsListRefs](input)),
      prefetchWorktreeBase: (input) =>
        transport.request((client) => client[WS_METHODS.vcsPrefetchWorktreeBase](input)),
      onWorktreeSetup: (input, listener, options) =>
        transport.subscribe(
          (client) => client[WS_METHODS.subscribeWorktreeSetup](input),
          listener,
          { ...options, tag: WS_METHODS.subscribeWorktreeSetup },
        ),
      cancelWorktreeSetup: (input) =>
        transport.request((client) => client[WS_METHODS.vcsCancelWorktreeSetup](input)),
      createWorktree: (input) =>
        transport.request((client) => client[WS_METHODS.vcsCreateWorktree](input)),
      removeWorktree: (input) =>
        transport.request((client) => client[WS_METHODS.vcsRemoveWorktree](input)),
      createRef: (input) => transport.request((client) => client[WS_METHODS.vcsCreateRef](input)),
      switchRef: (input) => transport.request((client) => client[WS_METHODS.vcsSwitchRef](input)),
      init: (input) => transport.request((client) => client[WS_METHODS.vcsInit](input)),
    },
    git: {
      runStackedAction: (input, options) =>
        collectStackedActionResult(
          (listener) =>
            transport.requestStream(
              (client) => client[WS_METHODS.gitRunStackedAction](input),
              listener,
            ),
          options,
        ),
      resumeStackedAction: (input, options) =>
        collectStackedActionResult(
          (listener) =>
            transport.requestStream(
              (client) => client[WS_METHODS.gitResumeStackedAction](input),
              listener,
            ),
          options,
        ),
      cancelStackedAction: (input) =>
        transport.request((client) => client[WS_METHODS.gitCancelStackedAction](input)),
      resolvePullRequest: (input) =>
        transport.request((client) => client[WS_METHODS.gitResolvePullRequest](input)),
      preparePullRequestThread: (input) =>
        transport.request((client) => client[WS_METHODS.gitPreparePullRequestThread](input)),
      createWorktreeForProject: (input) =>
        transport.request((client) => client[WS_METHODS.gitCreateWorktreeForProject](input)),
      findWorktreeForOrigin: (input) =>
        transport.request((client) => client[WS_METHODS.gitFindWorktreeForOrigin](input)),
      archiveWorktree: (input) =>
        transport.request((client) => client[WS_METHODS.gitArchiveWorktree](input)),
      restoreWorktree: (input) =>
        transport.request((client) => client[WS_METHODS.gitRestoreWorktree](input)),
      deleteWorktree: (input) =>
        transport.request((client) => client[WS_METHODS.gitDeleteWorktree](input)),
    },
    lifecycle: {
      listWorkspaces: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.lifecycleListWorkspaces](input)),
      previewWorkspace: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.lifecyclePreviewWorkspace](input)),
      applyWorkspace: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.lifecycleApplyWorkspace](input)),
      suggestions: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.lifecycleSuggestions](input)),
      listTrash: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.lifecycleListTrash](input)),
      diskUsage: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.lifecycleDiskUsage](input)),
      summarizeChanges: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.lifecycleSummarizeChanges](input)),
    },
    storage: {
      scan: (input) => nodeSettingsRpc.request((client) => client[WS_METHODS.storageScan](input)),
      preview: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.storagePreview](input)),
      execute: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.storageExecute](input)),
      removeDatabaseBackup: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.storageRemoveDatabaseBackup](input)),
      databaseCompactionStatus: (input) =>
        nodeSettingsRpc.request((client) =>
          client[WS_METHODS.storageDatabaseCompactionStatus](input),
        ),
      startDatabaseCompaction: (input) =>
        nodeSettingsRpc.request((client) =>
          client[WS_METHODS.storageStartDatabaseCompaction](input),
        ),
    },
    worktrees: {
      setManualPosition: (input) =>
        transport.request((client) => client[WS_METHODS.worktreesSetManualPosition](input)),
    },
    threads: {
      setManualBucket: (input) =>
        transport.request((client) => client[WS_METHODS.threadsSetManualBucket](input)),
      setManualPosition: (input) =>
        transport.request((client) => client[WS_METHODS.threadsSetManualPosition](input)),
      searchMessages: (input) =>
        transport.request((client) => client[WS_METHODS.searchThreadMessages](input)),
      fork: (input) => transport.request((client) => client[WS_METHODS.threadsFork](input)),
      regenerateTitle: (input) =>
        transport.request((client) => client[WS_METHODS.threadsRegenerateTitle](input)),
      forkCarried: (input) =>
        transport.request((client) => client[WS_METHODS.threadsForkCarried](input)),
      forkCarriedArrive: (input) =>
        transport.request((client) => client[WS_METHODS.threadsForkCarriedArrive](input)),
      subscribeLocalServers: (input, listener, options) =>
        transport.subscribe(
          (client) => client[WS_METHODS.threadsSubscribeLocalServers](input),
          listener,
          transportSubscribeOptions(options, WS_METHODS.threadsSubscribeLocalServers),
        ),
      stopLocalServer: (input) =>
        transport.request((client) => client[WS_METHODS.threadsStopLocalServer](input)),
      answerSecretRequest: (input) =>
        transport.request((client) => client[WS_METHODS.secretsAnswerRequest](input)),
      answerUserActionRequest: (input) =>
        transport.request((client) => client[WS_METHODS.userActionsAnswerRequest](input)),
    },
    server: {
      getConfig: () => transport.request((client) => client[WS_METHODS.serverGetConfig]({})),
      checkSecretReferences: (input) =>
        transport.request((client) => client[WS_METHODS.secretsCheckReferences](input)),
      getAdvertisedEndpoints: () =>
        transport.request((client) => client[WS_METHODS.serverGetAdvertisedEndpoints]({})),
      issueLinkedDirectAccess: (input) =>
        transport.request((client) => client[WS_METHODS.authIssueLinkedDirectAccess](input)),
      getDiagnosticsMetrics: () =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.serverGetDiagnosticsMetrics]({})),
      getStatistics: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.serverGetStatistics](input ?? {})),
      getUsageSummary: async (input, options) => {
        assertUsageContractVersion(input.contractVersion);
        const signal = options?.signal;
        try {
          return await nodeSettingsRpc.request(
            (client) => client[WS_METHODS.serverGetUsageSummary](input),
            signal === undefined ? undefined : { signal },
          );
        } catch (error) {
          // There is no capability round trip first (it cost a full server
          // config per summary): a node on another usage contract shows up as
          // a version decoding error instead. Hide its schema dump.
          if (isUsageContractRejection(error)) throw new UsageContractMismatchError();
          throw error;
        }
      },
      readCodexResetCredits: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.serverReadCodexResetCredits](input)),
      consumeCodexResetCredit: (input) =>
        nodeSettingsRpc.request((client) =>
          client[WS_METHODS.serverConsumeCodexResetCredit](input),
        ),
      readCliProxyHubs: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.serverReadCliProxyHubs](input)),
      testCliProxyHub: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.serverTestCliProxyHub](input)),
      getKanban: (input) =>
        transport.request((client) => client[WS_METHODS.serverGetKanban](input)),
      saveKanban: (input) =>
        transport.request((client) => client[WS_METHODS.serverSaveKanban](input)),
      listLocalTasks: (input) =>
        transport.request((client) => client[WS_METHODS.serverListLocalTasks](input)),
      getLocalTask: (input) =>
        transport.request((client) => client[WS_METHODS.serverGetLocalTask](input)),
      createLocalTask: (input) =>
        transport.request((client) => client[WS_METHODS.serverCreateLocalTask](input)),
      updateLocalTask: (input) =>
        transport.request((client) => client[WS_METHODS.serverUpdateLocalTask](input)),
      deleteLocalTask: (input) =>
        transport.request((client) => client[WS_METHODS.serverDeleteLocalTask](input)),
      delegateLocalTask: (input) =>
        transport.request((client) => client[WS_METHODS.serverDelegateLocalTask](input)),
      createLocalTaskFileUpload: (input) =>
        transport.request((client) => client[WS_METHODS.serverCreateLocalTaskFileUpload](input)),
      addLocalTaskFile: (input) =>
        transport.request((client) => client[WS_METHODS.serverAddLocalTaskFile](input)),
      removeLocalTaskFile: (input) =>
        transport.request((client) => client[WS_METHODS.serverRemoveLocalTaskFile](input)),
      subscribeLocalTaskChanges: (listener, options) =>
        transport.subscribe(
          (client) => client[WS_METHODS.serverSubscribeLocalTaskChanges]({}),
          listener,
          { ...options, tag: WS_METHODS.serverSubscribeLocalTaskChanges },
        ),
      getDailyRecap: (input, options) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.serverGetDailyRecap](input), options),
      prewarmProviderSession: (input) =>
        transport.request((client) => client[WS_METHODS.providerPrewarmSession](input)),
      releasePrewarmedProviderSession: (input) =>
        transport.request((client) => client[WS_METHODS.providerReleasePrewarmedSession](input)),
      readProjectProviderCommands: (input) =>
        transport.request((client) => client[WS_METHODS.providerReadProjectCommands](input)),
      listAgentTools: (input) => transport.request((client) => client[WS_METHODS.toolsList](input)),
      refreshProviders: (input) =>
        transport.request((client) => client[WS_METHODS.serverRefreshProviders](input ?? {})),
      searchAcpRegistry: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.serverSearchAcpRegistry](input)),
      installAcpRegistry: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.serverInstallAcpRegistry](input)),
      getAcpRegistryAuthMethods: (input) =>
        nodeSettingsRpc.request((client) =>
          client[WS_METHODS.serverGetAcpRegistryAuthMethods](input),
        ),
      authenticateAcpRegistry: (input) =>
        nodeSettingsRpc.request((client) =>
          client[WS_METHODS.serverAuthenticateAcpRegistry](input),
        ),
      updateProvider: (input) =>
        transport.request((client) => client[WS_METHODS.serverUpdateProvider](input)),
      noteClientInteraction: () =>
        transport.request((client) => client[WS_METHODS.serverNoteClientInteraction]({})),
      subscribeNodeUpdate: (listener, options) =>
        transport.subscribe(
          (client) => client[WS_METHODS.serverSubscribeNodeUpdate]({}),
          listener,
          { ...options, tag: WS_METHODS.serverSubscribeNodeUpdate },
        ),
      checkNodeUpdate: () =>
        transport.request((client) => client[WS_METHODS.serverCheckNodeUpdate]({})),
      updateNode: (input) =>
        transport.request((client) => client[WS_METHODS.serverUpdateNode](input)),
      upsertKeybinding: (input) =>
        transport.request((client) => client[WS_METHODS.serverUpsertKeybinding](input)),
      getProjectPreferences: (input) =>
        transport.request((client) => client[WS_METHODS.serverGetProjectPreferences](input)),
      getSettings: () => transport.request((client) => client[WS_METHODS.serverGetSettings]({})),
      updateSettings: (patch) =>
        transport.request((client) => client[WS_METHODS.serverUpdateSettings]({ patch })),
      getResourceTelemetryHistory: (input) =>
        nodeSettingsRpc.request((client) =>
          client[WS_METHODS.serverGetResourceTelemetryHistory](input),
        ),
      retryResourceTelemetry: () =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.serverRetryResourceTelemetry]({})),
      signalDiagnosticProcess: (input) =>
        nodeSettingsRpc.request((client) =>
          client[WS_METHODS.serverSignalDiagnosticProcess](input),
        ),
      getDiagnosticsSnapshot: () =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.serverGetDiagnosticsSnapshot]({})),
      getHostResources: () =>
        transport.request((client) => client[WS_METHODS.serverGetHostResources]({})),
      discoverSourceControl: (input) =>
        transport.request((client) => client[WS_METHODS.serverDiscoverSourceControl](input ?? {})),
      listOpinionatedPlugins: () =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.serverListOpinionatedPlugins]({})),
      checkOpinionatedPlugins: (input) =>
        nodeSettingsRpc.request((client) =>
          client[WS_METHODS.serverCheckOpinionatedPlugins](input ?? {}),
        ),
      installOpinionatedPlugin: (input) =>
        nodeSettingsRpc.request((client) =>
          client[WS_METHODS.serverInstallOpinionatedPlugin](input),
        ),
      subscribeConfig: (listener, options) => {
        let disposed = false;
        let unsubscribeCurrent: () => void = () => undefined;
        const start = (claimCatalogs: boolean) => {
          let pinned: ReadonlyMap<string, ProviderCatalog> = new Map();
          let pinnedSections: ReadonlyMap<string, ConfigSectionValue> = new Map();
          unsubscribeCurrent = transport.subscribe(
            (client) => {
              // Name the catalogs and config sections this page holds (possibly
              // none: naming opts in to the digests that fill the caches) so the
              // snapshot leaves them out, and take provider changes as deltas.
              // Older servers ignore all three and send everything.
              pinned = claimCatalogs ? providerCatalogCache.pin() : new Map();
              pinnedSections = claimCatalogs ? configSectionCache.pin() : new Map();
              return client[WS_METHODS.subscribeServerConfig]({
                providerStatuses: "delta",
                knownProviderCatalogs: [...pinned.keys()],
                knownConfigSections: [...pinnedSections.keys()],
              });
            },
            (event) => {
              // An event type from a newer node goes to the listener, which skips it.
              if (isUnknownUnionMember(event) || event.type !== "snapshot") {
                listener(event);
                return;
              }
              const withCatalogs = restoreSnapshotCatalogs(event, pinned, providerCatalogCache);
              const restored =
                withCatalogs === null
                  ? null
                  : restoreSnapshotSections(withCatalogs, pinnedSections, configSectionCache);
              if (restored !== null) {
                listener(restored);
                return;
              }
              // The server left out a catalog or section this subscription never
              // named: start over without naming any.
              void Promise.resolve().then(() => {
                if (disposed) return;
                unsubscribeCurrent();
                start(false);
              });
            },
            { ...options, tag: WS_METHODS.subscribeServerConfig },
          );
        };
        // Catalogs the page is still loading would go unnamed, and the server
        // would send them all again: the first subscription waits for them.
        const loading = providerCatalogCache.loaded();
        if (loading === null) {
          start(true);
        } else {
          void loading.then(() => {
            if (!disposed) start(true);
          });
        }
        return () => {
          disposed = true;
          unsubscribeCurrent();
        };
      },
      subscribeLifecycle: (listener, options) =>
        transport.subscribe((client) => client[WS_METHODS.subscribeServerLifecycle]({}), listener, {
          ...options,
          tag: WS_METHODS.subscribeServerLifecycle,
        }),
      subscribeAuthAccess: (listener, options) =>
        transport.subscribe((client) => client[WS_METHODS.subscribeAuthAccess]({}), listener, {
          ...options,
          tag: WS_METHODS.subscribeAuthAccess,
        }),
    },
    guestShare: lazyGuestShareRpc(transport),
    nodeBrowser: {
      read: (input) => transport.request((client) => client[NODE_BROWSER_WS_METHODS.read](input)),
      command: (input) =>
        transport.request((client) => client[NODE_BROWSER_WS_METHODS.command](input)),
      // Input is never retried: a click or a key cannot be taken back.
      input: (input) => transport.request((client) => client[NODE_BROWSER_WS_METHODS.input](input)),
      subscribe: (listener, subscribeOptions) =>
        transport.subscribe((client) => client[NODE_BROWSER_WS_METHODS.subscribe]({}), listener, {
          ...subscribeOptions,
          tag: NODE_BROWSER_WS_METHODS.subscribe,
        }),
      ...(options?.openNodeBrowserFrameSource
        ? { openFrameSource: options.openNodeBrowserFrameSource }
        : {}),
      ...(options?.openHandoffFrameSource
        ? { openHandoffFrameSource: options.openHandoffFrameSource }
        : {}),
    },
    ...(options?.previewTunnelSocketUrl
      ? { previewTunnel: { socketUrl: options.previewTunnelSocketUrl } }
      : {}),
    providerSignIn: {
      subscribe: (input, listener, options) =>
        nodeSettingsRpc.subscribe(
          (client) => client[WS_METHODS.providerSignInSubscribe](input),
          listener,
          { ...options, tag: WS_METHODS.providerSignInSubscribe },
        ),
      start: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.providerSignInStart](input)),
      respond: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.providerSignInRespond](input)),
    },
    keybindings: {
      replaceCustom: (input) =>
        transport.request((client) => client[WS_METHODS.keybindingsReplaceCustom](input)),
    },
    mcp: {
      listWorkspaces: () =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.mcpListWorkspaces]({})),
      listServers: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.mcpListServers](input)),
      upsertServer: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.mcpUpsertServer](input)),
      setServerEnabled: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.mcpSetServerEnabled](input)),
      removeServer: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.mcpRemoveServer](input)),
      reloadServers: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.mcpReloadServers](input)),
      startOauthLogin: (input) =>
        nodeSettingsRpc.request((client) => client[WS_METHODS.mcpStartOauthLogin](input)),
    },
    orchestration: {
      dispatchCommand: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.dispatchCommand](input)),
      getTurnDiff: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.getTurnDiff](input)),
      getWorkflowScript: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.getWorkflowScript](input)),
      getTaskOutput: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.getTaskOutput](input)),
      stopBackgroundTask: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.stopBackgroundTask](input)),
      messageBackgroundTask: (input) =>
        transport.request((client) =>
          client[ORCHESTRATION_WS_METHODS.messageBackgroundTask](input),
        ),
      getFullThreadDiff: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.getFullThreadDiff](input)),
      searchThreadMessages: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.searchThreadMessages](input)),
      getThreadWindow: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.getThreadWindow](input)),
      getThreadShells: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.getThreadShells](input)),
      getThreadHistoryPage: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.getThreadHistoryPage](input)),
      getActivityPayload: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.getActivityPayload](input)),
      getMessageText: (input) =>
        transport.request((client) => client[ORCHESTRATION_WS_METHODS.getMessageText](input)),
      setThreadHistoryRecovery: (input) =>
        transport.request((client) =>
          client[ORCHESTRATION_WS_METHODS.setThreadHistoryRecovery](input),
        ),
      subscribeShell: (listener, options) => {
        const assembler = createShellSnapshotAssembler();
        return transport.subscribe(
          (client) => {
            // Every attempt starts a fresh stream; pages never span two.
            assembler.reset();
            return client[ORCHESTRATION_WS_METHODS.subscribeShell]({
              ...resumeInput(options),
              // Bounded messages: a large shell stays under the relay's
              // message cap. Older servers ignore this and send one item.
              snapshotDelivery: "paged",
              ...(options?.archivedThreads === undefined
                ? {}
                : { archivedThreads: options.archivedThreads }),
            });
          },
          (item) => {
            const delivered = assembler.accept(item);
            if (delivered !== null) listener(delivered);
          },
          transportSubscribeOptions(options, ORCHESTRATION_WS_METHODS.subscribeShell),
        );
      },
      subscribeThread: (input, listener, options) =>
        transport.subscribe(
          (client) =>
            threadSubscriptionStream(options, (resume) =>
              client[ORCHESTRATION_WS_METHODS.subscribeThread]({ ...input, ...resume }),
            ),
          listener,
          transportSubscribeOptions(options, ORCHESTRATION_WS_METHODS.subscribeThread),
        ),
      subscribeThreadWindow: (input, listener, options) =>
        transport.subscribe(
          (client) =>
            threadSubscriptionStream(options, (resume) =>
              client[ORCHESTRATION_WS_METHODS.subscribeThreadWindow]({ ...input, ...resume }),
            ),
          listener,
          transportSubscribeOptions(options, ORCHESTRATION_WS_METHODS.subscribeThreadWindow),
        ),
    },
    contextHandoff: {
      getInspectionSummary: (input) =>
        transport.request((client) =>
          client[CONTEXT_HANDOFF_WS_METHODS.getInspectionSummary](input),
        ),
      listInspectionEntries: (input) =>
        transport.request((client) =>
          client[CONTEXT_HANDOFF_WS_METHODS.listInspectionEntries](input),
        ),
      readRawPayloadChunk: (input) =>
        transport.request((client) =>
          client[CONTEXT_HANDOFF_WS_METHODS.readRawPayloadChunk](input),
        ),
      readExportChunk: (input) =>
        transport.request((client) => client[CONTEXT_HANDOFF_WS_METHODS.readExportChunk](input)),
    },
    automationCentre: {
      snapshot: (input) =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.automationCentre](input),
        ),
      command: (input) =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.automationCommand](input),
        ),
      hook: (input) =>
        agentControlRpc.request((client) => client[AGENT_CONTROL_WS_METHODS.automationHook](input)),
    },
    notes: {
      list: (input) => workTrackingRpc.request((client) => client[WS_METHODS.notesList](input)),
      command: (input) =>
        workTrackingRpc.request((client) => client[WS_METHODS.notesCommand](input)),
    },
    push: {
      registerDevice: (input) =>
        transport.request((client) => client[WS_METHODS.pushRegisterDevice](input)),
      unregisterDevice: (input) =>
        transport.request((client) => client[WS_METHODS.pushUnregisterDevice](input)),
      setPresence: (input) =>
        transport.request((client) => client[WS_METHODS.pushSetPresence](input)),
    },
    // The proposal reads always ask for the tolerant plan view: this client decodes
    // a plan kind it does not know as `unsupported`, so the node sends every kind.
    agentControl: {
      listProposals: (input) =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.listProposals]({ ...input, planView: "tolerant" }),
        ),
      getProposal: (input) =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.getProposal]({ ...input, planView: "tolerant" }),
        ),
      acceptProposal: (input) =>
        agentControlRpc.request((client) => client[AGENT_CONTROL_WS_METHODS.acceptProposal](input)),
      rejectProposal: (input) =>
        agentControlRpc.request((client) => client[AGENT_CONTROL_WS_METHODS.rejectProposal](input)),
      subscribeProposals: (listener, options) =>
        agentControlRpc.subscribe(
          // Receipt-only delegated-return updates; an older node ignores the option and
          // sends whole proposals, which the queue applies the same way.
          (client) =>
            client[AGENT_CONTROL_WS_METHODS.subscribeProposals]({
              planView: "tolerant",
              returnUpdates: "receipt",
            }),
          listener,
          { ...options, tag: AGENT_CONTROL_WS_METHODS.subscribeProposals },
        ),
      publishNodeDirectory: projectCopy.publishNodeDirectory,
      reportClientExecution: projectCopy.reportClientExecution,
      listIntegrations: () =>
        agentControlRpc.request((client) => client[AGENT_CONTROL_WS_METHODS.listIntegrations]({})),
      createIntegration: (input) =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.createIntegration](input),
        ),
      updateIntegration: (input) =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.updateIntegration](input),
        ),
      resumeIntegrationPairing: (input) =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.resumeIntegrationPairing](input),
        ),
      revokeIntegration: (input) =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.revokeIntegration](input),
        ),
      deleteIntegration: (input) =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.deleteIntegration](input),
        ),
      listMcpInstallations: () =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.listMcpInstallations]({}),
        ),
      connectMcpInstallation: (input) =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.connectMcpInstallation](input),
        ),
      repairMcpInstallation: (input) =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.repairMcpInstallation](input),
        ),
      disconnectMcpInstallation: (input) =>
        agentControlRpc.request((client) =>
          client[AGENT_CONTROL_WS_METHODS.disconnectMcpInstallation](input),
        ),
    },
  };
}
