import type { RelayEffectiveRole } from "@ryco/contracts";
import { AGENT_CONTROL_WS_METHODS } from "@ryco/contracts/agent-control-constants";
import { DEVICE_WS_METHODS } from "@ryco/contracts/device";
import { GUEST_SHARE_WS_METHODS } from "@ryco/contracts/guest-share-methods";
import { NODE_BROWSER_WS_METHODS } from "@ryco/contracts/node-browser";
import { NODE_LINK_WS_METHODS } from "@ryco/contracts/node-link-methods";
import {
  CONTEXT_HANDOFF_WS_METHODS,
  ORCHESTRATION_WS_METHODS,
} from "@ryco/contracts/orchestration";
import { PROJECT_COPY_WS_METHODS } from "@ryco/contracts/project-copy-methods";
import { WS_METHODS } from "@ryco/contracts/rpc";

export type RpcMethod =
  | (typeof WS_METHODS)[keyof typeof WS_METHODS]
  | (typeof PROJECT_COPY_WS_METHODS)[keyof typeof PROJECT_COPY_WS_METHODS]
  | (typeof ORCHESTRATION_WS_METHODS)[keyof typeof ORCHESTRATION_WS_METHODS]
  | (typeof CONTEXT_HANDOFF_WS_METHODS)[keyof typeof CONTEXT_HANDOFF_WS_METHODS]
  | (typeof DEVICE_WS_METHODS)[keyof typeof DEVICE_WS_METHODS]
  | (typeof NODE_BROWSER_WS_METHODS)[keyof typeof NODE_BROWSER_WS_METHODS]
  | (typeof NODE_LINK_WS_METHODS)[keyof typeof NODE_LINK_WS_METHODS]
  | (typeof AGENT_CONTROL_WS_METHODS)[keyof typeof AGENT_CONTROL_WS_METHODS]
  | (typeof GUEST_SHARE_WS_METHODS)[keyof typeof GUEST_SHARE_WS_METHODS];

/**
 * `relay_native`: a Hub relay channel whose E2EE handshake authenticated a
 * native device (account-enrolled or locally verified). The server decides
 * from the channel; a client cannot see that, so it treats the class as viewer.
 */
export type RpcAccess = RelayEffectiveRole | "authenticated" | "direct_owner" | "relay_native";

export const RPC_ACCESS_POLICY = {
  // A link decides what another machine may do on this node: owner calls, reads included
  // (the list names the machines). A link's own session is at most an operator, so a linked
  // node can never create or widen links.
  [NODE_LINK_WS_METHODS.list]: "owner",
  [NODE_LINK_WS_METHODS.prepareOutbound]: "owner",
  [NODE_LINK_WS_METHODS.prepareInbound]: "owner",
  [NODE_LINK_WS_METHODS.addOutbound]: "owner",
  [NODE_LINK_WS_METHODS.updateOutbound]: "owner",
  [NODE_LINK_WS_METHODS.remove]: "owner",
  [WS_METHODS.serverGetProjectPreferences]: "viewer",
  [WS_METHODS.storageScan]: "owner",
  [WS_METHODS.storagePreview]: "owner",
  [WS_METHODS.storageExecute]: "owner",
  [WS_METHODS.storageRemoveDatabaseBackup]: "owner",
  [WS_METHODS.storageDatabaseCompactionStatus]: "owner",
  [WS_METHODS.storageStartDatabaseCompaction]: "owner",
  [WS_METHODS.sessionImportSources]: "owner",
  [WS_METHODS.sessionImportReconcile]: "owner",
  [WS_METHODS.sessionImportAdopt]: "owner",
  [WS_METHODS.sessionImportDiscover]: "owner",
  [WS_METHODS.sessionImportRun]: "owner",
  [AGENT_CONTROL_WS_METHODS.automationCentre]: "owner",
  [AGENT_CONTROL_WS_METHODS.automationCommand]: "owner",
  [AGENT_CONTROL_WS_METHODS.automationHook]: "owner",
  [DEVICE_WS_METHODS.read]: "viewer",
  [DEVICE_WS_METHODS.subscribeEvents]: "viewer",
  [DEVICE_WS_METHODS.lifecycle]: "owner",
  [DEVICE_WS_METHODS.input]: "owner",
  [DEVICE_WS_METHODS.app]: "owner",
  [DEVICE_WS_METHODS.recording]: "owner",
  // A node browser page is as private as terminal output (its sessions, its logins), and
  // driving it reaches what the node reaches: the terminal tier, reads included.
  // Guest sharing hands a thread to someone outside the node and decides what reaches its
  // agent: creating, watching, revoking and approving are owner-only, reads included.
  [GUEST_SHARE_WS_METHODS.create]: "owner",
  [GUEST_SHARE_WS_METHODS.subscribe]: "owner",
  [GUEST_SHARE_WS_METHODS.revoke]: "owner",
  [GUEST_SHARE_WS_METHODS.revokeAll]: "owner",
  [GUEST_SHARE_WS_METHODS.removeGuest]: "owner",
  [GUEST_SHARE_WS_METHODS.decideMessage]: "owner",
  [NODE_BROWSER_WS_METHODS.read]: "operator",
  [NODE_BROWSER_WS_METHODS.subscribe]: "operator",
  [NODE_BROWSER_WS_METHODS.command]: "operator",
  [NODE_BROWSER_WS_METHODS.input]: "operator",
  // Agent Control approval decisions authorize agent-requested mutations
  // and the queue exposes prompt summaries and target metadata, so the
  // whole surface is owner-only — including reads and the push stream.
  [AGENT_CONTROL_WS_METHODS.acceptProposal]: "owner",
  [AGENT_CONTROL_WS_METHODS.getProposal]: "owner",
  [AGENT_CONTROL_WS_METHODS.listProposals]: "owner",
  [AGENT_CONTROL_WS_METHODS.rejectProposal]: "owner",
  [AGENT_CONTROL_WS_METHODS.subscribeProposals]: "owner",
  [AGENT_CONTROL_WS_METHODS.listIntegrations]: "owner",
  [AGENT_CONTROL_WS_METHODS.createIntegration]: "owner",
  [AGENT_CONTROL_WS_METHODS.updateIntegration]: "owner",
  [AGENT_CONTROL_WS_METHODS.resumeIntegrationPairing]: "owner",
  [AGENT_CONTROL_WS_METHODS.revokeIntegration]: "owner",
  [AGENT_CONTROL_WS_METHODS.deleteIntegration]: "owner",
  [AGENT_CONTROL_WS_METHODS.listMcpInstallations]: "owner",
  [AGENT_CONTROL_WS_METHODS.connectMcpInstallation]: "owner",
  [AGENT_CONTROL_WS_METHODS.repairMcpInstallation]: "owner",
  [AGENT_CONTROL_WS_METHODS.disconnectMcpInstallation]: "owner",
  // Publishes the nodes this owner client knows; reports the outcome of a copy it approved.
  [AGENT_CONTROL_WS_METHODS.publishNodeDirectory]: "owner",
  [AGENT_CONTROL_WS_METHODS.reportClientExecution]: "owner",
  [WS_METHODS.atlassianDisconnect]: "owner",
  [WS_METHODS.atlassianGetProjectLink]: "owner",
  [WS_METHODS.atlassianListConnections]: "owner",
  [WS_METHODS.atlassianListResources]: "owner",
  [WS_METHODS.atlassianRefresh]: "owner",
  [WS_METHODS.atlassianSaveManualBitbucketToken]: "owner",
  [WS_METHODS.atlassianSaveManualJiraToken]: "owner",
  [WS_METHODS.atlassianSaveProjectLink]: "owner",
  [WS_METHODS.atlassianStartOAuth]: "owner",
  [WS_METHODS.chatAttachmentsCreateFileUpload]: "operator",
  [WS_METHODS.chatAttachmentsReadChunk]: "viewer",
  [WS_METHODS.filesystemBrowse]: "operator",
  [WS_METHODS.gitArchiveWorktree]: "operator",
  [WS_METHODS.gitCreateWorktreeForProject]: "operator",
  [WS_METHODS.gitDeleteWorktree]: "operator",
  [WS_METHODS.lifecycleListWorkspaces]: "operator",
  [WS_METHODS.lifecyclePreviewWorkspace]: "operator",
  [WS_METHODS.lifecycleApplyWorkspace]: "operator",
  [WS_METHODS.lifecycleSuggestions]: "operator",
  [WS_METHODS.lifecycleListTrash]: "viewer",
  [WS_METHODS.lifecycleDiskUsage]: "operator",
  [WS_METHODS.lifecycleSummarizeChanges]: "operator",
  [WS_METHODS.gitFindWorktreeForOrigin]: "operator",
  [WS_METHODS.gitPreparePullRequestThread]: "operator",
  [WS_METHODS.gitResolvePullRequest]: "operator",
  [WS_METHODS.gitRestoreWorktree]: "operator",
  [WS_METHODS.gitRunStackedAction]: "operator",
  // Progress carries commit subjects and hook output, like the run itself.
  [WS_METHODS.gitResumeStackedAction]: "operator",
  [WS_METHODS.gitCancelStackedAction]: "operator",
  [WS_METHODS.keybindingsReplaceCustom]: "owner",
  [WS_METHODS.mcpListServers]: "owner",
  [WS_METHODS.mcpListWorkspaces]: "owner",
  [WS_METHODS.mcpReloadServers]: "owner",
  [WS_METHODS.mcpRemoveServer]: "owner",
  [WS_METHODS.mcpSetServerEnabled]: "owner",
  [WS_METHODS.mcpStartOauthLogin]: "owner",
  [WS_METHODS.mcpUpsertServer]: "owner",
  [ORCHESTRATION_WS_METHODS.dispatchCommand]: "operator",
  [ORCHESTRATION_WS_METHODS.getFullThreadDiff]: "viewer",
  [ORCHESTRATION_WS_METHODS.getTurnDiff]: "viewer",
  // File-content reads match projectsReadFile/filesystemBrowse: operator,
  // not viewer — scripts and task outputs can carry prompts and secrets.
  [ORCHESTRATION_WS_METHODS.getTaskOutput]: "operator",
  [ORCHESTRATION_WS_METHODS.getThreadHistoryPage]: "viewer",
  // The full payload of an activity the window already sent as a preview.
  [ORCHESTRATION_WS_METHODS.getActivityPayload]: "viewer",
  [ORCHESTRATION_WS_METHODS.getMessageText]: "viewer",
  [ORCHESTRATION_WS_METHODS.getThreadWindow]: "viewer",
  // The same shells a viewer's shell subscription carries, for archived stubs.
  [ORCHESTRATION_WS_METHODS.getThreadShells]: "viewer",
  // Steers the history recovery a viewer's own thread subscription runs.
  [ORCHESTRATION_WS_METHODS.setThreadHistoryRecovery]: "viewer",
  [ORCHESTRATION_WS_METHODS.getWorkflowScript]: "operator",
  [ORCHESTRATION_WS_METHODS.stopBackgroundTask]: "operator",
  [ORCHESTRATION_WS_METHODS.messageBackgroundTask]: "operator",
  [ORCHESTRATION_WS_METHODS.searchThreadMessages]: "viewer",
  [ORCHESTRATION_WS_METHODS.subscribeShell]: "viewer",
  [ORCHESTRATION_WS_METHODS.subscribeThread]: "viewer",
  [ORCHESTRATION_WS_METHODS.subscribeThreadWindow]: "viewer",
  [CONTEXT_HANDOFF_WS_METHODS.getInspectionSummary]: "viewer",
  [CONTEXT_HANDOFF_WS_METHODS.listInspectionEntries]: "viewer",
  [CONTEXT_HANDOFF_WS_METHODS.readRawPayloadChunk]: "viewer",
  [CONTEXT_HANDOFF_WS_METHODS.readExportChunk]: "viewer",
  [WS_METHODS.projectsAdd]: "operator",
  [WS_METHODS.projectsInitializeGit]: "operator",
  // Chat folders: the same project-mutation tier as initializeGit. The preview reports node
  // paths and folder contents, so it is not viewer-readable either.
  [WS_METHODS.projectsPromoteChatPreview]: "operator",
  [WS_METHODS.projectsPromoteChat]: "operator",
  [WS_METHODS.projectsDeleteChatFolder]: "operator",
  [WS_METHODS.projectsList]: "viewer",
  [WS_METHODS.projectsListEntries]: "operator",
  [WS_METHODS.projectsReadFile]: "operator",
  [WS_METHODS.projectsReadIcon]: "viewer",
  [WS_METHODS.projectsReadFileBinary]: "operator",
  [WS_METHODS.projectsReadFileChunk]: "operator",
  // Reports a file's existence and content hash wherever projectsReadFile reaches, never its
  // content: the same tier as the read it revalidates.
  [WS_METHODS.projectsSubscribeFileChanges]: "operator",
  [WS_METHODS.projectsSearchEntries]: "operator",
  [WS_METHODS.projectsSearchContent]: "operator",
  [WS_METHODS.projectsStageFileReference]: "operator",
  [WS_METHODS.projectsWriteFile]: "operator",
  // Cross-node project copy: node paths and folder search like filesystemBrowse, repository
  // content like projectsReadFile, and the import creates a project like projectsAdd.
  [PROJECT_COPY_WS_METHODS.pathHints]: "operator",
  [PROJECT_COPY_WS_METHODS.searchDirectories]: "operator",
  [PROJECT_COPY_WS_METHODS.previewDestination]: "operator",
  [PROJECT_COPY_WS_METHODS.checkRemoteAccess]: "operator",
  [PROJECT_COPY_WS_METHODS.exportInspect]: "operator",
  [PROJECT_COPY_WS_METHODS.exportStart]: "operator",
  [PROJECT_COPY_WS_METHODS.exportReadChunk]: "operator",
  [PROJECT_COPY_WS_METHODS.exportDispose]: "operator",
  [PROJECT_COPY_WS_METHODS.transferBegin]: "operator",
  [PROJECT_COPY_WS_METHODS.transferAppend]: "operator",
  [PROJECT_COPY_WS_METHODS.transferCommit]: "operator",
  [PROJECT_COPY_WS_METHODS.transferAbort]: "operator",
  [PROJECT_COPY_WS_METHODS.importStart]: "operator",
  [PROJECT_COPY_WS_METHODS.subscribeImport]: "operator",
  [PROJECT_COPY_WS_METHODS.cancelImport]: "operator",
  [PROJECT_COPY_WS_METHODS.listImports]: "operator",
  [PROJECT_COPY_WS_METHODS.discardImport]: "operator",
  [WS_METHODS.serverCheckOpinionatedPlugins]: "owner",
  [WS_METHODS.serverDiscoverSourceControl]: "owner",
  [WS_METHODS.serverGetAdvertisedEndpoints]: "viewer",
  [WS_METHODS.serverGetConfig]: "viewer",
  [WS_METHODS.serverGetDiagnosticsMetrics]: "owner",
  [WS_METHODS.serverGetDiagnosticsSnapshot]: "owner",
  // Machine load and free space only: no paths, processes or names.
  [WS_METHODS.serverGetHostResources]: "viewer",
  [WS_METHODS.serverSignalDiagnosticProcess]: "owner",
  [WS_METHODS.serverGetResourceTelemetryHistory]: "owner",
  [WS_METHODS.serverRetryResourceTelemetry]: "owner",
  [WS_METHODS.serverGetSettings]: "viewer",
  [WS_METHODS.serverGetStatistics]: "owner",
  [WS_METHODS.serverGetUsageSummary]: "owner",
  [WS_METHODS.serverInstallOpinionatedPlugin]: "owner",
  [WS_METHODS.serverListOpinionatedPlugins]: "owner",
  [WS_METHODS.serverSearchAcpRegistry]: "viewer",
  [WS_METHODS.serverInstallAcpRegistry]: "owner",
  [WS_METHODS.serverGetAcpRegistryAuthMethods]: "owner",
  [WS_METHODS.serverAuthenticateAcpRegistry]: "owner",
  [WS_METHODS.serverReadCodexResetCredits]: "owner",
  [WS_METHODS.serverConsumeCodexResetCredit]: "owner",
  // Hub snapshots expose account emails and the test reaches an arbitrary URL with a key.
  [WS_METHODS.serverReadCliProxyHubs]: "owner",
  [WS_METHODS.serverTestCliProxyHub]: "owner",
  [WS_METHODS.serverGetKanban]: "owner",
  [WS_METHODS.serverSaveKanban]: "owner",
  [WS_METHODS.serverListLocalTasks]: "owner",
  [WS_METHODS.serverGetLocalTask]: "owner",
  [WS_METHODS.serverCreateLocalTask]: "owner",
  [WS_METHODS.serverUpdateLocalTask]: "owner",
  [WS_METHODS.serverDeleteLocalTask]: "owner",
  [WS_METHODS.serverDelegateLocalTask]: "owner",
  [WS_METHODS.serverCreateLocalTaskFileUpload]: "owner",
  [WS_METHODS.serverAddLocalTaskFile]: "owner",
  [WS_METHODS.serverRemoveLocalTaskFile]: "owner",
  [WS_METHODS.serverSubscribeLocalTaskChanges]: "owner",
  [WS_METHODS.serverGetDailyRecap]: "owner",
  [WS_METHODS.notesList]: "viewer",
  [WS_METHODS.notesCommand]: "operator",
  [WS_METHODS.serverRefreshProviders]: "owner",
  // Sign-in runs a provider login on the node and shows its device code to every follower.
  [WS_METHODS.providerSignInSubscribe]: "owner",
  [WS_METHODS.providerSignInStart]: "owner",
  [WS_METHODS.providerSignInRespond]: "owner",
  [WS_METHODS.serverUpdateProvider]: "owner",
  // Anyone using a client of the node counts as someone an unattended update must not disturb.
  // It only delays updates (a node-side timestamp, rate-limited per session); it never starts,
  // allows or reads one.
  [WS_METHODS.serverNoteClientInteraction]: "viewer",
  [WS_METHODS.serverSetConnectionVisibility]: "viewer",
  [WS_METHODS.serverSubscribeNodeUpdate]: "viewer",
  [WS_METHODS.serverCheckNodeUpdate]: "owner",
  [WS_METHODS.serverUpdateNode]: "owner",
  [WS_METHODS.serverUpdateSettings]: "owner",
  [WS_METHODS.serverUpsertKeybinding]: "owner",
  [WS_METHODS.shellOpenInEditor]: "operator",
  [WS_METHODS.sourceControlAddChangeRequestComment]: "operator",
  [WS_METHODS.sourceControlAddChangeRequestCommentReaction]: "operator",
  [WS_METHODS.sourceControlAddIssueComment]: "operator",
  [WS_METHODS.sourceControlAddIssueCommentReaction]: "operator",
  [WS_METHODS.sourceControlCloneRepository]: "operator",
  [WS_METHODS.sourceControlCreateIssue]: "operator",
  [WS_METHODS.sourceControlGetChangeRequestDetail]: "operator",
  [WS_METHODS.sourceControlGetChangeRequestFilesViewed]: "operator",
  [WS_METHODS.sourceControlSetChangeRequestFileViewed]: "operator",
  [WS_METHODS.sourceControlGetChangeRequestDiff]: "operator",
  [WS_METHODS.sourceControlGetIssue]: "operator",
  [WS_METHODS.sourceControlGetWorkflowJobLog]: "operator",
  [WS_METHODS.sourceControlGetWorkflowRunJobs]: "operator",
  [WS_METHODS.sourceControlListChangeRequests]: "operator",
  [WS_METHODS.sourceControlListInvolvedChangeRequests]: "operator",
  [WS_METHODS.sourceControlListIssueAssignees]: "operator",
  [WS_METHODS.sourceControlListIssueLabels]: "operator",
  [WS_METHODS.sourceControlGetGitHubProjectBoard]: "owner",
  [WS_METHODS.sourceControlListIssues]: "operator",
  [WS_METHODS.sourceControlListWorkflowRuns]: "operator",
  [WS_METHODS.sourceControlLookupRepository]: "operator",
  [WS_METHODS.sourceControlMergeChangeRequest]: "operator",
  [WS_METHODS.sourceControlPublishRepository]: "operator",
  [WS_METHODS.sourceControlRerunWorkflow]: "operator",
  [WS_METHODS.sourceControlGetChangeRequestActivity]: "operator",
  [WS_METHODS.sourceControlGetChangeRequestFileContents]: "operator",
  [WS_METHODS.sourceControlSubmitChangeRequestReview]: "operator",
  [WS_METHODS.sourceControlTransferReviewDraft]: "owner",
  [WS_METHODS.sourceControlReplyToReviewThread]: "operator",
  [WS_METHODS.sourceControlSetReviewThreadResolved]: "operator",
  [WS_METHODS.sourceControlUpdateChangeRequestComment]: "operator",
  [WS_METHODS.sourceControlUpdateChangeRequest]: "operator",
  [WS_METHODS.sourceControlCreateChangeRequest]: "operator",
  [WS_METHODS.sourceControlListChangeRequestTemplates]: "operator",
  [WS_METHODS.sourceControlLinkWorktreePullRequest]: "operator",
  [WS_METHODS.sourceControlDismissWorktreePullRequest]: "operator",
  // Wakes the thread's agent later, with the thread's permissions: an operator mutation.
  [WS_METHODS.sourceControlSetPullRequestWatch]: "operator",
  [WS_METHODS.sourceControlSearchChangeRequests]: "operator",
  [WS_METHODS.sourceControlSearchIssues]: "operator",
  [WS_METHODS.sourceControlSearchRepositories]: "operator",
  [WS_METHODS.subscribeAuthAccess]: "direct_owner",
  [WS_METHODS.authIssueLinkedDirectAccess]: "relay_native",
  // A native device registers itself; the node reads which one from the channel.
  [WS_METHODS.pushRegisterDevice]: "relay_native",
  [WS_METHODS.pushUnregisterDevice]: "relay_native",
  [WS_METHODS.pushSetPresence]: "relay_native",
  [WS_METHODS.subscribeServerConfig]: "viewer",
  [WS_METHODS.subscribeServerLifecycle]: "viewer",
  [WS_METHODS.subscribeTerminalEvents]: "operator",
  [WS_METHODS.subscribeVcsStatus]: "operator",
  [WS_METHODS.terminalClear]: "operator",
  [WS_METHODS.terminalClose]: "operator",
  [WS_METHODS.terminalDetachOutput]: "operator",
  [WS_METHODS.linkedQueueMutation]: "operator",
  [WS_METHODS.inspectThreadTerminals]: "operator",
  [WS_METHODS.terminalOpen]: "operator",
  [WS_METHODS.terminalResize]: "operator",
  [WS_METHODS.terminalRestart]: "operator",
  [WS_METHODS.terminalWrite]: "operator",
  [WS_METHODS.textGenerationAskSideQuestion]: "operator",
  [WS_METHODS.textGenerationCancelSideQuestion]: "operator",
  // Cloud transcription spends the environment's provider keys: whoever may operate it.
  [WS_METHODS.voiceGetStatus]: "operator",
  [WS_METHODS.voiceUploadChunk]: "operator",
  [WS_METHODS.voiceTranscribe]: "operator",
  [WS_METHODS.voiceCancelUpload]: "operator",
  [WS_METHODS.textGenerationGenerateBranchName]: "operator",
  [WS_METHODS.textGenerationGenerateIssueContent]: "operator",
  // Same query as orchestration.searchThreadMessages, so the same tier.
  [WS_METHODS.searchThreadMessages]: "viewer",
  [WS_METHODS.threadsSetManualBucket]: "operator",
  [WS_METHODS.threadsSetManualPosition]: "operator",
  // Creates a thread (and possibly a worktree) without starting a turn, like dispatchCommand.
  [WS_METHODS.threadsFork]: "operator",
  // Renames the thread, as an operator's thread.meta.update may, with one text generation call.
  [WS_METHODS.threadsRegenerateTitle]: "operator",
  // The same tier as a fork on the node itself: the caller's own role on this node decides, never
  // anything the carried conversation says about its source.
  [WS_METHODS.threadsForkCarried]: "operator",
  // Finishes a move that `threads.forkCarried` accepted: the same tier, the same key.
  [WS_METHODS.threadsForkCarriedArrive]: "operator",
  // The servers a thread's agents and terminals started: ports, pids, process names and page
  // titles, which an operator who can open the thread's terminal sees there anyway.
  [WS_METHODS.threadsSubscribeLocalServers]: "operator",
  // Stops only a server the node attributes to that thread again at stop time, never the node,
  // an agent CLI or a terminal shell: no more than closing the thread's terminal does.
  [WS_METHODS.threadsStopLocalServer]: "operator",
  // Carries a secret the owner types for an agent's request and writes it into the thread's
  // checkout: owners only, like the account and integration tokens they save.
  [WS_METHODS.secretsAnswerRequest]: "owner",
  // Reads the owner's secret manager (and may raise its unlock prompt on the node); answers only
  // whether a reference resolves, never the value: owners only, like the settings that hold them.
  [WS_METHODS.secretsCheckReferences]: "owner",
  // Ends an agent's hand-off of a browser tab or terminal of the node: the owner's, like the
  // sign-ins it is usually for.
  [WS_METHODS.userActionsAnswerRequest]: "owner",
  // Starts the provider process a send by the same operator would start.
  [WS_METHODS.providerPrewarmSession]: "operator",
  // Stops only a prewarmed session nobody adopted, which the same operator could have started.
  [WS_METHODS.providerReleasePrewarmedSession]: "operator",
  // Starts the provider's CLI in the directory (project settings and hooks apply), as a send does.
  [WS_METHODS.providerReadProjectCommands]: "operator",
  // Command lines and URLs only, as settings show them; never a secret.
  [WS_METHODS.toolsList]: "viewer",
  [WS_METHODS.vcsCreateRef]: "operator",
  [WS_METHODS.vcsCreateWorktree]: "operator",
  [WS_METHODS.vcsInit]: "operator",
  [WS_METHODS.vcsListRefs]: "operator",
  [WS_METHODS.vcsPrefetchWorktreeBase]: "operator",
  [WS_METHODS.vcsCancelWorktreeSetup]: "operator",
  [WS_METHODS.subscribeWorktreeSetup]: "operator",
  [WS_METHODS.vcsReadLineBlame]: "operator",
  [WS_METHODS.vcsReadImageBlob]: "operator",
  [WS_METHODS.vcsReadLocalChanges]: "operator",
  [WS_METHODS.vcsApplyIndexPatch]: "operator",
  [WS_METHODS.vcsReadComparison]: "operator",
  [WS_METHODS.vcsPull]: "operator",
  [WS_METHODS.vcsRefreshStatus]: "operator",
  [WS_METHODS.vcsRemoveWorktree]: "operator",
  [WS_METHODS.vcsSwitchRef]: "operator",
  [WS_METHODS.issuesAddComment]: "operator",
  [WS_METHODS.issuesGet]: "operator",
  [WS_METHODS.issuesSubscribeChanges]: "operator",
  [WS_METHODS.issuesList]: "operator",
  [WS_METHODS.linearGetConnection]: "owner",
  // An app's call runs a tool of the thread's MCP server as the thread's agent could, under the
  // thread's access mode; approvals it raises are answered like the agent's (operator).
  [WS_METHODS.mcpAppCall]: "operator",
  [WS_METHODS.mcpAppCancel]: "operator",
  [WS_METHODS.linearRemoveApiKey]: "owner",
  [WS_METHODS.linearSaveApiKey]: "owner",
  [WS_METHODS.workItemsAddComment]: "operator",
  [WS_METHODS.workItemsEditComment]: "operator",
  [WS_METHODS.workItemsGet]: "viewer",
  [WS_METHODS.workItemsList]: "viewer",
  [WS_METHODS.workItemsListProjects]: "viewer",
  [WS_METHODS.workItemsListTransitions]: "viewer",
  [WS_METHODS.workItemsSearch]: "viewer",
  [WS_METHODS.workItemsTransition]: "operator",
  [WS_METHODS.workItemsUpdate]: "operator",
  [WS_METHODS.worktreesSetManualPosition]: "operator",
} as const satisfies Record<RpcMethod, RpcAccess>;

export function rpcAccessFor(method: string): RpcAccess {
  if (!Object.hasOwn(RPC_ACCESS_POLICY, method)) {
    throw new Error("RPC method has no explicit access classification.");
  }
  return RPC_ACCESS_POLICY[method as RpcMethod];
}

/**
 * What a lost response means for each method — an effect classification, kept
 * apart from the access tiers above on purpose: file, VCS, and source-control
 * reads are operator-tier, so a tier says nothing about whether a request
 * changed anything.
 *
 * - `read` observes node state, or refreshes derived state the node would
 *   regenerate anyway. Losing or repeating one is harmless, so a dropped relay
 *   never leaves its delivery uncertain.
 * - `receipted` changes node state at most once per client-supplied id, and the
 *   node enforces that with a persisted receipt it consults before executing.
 *   Only these may be replayed — unchanged, id included — after a reconnect.
 * - `mutation` is everything else. Its delivery is uncertain whenever the relay
 *   drops before a response, and it is never replayed automatically.
 */
export type RpcDeliveryEffect = "read" | "receipted" | "mutation";

export const RPC_DELIVERY_EFFECT_POLICY = {
  [NODE_LINK_WS_METHODS.list]: "read",
  // Each mints a credential or redeems one: never replayed.
  [NODE_LINK_WS_METHODS.prepareOutbound]: "mutation",
  [NODE_LINK_WS_METHODS.prepareInbound]: "mutation",
  [NODE_LINK_WS_METHODS.addOutbound]: "mutation",
  [NODE_LINK_WS_METHODS.updateOutbound]: "mutation",
  [NODE_LINK_WS_METHODS.remove]: "mutation",
  [WS_METHODS.serverGetProjectPreferences]: "read",
  [WS_METHODS.storageScan]: "read",
  [WS_METHODS.storagePreview]: "read",
  [WS_METHODS.storageExecute]: "mutation",
  [WS_METHODS.storageRemoveDatabaseBackup]: "mutation",
  [WS_METHODS.storageDatabaseCompactionStatus]: "read",
  [WS_METHODS.storageStartDatabaseCompaction]: "mutation",
  [WS_METHODS.sessionImportSources]: "read",
  [WS_METHODS.sessionImportReconcile]: "mutation",
  [WS_METHODS.sessionImportAdopt]: "mutation",
  [WS_METHODS.sessionImportDiscover]: "read",
  [WS_METHODS.sessionImportRun]: "mutation",
  [AGENT_CONTROL_WS_METHODS.automationCentre]: "read",
  [AGENT_CONTROL_WS_METHODS.automationCommand]: "mutation",
  [AGENT_CONTROL_WS_METHODS.automationHook]: "mutation",
  [DEVICE_WS_METHODS.read]: "read",
  [DEVICE_WS_METHODS.subscribeEvents]: "read",
  [DEVICE_WS_METHODS.lifecycle]: "mutation",
  [DEVICE_WS_METHODS.input]: "mutation",
  [DEVICE_WS_METHODS.app]: "mutation",
  [DEVICE_WS_METHODS.recording]: "mutation",
  [GUEST_SHARE_WS_METHODS.create]: "mutation",
  [GUEST_SHARE_WS_METHODS.subscribe]: "read",
  [GUEST_SHARE_WS_METHODS.revoke]: "mutation",
  [GUEST_SHARE_WS_METHODS.revokeAll]: "mutation",
  [GUEST_SHARE_WS_METHODS.removeGuest]: "mutation",
  [GUEST_SHARE_WS_METHODS.decideMessage]: "mutation",
  [NODE_BROWSER_WS_METHODS.read]: "read",
  [NODE_BROWSER_WS_METHODS.subscribe]: "read",
  [NODE_BROWSER_WS_METHODS.command]: "mutation",
  [NODE_BROWSER_WS_METHODS.input]: "mutation",
  [AGENT_CONTROL_WS_METHODS.acceptProposal]: "mutation",
  [AGENT_CONTROL_WS_METHODS.getProposal]: "read",
  [AGENT_CONTROL_WS_METHODS.listProposals]: "read",
  [AGENT_CONTROL_WS_METHODS.rejectProposal]: "mutation",
  [AGENT_CONTROL_WS_METHODS.subscribeProposals]: "read",
  [AGENT_CONTROL_WS_METHODS.listIntegrations]: "read",
  [AGENT_CONTROL_WS_METHODS.createIntegration]: "mutation",
  [AGENT_CONTROL_WS_METHODS.updateIntegration]: "mutation",
  [AGENT_CONTROL_WS_METHODS.resumeIntegrationPairing]: "mutation",
  [AGENT_CONTROL_WS_METHODS.revokeIntegration]: "mutation",
  [AGENT_CONTROL_WS_METHODS.deleteIntegration]: "mutation",
  [AGENT_CONTROL_WS_METHODS.listMcpInstallations]: "read",
  [AGENT_CONTROL_WS_METHODS.connectMcpInstallation]: "mutation",
  [AGENT_CONTROL_WS_METHODS.repairMcpInstallation]: "mutation",
  [AGENT_CONTROL_WS_METHODS.disconnectMcpInstallation]: "mutation",
  // Idempotent by client-minted id/offset; scratch state expires on its own TTL: a
  // republish replaces this client's entries. Clients publish on every connect, so a
  // dropped one must never leave the session delivery-unknown.
  [AGENT_CONTROL_WS_METHODS.publishNodeDirectory]: "read",
  [AGENT_CONTROL_WS_METHODS.reportClientExecution]: "mutation",
  [WS_METHODS.atlassianDisconnect]: "mutation",
  [WS_METHODS.atlassianGetProjectLink]: "read",
  [WS_METHODS.atlassianListConnections]: "read",
  [WS_METHODS.atlassianListResources]: "read",
  // Refreshing rotates the stored OAuth credential.
  [WS_METHODS.atlassianRefresh]: "mutation",
  [WS_METHODS.atlassianSaveManualBitbucketToken]: "mutation",
  [WS_METHODS.atlassianSaveManualJiraToken]: "mutation",
  [WS_METHODS.atlassianSaveProjectLink]: "mutation",
  [WS_METHODS.atlassianStartOAuth]: "mutation",
  [WS_METHODS.chatAttachmentsCreateFileUpload]: "mutation",
  [WS_METHODS.chatAttachmentsReadChunk]: "read",
  [WS_METHODS.filesystemBrowse]: "read",
  [WS_METHODS.gitArchiveWorktree]: "mutation",
  [WS_METHODS.gitCreateWorktreeForProject]: "mutation",
  [WS_METHODS.gitDeleteWorktree]: "mutation",
  [WS_METHODS.lifecycleListWorkspaces]: "read",
  [WS_METHODS.lifecyclePreviewWorkspace]: "read",
  [WS_METHODS.lifecycleApplyWorkspace]: "mutation",
  [WS_METHODS.lifecycleSuggestions]: "read",
  [WS_METHODS.lifecycleListTrash]: "read",
  [WS_METHODS.lifecycleDiskUsage]: "read",
  [WS_METHODS.lifecycleSummarizeChanges]: "read",
  [WS_METHODS.gitFindWorktreeForOrigin]: "read",
  [WS_METHODS.gitPreparePullRequestThread]: "mutation",
  [WS_METHODS.gitResolvePullRequest]: "read",
  [WS_METHODS.gitRestoreWorktree]: "mutation",
  [WS_METHODS.gitRunStackedAction]: "mutation",
  // Attaching again only observes: it never starts Git, so losing or repeating it is harmless.
  [WS_METHODS.gitResumeStackedAction]: "read",
  [WS_METHODS.gitCancelStackedAction]: "mutation",
  [WS_METHODS.keybindingsReplaceCustom]: "mutation",
  [WS_METHODS.mcpListServers]: "read",
  [WS_METHODS.mcpListWorkspaces]: "read",
  // Reloading restarts server processes that live sessions may be using.
  [WS_METHODS.mcpReloadServers]: "mutation",
  [WS_METHODS.mcpRemoveServer]: "mutation",
  [WS_METHODS.mcpSetServerEnabled]: "mutation",
  [WS_METHODS.mcpStartOauthLogin]: "mutation",
  [WS_METHODS.mcpUpsertServer]: "mutation",
  // The node answers a repeated commandId from its command receipt.
  [ORCHESTRATION_WS_METHODS.dispatchCommand]: "receipted",
  [ORCHESTRATION_WS_METHODS.getFullThreadDiff]: "read",
  [ORCHESTRATION_WS_METHODS.getTurnDiff]: "read",
  [ORCHESTRATION_WS_METHODS.getTaskOutput]: "read",
  [ORCHESTRATION_WS_METHODS.getThreadHistoryPage]: "read",
  [ORCHESTRATION_WS_METHODS.getActivityPayload]: "read",
  [ORCHESTRATION_WS_METHODS.getMessageText]: "read",
  [ORCHESTRATION_WS_METHODS.getThreadWindow]: "read",
  [ORCHESTRATION_WS_METHODS.getThreadShells]: "read",
  // Idempotent: it sets a mode and the server spaces recovery reads per thread.
  [ORCHESTRATION_WS_METHODS.setThreadHistoryRecovery]: "read",
  [ORCHESTRATION_WS_METHODS.getWorkflowScript]: "read",
  [ORCHESTRATION_WS_METHODS.stopBackgroundTask]: "mutation",
  [ORCHESTRATION_WS_METHODS.messageBackgroundTask]: "mutation",
  [ORCHESTRATION_WS_METHODS.searchThreadMessages]: "read",
  [ORCHESTRATION_WS_METHODS.subscribeShell]: "read",
  [ORCHESTRATION_WS_METHODS.subscribeThread]: "read",
  [ORCHESTRATION_WS_METHODS.subscribeThreadWindow]: "read",
  [CONTEXT_HANDOFF_WS_METHODS.getInspectionSummary]: "read",
  [CONTEXT_HANDOFF_WS_METHODS.listInspectionEntries]: "read",
  [CONTEXT_HANDOFF_WS_METHODS.readRawPayloadChunk]: "read",
  [CONTEXT_HANDOFF_WS_METHODS.readExportChunk]: "read",
  [WS_METHODS.projectsAdd]: "mutation",
  [WS_METHODS.projectsInitializeGit]: "mutation",
  [WS_METHODS.projectsPromoteChatPreview]: "read",
  [WS_METHODS.projectsPromoteChat]: "mutation",
  [WS_METHODS.projectsDeleteChatFolder]: "mutation",
  [WS_METHODS.projectsList]: "read",
  [WS_METHODS.projectsListEntries]: "read",
  [WS_METHODS.projectsReadFile]: "read",
  [WS_METHODS.projectsReadIcon]: "read",
  [WS_METHODS.projectsReadFileBinary]: "read",
  [WS_METHODS.projectsReadFileChunk]: "read",
  [WS_METHODS.projectsSubscribeFileChanges]: "read",
  [WS_METHODS.projectsSearchEntries]: "read",
  [WS_METHODS.projectsSearchContent]: "read",
  [WS_METHODS.projectsStageFileReference]: "mutation",
  [WS_METHODS.projectsWriteFile]: "mutation",
  // Cross-node project copy. Never `receipted`: only orchestration.dispatchCommand is
  // replayed, so a receipted method a relay drops would be neither tracked nor replayed.
  [PROJECT_COPY_WS_METHODS.pathHints]: "read",
  [PROJECT_COPY_WS_METHODS.searchDirectories]: "read",
  [PROJECT_COPY_WS_METHODS.previewDestination]: "read",
  [PROJECT_COPY_WS_METHODS.checkRemoteAccess]: "read",
  [PROJECT_COPY_WS_METHODS.exportInspect]: "read",
  [PROJECT_COPY_WS_METHODS.exportReadChunk]: "read",
  [PROJECT_COPY_WS_METHODS.subscribeImport]: "read",
  [PROJECT_COPY_WS_METHODS.listImports]: "read",
  // Idempotent by client-minted id/offset; scratch state expires on its own TTL
  // (like providerPrewarmSession and vcsPrefetchWorktreeBase). A copy makes about
  // 1,600 chunk calls, so a dropped one must not leave the session delivery-unknown.
  [PROJECT_COPY_WS_METHODS.exportStart]: "read",
  [PROJECT_COPY_WS_METHODS.exportDispose]: "read",
  [PROJECT_COPY_WS_METHODS.transferBegin]: "read",
  [PROJECT_COPY_WS_METHODS.transferAppend]: "read",
  [PROJECT_COPY_WS_METHODS.transferCommit]: "read",
  [PROJECT_COPY_WS_METHODS.transferAbort]: "read",
  // After a dropped importStart the client reads subscribeImport and resends the same
  // id and input only when the node does not know the import.
  [PROJECT_COPY_WS_METHODS.importStart]: "mutation",
  [PROJECT_COPY_WS_METHODS.cancelImport]: "mutation",
  [PROJECT_COPY_WS_METHODS.discardImport]: "mutation",
  [WS_METHODS.serverCheckOpinionatedPlugins]: "read",
  [WS_METHODS.serverDiscoverSourceControl]: "read",
  [WS_METHODS.serverGetAdvertisedEndpoints]: "read",
  // Repeating it only issues another short-lived single-use code.
  [WS_METHODS.authIssueLinkedDirectAccess]: "read",
  // The device's own alert preferences on this node (and an earlier installation's of the same
  // Hub account, which `push.unregisterDevice` may retire by its key), not workspace state.
  [WS_METHODS.pushRegisterDevice]: "read",
  [WS_METHODS.pushUnregisterDevice]: "read",
  [WS_METHODS.pushSetPresence]: "read",
  [WS_METHODS.serverGetConfig]: "read",
  [WS_METHODS.serverGetDiagnosticsMetrics]: "read",
  [WS_METHODS.serverGetDiagnosticsSnapshot]: "read",
  [WS_METHODS.serverGetHostResources]: "read",
  [WS_METHODS.serverSignalDiagnosticProcess]: "mutation",
  [WS_METHODS.serverGetResourceTelemetryHistory]: "read",
  [WS_METHODS.serverRetryResourceTelemetry]: "mutation",
  [WS_METHODS.serverGetSettings]: "read",
  [WS_METHODS.serverGetStatistics]: "read",
  [WS_METHODS.serverGetUsageSummary]: "read",
  [WS_METHODS.serverInstallOpinionatedPlugin]: "mutation",
  [WS_METHODS.serverListOpinionatedPlugins]: "read",
  [WS_METHODS.serverSearchAcpRegistry]: "read",
  [WS_METHODS.serverInstallAcpRegistry]: "mutation",
  [WS_METHODS.serverGetAcpRegistryAuthMethods]: "read",
  [WS_METHODS.serverAuthenticateAcpRegistry]: "mutation",
  [WS_METHODS.serverReadCodexResetCredits]: "read",
  [WS_METHODS.serverConsumeCodexResetCredit]: "mutation",
  [WS_METHODS.serverReadCliProxyHubs]: "read",
  [WS_METHODS.serverTestCliProxyHub]: "read",
  [WS_METHODS.serverGetKanban]: "read",
  [WS_METHODS.serverSaveKanban]: "mutation",
  [WS_METHODS.serverListLocalTasks]: "read",
  [WS_METHODS.serverGetLocalTask]: "read",
  [WS_METHODS.serverCreateLocalTask]: "mutation",
  [WS_METHODS.serverUpdateLocalTask]: "mutation",
  [WS_METHODS.serverDeleteLocalTask]: "mutation",
  [WS_METHODS.serverDelegateLocalTask]: "mutation",
  [WS_METHODS.serverCreateLocalTaskFileUpload]: "mutation",
  [WS_METHODS.serverAddLocalTaskFile]: "mutation",
  [WS_METHODS.serverRemoveLocalTaskFile]: "mutation",
  [WS_METHODS.serverSubscribeLocalTaskChanges]: "read",
  [WS_METHODS.serverGetDailyRecap]: "read",
  [WS_METHODS.notesList]: "read",
  // Creates are idempotent by note id, but the node keeps no receipt for edits.
  [WS_METHODS.notesCommand]: "mutation",
  // Re-probes provider status; the result is derived state, not a setting.
  [WS_METHODS.serverRefreshProviders]: "read",
  [WS_METHODS.providerSignInSubscribe]: "read",
  [WS_METHODS.providerSignInStart]: "mutation",
  [WS_METHODS.providerSignInRespond]: "mutation",
  [WS_METHODS.serverUpdateProvider]: "mutation",
  // Sets the node's last-interaction time to now: losing or repeating one is harmless.
  [WS_METHODS.serverNoteClientInteraction]: "read",
  [WS_METHODS.serverSetConnectionVisibility]: "read",
  [WS_METHODS.serverSubscribeNodeUpdate]: "read",
  // Asks the registry (or the desktop updater) again; it changes nothing on the node.
  [WS_METHODS.serverCheckNodeUpdate]: "read",
  [WS_METHODS.serverUpdateNode]: "mutation",
  [WS_METHODS.serverUpdateSettings]: "mutation",
  [WS_METHODS.serverUpsertKeybinding]: "mutation",
  [WS_METHODS.shellOpenInEditor]: "mutation",
  [WS_METHODS.sourceControlAddChangeRequestComment]: "mutation",
  [WS_METHODS.sourceControlAddChangeRequestCommentReaction]: "mutation",
  [WS_METHODS.sourceControlAddIssueComment]: "mutation",
  [WS_METHODS.sourceControlAddIssueCommentReaction]: "mutation",
  [WS_METHODS.sourceControlCloneRepository]: "mutation",
  [WS_METHODS.sourceControlCreateIssue]: "mutation",
  [WS_METHODS.sourceControlGetChangeRequestDetail]: "read",
  [WS_METHODS.sourceControlGetChangeRequestFilesViewed]: "read",
  [WS_METHODS.sourceControlSetChangeRequestFileViewed]: "mutation",
  [WS_METHODS.sourceControlGetChangeRequestDiff]: "read",
  [WS_METHODS.sourceControlGetIssue]: "read",
  [WS_METHODS.sourceControlGetWorkflowJobLog]: "read",
  [WS_METHODS.sourceControlGetWorkflowRunJobs]: "read",
  [WS_METHODS.sourceControlListChangeRequests]: "read",
  [WS_METHODS.sourceControlListInvolvedChangeRequests]: "read",
  [WS_METHODS.sourceControlListIssueAssignees]: "read",
  [WS_METHODS.sourceControlListIssueLabels]: "read",
  [WS_METHODS.sourceControlGetGitHubProjectBoard]: "read",
  [WS_METHODS.sourceControlListIssues]: "read",
  [WS_METHODS.sourceControlListWorkflowRuns]: "read",
  [WS_METHODS.sourceControlLookupRepository]: "read",
  [WS_METHODS.sourceControlMergeChangeRequest]: "mutation",
  [WS_METHODS.sourceControlPublishRepository]: "mutation",
  [WS_METHODS.sourceControlRerunWorkflow]: "mutation",
  [WS_METHODS.sourceControlGetChangeRequestActivity]: "read",
  [WS_METHODS.sourceControlGetChangeRequestFileContents]: "read",
  [WS_METHODS.sourceControlSubmitChangeRequestReview]: "mutation",
  [WS_METHODS.sourceControlTransferReviewDraft]: "mutation",
  [WS_METHODS.sourceControlReplyToReviewThread]: "mutation",
  [WS_METHODS.sourceControlSetReviewThreadResolved]: "mutation",
  [WS_METHODS.sourceControlUpdateChangeRequestComment]: "mutation",
  [WS_METHODS.sourceControlUpdateChangeRequest]: "mutation",
  [WS_METHODS.sourceControlCreateChangeRequest]: "mutation",
  [WS_METHODS.sourceControlListChangeRequestTemplates]: "read",
  [WS_METHODS.sourceControlLinkWorktreePullRequest]: "mutation",
  [WS_METHODS.sourceControlDismissWorktreePullRequest]: "mutation",
  [WS_METHODS.sourceControlSetPullRequestWatch]: "mutation",
  [WS_METHODS.sourceControlSearchChangeRequests]: "read",
  [WS_METHODS.sourceControlSearchIssues]: "read",
  [WS_METHODS.sourceControlSearchRepositories]: "read",
  [WS_METHODS.subscribeAuthAccess]: "read",
  [WS_METHODS.subscribeServerConfig]: "read",
  [WS_METHODS.subscribeServerLifecycle]: "read",
  [WS_METHODS.subscribeTerminalEvents]: "read",
  [WS_METHODS.subscribeVcsStatus]: "read",
  [WS_METHODS.terminalClear]: "mutation",
  [WS_METHODS.terminalClose]: "mutation",
  // Only narrows what this connection is sent; changes nothing on the node.
  [WS_METHODS.terminalDetachOutput]: "read",
  [WS_METHODS.linkedQueueMutation]: "mutation",
  [WS_METHODS.inspectThreadTerminals]: "read",
  [WS_METHODS.terminalOpen]: "mutation",
  [WS_METHODS.terminalResize]: "mutation",
  [WS_METHODS.terminalRestart]: "mutation",
  [WS_METHODS.terminalWrite]: "mutation",
  [WS_METHODS.textGenerationAskSideQuestion]: "mutation",
  [WS_METHODS.textGenerationCancelSideQuestion]: "mutation",
  // Chunks are idempotent by upload id and offset and expire on their own; only the
  // transcription itself acts (it sends audio to the provider and spends its key).
  [WS_METHODS.voiceGetStatus]: "read",
  [WS_METHODS.voiceUploadChunk]: "read",
  [WS_METHODS.voiceTranscribe]: "mutation",
  [WS_METHODS.voiceCancelUpload]: "read",
  [WS_METHODS.textGenerationGenerateBranchName]: "read",
  [WS_METHODS.textGenerationGenerateIssueContent]: "read",
  [WS_METHODS.searchThreadMessages]: "read",
  [WS_METHODS.threadsSetManualBucket]: "mutation",
  [WS_METHODS.threadsSetManualPosition]: "mutation",
  // Idempotent by forkKey: a dropped request is retried with the same key after acknowledgement.
  [WS_METHODS.threadsFork]: "mutation",
  [WS_METHODS.threadsRegenerateTitle]: "mutation",
  // Idempotent by forkKey and the carried conversation's digest, like `threads.fork`.
  [WS_METHODS.threadsForkCarried]: "mutation",
  // Idempotent by forkKey: once the files arrived, a repeat answers with the same worktree.
  [WS_METHODS.threadsForkCarriedArrive]: "mutation",
  [WS_METHODS.threadsSubscribeLocalServers]: "read",
  // Signals a process group: never replayed (a repeat finds the server gone).
  [WS_METHODS.threadsStopLocalServer]: "mutation",
  // Writes a file and closes the request: never replayed (a repeat finds it answered).
  [WS_METHODS.secretsAnswerRequest]: "mutation",
  // Reads only; a repeat answers from the node's cache or reads again.
  [WS_METHODS.secretsCheckReferences]: "read",
  // Closes the request: never replayed (a repeat finds it resolved).
  [WS_METHODS.userActionsAnswerRequest]: "mutation",
  // Idempotent per thread: a repeat finds the session it already started.
  [WS_METHODS.providerPrewarmSession]: "read",
  // Idempotent per thread: a repeat finds nothing left to release.
  [WS_METHODS.providerReleasePrewarmedSession]: "read",
  [WS_METHODS.providerReadProjectCommands]: "read",
  [WS_METHODS.toolsList]: "read",
  [WS_METHODS.vcsCreateRef]: "mutation",
  [WS_METHODS.vcsCreateWorktree]: "mutation",
  [WS_METHODS.vcsInit]: "mutation",
  [WS_METHODS.vcsListRefs]: "read",
  // Updates only a remote-tracking ref, like listRefs' origin fetch.
  [WS_METHODS.vcsPrefetchWorktreeBase]: "read",
  [WS_METHODS.vcsCancelWorktreeSetup]: "mutation",
  [WS_METHODS.subscribeWorktreeSetup]: "read",
  [WS_METHODS.vcsReadLineBlame]: "read",
  [WS_METHODS.vcsReadImageBlob]: "read",
  [WS_METHODS.vcsReadLocalChanges]: "read",
  [WS_METHODS.vcsApplyIndexPatch]: "mutation",
  [WS_METHODS.vcsReadComparison]: "read",
  [WS_METHODS.vcsPull]: "mutation",
  [WS_METHODS.vcsRefreshStatus]: "read",
  [WS_METHODS.vcsRemoveWorktree]: "mutation",
  [WS_METHODS.vcsSwitchRef]: "mutation",
  [WS_METHODS.issuesAddComment]: "mutation",
  [WS_METHODS.issuesGet]: "read",
  [WS_METHODS.issuesSubscribeChanges]: "read",
  [WS_METHODS.issuesList]: "read",
  [WS_METHODS.linearGetConnection]: "read",
  // At most one run per client-chosen call id; a retry joins or answers the first.
  [WS_METHODS.mcpAppCall]: "receipted",
  [WS_METHODS.mcpAppCancel]: "receipted",
  [WS_METHODS.linearRemoveApiKey]: "mutation",
  [WS_METHODS.linearSaveApiKey]: "mutation",
  [WS_METHODS.workItemsAddComment]: "mutation",
  [WS_METHODS.workItemsEditComment]: "mutation",
  [WS_METHODS.workItemsGet]: "read",
  [WS_METHODS.workItemsList]: "read",
  [WS_METHODS.workItemsListProjects]: "read",
  [WS_METHODS.workItemsListTransitions]: "read",
  [WS_METHODS.workItemsSearch]: "read",
  [WS_METHODS.workItemsTransition]: "mutation",
  [WS_METHODS.workItemsUpdate]: "mutation",
  [WS_METHODS.worktreesSetManualPosition]: "mutation",
} as const satisfies Record<RpcMethod, RpcDeliveryEffect>;

/** Unclassified methods are mutations: delivery uncertainty fails closed. */
export function rpcDeliveryEffectFor(method: string): RpcDeliveryEffect {
  return Object.hasOwn(RPC_DELIVERY_EFFECT_POLICY, method)
    ? RPC_DELIVERY_EFFECT_POLICY[method as RpcMethod]
    : "mutation";
}

const ROLE_ORDER: Readonly<Record<RelayEffectiveRole, number>> = {
  viewer: 1,
  operator: 2,
  owner: 3,
};

export function hostedRoleAllows(
  role: RelayEffectiveRole | null,
  method: string,
  roleStateFresh = true,
): boolean {
  if (!role || !roleStateFresh) return false;
  const required = rpcAccessFor(method);
  if (required === "authenticated" || required === "direct_owner") return false;
  if (required === "relay_native") return true;
  return ROLE_ORDER[role] >= ROLE_ORDER[required];
}
