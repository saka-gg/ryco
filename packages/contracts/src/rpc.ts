import {
  LocalTask,
  LocalTaskId,
  LocalTaskError,
  LocalTaskCreateInput,
  LocalTaskUpdateInput,
  LocalTaskDeleteInput,
  LocalTaskListInput,
  LocalTaskListResult,
  LocalTaskDelegateInput,
  LocalTaskFileUploadInput,
  LocalTaskAddFileInput,
  LocalTaskRemoveFileInput,
  LocalTaskChange,
} from "./localTasks.ts";
import { NotesCommand, NotesError, NotesListInput, NotesSnapshot } from "./notes.ts";
import {
  VoiceCancelUploadInput,
  VoiceError,
  VoiceStatus,
  VoiceStatusInput,
  VoiceTranscribeInput,
  VoiceTranscribeResult,
  VoiceUploadChunkInput,
  VoiceUploadChunkResult,
} from "./voice.ts";
import { DailyRecapRequest, DailyRecapSnapshot, DailyRecapReadError } from "./dailyRecap.ts";
import { EffectiveProjectPreferences } from "./settings.ts";
import {
  StorageScanInput,
  StoragePreviewInput,
  StorageExecuteInput,
  StorageRemoveDatabaseBackupInput,
  DatabaseCompactionStatus,
  DatabaseCompactionStatusInput,
  StartDatabaseCompactionResult,
  StorageRemoveDatabaseBackupResult,
  StorageSnapshot,
  StorageCleanupPreview,
  StorageCleanupResult,
  StorageError,
} from "./storage.ts";
import {
  CodexResetCreditAccount,
  CodexResetCreditInput,
  CodexResetCreditOutcome,
  CodexResetCreditError,
} from "./codexResetCredits.ts";
import {
  SessionImportDiscoverInput,
  SessionImportPage,
  SessionImportSourcesInput,
  SessionImportStores,
  SessionImportReconcileInput,
  SessionImportRecovery,
  SessionImportAdoptInput,
  SessionImportInput,
  SessionImportResult,
  SessionImportError,
} from "./sessionImport.ts";
import {
  ThreadForkCarriedArriveRequest,
  ThreadForkCarriedArriveResult,
  ThreadForkCarriedRequest,
  ThreadForkError,
  ThreadForkInput,
  ThreadForkResult,
} from "./threadFork.ts";
import {
  ThreadTitleRegenerateInput,
  ThreadTitleRegenerateResult,
  ThreadTitleRegenerationError,
} from "./threadTitleRegeneration.ts";
import {
  ThreadLocalServerList,
  ThreadLocalServersError,
  ThreadStopLocalServerError,
  ThreadStopLocalServerInput,
  ThreadStopLocalServerResult,
  ThreadSubscribeLocalServersInput,
} from "./threadLocalServers.ts";
import {
  SecretRequestAnswerInput,
  SecretRequestAnswerResult,
  SecretRequestError,
} from "./secretRequest.ts";
import {
  SecretReferencesCheckInput,
  SecretReferencesCheckResult,
  SecretReferencesError,
} from "./secretReference.ts";
import {
  UserActionAnswerInput,
  UserActionAnswerResult,
  UserActionRequestError,
} from "./userActionRequest.ts";
import {
  ProviderSignInError,
  ProviderSignInInput,
  ProviderSignInRespondInput,
  ProviderSignInState,
  ProviderSignInWireEvent,
} from "./providerSignIn.ts";
import {
  WorktreeSetupCancelInput,
  WorktreeSetupCancelResult,
  WorktreeSetupSnapshot,
  WorktreeSetupSubscribeInput,
} from "./worktreeSetup.ts";
import {
  GitReadLineBlameInput,
  GitReadLineBlameResult,
  GitReadImageBlobInput,
  GitReadImageBlobResult,
  GitLocalChangesInput,
  GitLocalChangesResult,
  GitApplyIndexPatchInput,
  GitReadComparisonInput,
  GitReadComparisonResult,
} from "./git.ts";
import {
  AutomationCentreInput,
  AutomationCentreCommand,
  AutomationCentreSnapshot,
  AutomationHookInput,
  AutomationHookView,
} from "./automationCentre.ts";
import { ModelSelection } from "./orchestration.ts";
import {
  ProviderProjectCommandsInput,
  ProviderSessionPrewarmInput,
  ProviderSessionPrewarmResult,
  ProviderSessionPrewarmReleaseInput,
  ProviderSessionPrewarmReleaseResult,
} from "./provider.ts";
import {
  AcpRegistrySearchInput,
  AcpRegistrySearchResult,
  AcpRegistryInstallInput,
  AcpRegistryInstallation,
} from "./acpRegistry.ts";
import {
  ResourceTelemetrySnapshot,
  ResourceTelemetryHistoryInput,
  ResourceTelemetryHistory,
} from "./resourceTelemetry.ts";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { OpenError, OpenInEditorInput } from "./editor.ts";
import {
  AGENT_CONTROL_WS_METHODS,
  AgentControlAcceptProposalInput,
  AgentControlDecideProposalInput,
  AgentControlGetProposalInput,
  AgentControlGetProposalResultView,
  AgentControlListProposalsInput,
  AgentControlProposalQueueView,
  AgentControlProposalReceiptView,
  AgentControlProposalStreamEventView,
  AgentControlSubscribeProposalsInput,
  AgentControlRpcError,
  AgentControlExternalIntegrationCreateInput,
  AgentControlExternalIntegrationDeleteResult,
  AgentControlExternalIntegrationIdInput,
  AgentControlExternalIntegrationListResult,
  AgentControlExternalIntegrationMutationResult,
  AgentControlExternalIntegrationUpdateInput,
  AgentControlExternalPairingResult,
  AgentControlExternalRpcError,
  AgentControlMcpInstallationConnectInput,
  AgentControlMcpInstallationIdInput,
  AgentControlMcpInstallationListResult,
  AgentControlMcpInstallationMutationResult,
} from "./agentControl.ts";
import {
  AuthAccessStreamEvent,
  AuthIssueLinkedDirectAccessInput,
  AuthLinkedDirectAccess,
  AuthRpcError,
} from "./auth.ts";
import {
  PushDeviceStatus,
  PushRegisterDeviceInput,
  PushRpcError,
  PushSetPresenceInput,
  PushSetPresenceResult,
  PushUnregisterDeviceInput,
  PushUnregisterDeviceResult,
} from "./push.ts";
import {
  DiagnosticsError,
  DiagnosticsHostResources,
  DiagnosticsSnapshot,
  DiagnosticsSignalProcessInput,
  DiagnosticsSignalProcessResult,
} from "./diagnostics.ts";
import { StatisticsRequest, StatisticsSnapshot } from "./statistics.ts";
import { UsageReadError, UsageSummary, UsageSummaryRequest } from "./usage.ts";
import {
  CliProxyHubError,
  CliProxyReadHubsInput,
  CliProxyReadHubsResult,
  CliProxyTestHubInput,
  CliProxyTestHubResult,
} from "./cliProxy.ts";
import { AdvertisedEndpoint } from "./remoteAccess.ts";
import {
  AtlassianConnectionError,
  AtlassianConnectionSummary,
  AtlassianDisconnectInput,
  AtlassianGetProjectLinkInput,
  AtlassianListResourcesInput,
  AtlassianProjectLink,
  AtlassianRefreshInput,
  AtlassianResourceSummary,
  AtlassianSaveManualBitbucketTokenInput,
  AtlassianSaveManualJiraTokenInput,
  AtlassianSaveProjectLinkInput,
  AtlassianStartOAuthInput,
  AtlassianStartOAuthResult,
} from "./atlassian.ts";
import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import {
  NODE_BROWSER_WS_METHODS,
  NodeBrowserCommand,
  NodeBrowserCommandResult,
  NodeBrowserInputRequest,
  NodeBrowserReadRequest,
  NodeBrowserReadResponse,
  NodeBrowserRpcError,
  NodeBrowserWireEvent,
} from "./nodeBrowser.ts";
import {
  DEVICE_WS_METHODS,
  DeviceAppRequest,
  DeviceAppResponse,
  DeviceEvent,
  DeviceInputRequest,
  DeviceInputResponse,
  DeviceLifecycleRequest,
  DeviceLifecycleResponse,
  DeviceReadRequest,
  DeviceReadResponse,
  DeviceRecordingRequest,
  DeviceRecordingResponse,
  DeviceRpcError,
} from "./device.ts";
import {
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemBrowseError,
} from "./filesystem.ts";
import {
  GitActionProgressEvent,
  GitActionResultUnavailableError,
  GitActionStoppedError,
  GitCancelStackedActionInput,
  GitCancelStackedActionResult,
  GitResumeStackedActionInput,
  VcsSwitchRefInput,
  VcsSwitchRefResult,
  GitCommandError,
  VcsCreateRefInput,
  VcsCreateRefResult,
  VcsCreateWorktreeInput,
  VcsCreateWorktreeResult,
  WorktreeSubmoduleInitialization,
  VcsInitInput,
  VcsListRefsInput,
  VcsListRefsResult,
  VcsPrefetchWorktreeBaseInput,
  GitManagerServiceError,
  GitPreparePullRequestThreadInput,
  GitPreparePullRequestThreadResult,
  VcsPullInput,
  GitPullRequestRefInput,
  VcsPullResult,
  VcsRemoveWorktreeInput,
  GitResolvePullRequestResult,
  GitRunStackedActionInput,
  VcsStatusInput,
  VcsStatusResult,
  VcsStatusStreamEvent,
  TextGenerationError,
} from "./git.ts";
import { KeybindingsConfigError } from "./keybindings.ts";
import {
  McpListServersInput,
  McpListServersResult,
  McpListWorkspacesResult,
  McpOauthLoginInput,
  McpOauthLoginResult,
  McpServerEnabledInput,
  McpServerRemoveInput,
  McpServerUpsertInput,
  McpServersReloadInput,
  McpSettingsError,
} from "./mcp.ts";
import {
  OpinionatedPluginCheckInput,
  OpinionatedPluginError,
  OpinionatedPluginInstallInput,
  OpinionatedPluginInstallResult,
  OpinionatedPluginListResult,
  OpinionatedPluginStatusResult,
} from "./opinionatedPlugins.ts";
import {
  ClientOrchestrationCommand,
  CONTEXT_HANDOFF_WS_METHODS,
  ContextHandoffExportChunk,
  ContextHandoffExportChunkInput,
  ContextHandoffInspectionEntriesInput,
  ContextHandoffInspectionEntriesPage,
  ContextHandoffInspectionError,
  ContextHandoffInspectionSummary,
  ContextHandoffInspectionSummaryInput,
  ContextHandoffRawPayloadChunk,
  ContextHandoffRawPayloadChunkInput,
  FileAttachmentCreateUploadUrlError,
  ChatAttachmentReadChunkInput,
  ChatAttachmentReadChunkResult,
  ChatAttachmentReadError,
  FileAttachmentCreateUploadUrlInput,
  FileAttachmentCreateUploadUrlResult,
  ORCHESTRATION_WS_METHODS,
  OrchestrationDispatchCommandError,
  OrchestrationGetTaskOutputError,
  OrchestrationGetWorkflowScriptError,
  OrchestrationStopBackgroundTaskError,
  OrchestrationMessageBackgroundTaskError,
  OrchestrationGetFullThreadDiffError,
  OrchestrationGetFullThreadDiffInput,
  OrchestrationGetSnapshotError,
  OrchestrationSearchThreadMessagesInput,
  OrchestrationThreadHistoryError,
  OrchestrationGetActivityPayloadError,
  OrchestrationGetMessageTextError,
  OrchestrationGetTurnDiffError,
  OrchestrationGetTurnDiffInput,
  OrchestrationReplayEventsError,
  OrchestrationReplayEventsInput,
  OrchestrationReplayEventsPageInput,
  OrchestrationRpcSchemas,
} from "./orchestration.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  ProjectListEntriesError,
  ProjectListEntriesInput,
  ProjectListEntriesResult,
  ProjectReadFileBinaryError,
  ProjectReadIconInput,
  ProjectReadIconResult,
  ProjectReadIconError,
  ProjectReadFileBinaryInput,
  ProjectReadFileBinaryResult,
  ProjectReadFileChunkError,
  ProjectReadFileChunkInput,
  ProjectReadFileChunkResult,
  ProjectReadFileError,
  ProjectReadFileInput,
  ProjectReadFileResult,
  ProjectSearchContentError,
  ProjectSearchContentInput,
  ProjectSearchContentResult,
  ProjectSearchEntriesError,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
  ProjectStageFileReferenceError,
  ProjectStageFileReferenceInput,
  ProjectStageFileReferenceResult,
  ProjectWatchFileError,
  ProjectWatchFileInput,
  ProjectFileChangeEvent,
  ProjectWriteFileError,
  ProjectWriteFileInput,
  ProjectWriteFileResult,
  ProjectChatError,
  ProjectsDeleteChatFolderInput,
  ProjectsDeleteChatFolderResult,
  ProjectsPromoteChatInput,
  ProjectsPromoteChatPreviewInput,
  ProjectsPromoteChatPreviewResult,
  ProjectsPromoteChatResult,
} from "./project.ts";
import {
  TerminalClearInput,
  TerminalCloseInput,
  TerminalDetachOutputInput,
  TerminalStreamItem,
  TerminalError,
  TerminalOpenInput,
  TerminalResizeInput,
  TerminalRestartInput,
  TerminalSessionSnapshot,
  TerminalSubscribeEventsInput,
  TerminalSubscriptionResyncError,
  TerminalWriteInput,
} from "./terminal.ts";
import {
  ServerConfigStreamWireEvent,
  ServerSubscribeConfigInput,
  ServerConfig,
  ServerLocalDiagnosticsMetrics,
  ServerProviderUpdateError,
  ServerProviderUpdateInput,
  ServerLifecycleStreamEvent,
  ServerProviderUpdatedPayload,
  ServerUpsertKeybindingInput,
  ServerUpsertKeybindingResult,
  KeybindingsReplaceCustomInput,
  KeybindingsReplaceCustomResult,
  ProviderProjectCommands,
} from "./server.ts";
import {
  NodeUpdateCheckInput,
  NodeUpdateError,
  NodeUpdateInput,
  NodeUpdateState,
} from "./nodeUpdate.ts";
import { ServerSettings, ServerSettingsError, ServerSettingsPatch } from "./settings.ts";
import { AgentToolsList, AgentToolsListError, AgentToolsListInput } from "./agentTools.ts";
import {
  SourceControlGetChangeRequestFilesViewedInput,
  SourceControlChangeRequestFilesViewed,
  SourceControlSetChangeRequestFileViewedInput,
  SourceControlSetChangeRequestFileViewedResult,
  SourceControlCloneRepositoryInput,
  SourceControlCloneRepositoryResult,
  SourceControlDiscoveryResult,
  SourceControlPublishRepositoryInput,
  SourceControlPublishRepositoryResult,
  SourceControlRepositoryError,
  SourceControlRepositoryInfo,
  SourceControlRepositoryLookupInput,
  SourceControlRepositorySearchInput,
  SourceControlRepositorySearchResult,
  ChangeRequest,
  SourceControlChangeRequestDetail,
  SourceControlIssueDetail,
  SourceControlIssueSummary,
  SourceControlProviderError,
  SourceControlAssigneeCandidate,
  SourceControlAddChangeRequestCommentInput,
  SourceControlAddChangeRequestCommentResult,
  SourceControlAddChangeRequestCommentReactionResult,
  SourceControlAddCommentReactionInput,
  SourceControlAddIssueCommentInput,
  SourceControlAddIssueCommentResult,
  SourceControlAddIssueCommentReactionResult,
  SourceControlCreateIssueInput,
  SourceControlLabel,
  SourceControlMergeChangeRequestInput,
  SourceControlMergeChangeRequestResult,
  SourceControlWorkflowJobLogInput,
  SourceControlWorkflowJobLogResult,
  SourceControlWorkflowRerunInput,
  SourceControlWorkflowRerunResult,
  SourceControlWorkflowRunJobsInput,
  SourceControlWorkflowRunJobsResult,
  SourceControlWorkflowRunListInput,
  SourceControlWorkflowRunListResult,
} from "./sourceControl.ts";
import {
  PullRequestWatchError,
  SourceControlSetPullRequestWatchInput,
  SourceControlSetPullRequestWatchResult,
} from "./pullRequestWatchRpc.ts";
import {
  ChangeRequestActivity,
  ChangeRequestActivityInput,
  ChangeRequestCreateInput,
  ChangeRequestFileContents,
  ChangeRequestFileContentsInput,
  ChangeRequestInvolvement,
  ChangeRequestReplyToThreadInput,
  ChangeRequestReplyToThreadResult,
  ChangeRequestSetThreadResolvedInput,
  ChangeRequestSetThreadResolvedResult,
  ChangeRequestSubmitReviewInput,
  ChangeRequestSubmitReviewResult,
  ChangeRequestTemplateListInput,
  ChangeRequestTemplateListResult,
  ChangeRequestUpdateCommentInput,
  ChangeRequestUpdateCommentResult,
  ChangeRequestUpdateInput,
  ChangeRequestUpdateResult,
  SourceControlInvolvedChangeRequestsResult,
  SourceControlListInvolvedChangeRequestsInput,
} from "./changeRequestReview.ts";
import { VcsError } from "./vcs.ts";
import {
  WorkItemAddCommentInput,
  WorkItemEditCommentInput,
  WorkItemDetail,
  WorkItemGetInput,
  WorkItemListInput,
  WorkItemListProjectsInput,
  WorkItemListTransitionsInput,
  WorkItemProject,
  WorkItemProviderKind,
  WorkItemProviderError,
  WorkItemSearchInput,
  WorkItemSummary,
  WorkItemTransition,
  WorkItemTransitionInput,
  WorkItemUpdateInput,
} from "./workItems.ts";
import {
  IssueDetail,
  IssuesAddCommentInput,
  IssuesGetInput,
  IssuesListInput,
  IssuesListResult,
  IssueTrackerError,
  LinearConnectionError,
  LinearConnectionSummary,
  LinearSaveApiKeyInput,
} from "./issueTracker.ts";
import {
  CreateWorktreeIntent,
  DismissWorktreePullRequestInput,
  LinkWorktreePullRequestInput,
  StatusBucket,
  WorktreeCheckoutLocation,
  WorktreeId,
  WorktreePullRequestLink,
} from "./worktree.ts";
import {
  LifecycleSuggestions,
  TrashListResult,
  WorkspaceChangesSummaryInput,
  WorkspaceChangesSummaryResult,
  WorkspaceDiskUsageInput,
  WorkspaceDiskUsageResult,
  WorkspaceLifecycleApplyInput,
  WorkspaceLifecycleError,
  WorkspaceLifecycleListInput,
  WorkspaceLifecyclePreview,
  WorkspaceLifecycleRequest,
  WorkspaceLifecycleResult,
  WorkspaceLifecycleSummary,
} from "./workspaceLifecycle.ts";

export const WS_METHODS = {
  storageScan: "storage.scan",
  storagePreview: "storage.preview",
  storageExecute: "storage.execute",
  storageRemoveDatabaseBackup: "storage.removeDatabaseBackup",
  storageDatabaseCompactionStatus: "storage.databaseCompactionStatus",
  storageStartDatabaseCompaction: "storage.startDatabaseCompaction",
  // Project registry methods
  projectsList: "projects.list",
  projectsAdd: "projects.add",
  projectsRemove: "projects.remove",
  projectsListEntries: "projects.listEntries",
  projectsSearchEntries: "projects.searchEntries",
  projectsSearchContent: "projects.searchContent",
  projectsReadFile: "projects.readFile",
  projectsReadIcon: "projects.readIcon",
  projectsReadFileBinary: "projects.readFileBinary",
  projectsReadFileChunk: "projects.readFileChunk",
  projectsWriteFile: "projects.writeFile",
  projectsSubscribeFileChanges: "projects.subscribeFileChanges",
  projectsStageFileReference: "projects.stageFileReference",

  // Chat attachment methods
  chatAttachmentsCreateFileUpload: "chatAttachments.createFileUpload",
  chatAttachmentsReadChunk: "chatAttachments.readChunk",

  // Shell methods
  shellOpenInEditor: "shell.openInEditor",

  // Filesystem methods
  sessionImportDiscover: "sessionImport.discover",
  sessionImportRun: "sessionImport.run",
  sessionImportSources: "sessionImport.sources",
  sessionImportReconcile: "sessionImport.reconcile",
  sessionImportAdopt: "sessionImport.adopt",
  filesystemBrowse: "filesystem.browse",

  // VCS methods
  vcsPull: "vcs.pull",
  vcsRefreshStatus: "vcs.refreshStatus",
  vcsListRefs: "vcs.listRefs",
  vcsPrefetchWorktreeBase: "vcs.prefetchWorktreeBase",
  vcsCancelWorktreeSetup: "vcs.cancelWorktreeSetup",
  vcsReadLineBlame: "vcs.readLineBlame",
  vcsReadImageBlob: "vcs.readImageBlob",
  vcsReadLocalChanges: "vcs.readLocalChanges",
  vcsApplyIndexPatch: "vcs.applyIndexPatch",
  vcsReadComparison: "vcs.readComparison",
  vcsCreateWorktree: "vcs.createWorktree",
  vcsRemoveWorktree: "vcs.removeWorktree",
  vcsCreateRef: "vcs.createRef",
  vcsSwitchRef: "vcs.switchRef",
  vcsInit: "vcs.init",

  // Git workflow methods
  gitRunStackedAction: "git.runStackedAction",
  gitResumeStackedAction: "git.resumeStackedAction",
  gitCancelStackedAction: "git.cancelStackedAction",
  gitResolvePullRequest: "git.resolvePullRequest",
  gitPreparePullRequestThread: "git.preparePullRequestThread",
  gitCreateWorktreeForProject: "git.createWorktreeForProject",
  gitFindWorktreeForOrigin: "git.findWorktreeForOrigin",
  gitArchiveWorktree: "git.archiveWorktree",
  gitRestoreWorktree: "git.restoreWorktree",
  gitDeleteWorktree: "git.deleteWorktree",

  // Thread/workspace lifecycle (one server-side lifecycle service)
  lifecycleListWorkspaces: "lifecycle.listWorkspaces",
  lifecyclePreviewWorkspace: "lifecycle.previewWorkspace",
  lifecycleApplyWorkspace: "lifecycle.applyWorkspace",
  lifecycleSuggestions: "lifecycle.suggestions",
  lifecycleListTrash: "lifecycle.listTrash",
  lifecycleDiskUsage: "lifecycle.diskUsage",
  lifecycleSummarizeChanges: "lifecycle.summarizeChanges",

  // Sidebar hierarchy methods
  threadsSetManualBucket: "threads.setManualBucket",
  threadsSetManualPosition: "threads.setManualPosition",
  threadsFork: "threads.fork",
  threadsForkCarried: "threads.forkCarried",
  threadsRegenerateTitle: "threads.regenerateTitle",
  threadsForkCarriedArrive: "threads.forkCarriedArrive",
  threadsSubscribeLocalServers: "threads.subscribeLocalServers",
  threadsStopLocalServer: "threads.stopLocalServer",
  secretsAnswerRequest: "secrets.answerRequest",
  secretsCheckReferences: "secrets.checkReferences",
  userActionsAnswerRequest: "userActions.answerRequest",
  worktreesSetManualPosition: "worktrees.setManualPosition",
  projectsInitializeGit: "projects.initializeGit",
  projectsPromoteChatPreview: "projects.promoteChatPreview",
  projectsPromoteChat: "projects.promoteChat",
  projectsDeleteChatFolder: "projects.deleteChatFolder",

  // Thread search methods
  searchThreadMessages: "threads.searchMessages",

  // Terminal methods
  terminalOpen: "terminal.open",
  terminalWrite: "terminal.write",
  terminalResize: "terminal.resize",
  terminalClear: "terminal.clear",
  terminalRestart: "terminal.restart",
  terminalClose: "terminal.close",
  terminalDetachOutput: "terminal.detachOutput",

  // Server meta
  serverGetConfig: "server.getConfig",
  serverGetAdvertisedEndpoints: "server.getAdvertisedEndpoints",
  serverGetDiagnosticsMetrics: "server.getDiagnosticsMetrics",
  serverSearchAcpRegistry: "server.searchAcpRegistry",
  serverInstallAcpRegistry: "server.installAcpRegistry",
  serverGetAcpRegistryAuthMethods: "server.getAcpRegistryAuthMethods",
  serverAuthenticateAcpRegistry: "server.authenticateAcpRegistry",
  serverReadCodexResetCredits: "server.readCodexResetCredits",
  serverConsumeCodexResetCredit: "server.consumeCodexResetCredit",
  serverReadCliProxyHubs: "server.readCliProxyHubs",
  serverTestCliProxyHub: "server.testCliProxyHub",
  serverListLocalTasks: "server.listLocalTasks",
  serverGetLocalTask: "server.getLocalTask",
  serverCreateLocalTask: "server.createLocalTask",
  serverUpdateLocalTask: "server.updateLocalTask",
  serverDeleteLocalTask: "server.deleteLocalTask",
  serverDelegateLocalTask: "server.delegateLocalTask",
  serverCreateLocalTaskFileUpload: "server.createLocalTaskFileUpload",
  serverAddLocalTaskFile: "server.addLocalTaskFile",
  serverRemoveLocalTaskFile: "server.removeLocalTaskFile",
  serverSubscribeLocalTaskChanges: "server.subscribeLocalTaskChanges",
  serverGetDailyRecap: "server.getDailyRecap",

  // Worktree notes
  notesList: "notes.list",
  notesCommand: "notes.command",

  serverRefreshProviders: "server.refreshProviders",
  providerSignInSubscribe: "provider.signIn.subscribe",
  providerSignInStart: "provider.signIn.start",
  providerSignInRespond: "provider.signIn.respond",
  providerPrewarmSession: "provider.prewarmSession",
  providerReleasePrewarmedSession: "provider.releasePrewarmedSession",
  providerReadProjectCommands: "provider.readProjectCommands",
  toolsList: "tools.list",
  serverUpdateProvider: "server.updateProvider",
  serverNoteClientInteraction: "server.noteClientInteraction",
  serverSetConnectionVisibility: "server.setConnectionVisibility",
  serverSubscribeNodeUpdate: "server.subscribeNodeUpdate",
  serverCheckNodeUpdate: "server.checkNodeUpdate",
  serverUpdateNode: "server.updateNode",
  serverUpsertKeybinding: "server.upsertKeybinding",
  keybindingsReplaceCustom: "keybindings.replaceCustom",
  serverGetSettings: "server.getSettings",
  serverGetProjectPreferences: "server.getProjectPreferences",
  serverUpdateSettings: "server.updateSettings",
  serverDiscoverSourceControl: "server.discoverSourceControl",
  serverListOpinionatedPlugins: "server.listOpinionatedPlugins",
  serverCheckOpinionatedPlugins: "server.checkOpinionatedPlugins",
  serverInstallOpinionatedPlugin: "server.installOpinionatedPlugin",
  serverGetDiagnosticsSnapshot: "server.getDiagnosticsSnapshot",
  serverGetHostResources: "server.getHostResources",
  serverGetResourceTelemetryHistory: "server.getResourceTelemetryHistory",
  serverRetryResourceTelemetry: "server.retryResourceTelemetry",
  serverSignalDiagnosticProcess: "server.signalDiagnosticProcess",
  serverGetStatistics: "server.getStatistics",
  serverGetUsageSummary: "server.getUsageSummary",

  // MCP settings methods
  mcpListWorkspaces: "mcp.listWorkspaces",
  mcpListServers: "mcp.listServers",
  mcpUpsertServer: "mcp.upsertServer",
  mcpSetServerEnabled: "mcp.setServerEnabled",
  mcpRemoveServer: "mcp.removeServer",
  mcpReloadServers: "mcp.reloadServers",
  mcpStartOauthLogin: "mcp.startOauthLogin",

  // Source control methods
  sourceControlLookupRepository: "sourceControl.lookupRepository",
  sourceControlSearchRepositories: "sourceControl.searchRepositories",
  sourceControlCloneRepository: "sourceControl.cloneRepository",
  sourceControlPublishRepository: "sourceControl.publishRepository",
  sourceControlListIssues: "sourceControl.listIssues",
  sourceControlGetIssue: "sourceControl.getIssue",
  sourceControlSearchIssues: "sourceControl.searchIssues",
  sourceControlListChangeRequests: "sourceControl.listChangeRequests",
  sourceControlListInvolvedChangeRequests: "sourceControl.listInvolvedChangeRequests",
  sourceControlSearchChangeRequests: "sourceControl.searchChangeRequests",
  sourceControlGetChangeRequestDetail: "sourceControl.getChangeRequestDetail",
  sourceControlGetChangeRequestFilesViewed: "sourceControl.getChangeRequestFilesViewed",
  sourceControlSetChangeRequestFileViewed: "sourceControl.setChangeRequestFileViewed",
  sourceControlGetChangeRequestDiff: "sourceControl.getChangeRequestDiff",
  sourceControlMergeChangeRequest: "sourceControl.mergeChangeRequest",
  sourceControlCreateIssue: "sourceControl.createIssue",
  sourceControlAddIssueComment: "sourceControl.addIssueComment",
  sourceControlAddIssueCommentReaction: "sourceControl.addIssueCommentReaction",
  sourceControlAddChangeRequestComment: "sourceControl.addChangeRequestComment",
  sourceControlAddChangeRequestCommentReaction: "sourceControl.addChangeRequestCommentReaction",
  sourceControlListIssueLabels: "sourceControl.listIssueLabels",
  sourceControlListIssueAssignees: "sourceControl.listIssueAssignees",
  sourceControlListWorkflowRuns: "sourceControl.listWorkflowRuns",
  sourceControlGetWorkflowRunJobs: "sourceControl.getWorkflowRunJobs",
  sourceControlGetWorkflowJobLog: "sourceControl.getWorkflowJobLog",
  sourceControlRerunWorkflow: "sourceControl.rerunWorkflow",
  sourceControlGetChangeRequestActivity: "sourceControl.getChangeRequestActivity",
  sourceControlGetChangeRequestFileContents: "sourceControl.getChangeRequestFileContents",
  sourceControlSubmitChangeRequestReview: "sourceControl.submitChangeRequestReview",
  sourceControlReplyToReviewThread: "sourceControl.replyToReviewThread",
  sourceControlSetReviewThreadResolved: "sourceControl.setReviewThreadResolved",
  sourceControlUpdateChangeRequestComment: "sourceControl.updateChangeRequestComment",
  sourceControlUpdateChangeRequest: "sourceControl.updateChangeRequest",
  sourceControlCreateChangeRequest: "sourceControl.createChangeRequest",
  sourceControlListChangeRequestTemplates: "sourceControl.listChangeRequestTemplates",
  sourceControlLinkWorktreePullRequest: "sourceControl.linkWorktreePullRequest",
  sourceControlDismissWorktreePullRequest: "sourceControl.dismissWorktreePullRequest",
  sourceControlSetPullRequestWatch: "sourceControl.setPullRequestWatch",

  // Text generation methods
  textGenerationGenerateIssueContent: "textGeneration.generateIssueContent",
  textGenerationAskSideQuestion: "textGeneration.askSideQuestion",
  textGenerationCancelSideQuestion: "textGeneration.cancelSideQuestion",
  textGenerationGenerateBranchName: "textGeneration.generateBranchName",

  // Voice methods (dictation through a cloud transcription service)
  voiceGetStatus: "voice.getStatus",
  voiceUploadChunk: "voice.uploadChunk",
  voiceTranscribe: "voice.transcribe",
  voiceCancelUpload: "voice.cancelUpload",

  // Atlassian connection methods
  atlassianListConnections: "atlassian.listConnections",
  atlassianStartOAuth: "atlassian.startOAuth",
  atlassianDisconnect: "atlassian.disconnect",
  atlassianRefresh: "atlassian.refresh",
  atlassianListResources: "atlassian.listResources",
  atlassianGetProjectLink: "atlassian.getProjectLink",
  atlassianSaveProjectLink: "atlassian.saveProjectLink",
  atlassianSaveManualBitbucketToken: "atlassian.saveManualBitbucketToken",
  atlassianSaveManualJiraToken: "atlassian.saveManualJiraToken",

  // Work item methods
  workItemsListProjects: "workItems.listProjects",
  workItemsList: "workItems.list",
  workItemsSearch: "workItems.search",
  workItemsGet: "workItems.get",
  workItemsAddComment: "workItems.addComment",
  workItemsEditComment: "workItems.editComment",
  workItemsUpdate: "workItems.update",
  workItemsListTransitions: "workItems.listTransitions",
  workItemsTransition: "workItems.transition",

  // Issue tracker methods (every tracker a project has, as one list)
  issuesList: "issues.list",
  issuesGet: "issues.get",
  issuesAddComment: "issues.addComment",
  linearGetConnection: "linear.getConnection",
  linearSaveApiKey: "linear.saveApiKey",
  linearRemoveApiKey: "linear.removeApiKey",

  // Streaming subscriptions
  subscribeVcsStatus: "subscribeVcsStatus",
  subscribeWorktreeSetup: "subscribeWorktreeSetup",
  subscribeTerminalEvents: "subscribeTerminalEvents",
  subscribeServerConfig: "subscribeServerConfig",
  subscribeServerLifecycle: "subscribeServerLifecycle",
  subscribeAuthAccess: "subscribeAuthAccess",
  authIssueLinkedDirectAccess: "auth.issueLinkedDirectAccess",

  // Push alerts for native devices (docs/push-alerts.md)
  pushRegisterDevice: "push.registerDevice",
  pushUnregisterDevice: "push.unregisterDevice",
  pushSetPresence: "push.setPresence",
} as const;

export const GitCreateWorktreeForProjectInput = Schema.Struct({
  fetchOrigin: Schema.optional(Schema.Boolean),
  projectId: ProjectId,
  intent: CreateWorktreeIntent,
  // The id for the thread made in the worktree, chosen by the client so a retry after a lost
  // reply finds the thread the first call made instead of making a second one. Older nodes
  // ignore it and pick their own.
  threadId: Schema.optional(ThreadId),
  // "projectMetadata" preserves the legacy project-local checkout location.
  // New worktrees should use the default app-managed location.
  worktreeLocation: Schema.optional(WorktreeCheckoutLocation),
});
export type GitCreateWorktreeForProjectInput = typeof GitCreateWorktreeForProjectInput.Type;

export const GitCreateWorktreeForProjectOutput = Schema.Struct({
  worktreeId: WorktreeId,
  sessionId: ThreadId,
  submoduleInitialization: Schema.optional(WorktreeSubmoduleInitialization),
});
export type GitCreateWorktreeForProjectOutput = typeof GitCreateWorktreeForProjectOutput.Type;

export const SourceControlCreateIssueWithWorktreeResult = Schema.Struct({
  issue: SourceControlIssueSummary,
  worktree: Schema.optional(GitCreateWorktreeForProjectOutput),
  worktreeError: Schema.optional(Schema.String),
});
export type SourceControlCreateIssueWithWorktreeResult =
  typeof SourceControlCreateIssueWithWorktreeResult.Type;

/** Ephemeral questions: context and cwd are always resolved by the server. */
export const SideQuestionInput = Schema.Struct({
  threadId: ThreadId,
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  question: TrimmedNonEmptyString.check(Schema.isMaxLength(16_000)),
  history: Schema.Array(
    Schema.Struct({
      question: Schema.String.check(Schema.isMaxLength(16_000)),
      answer: Schema.String.check(Schema.isMaxLength(32_000)),
    }),
  ).check(Schema.isMaxLength(20)),
  modelSelection: ModelSelection,
});
export type SideQuestionInput = typeof SideQuestionInput.Type;
export const SideQuestionResult = Schema.Struct({
  requestId: Schema.String,
  answer: TrimmedNonEmptyString.check(Schema.isMaxLength(32_000)),
});
export type SideQuestionResult = typeof SideQuestionResult.Type;
export const SideQuestionCancelInput = Schema.Struct({
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
});
export type SideQuestionCancelInput = typeof SideQuestionCancelInput.Type;

export const TextGenerationIssueContentMode = Schema.Literals(["polish", "title"]);
export type TextGenerationIssueContentMode = typeof TextGenerationIssueContentMode.Type;

export const TextGenerationIssueContentInput = Schema.Struct({
  cwd: Schema.String,
  mode: TextGenerationIssueContentMode,
  rough: Schema.optional(Schema.String),
  body: Schema.optional(Schema.String),
  currentTitle: Schema.optional(Schema.String),
  customInstructions: Schema.optional(Schema.String),
});
export type TextGenerationIssueContentInput = typeof TextGenerationIssueContentInput.Type;

export const TextGenerationIssueContentResult = Schema.Struct({
  title: Schema.optional(Schema.String),
  body: Schema.optional(Schema.String),
});
export type TextGenerationIssueContentResult = typeof TextGenerationIssueContentResult.Type;

export const TextGenerationBranchNameInput = Schema.Struct({
  cwd: Schema.String,
  message: Schema.String,
});
export type TextGenerationBranchNameInput = typeof TextGenerationBranchNameInput.Type;

export const TextGenerationBranchNameResult = Schema.Struct({
  branch: Schema.String,
});
export type TextGenerationBranchNameResult = typeof TextGenerationBranchNameResult.Type;

export const GitFindWorktreeForOriginInput = Schema.Union([
  Schema.Struct({
    projectId: ProjectId,
    kind: Schema.Literals(["pr", "issue"]),
    number: Schema.Number,
  }),
  Schema.Struct({
    projectId: ProjectId,
    kind: Schema.Literal("workItem"),
    provider: WorkItemProviderKind,
    key: TrimmedNonEmptyString,
  }),
]);
export type GitFindWorktreeForOriginInput = typeof GitFindWorktreeForOriginInput.Type;

export const GitFindWorktreeForOriginOutput = Schema.NullOr(WorktreeId);
export type GitFindWorktreeForOriginOutput = typeof GitFindWorktreeForOriginOutput.Type;

export const GitArchiveWorktreeInput = Schema.Struct({
  worktreeId: WorktreeId,
  deleteBranch: Schema.Boolean,
});
export type GitArchiveWorktreeInput = typeof GitArchiveWorktreeInput.Type;

export const GitRestoreWorktreeInput = Schema.Struct({
  worktreeId: WorktreeId,
});
export type GitRestoreWorktreeInput = typeof GitRestoreWorktreeInput.Type;

export const GitDeleteWorktreeInput = Schema.Struct({
  worktreeId: WorktreeId,
  deleteBranch: Schema.Boolean,
  force: Schema.optional(Schema.Boolean),
});
export type GitDeleteWorktreeInput = typeof GitDeleteWorktreeInput.Type;

export const ThreadsSetManualBucketInput = Schema.Struct({
  threadId: ThreadId,
  bucket: Schema.NullOr(StatusBucket),
});
export type ThreadsSetManualBucketInput = typeof ThreadsSetManualBucketInput.Type;

export const ThreadsSetManualPositionInput = Schema.Struct({
  threadId: ThreadId,
  position: Schema.Number,
});
export type ThreadsSetManualPositionInput = typeof ThreadsSetManualPositionInput.Type;

export const WorktreesSetManualPositionInput = Schema.Struct({
  worktreeId: WorktreeId,
  position: Schema.Number,
});
export type WorktreesSetManualPositionInput = typeof WorktreesSetManualPositionInput.Type;

export const ProjectsInitializeGitInput = Schema.Struct({
  projectId: ProjectId,
});
export type ProjectsInitializeGitInput = typeof ProjectsInitializeGitInput.Type;

export const SearchThreadMessagesInput = Schema.Struct({
  query: Schema.String,
  projectId: Schema.optional(ProjectId),
  limit: Schema.optional(Schema.Number),
});
export type SearchThreadMessagesInput = typeof SearchThreadMessagesInput.Type;

export const SearchThreadMessageResult = Schema.Struct({
  threadId: ThreadId,
  messageId: Schema.String,
  snippet: Schema.String,
  timestamp: Schema.String,
});
export type SearchThreadMessageResult = typeof SearchThreadMessageResult.Type;

export const SearchThreadMessagesResult = Schema.Struct({
  results: Schema.Array(SearchThreadMessageResult),
});
export type SearchThreadMessagesResult = typeof SearchThreadMessagesResult.Type;

export const EmptyRpcResult = Schema.Struct({});
export type EmptyRpcResult = typeof EmptyRpcResult.Type;

export const WsServerUpsertKeybindingRpc = Rpc.make(WS_METHODS.serverUpsertKeybinding, {
  payload: ServerUpsertKeybindingInput,
  success: ServerUpsertKeybindingResult,
  error: Schema.Union([KeybindingsConfigError, AuthRpcError]),
});

export const WsKeybindingsReplaceCustomRpc = Rpc.make(WS_METHODS.keybindingsReplaceCustom, {
  payload: KeybindingsReplaceCustomInput,
  success: KeybindingsReplaceCustomResult,
  error: Schema.Union([KeybindingsConfigError, AuthRpcError]),
});

export const WsServerGetConfigRpc = Rpc.make(WS_METHODS.serverGetConfig, {
  payload: Schema.Struct({}),
  success: ServerConfig,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError]),
});

export const WsServerGetAdvertisedEndpointsRpc = Rpc.make(WS_METHODS.serverGetAdvertisedEndpoints, {
  payload: Schema.Struct({}),
  success: Schema.Array(AdvertisedEndpoint),
  error: AuthRpcError,
});

export const WsServerGetDiagnosticsMetricsRpc = Rpc.make(WS_METHODS.serverGetDiagnosticsMetrics, {
  payload: Schema.Struct({}),
  success: ServerLocalDiagnosticsMetrics,
  error: AuthRpcError,
});

export class AcpRegistryOperationError extends Schema.TaggedError<AcpRegistryOperationError>()(
  "AcpRegistryOperationError",
  { message: Schema.String },
) {}
export const AcpRegistryAuthMethod = Schema.Struct({
  type: Schema.optionalKey(Schema.Literals(["agent", "env_var", "terminal"])),
  variables: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        label: Schema.optionalKey(Schema.String),
        optional: Schema.Boolean,
        secret: Schema.Boolean,
      }),
    ),
  ),
  id: Schema.String,
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
});
export type AcpRegistryAuthMethod = typeof AcpRegistryAuthMethod.Type;
export const AcpRegistryAuthInput = Schema.Struct({ instanceId: ProviderInstanceId });
export type AcpRegistryAuthInput = typeof AcpRegistryAuthInput.Type;
export const AcpRegistryAuthenticateInput = Schema.Struct({
  instanceId: ProviderInstanceId,
  methodId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
});
export type AcpRegistryAuthenticateInput = typeof AcpRegistryAuthenticateInput.Type;
export const AcpRegistryAuthenticationResult = Schema.Struct({ authenticated: Schema.Boolean });
export type AcpRegistryAuthenticationResult = typeof AcpRegistryAuthenticationResult.Type;
export const WsServerSearchAcpRegistryRpc = Rpc.make(WS_METHODS.serverSearchAcpRegistry, {
  payload: AcpRegistrySearchInput,
  success: AcpRegistrySearchResult,
  error: Schema.Union([AcpRegistryOperationError, AuthRpcError]),
});
export const WsServerInstallAcpRegistryRpc = Rpc.make(WS_METHODS.serverInstallAcpRegistry, {
  payload: AcpRegistryInstallInput,
  success: AcpRegistryInstallation,
  error: Schema.Union([AcpRegistryOperationError, AuthRpcError]),
});
export const WsServerGetAcpRegistryAuthMethodsRpc = Rpc.make(
  WS_METHODS.serverGetAcpRegistryAuthMethods,
  {
    payload: AcpRegistryAuthInput,
    success: Schema.Array(AcpRegistryAuthMethod),
    error: Schema.Union([AcpRegistryOperationError, AuthRpcError]),
  },
);
export const WsServerAuthenticateAcpRegistryRpc = Rpc.make(
  WS_METHODS.serverAuthenticateAcpRegistry,
  {
    payload: AcpRegistryAuthenticateInput,
    success: AcpRegistryAuthenticationResult,
    error: Schema.Union([AcpRegistryOperationError, AuthRpcError]),
  },
);

export const WsServerReadCodexResetCreditsRpc = Rpc.make(WS_METHODS.serverReadCodexResetCredits, {
  payload: Schema.Struct({ instanceId: ProviderInstanceId }),
  success: CodexResetCreditAccount,
  error: Schema.Union([CodexResetCreditError, AuthRpcError]),
});
export const WsServerConsumeCodexResetCreditRpc = Rpc.make(
  WS_METHODS.serverConsumeCodexResetCredit,
  {
    payload: CodexResetCreditInput,
    success: Schema.Struct({ outcome: CodexResetCreditOutcome }),
    error: Schema.Union([CodexResetCreditError, AuthRpcError]),
  },
);

export const WsServerReadCliProxyHubsRpc = Rpc.make(WS_METHODS.serverReadCliProxyHubs, {
  payload: CliProxyReadHubsInput,
  success: CliProxyReadHubsResult,
  error: Schema.Union([CliProxyHubError, AuthRpcError]),
});
export const WsServerTestCliProxyHubRpc = Rpc.make(WS_METHODS.serverTestCliProxyHub, {
  payload: CliProxyTestHubInput,
  success: CliProxyTestHubResult,
  error: Schema.Union([CliProxyHubError, AuthRpcError]),
});

export const WsServerListLocalTasksRpc = Rpc.make(WS_METHODS.serverListLocalTasks, {
  payload: LocalTaskListInput,
  success: LocalTaskListResult,
  error: Schema.Union([LocalTaskError, AuthRpcError]),
});

export const WsServerGetLocalTaskRpc = Rpc.make(WS_METHODS.serverGetLocalTask, {
  payload: Schema.Struct({ taskId: LocalTaskId }),
  success: LocalTask,
  error: Schema.Union([LocalTaskError, AuthRpcError]),
});

export const WsServerCreateLocalTaskRpc = Rpc.make(WS_METHODS.serverCreateLocalTask, {
  payload: LocalTaskCreateInput,
  success: LocalTask,
  error: Schema.Union([LocalTaskError, AuthRpcError]),
});

export const WsServerUpdateLocalTaskRpc = Rpc.make(WS_METHODS.serverUpdateLocalTask, {
  payload: LocalTaskUpdateInput,
  success: LocalTask,
  error: Schema.Union([LocalTaskError, AuthRpcError]),
});

export const WsServerDeleteLocalTaskRpc = Rpc.make(WS_METHODS.serverDeleteLocalTask, {
  payload: LocalTaskDeleteInput,
  success: Schema.Struct({ deleted: Schema.Literal(true) }),
  error: Schema.Union([LocalTaskError, AuthRpcError]),
});

export const WsServerDelegateLocalTaskRpc = Rpc.make(WS_METHODS.serverDelegateLocalTask, {
  payload: LocalTaskDelegateInput,
  success: LocalTask,
  error: Schema.Union([LocalTaskError, AuthRpcError, OrchestrationDispatchCommandError]),
});

export const WsServerCreateLocalTaskFileUploadRpc = Rpc.make(
  WS_METHODS.serverCreateLocalTaskFileUpload,
  {
    payload: LocalTaskFileUploadInput,
    success: FileAttachmentCreateUploadUrlResult,
    error: Schema.Union([LocalTaskError, AuthRpcError]),
  },
);

export const WsServerAddLocalTaskFileRpc = Rpc.make(WS_METHODS.serverAddLocalTaskFile, {
  payload: LocalTaskAddFileInput,
  success: LocalTask,
  error: Schema.Union([LocalTaskError, AuthRpcError]),
});

export const WsServerRemoveLocalTaskFileRpc = Rpc.make(WS_METHODS.serverRemoveLocalTaskFile, {
  payload: LocalTaskRemoveFileInput,
  success: LocalTask,
  error: Schema.Union([LocalTaskError, AuthRpcError]),
});

/** Each task that changed on the node, from now on: a cue to read the tasks again. */
export const WsServerSubscribeLocalTaskChangesRpc = Rpc.make(
  WS_METHODS.serverSubscribeLocalTaskChanges,
  {
    payload: Schema.Struct({}),
    success: LocalTaskChange,
    error: Schema.Union([LocalTaskError, AuthRpcError]),
    stream: true,
  },
);

export const WsNotesListRpc = Rpc.make(WS_METHODS.notesList, {
  payload: NotesListInput,
  success: NotesSnapshot,
  error: Schema.Union([NotesError, AuthRpcError]),
});

export const WsNotesCommandRpc = Rpc.make(WS_METHODS.notesCommand, {
  payload: NotesCommand,
  success: NotesSnapshot,
  error: Schema.Union([NotesError, AuthRpcError]),
});

export const WsServerGetDailyRecapRpc = Rpc.make(WS_METHODS.serverGetDailyRecap, {
  payload: DailyRecapRequest,
  success: DailyRecapSnapshot,
  error: Schema.Union([DailyRecapReadError, AuthRpcError]),
});

export const WsProviderPrewarmSessionRpc = Rpc.make(WS_METHODS.providerPrewarmSession, {
  payload: ProviderSessionPrewarmInput,
  success: ProviderSessionPrewarmResult,
  error: AuthRpcError,
});

export const WsProviderReleasePrewarmedSessionRpc = Rpc.make(
  WS_METHODS.providerReleasePrewarmedSession,
  {
    payload: ProviderSessionPrewarmReleaseInput,
    success: ProviderSessionPrewarmReleaseResult,
    error: AuthRpcError,
  },
);

export const WsProviderReadProjectCommandsRpc = Rpc.make(WS_METHODS.providerReadProjectCommands, {
  payload: ProviderProjectCommandsInput,
  success: ProviderProjectCommands,
  error: AuthRpcError,
});

/** Ryco's own MCP servers and skills, and what a thread (or a new one in a project) gets. */
export const WsToolsListRpc = Rpc.make(WS_METHODS.toolsList, {
  payload: AgentToolsListInput,
  success: AgentToolsList,
  error: Schema.Union([AgentToolsListError, ServerSettingsError, AuthRpcError]),
});

export const WsServerRefreshProvidersRpc = Rpc.make(WS_METHODS.serverRefreshProviders, {
  payload: Schema.Struct({
    /**
     * When supplied, only refresh this specific provider instance. When
     * omitted, refresh all configured instances — the legacy `refresh()`
     * behaviour retained for transports that still dispatch untargeted
     * refreshes.
     */
    instanceId: Schema.optional(ProviderInstanceId),
  }),
  success: ServerProviderUpdatedPayload,
  error: AuthRpcError,
});

/** Follows an instance's sign-in: its state, and a terminal flow's output. Owners only. */
export const WsProviderSignInSubscribeRpc = Rpc.make(WS_METHODS.providerSignInSubscribe, {
  payload: ProviderSignInInput,
  success: ProviderSignInWireEvent,
  error: Schema.Union([ProviderSignInError, AuthRpcError]),
  stream: true,
});

/** Starts a sign-in, or answers the running one's state; one flow per instance. */
export const WsProviderSignInStartRpc = Rpc.make(WS_METHODS.providerSignInStart, {
  payload: ProviderSignInInput,
  success: ProviderSignInState,
  error: Schema.Union([ProviderSignInError, AuthRpcError]),
});

export const WsProviderSignInRespondRpc = Rpc.make(WS_METHODS.providerSignInRespond, {
  payload: ProviderSignInRespondInput,
  error: Schema.Union([ProviderSignInError, AuthRpcError]),
});

export const WsServerUpdateProviderRpc = Rpc.make(WS_METHODS.serverUpdateProvider, {
  payload: ServerProviderUpdateInput,
  success: ServerProviderUpdatedPayload,
  error: Schema.Union([ServerProviderUpdateError, AuthRpcError]),
});

/**
 * A person is using a client of this node (input in the app). Clients send it at most every 30 s
 * while there is input, and only to nodes with `automaticUpdates` on; the node keeps the newest
 * time (at most one per 15 s per session) so unattended updates wait for a quiet window. It can
 * only delay an update, never start or allow one.
 */
export const WsServerNoteClientInteractionRpc = Rpc.make(WS_METHODS.serverNoteClientInteraction, {
  payload: Schema.Struct({}),
  success: EmptyRpcResult,
  error: AuthRpcError,
});

/**
 * The client of this connection went to the background (a hidden tab, a minimized window, a phone
 * about to suspend) or came back. In the background the node pauses scoped terminal output for the
 * connection and may send the thread list less often; on return the client's resume paths catch
 * up. Only for nodes whose terminal event stream acknowledged scoped output (`outputScope`).
 */
export const WsServerSetConnectionVisibilityRpc = Rpc.make(
  WS_METHODS.serverSetConnectionVisibility,
  {
    payload: Schema.Struct({ visibility: Schema.Literals(["foreground", "background"]) }),
    success: EmptyRpcResult,
    error: AuthRpcError,
  },
);

export const WsServerSubscribeNodeUpdateRpc = Rpc.make(WS_METHODS.serverSubscribeNodeUpdate, {
  payload: Schema.Struct({}),
  success: NodeUpdateState,
  error: Schema.Union([NodeUpdateError, AuthRpcError]),
  stream: true,
});

export const WsServerCheckNodeUpdateRpc = Rpc.make(WS_METHODS.serverCheckNodeUpdate, {
  payload: NodeUpdateCheckInput,
  success: NodeUpdateState,
  error: Schema.Union([NodeUpdateError, AuthRpcError]),
});

/** Starts the update and answers once it is accepted; the node then restarts on its own. */
export const WsServerUpdateNodeRpc = Rpc.make(WS_METHODS.serverUpdateNode, {
  payload: NodeUpdateInput,
  success: NodeUpdateState,
  error: Schema.Union([NodeUpdateError, AuthRpcError]),
});

export const WsServerGetSettingsRpc = Rpc.make(WS_METHODS.serverGetSettings, {
  payload: Schema.Struct({}),
  success: ServerSettings,
  error: ServerSettingsError,
});

export const WsServerGetProjectPreferencesRpc = Rpc.make(WS_METHODS.serverGetProjectPreferences, {
  payload: Schema.Struct({ projectId: Schema.optionalKey(ProjectId) }),
  success: EffectiveProjectPreferences,
  error: Schema.Union([ServerSettingsError, AuthRpcError]),
});

export const WsServerUpdateSettingsRpc = Rpc.make(WS_METHODS.serverUpdateSettings, {
  payload: Schema.Struct({ patch: ServerSettingsPatch }),
  success: ServerSettings,
  error: Schema.Union([ServerSettingsError, AuthRpcError]),
});

export const WsServerGetDiagnosticsSnapshotRpc = Rpc.make(WS_METHODS.serverGetDiagnosticsSnapshot, {
  payload: Schema.Struct({}),
  success: DiagnosticsSnapshot,
  error: Schema.Union([DiagnosticsError, AuthRpcError]),
});

/** A cheap sample of the node's machine (CPU, memory, disk) with pressure levels. */
export const WsServerGetHostResourcesRpc = Rpc.make(WS_METHODS.serverGetHostResources, {
  payload: Schema.Struct({}),
  success: DiagnosticsHostResources,
  error: AuthRpcError,
});

export const WsServerGetResourceTelemetryHistoryRpc = Rpc.make(
  WS_METHODS.serverGetResourceTelemetryHistory,
  {
    payload: ResourceTelemetryHistoryInput,
    success: ResourceTelemetryHistory,
    error: Schema.Union([DiagnosticsError, AuthRpcError]),
  },
);

export const WsServerRetryResourceTelemetryRpc = Rpc.make(WS_METHODS.serverRetryResourceTelemetry, {
  payload: Schema.Struct({}),
  success: ResourceTelemetrySnapshot,
  error: Schema.Union([DiagnosticsError, AuthRpcError]),
});

export const WsServerSignalDiagnosticProcessRpc = Rpc.make(
  WS_METHODS.serverSignalDiagnosticProcess,
  {
    payload: DiagnosticsSignalProcessInput,
    success: DiagnosticsSignalProcessResult,
    error: Schema.Union([DiagnosticsError, AuthRpcError]),
  },
);

export const WsServerGetStatisticsRpc = Rpc.make(WS_METHODS.serverGetStatistics, {
  payload: StatisticsRequest,
  success: StatisticsSnapshot,
  error: AuthRpcError,
});

export const WsServerGetUsageSummaryRpc = Rpc.make(WS_METHODS.serverGetUsageSummary, {
  payload: UsageSummaryRequest,
  success: UsageSummary,
  error: Schema.Union([UsageReadError, AuthRpcError]),
});

export const WsServerDiscoverSourceControlRpc = Rpc.make(WS_METHODS.serverDiscoverSourceControl, {
  payload: Schema.Struct({
    /**
     * Accept the server's recent discovery result instead of re-probing the
     * VCS/forge CLIs (including networked auth checks). Background revalidation
     * should set it; an explicit user refresh omits it.
     */
    cached: Schema.optional(Schema.Boolean),
  }),
  success: SourceControlDiscoveryResult,
  error: AuthRpcError,
});

export const WsServerListOpinionatedPluginsRpc = Rpc.make(WS_METHODS.serverListOpinionatedPlugins, {
  payload: Schema.Struct({}),
  success: OpinionatedPluginListResult,
  error: Schema.Union([OpinionatedPluginError, AuthRpcError]),
});

export const WsServerCheckOpinionatedPluginsRpc = Rpc.make(
  WS_METHODS.serverCheckOpinionatedPlugins,
  {
    payload: OpinionatedPluginCheckInput,
    success: OpinionatedPluginStatusResult,
    error: Schema.Union([OpinionatedPluginError, AuthRpcError]),
  },
);

export const WsServerInstallOpinionatedPluginRpc = Rpc.make(
  WS_METHODS.serverInstallOpinionatedPlugin,
  {
    payload: OpinionatedPluginInstallInput,
    success: OpinionatedPluginInstallResult,
    error: Schema.Union([OpinionatedPluginError, AuthRpcError]),
  },
);

export const WsMcpListWorkspacesRpc = Rpc.make(WS_METHODS.mcpListWorkspaces, {
  payload: Schema.Struct({}),
  success: McpListWorkspacesResult,
  error: Schema.Union([McpSettingsError, AuthRpcError]),
});

export const WsMcpListServersRpc = Rpc.make(WS_METHODS.mcpListServers, {
  payload: McpListServersInput,
  success: McpListServersResult,
  error: Schema.Union([McpSettingsError, AuthRpcError]),
});

export const WsMcpUpsertServerRpc = Rpc.make(WS_METHODS.mcpUpsertServer, {
  payload: McpServerUpsertInput,
  success: McpListServersResult,
  error: Schema.Union([McpSettingsError, AuthRpcError]),
});

export const WsMcpSetServerEnabledRpc = Rpc.make(WS_METHODS.mcpSetServerEnabled, {
  payload: McpServerEnabledInput,
  success: McpListServersResult,
  error: Schema.Union([McpSettingsError, AuthRpcError]),
});

export const WsMcpRemoveServerRpc = Rpc.make(WS_METHODS.mcpRemoveServer, {
  payload: McpServerRemoveInput,
  success: McpListServersResult,
  error: Schema.Union([McpSettingsError, AuthRpcError]),
});

export const WsMcpReloadServersRpc = Rpc.make(WS_METHODS.mcpReloadServers, {
  payload: McpServersReloadInput,
  success: McpListServersResult,
  error: Schema.Union([McpSettingsError, AuthRpcError]),
});

export const WsMcpStartOauthLoginRpc = Rpc.make(WS_METHODS.mcpStartOauthLogin, {
  payload: McpOauthLoginInput,
  success: McpOauthLoginResult,
  error: Schema.Union([McpSettingsError, AuthRpcError]),
});

export const WsSourceControlLookupRepositoryRpc = Rpc.make(
  WS_METHODS.sourceControlLookupRepository,
  {
    payload: SourceControlRepositoryLookupInput,
    success: SourceControlRepositoryInfo,
    error: Schema.Union([SourceControlRepositoryError, AuthRpcError]),
  },
);

export const WsSourceControlSearchRepositoriesRpc = Rpc.make(
  WS_METHODS.sourceControlSearchRepositories,
  {
    payload: SourceControlRepositorySearchInput,
    success: SourceControlRepositorySearchResult,
    error: Schema.Union([SourceControlRepositoryError, AuthRpcError]),
  },
);

export const WsSourceControlCloneRepositoryRpc = Rpc.make(WS_METHODS.sourceControlCloneRepository, {
  payload: SourceControlCloneRepositoryInput,
  success: SourceControlCloneRepositoryResult,
  error: Schema.Union([SourceControlRepositoryError, AuthRpcError]),
});

export const WsSourceControlPublishRepositoryRpc = Rpc.make(
  WS_METHODS.sourceControlPublishRepository,
  {
    payload: SourceControlPublishRepositoryInput,
    success: SourceControlPublishRepositoryResult,
    error: Schema.Union([SourceControlRepositoryError, AuthRpcError]),
  },
);

export const WsSourceControlListIssuesRpc = Rpc.make(WS_METHODS.sourceControlListIssues, {
  payload: Schema.Struct({
    cwd: Schema.String,
    state: Schema.Literals(["open", "closed", "all"]),
    limit: Schema.optional(Schema.Number),
  }),
  success: Schema.Array(SourceControlIssueSummary),
  error: Schema.Union([SourceControlProviderError, AuthRpcError]),
});

export const WsSourceControlGetIssueRpc = Rpc.make(WS_METHODS.sourceControlGetIssue, {
  payload: Schema.Struct({
    cwd: Schema.String,
    reference: Schema.String,
    fullContent: Schema.optional(Schema.Boolean),
  }),
  success: SourceControlIssueDetail,
  error: Schema.Union([SourceControlProviderError, AuthRpcError]),
});

export const WsSourceControlSearchIssuesRpc = Rpc.make(WS_METHODS.sourceControlSearchIssues, {
  payload: Schema.Struct({
    cwd: Schema.String,
    query: Schema.String,
    limit: Schema.optional(Schema.Number),
  }),
  success: Schema.Array(SourceControlIssueSummary),
  error: Schema.Union([SourceControlProviderError, AuthRpcError]),
});

export const WsSourceControlListChangeRequestsRpc = Rpc.make(
  WS_METHODS.sourceControlListChangeRequests,
  {
    payload: Schema.Struct({
      cwd: Schema.String,
      state: Schema.Literals(["open", "closed", "merged", "all"]),
      limit: Schema.optional(Schema.Number),
      query: Schema.optional(Schema.String),
      /** Narrow to change requests involving the authenticated viewer. */
      involvement: Schema.optional(ChangeRequestInvolvement),
      /**
       * `picker`: rows for a picker that shows number, title and state (the composer's `#`
       * menu). Rows carry identity, branches, state, draft, author and timestamps only, no
       * checks, labels, assignees, diff stats or stack summaries. Older servers ignore it and
       * return full rows, which are a superset.
       */
      view: Schema.optional(Schema.Literals(["picker"])),
    }),
    success: Schema.Array(ChangeRequest),
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

/**
 * Change requests involving the viewer across the node's repositories: one search per host
 * where the host can (GitHub), each other repository's involvement lists otherwise. A source
 * that fails is reported in `sources`; it never fails the call.
 */
export const WsSourceControlListInvolvedChangeRequestsRpc = Rpc.make(
  WS_METHODS.sourceControlListInvolvedChangeRequests,
  {
    payload: SourceControlListInvolvedChangeRequestsInput,
    success: SourceControlInvolvedChangeRequestsResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlSearchChangeRequestsRpc = Rpc.make(
  WS_METHODS.sourceControlSearchChangeRequests,
  {
    payload: Schema.Struct({
      cwd: Schema.String,
      query: Schema.String,
      limit: Schema.optional(Schema.Number),
    }),
    success: Schema.Array(ChangeRequest),
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlGetChangeRequestDetailRpc = Rpc.make(
  WS_METHODS.sourceControlGetChangeRequestDetail,
  {
    payload: Schema.Struct({
      cwd: Schema.String,
      reference: Schema.String,
      fullContent: Schema.optional(Schema.Boolean),
      /**
       * `row`: a passive per-row read (sidebar and inbox glyphs). The server runs it in the
       * background process lane and may answer from a result a few seconds old shared with
       * other row reads of the same repository. Older servers ignore it and read fresh.
       */
      view: Schema.optional(Schema.Literals(["row"])),
      /**
       * Read from the host now (an explicit refresh). Without it the server may answer a
       * focused read from a detail a few seconds old that other surfaces and clients share,
       * or one its fingerprint shows unchanged. Older servers ignore it and read fresh.
       */
      fresh: Schema.optional(Schema.Boolean),
    }),
    success: SourceControlChangeRequestDetail,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlGetChangeRequestFilesViewedRpc = Rpc.make(
  WS_METHODS.sourceControlGetChangeRequestFilesViewed,
  {
    payload: SourceControlGetChangeRequestFilesViewedInput,
    success: SourceControlChangeRequestFilesViewed,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);
export const WsSourceControlSetChangeRequestFileViewedRpc = Rpc.make(
  WS_METHODS.sourceControlSetChangeRequestFileViewed,
  {
    payload: SourceControlSetChangeRequestFileViewedInput,
    success: SourceControlSetChangeRequestFileViewedResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlGetChangeRequestDiffRpc = Rpc.make(
  WS_METHODS.sourceControlGetChangeRequestDiff,
  {
    payload: Schema.Struct({
      cwd: Schema.String,
      reference: Schema.String,
      expectedHeadSha: Schema.optional(TrimmedNonEmptyString),
      /** Scope the diff to a single commit of the change request. */
      commitSha: Schema.optional(TrimmedNonEmptyString),
    }),
    success: Schema.String,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlMergeChangeRequestRpc = Rpc.make(
  WS_METHODS.sourceControlMergeChangeRequest,
  {
    payload: SourceControlMergeChangeRequestInput,
    success: SourceControlMergeChangeRequestResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlCreateIssueRpc = Rpc.make(WS_METHODS.sourceControlCreateIssue, {
  payload: SourceControlCreateIssueInput,
  success: SourceControlCreateIssueWithWorktreeResult,
  error: Schema.Union([SourceControlProviderError, AuthRpcError, GitManagerServiceError]),
});

export const WsSourceControlAddIssueCommentRpc = Rpc.make(WS_METHODS.sourceControlAddIssueComment, {
  payload: SourceControlAddIssueCommentInput,
  success: SourceControlAddIssueCommentResult,
  error: Schema.Union([SourceControlProviderError, AuthRpcError]),
});

export const WsSourceControlAddIssueCommentReactionRpc = Rpc.make(
  WS_METHODS.sourceControlAddIssueCommentReaction,
  {
    payload: SourceControlAddCommentReactionInput,
    success: SourceControlAddIssueCommentReactionResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlAddChangeRequestCommentRpc = Rpc.make(
  WS_METHODS.sourceControlAddChangeRequestComment,
  {
    payload: SourceControlAddChangeRequestCommentInput,
    success: SourceControlAddChangeRequestCommentResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlAddChangeRequestCommentReactionRpc = Rpc.make(
  WS_METHODS.sourceControlAddChangeRequestCommentReaction,
  {
    payload: SourceControlAddCommentReactionInput,
    success: SourceControlAddChangeRequestCommentReactionResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlListIssueLabelsRpc = Rpc.make(WS_METHODS.sourceControlListIssueLabels, {
  payload: Schema.Struct({ cwd: Schema.String }),
  success: Schema.Array(SourceControlLabel),
  error: Schema.Union([SourceControlProviderError, AuthRpcError]),
});

export const WsSourceControlListIssueAssigneesRpc = Rpc.make(
  WS_METHODS.sourceControlListIssueAssignees,
  {
    payload: Schema.Struct({ cwd: Schema.String }),
    success: Schema.Array(SourceControlAssigneeCandidate),
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlListWorkflowRunsRpc = Rpc.make(
  WS_METHODS.sourceControlListWorkflowRuns,
  {
    payload: SourceControlWorkflowRunListInput,
    success: SourceControlWorkflowRunListResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlGetWorkflowRunJobsRpc = Rpc.make(
  WS_METHODS.sourceControlGetWorkflowRunJobs,
  {
    payload: SourceControlWorkflowRunJobsInput,
    success: SourceControlWorkflowRunJobsResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlGetWorkflowJobLogRpc = Rpc.make(
  WS_METHODS.sourceControlGetWorkflowJobLog,
  {
    payload: SourceControlWorkflowJobLogInput,
    success: SourceControlWorkflowJobLogResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlRerunWorkflowRpc = Rpc.make(WS_METHODS.sourceControlRerunWorkflow, {
  payload: SourceControlWorkflowRerunInput,
  success: SourceControlWorkflowRerunResult,
  error: Schema.Union([SourceControlProviderError, AuthRpcError]),
});

export const WsSourceControlGetChangeRequestActivityRpc = Rpc.make(
  WS_METHODS.sourceControlGetChangeRequestActivity,
  {
    payload: ChangeRequestActivityInput,
    success: ChangeRequestActivity,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlGetChangeRequestFileContentsRpc = Rpc.make(
  WS_METHODS.sourceControlGetChangeRequestFileContents,
  {
    payload: ChangeRequestFileContentsInput,
    success: ChangeRequestFileContents,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlSubmitChangeRequestReviewRpc = Rpc.make(
  WS_METHODS.sourceControlSubmitChangeRequestReview,
  {
    payload: ChangeRequestSubmitReviewInput,
    success: ChangeRequestSubmitReviewResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlReplyToReviewThreadRpc = Rpc.make(
  WS_METHODS.sourceControlReplyToReviewThread,
  {
    payload: ChangeRequestReplyToThreadInput,
    success: ChangeRequestReplyToThreadResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlSetReviewThreadResolvedRpc = Rpc.make(
  WS_METHODS.sourceControlSetReviewThreadResolved,
  {
    payload: ChangeRequestSetThreadResolvedInput,
    success: ChangeRequestSetThreadResolvedResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlUpdateChangeRequestCommentRpc = Rpc.make(
  WS_METHODS.sourceControlUpdateChangeRequestComment,
  {
    payload: ChangeRequestUpdateCommentInput,
    success: ChangeRequestUpdateCommentResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlUpdateChangeRequestRpc = Rpc.make(
  WS_METHODS.sourceControlUpdateChangeRequest,
  {
    payload: ChangeRequestUpdateInput,
    success: ChangeRequestUpdateResult,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlCreateChangeRequestRpc = Rpc.make(
  WS_METHODS.sourceControlCreateChangeRequest,
  {
    payload: ChangeRequestCreateInput,
    success: ChangeRequest,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlListChangeRequestTemplatesRpc = Rpc.make(
  WS_METHODS.sourceControlListChangeRequestTemplates,
  {
    payload: ChangeRequestTemplateListInput,
    success: ChangeRequestTemplateListResult,
    error: Schema.Union([GitCommandError, AuthRpcError]),
  },
);

export const WsSourceControlLinkWorktreePullRequestRpc = Rpc.make(
  WS_METHODS.sourceControlLinkWorktreePullRequest,
  {
    payload: LinkWorktreePullRequestInput,
    success: WorktreePullRequestLink,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

export const WsSourceControlDismissWorktreePullRequestRpc = Rpc.make(
  WS_METHODS.sourceControlDismissWorktreePullRequest,
  {
    payload: DismissWorktreePullRequestInput,
    error: Schema.Union([SourceControlProviderError, AuthRpcError]),
  },
);

/** Start, change or stop the server's watch of a thread's pull request (Auto-fix CI included). */
export const WsSourceControlSetPullRequestWatchRpc = Rpc.make(
  WS_METHODS.sourceControlSetPullRequestWatch,
  {
    payload: SourceControlSetPullRequestWatchInput,
    success: SourceControlSetPullRequestWatchResult,
    error: Schema.Union([PullRequestWatchError, AuthRpcError]),
  },
);

export const WsTextGenerationAskSideQuestionRpc = Rpc.make(
  WS_METHODS.textGenerationAskSideQuestion,
  {
    payload: SideQuestionInput,
    success: SideQuestionResult,
    error: Schema.Union([AuthRpcError, TextGenerationError]),
  },
);
export const WsVoiceGetStatusRpc = Rpc.make(WS_METHODS.voiceGetStatus, {
  payload: VoiceStatusInput,
  success: VoiceStatus,
  error: Schema.Union([AuthRpcError, VoiceError]),
});
export const WsVoiceUploadChunkRpc = Rpc.make(WS_METHODS.voiceUploadChunk, {
  payload: VoiceUploadChunkInput,
  success: VoiceUploadChunkResult,
  error: Schema.Union([AuthRpcError, VoiceError]),
});
export const WsVoiceTranscribeRpc = Rpc.make(WS_METHODS.voiceTranscribe, {
  payload: VoiceTranscribeInput,
  success: VoiceTranscribeResult,
  error: Schema.Union([AuthRpcError, VoiceError]),
});
export const WsVoiceCancelUploadRpc = Rpc.make(WS_METHODS.voiceCancelUpload, {
  payload: VoiceCancelUploadInput,
  success: Schema.Struct({}),
  error: Schema.Union([AuthRpcError, VoiceError]),
});

export const WsTextGenerationCancelSideQuestionRpc = Rpc.make(
  WS_METHODS.textGenerationCancelSideQuestion,
  {
    payload: SideQuestionCancelInput,
    success: Schema.Struct({}),
    error: Schema.Union([AuthRpcError, TextGenerationError]),
  },
);

export const WsTextGenerationGenerateIssueContentRpc = Rpc.make(
  WS_METHODS.textGenerationGenerateIssueContent,
  {
    payload: TextGenerationIssueContentInput,
    success: TextGenerationIssueContentResult,
    error: Schema.Union([AuthRpcError, TextGenerationError]),
  },
);

export const WsTextGenerationGenerateBranchNameRpc = Rpc.make(
  WS_METHODS.textGenerationGenerateBranchName,
  {
    payload: TextGenerationBranchNameInput,
    success: TextGenerationBranchNameResult,
    error: Schema.Union([AuthRpcError, TextGenerationError]),
  },
);

export const WsAtlassianListConnectionsRpc = Rpc.make(WS_METHODS.atlassianListConnections, {
  payload: Schema.Struct({}),
  success: Schema.Array(AtlassianConnectionSummary),
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianStartOAuthRpc = Rpc.make(WS_METHODS.atlassianStartOAuth, {
  payload: AtlassianStartOAuthInput,
  success: AtlassianStartOAuthResult,
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianDisconnectRpc = Rpc.make(WS_METHODS.atlassianDisconnect, {
  payload: AtlassianDisconnectInput,
  success: EmptyRpcResult,
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianRefreshRpc = Rpc.make(WS_METHODS.atlassianRefresh, {
  payload: AtlassianRefreshInput,
  success: AtlassianConnectionSummary,
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianListResourcesRpc = Rpc.make(WS_METHODS.atlassianListResources, {
  payload: AtlassianListResourcesInput,
  success: Schema.Array(AtlassianResourceSummary),
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianGetProjectLinkRpc = Rpc.make(WS_METHODS.atlassianGetProjectLink, {
  payload: AtlassianGetProjectLinkInput,
  success: Schema.NullOr(AtlassianProjectLink),
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianSaveProjectLinkRpc = Rpc.make(WS_METHODS.atlassianSaveProjectLink, {
  payload: AtlassianSaveProjectLinkInput,
  success: AtlassianProjectLink,
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianSaveManualBitbucketTokenRpc = Rpc.make(
  WS_METHODS.atlassianSaveManualBitbucketToken,
  {
    payload: AtlassianSaveManualBitbucketTokenInput,
    success: AtlassianConnectionSummary,
    error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
  },
);

export const WsAtlassianSaveManualJiraTokenRpc = Rpc.make(WS_METHODS.atlassianSaveManualJiraToken, {
  payload: AtlassianSaveManualJiraTokenInput,
  success: AtlassianConnectionSummary,
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsIssuesListRpc = Rpc.make(WS_METHODS.issuesList, {
  payload: IssuesListInput,
  success: IssuesListResult,
  error: Schema.Union([IssueTrackerError, AuthRpcError]),
});

export const WsIssuesGetRpc = Rpc.make(WS_METHODS.issuesGet, {
  payload: IssuesGetInput,
  success: IssueDetail,
  error: Schema.Union([IssueTrackerError, AuthRpcError]),
});

export const WsIssuesAddCommentRpc = Rpc.make(WS_METHODS.issuesAddComment, {
  payload: IssuesAddCommentInput,
  success: IssueDetail,
  error: Schema.Union([IssueTrackerError, AuthRpcError]),
});

export const WsLinearGetConnectionRpc = Rpc.make(WS_METHODS.linearGetConnection, {
  payload: Schema.Struct({}),
  success: LinearConnectionSummary,
  error: Schema.Union([LinearConnectionError, AuthRpcError]),
});

export const WsLinearSaveApiKeyRpc = Rpc.make(WS_METHODS.linearSaveApiKey, {
  payload: LinearSaveApiKeyInput,
  success: LinearConnectionSummary,
  error: Schema.Union([LinearConnectionError, AuthRpcError]),
});

export const WsLinearRemoveApiKeyRpc = Rpc.make(WS_METHODS.linearRemoveApiKey, {
  payload: Schema.Struct({}),
  success: LinearConnectionSummary,
  error: Schema.Union([LinearConnectionError, AuthRpcError]),
});

export const WsWorkItemsListRpc = Rpc.make(WS_METHODS.workItemsList, {
  payload: WorkItemListInput,
  success: Schema.Array(WorkItemSummary),
  error: WorkItemProviderError,
});

export const WsWorkItemsListProjectsRpc = Rpc.make(WS_METHODS.workItemsListProjects, {
  payload: WorkItemListProjectsInput,
  success: Schema.Array(WorkItemProject),
  error: WorkItemProviderError,
});

export const WsWorkItemsSearchRpc = Rpc.make(WS_METHODS.workItemsSearch, {
  payload: WorkItemSearchInput,
  success: Schema.Array(WorkItemSummary),
  error: WorkItemProviderError,
});

export const WsWorkItemsGetRpc = Rpc.make(WS_METHODS.workItemsGet, {
  payload: WorkItemGetInput,
  success: WorkItemDetail,
  error: WorkItemProviderError,
});

export const WsWorkItemsAddCommentRpc = Rpc.make(WS_METHODS.workItemsAddComment, {
  payload: WorkItemAddCommentInput,
  success: WorkItemDetail,
  error: Schema.Union([WorkItemProviderError, AuthRpcError]),
});

export const WsWorkItemsEditCommentRpc = Rpc.make(WS_METHODS.workItemsEditComment, {
  payload: WorkItemEditCommentInput,
  success: WorkItemDetail,
  error: Schema.Union([WorkItemProviderError, AuthRpcError]),
});

export const WsWorkItemsUpdateRpc = Rpc.make(WS_METHODS.workItemsUpdate, {
  payload: WorkItemUpdateInput,
  success: WorkItemDetail,
  error: Schema.Union([WorkItemProviderError, AuthRpcError]),
});

export const WsWorkItemsListTransitionsRpc = Rpc.make(WS_METHODS.workItemsListTransitions, {
  payload: WorkItemListTransitionsInput,
  success: Schema.Array(WorkItemTransition),
  error: WorkItemProviderError,
});

export const WsWorkItemsTransitionRpc = Rpc.make(WS_METHODS.workItemsTransition, {
  payload: WorkItemTransitionInput,
  success: WorkItemDetail,
  error: Schema.Union([WorkItemProviderError, AuthRpcError]),
});

export const WsProjectsSearchEntriesRpc = Rpc.make(WS_METHODS.projectsSearchEntries, {
  payload: ProjectSearchEntriesInput,
  success: ProjectSearchEntriesResult,
  error: Schema.Union([ProjectSearchEntriesError, AuthRpcError]),
});

export const WsProjectsSearchContentRpc = Rpc.make(WS_METHODS.projectsSearchContent, {
  payload: ProjectSearchContentInput,
  success: ProjectSearchContentResult,
  error: Schema.Union([ProjectSearchContentError, AuthRpcError]),
});

export const WsProjectsListEntriesRpc = Rpc.make(WS_METHODS.projectsListEntries, {
  payload: ProjectListEntriesInput,
  success: ProjectListEntriesResult,
  error: Schema.Union([ProjectListEntriesError, AuthRpcError]),
});

export const WsProjectsReadFileRpc = Rpc.make(WS_METHODS.projectsReadFile, {
  payload: ProjectReadFileInput,
  success: ProjectReadFileResult,
  error: Schema.Union([ProjectReadFileError, AuthRpcError]),
});

export const WsProjectsReadIconRpc = Rpc.make(WS_METHODS.projectsReadIcon, {
  payload: ProjectReadIconInput,
  success: ProjectReadIconResult,
  error: Schema.Union([ProjectReadIconError, AuthRpcError]),
});

export const WsProjectsReadFileBinaryRpc = Rpc.make(WS_METHODS.projectsReadFileBinary, {
  payload: ProjectReadFileBinaryInput,
  success: ProjectReadFileBinaryResult,
  error: Schema.Union([ProjectReadFileBinaryError, AuthRpcError]),
});

export const WsProjectsReadFileChunkRpc = Rpc.make(WS_METHODS.projectsReadFileChunk, {
  payload: ProjectReadFileChunkInput,
  success: ProjectReadFileChunkResult,
  error: Schema.Union([ProjectReadFileChunkError, AuthRpcError]),
});

export const WsProjectsWriteFileRpc = Rpc.make(WS_METHODS.projectsWriteFile, {
  payload: ProjectWriteFileInput,
  success: ProjectWriteFileResult,
  error: Schema.Union([ProjectWriteFileError, AuthRpcError]),
});

/** Only on nodes that advertise `projectFileWatch`; see `ProjectFileChangeEvent`. */
export const WsProjectsSubscribeFileChangesRpc = Rpc.make(WS_METHODS.projectsSubscribeFileChanges, {
  payload: ProjectWatchFileInput,
  success: ProjectFileChangeEvent,
  error: Schema.Union([ProjectWatchFileError, AuthRpcError]),
  stream: true,
});

export const WsProjectsStageFileReferenceRpc = Rpc.make(WS_METHODS.projectsStageFileReference, {
  payload: ProjectStageFileReferenceInput,
  success: ProjectStageFileReferenceResult,
  error: Schema.Union([ProjectStageFileReferenceError, AuthRpcError]),
});

export const WsChatAttachmentsCreateFileUploadRpc = Rpc.make(
  WS_METHODS.chatAttachmentsCreateFileUpload,
  {
    payload: FileAttachmentCreateUploadUrlInput,
    success: FileAttachmentCreateUploadUrlResult,
    error: Schema.Union([FileAttachmentCreateUploadUrlError, AuthRpcError]),
  },
);

export const WsChatAttachmentsReadChunkRpc = Rpc.make(WS_METHODS.chatAttachmentsReadChunk, {
  payload: ChatAttachmentReadChunkInput,
  success: ChatAttachmentReadChunkResult,
  error: Schema.Union([ChatAttachmentReadError, AuthRpcError]),
});

export const WsShellOpenInEditorRpc = Rpc.make(WS_METHODS.shellOpenInEditor, {
  payload: OpenInEditorInput,
  error: Schema.Union([OpenError, AuthRpcError]),
});

export const WsSessionImportSourcesRpc = Rpc.make(WS_METHODS.sessionImportSources, {
  payload: SessionImportSourcesInput,
  success: SessionImportStores,
  error: Schema.Union([SessionImportError, AuthRpcError]),
});
export const WsSessionImportReconcileRpc = Rpc.make(WS_METHODS.sessionImportReconcile, {
  payload: SessionImportReconcileInput,
  success: SessionImportRecovery,
  error: Schema.Union([SessionImportError, AuthRpcError]),
});
export const WsSessionImportAdoptRpc = Rpc.make(WS_METHODS.sessionImportAdopt, {
  payload: SessionImportAdoptInput,
  success: SessionImportResult,
  error: Schema.Union([SessionImportError, AuthRpcError]),
});
export const WsSessionImportDiscoverRpc = Rpc.make(WS_METHODS.sessionImportDiscover, {
  payload: SessionImportDiscoverInput,
  success: SessionImportPage,
  error: Schema.Union([SessionImportError, AuthRpcError]),
});
export const WsSessionImportRunRpc = Rpc.make(WS_METHODS.sessionImportRun, {
  payload: SessionImportInput,
  success: SessionImportResult,
  error: Schema.Union([SessionImportError, AuthRpcError]),
});
export const WsFilesystemBrowseRpc = Rpc.make(WS_METHODS.filesystemBrowse, {
  payload: FilesystemBrowseInput,
  success: FilesystemBrowseResult,
  error: Schema.Union([FilesystemBrowseError, AuthRpcError]),
});

export const WsDeviceReadRpc = Rpc.make(DEVICE_WS_METHODS.read, {
  payload: DeviceReadRequest,
  success: DeviceReadResponse,
  error: Schema.Union([DeviceRpcError, AuthRpcError]),
});

export const WsDeviceLifecycleRpc = Rpc.make(DEVICE_WS_METHODS.lifecycle, {
  payload: DeviceLifecycleRequest,
  success: DeviceLifecycleResponse,
  error: Schema.Union([DeviceRpcError, AuthRpcError]),
});

export const WsDeviceInputRpc = Rpc.make(DEVICE_WS_METHODS.input, {
  payload: DeviceInputRequest,
  success: DeviceInputResponse,
  error: Schema.Union([DeviceRpcError, AuthRpcError]),
});

export const WsDeviceAppRpc = Rpc.make(DEVICE_WS_METHODS.app, {
  payload: DeviceAppRequest,
  success: DeviceAppResponse,
  error: Schema.Union([DeviceRpcError, AuthRpcError]),
});

export const WsDeviceRecordingRpc = Rpc.make(DEVICE_WS_METHODS.recording, {
  payload: DeviceRecordingRequest,
  success: DeviceRecordingResponse,
  error: Schema.Union([DeviceRpcError, AuthRpcError]),
});

export const WsSubscribeDeviceEventsRpc = Rpc.make(DEVICE_WS_METHODS.subscribeEvents, {
  payload: Schema.Struct({}),
  success: DeviceEvent,
  error: Schema.Union([DeviceRpcError, AuthRpcError]),
  stream: true,
});

export const WsNodeBrowserReadRpc = Rpc.make(NODE_BROWSER_WS_METHODS.read, {
  payload: NodeBrowserReadRequest,
  success: NodeBrowserReadResponse,
  error: Schema.Union([NodeBrowserRpcError, AuthRpcError]),
});
export const WsNodeBrowserCommandRpc = Rpc.make(NODE_BROWSER_WS_METHODS.command, {
  payload: NodeBrowserCommand,
  success: NodeBrowserCommandResult,
  error: Schema.Union([NodeBrowserRpcError, AuthRpcError]),
});
export const WsNodeBrowserInputRpc = Rpc.make(NODE_BROWSER_WS_METHODS.input, {
  payload: NodeBrowserInputRequest,
  error: Schema.Union([NodeBrowserRpcError, AuthRpcError]),
});
export const WsNodeBrowserSubscribeRpc = Rpc.make(NODE_BROWSER_WS_METHODS.subscribe, {
  payload: Schema.Struct({}),
  success: NodeBrowserWireEvent,
  error: Schema.Union([NodeBrowserRpcError, AuthRpcError]),
  stream: true,
});

export const WsSubscribeVcsStatusRpc = Rpc.make(WS_METHODS.subscribeVcsStatus, {
  payload: VcsStatusInput,
  success: VcsStatusStreamEvent,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
  stream: true,
});

export const WsVcsPullRpc = Rpc.make(WS_METHODS.vcsPull, {
  payload: VcsPullInput,
  success: VcsPullResult,
  error: Schema.Union([GitCommandError, AuthRpcError]),
});

export const WsVcsRefreshStatusRpc = Rpc.make(WS_METHODS.vcsRefreshStatus, {
  payload: VcsStatusInput,
  success: VcsStatusResult,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
});

export const WsGitRunStackedActionRpc = Rpc.make(WS_METHODS.gitRunStackedAction, {
  payload: GitRunStackedActionInput,
  success: GitActionProgressEvent,
  // Only a recoverable action can be stopped, and only clients that know the error start one.
  error: Schema.Union([GitManagerServiceError, GitActionStoppedError, AuthRpcError]),
  stream: true,
});

export const WsGitResumeStackedActionRpc = Rpc.make(WS_METHODS.gitResumeStackedAction, {
  payload: GitResumeStackedActionInput,
  success: GitActionProgressEvent,
  error: Schema.Union([
    GitManagerServiceError,
    GitActionStoppedError,
    GitActionResultUnavailableError,
    AuthRpcError,
  ]),
  stream: true,
});

export const WsGitCancelStackedActionRpc = Rpc.make(WS_METHODS.gitCancelStackedAction, {
  payload: GitCancelStackedActionInput,
  success: GitCancelStackedActionResult,
  error: AuthRpcError,
});

export const WsGitResolvePullRequestRpc = Rpc.make(WS_METHODS.gitResolvePullRequest, {
  payload: GitPullRequestRefInput,
  success: GitResolvePullRequestResult,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
});

export const WsGitPreparePullRequestThreadRpc = Rpc.make(WS_METHODS.gitPreparePullRequestThread, {
  payload: GitPreparePullRequestThreadInput,
  success: GitPreparePullRequestThreadResult,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
});

export const WsStorageScanRpc = Rpc.make(WS_METHODS.storageScan, {
  payload: StorageScanInput,
  success: StorageSnapshot,
  error: Schema.Union([StorageError, AuthRpcError]),
});
export const WsStoragePreviewRpc = Rpc.make(WS_METHODS.storagePreview, {
  payload: StoragePreviewInput,
  success: StorageCleanupPreview,
  error: Schema.Union([StorageError, AuthRpcError]),
});
export const WsStorageExecuteRpc = Rpc.make(WS_METHODS.storageExecute, {
  payload: StorageExecuteInput,
  success: StorageCleanupResult,
  error: Schema.Union([StorageError, AuthRpcError]),
});

export const WsStorageRemoveDatabaseBackupRpc = Rpc.make(WS_METHODS.storageRemoveDatabaseBackup, {
  payload: StorageRemoveDatabaseBackupInput,
  success: StorageRemoveDatabaseBackupResult,
  error: Schema.Union([StorageError, AuthRpcError]),
});

export const WsStorageDatabaseCompactionStatusRpc = Rpc.make(
  WS_METHODS.storageDatabaseCompactionStatus,
  {
    payload: DatabaseCompactionStatusInput,
    success: DatabaseCompactionStatus,
    error: Schema.Union([StorageError, AuthRpcError]),
  },
);
export const WsStorageStartDatabaseCompactionRpc = Rpc.make(
  WS_METHODS.storageStartDatabaseCompaction,
  {
    payload: DatabaseCompactionStatusInput,
    success: StartDatabaseCompactionResult,
    error: Schema.Union([StorageError, AuthRpcError]),
  },
);

export const WsGitCreateWorktreeForProjectRpc = Rpc.make(WS_METHODS.gitCreateWorktreeForProject, {
  payload: GitCreateWorktreeForProjectInput,
  success: GitCreateWorktreeForProjectOutput,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
});

export const WsGitFindWorktreeForOriginRpc = Rpc.make(WS_METHODS.gitFindWorktreeForOrigin, {
  payload: GitFindWorktreeForOriginInput,
  success: GitFindWorktreeForOriginOutput,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
});

export const WsGitArchiveWorktreeRpc = Rpc.make(WS_METHODS.gitArchiveWorktree, {
  payload: GitArchiveWorktreeInput,
  success: EmptyRpcResult,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
});

export const WsGitRestoreWorktreeRpc = Rpc.make(WS_METHODS.gitRestoreWorktree, {
  payload: GitRestoreWorktreeInput,
  success: EmptyRpcResult,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
});

export const WsGitDeleteWorktreeRpc = Rpc.make(WS_METHODS.gitDeleteWorktree, {
  payload: GitDeleteWorktreeInput,
  success: EmptyRpcResult,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
});

export const WsLifecycleListWorkspacesRpc = Rpc.make(WS_METHODS.lifecycleListWorkspaces, {
  payload: WorkspaceLifecycleListInput,
  success: Schema.Array(WorkspaceLifecycleSummary),
  error: Schema.Union([WorkspaceLifecycleError, AuthRpcError]),
});

export const WsLifecyclePreviewWorkspaceRpc = Rpc.make(WS_METHODS.lifecyclePreviewWorkspace, {
  payload: WorkspaceLifecycleRequest,
  success: WorkspaceLifecyclePreview,
  error: Schema.Union([WorkspaceLifecycleError, AuthRpcError]),
});

export const WsLifecycleApplyWorkspaceRpc = Rpc.make(WS_METHODS.lifecycleApplyWorkspace, {
  payload: WorkspaceLifecycleApplyInput,
  success: WorkspaceLifecycleResult,
  error: Schema.Union([WorkspaceLifecycleError, AuthRpcError]),
});

export const WsLifecycleSuggestionsRpc = Rpc.make(WS_METHODS.lifecycleSuggestions, {
  payload: Schema.Struct({}),
  success: LifecycleSuggestions,
  error: Schema.Union([WorkspaceLifecycleError, AuthRpcError]),
});

export const WsLifecycleListTrashRpc = Rpc.make(WS_METHODS.lifecycleListTrash, {
  payload: Schema.Struct({}),
  success: TrashListResult,
  error: Schema.Union([WorkspaceLifecycleError, AuthRpcError]),
});

export const WsLifecycleDiskUsageRpc = Rpc.make(WS_METHODS.lifecycleDiskUsage, {
  payload: WorkspaceDiskUsageInput,
  success: WorkspaceDiskUsageResult,
  error: Schema.Union([WorkspaceLifecycleError, AuthRpcError]),
});

export const WsLifecycleSummarizeChangesRpc = Rpc.make(WS_METHODS.lifecycleSummarizeChanges, {
  payload: WorkspaceChangesSummaryInput,
  success: WorkspaceChangesSummaryResult,
  error: Schema.Union([WorkspaceLifecycleError, AuthRpcError]),
});

export const WsThreadsSetManualBucketRpc = Rpc.make(WS_METHODS.threadsSetManualBucket, {
  payload: ThreadsSetManualBucketInput,
  success: EmptyRpcResult,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
});

export const WsThreadsSetManualPositionRpc = Rpc.make(WS_METHODS.threadsSetManualPosition, {
  payload: ThreadsSetManualPositionInput,
  success: EmptyRpcResult,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
});

export const WsThreadsForkRpc = Rpc.make(WS_METHODS.threadsFork, {
  payload: ThreadForkInput,
  success: ThreadForkResult,
  error: Schema.Union([ThreadForkError, AuthRpcError]),
});

/** A new title from the thread's conversation. Only on nodes that advertise `threadTitleRegeneration`. */
export const WsThreadsRegenerateTitleRpc = Rpc.make(WS_METHODS.threadsRegenerateTitle, {
  payload: ThreadTitleRegenerateInput,
  success: ThreadTitleRegenerateResult,
  error: Schema.Union([ThreadTitleRegenerationError, AuthRpcError]),
});

/**
 * Creates a fork on this node from a conversation the client carried from another node. Only on
 * nodes that advertise `threadForkCarried`; see `ThreadForkCarriedRequest`.
 */
export const WsThreadsForkCarriedRpc = Rpc.make(WS_METHODS.threadsForkCarried, {
  payload: ThreadForkCarriedRequest,
  success: ThreadForkResult,
  error: Schema.Union([ThreadForkError, AuthRpcError]),
});

/**
 * Brings the files of a thread moved here with an `arriving` start and moves it into its new
 * worktree. Only on nodes that advertise `threadForkCarriedArriving`; see
 * `ThreadForkCarriedArriveRequest`.
 */
export const WsThreadsForkCarriedArriveRpc = Rpc.make(WS_METHODS.threadsForkCarriedArrive, {
  payload: ThreadForkCarriedArriveRequest,
  success: ThreadForkCarriedArriveResult,
  error: Schema.Union([ThreadForkError, AuthRpcError]),
});

/** Only on nodes that advertise `threadLocalServers`; see `ThreadLocalServerList`. */
export const WsThreadsSubscribeLocalServersRpc = Rpc.make(WS_METHODS.threadsSubscribeLocalServers, {
  payload: ThreadSubscribeLocalServersInput,
  success: ThreadLocalServerList,
  error: Schema.Union([ThreadLocalServersError, AuthRpcError]),
  stream: true,
});

/** Only on nodes that advertise `threadLocalServerStop`. */
export const WsThreadsStopLocalServerRpc = Rpc.make(WS_METHODS.threadsStopLocalServer, {
  payload: ThreadStopLocalServerInput,
  success: ThreadStopLocalServerResult,
  error: Schema.Union([ThreadStopLocalServerError, AuthRpcError]),
});

/**
 * The user's answer to an agent's `ryco_request_secret` (owner only, on nodes that advertise
 * `secretRequests`). The value is written into the request's dotenv file and goes nowhere else.
 */
export const WsSecretsAnswerRequestRpc = Rpc.make(WS_METHODS.secretsAnswerRequest, {
  payload: SecretRequestAnswerInput,
  success: SecretRequestAnswerResult,
  error: Schema.Union([SecretRequestError, AuthRpcError]),
});

/**
 * Whether secret references in settings resolve on the node now (owner only, on nodes that
 * advertise `secretReferences`). Answers each reference's provider and state, never a value.
 */
export const WsSecretsCheckReferencesRpc = Rpc.make(WS_METHODS.secretsCheckReferences, {
  payload: SecretReferencesCheckInput,
  success: SecretReferencesCheckResult,
  error: Schema.Union([SecretReferencesError, AuthRpcError]),
});

/**
 * The user's Done or Won't do on an agent's user action request (a browser tab or terminal handed
 * to them; owner only, on nodes that advertise `userActionRequests`).
 */
export const WsUserActionsAnswerRequestRpc = Rpc.make(WS_METHODS.userActionsAnswerRequest, {
  payload: UserActionAnswerInput,
  success: UserActionAnswerResult,
  error: Schema.Union([UserActionRequestError, AuthRpcError]),
});

export const WsSearchThreadMessagesRpc = Rpc.make(WS_METHODS.searchThreadMessages, {
  payload: SearchThreadMessagesInput,
  success: SearchThreadMessagesResult,
  error: Schema.Union([AuthRpcError]),
});

export const WsWorktreesSetManualPositionRpc = Rpc.make(WS_METHODS.worktreesSetManualPosition, {
  payload: WorktreesSetManualPositionInput,
  success: EmptyRpcResult,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
});

export const WsProjectsInitializeGitRpc = Rpc.make(WS_METHODS.projectsInitializeGit, {
  payload: ProjectsInitializeGitInput,
  success: EmptyRpcResult,
  error: Schema.Union([GitManagerServiceError, AuthRpcError]),
});

export const WsProjectsPromoteChatPreviewRpc = Rpc.make(WS_METHODS.projectsPromoteChatPreview, {
  payload: ProjectsPromoteChatPreviewInput,
  success: ProjectsPromoteChatPreviewResult,
  error: Schema.Union([ProjectChatError, AuthRpcError]),
});

export const WsProjectsPromoteChatRpc = Rpc.make(WS_METHODS.projectsPromoteChat, {
  payload: ProjectsPromoteChatInput,
  success: ProjectsPromoteChatResult,
  error: Schema.Union([ProjectChatError, AuthRpcError]),
});

export const WsProjectsDeleteChatFolderRpc = Rpc.make(WS_METHODS.projectsDeleteChatFolder, {
  payload: ProjectsDeleteChatFolderInput,
  success: ProjectsDeleteChatFolderResult,
  error: Schema.Union([ProjectChatError, AuthRpcError]),
});

export const WsVcsReadLineBlameRpc = Rpc.make(WS_METHODS.vcsReadLineBlame, {
  payload: GitReadLineBlameInput,
  success: GitReadLineBlameResult,
  error: Schema.Union([GitCommandError, AuthRpcError]),
});

export const WsVcsReadImageBlobRpc = Rpc.make(WS_METHODS.vcsReadImageBlob, {
  payload: GitReadImageBlobInput,
  success: GitReadImageBlobResult,
  error: Schema.Union([GitCommandError, AuthRpcError]),
});

export const WsVcsReadLocalChangesRpc = Rpc.make(WS_METHODS.vcsReadLocalChanges, {
  payload: GitLocalChangesInput,
  success: GitLocalChangesResult,
  error: Schema.Union([GitCommandError, AuthRpcError]),
});
export const WsVcsApplyIndexPatchRpc = Rpc.make(WS_METHODS.vcsApplyIndexPatch, {
  payload: GitApplyIndexPatchInput,
  success: EmptyRpcResult,
  error: Schema.Union([GitCommandError, AuthRpcError]),
});

export const WsVcsReadComparisonRpc = Rpc.make(WS_METHODS.vcsReadComparison, {
  payload: GitReadComparisonInput,
  success: GitReadComparisonResult,
  error: Schema.Union([GitCommandError, AuthRpcError]),
});

export const WsVcsListRefsRpc = Rpc.make(WS_METHODS.vcsListRefs, {
  payload: VcsListRefsInput,
  success: VcsListRefsResult,
  error: Schema.Union([GitCommandError, AuthRpcError]),
});

export const WsVcsPrefetchWorktreeBaseRpc = Rpc.make(WS_METHODS.vcsPrefetchWorktreeBase, {
  payload: VcsPrefetchWorktreeBaseInput,
  error: Schema.Union([GitCommandError, AuthRpcError]),
});

export const WsVcsCancelWorktreeSetupRpc = Rpc.make(WS_METHODS.vcsCancelWorktreeSetup, {
  payload: WorktreeSetupCancelInput,
  success: WorktreeSetupCancelResult,
  error: AuthRpcError,
});

export const WsSubscribeWorktreeSetupRpc = Rpc.make(WS_METHODS.subscribeWorktreeSetup, {
  payload: WorktreeSetupSubscribeInput,
  success: WorktreeSetupSnapshot,
  error: AuthRpcError,
  stream: true,
});

export const WsVcsCreateWorktreeRpc = Rpc.make(WS_METHODS.vcsCreateWorktree, {
  payload: VcsCreateWorktreeInput,
  success: VcsCreateWorktreeResult,
  error: Schema.Union([GitCommandError, AuthRpcError]),
});

export const WsVcsRemoveWorktreeRpc = Rpc.make(WS_METHODS.vcsRemoveWorktree, {
  payload: VcsRemoveWorktreeInput,
  error: Schema.Union([GitCommandError, AuthRpcError]),
});

export const WsVcsCreateRefRpc = Rpc.make(WS_METHODS.vcsCreateRef, {
  payload: VcsCreateRefInput,
  success: VcsCreateRefResult,
  error: Schema.Union([GitCommandError, AuthRpcError]),
});

export const WsVcsSwitchRefRpc = Rpc.make(WS_METHODS.vcsSwitchRef, {
  payload: VcsSwitchRefInput,
  success: VcsSwitchRefResult,
  error: Schema.Union([GitCommandError, AuthRpcError]),
});

export const WsVcsInitRpc = Rpc.make(WS_METHODS.vcsInit, {
  payload: VcsInitInput,
  error: Schema.Union([VcsError, AuthRpcError]),
});

export const WsTerminalOpenRpc = Rpc.make(WS_METHODS.terminalOpen, {
  payload: TerminalOpenInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, AuthRpcError]),
});

export const WsTerminalWriteRpc = Rpc.make(WS_METHODS.terminalWrite, {
  payload: TerminalWriteInput,
  error: Schema.Union([TerminalError, AuthRpcError]),
});

export const WsTerminalResizeRpc = Rpc.make(WS_METHODS.terminalResize, {
  payload: TerminalResizeInput,
  error: Schema.Union([TerminalError, AuthRpcError]),
});

export const WsTerminalClearRpc = Rpc.make(WS_METHODS.terminalClear, {
  payload: TerminalClearInput,
  error: Schema.Union([TerminalError, AuthRpcError]),
});

export const WsTerminalRestartRpc = Rpc.make(WS_METHODS.terminalRestart, {
  payload: TerminalRestartInput,
  success: TerminalSessionSnapshot,
  error: Schema.Union([TerminalError, AuthRpcError]),
});

export const WsTerminalCloseRpc = Rpc.make(WS_METHODS.terminalClose, {
  payload: TerminalCloseInput,
  error: Schema.Union([TerminalError, AuthRpcError]),
});

export const WsTerminalDetachOutputRpc = Rpc.make(WS_METHODS.terminalDetachOutput, {
  payload: TerminalDetachOutputInput,
  success: EmptyRpcResult,
  error: AuthRpcError,
});

export const WsOrchestrationDispatchCommandRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.dispatchCommand,
  {
    payload: ClientOrchestrationCommand,
    success: OrchestrationRpcSchemas.dispatchCommand.output,
    error: Schema.Union([OrchestrationDispatchCommandError, AuthRpcError]),
  },
);

export const WsOrchestrationGetWorkflowScriptRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getWorkflowScript,
  {
    payload: OrchestrationRpcSchemas.getWorkflowScript.input,
    success: OrchestrationRpcSchemas.getWorkflowScript.output,
    error: Schema.Union([OrchestrationGetWorkflowScriptError, AuthRpcError]),
  },
);

export const WsOrchestrationGetTaskOutputRpc = Rpc.make(ORCHESTRATION_WS_METHODS.getTaskOutput, {
  payload: OrchestrationRpcSchemas.getTaskOutput.input,
  success: OrchestrationRpcSchemas.getTaskOutput.output,
  error: Schema.Union([OrchestrationGetTaskOutputError, AuthRpcError]),
});

export const WsOrchestrationStopBackgroundTaskRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.stopBackgroundTask,
  {
    payload: OrchestrationRpcSchemas.stopBackgroundTask.input,
    success: OrchestrationRpcSchemas.stopBackgroundTask.output,
    error: Schema.Union([OrchestrationStopBackgroundTaskError, AuthRpcError]),
  },
);

export const WsOrchestrationMessageBackgroundTaskRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.messageBackgroundTask,
  {
    payload: OrchestrationRpcSchemas.messageBackgroundTask.input,
    success: OrchestrationRpcSchemas.messageBackgroundTask.output,
    error: Schema.Union([OrchestrationMessageBackgroundTaskError, AuthRpcError]),
  },
);

export const WsOrchestrationGetTurnDiffRpc = Rpc.make(ORCHESTRATION_WS_METHODS.getTurnDiff, {
  payload: OrchestrationGetTurnDiffInput,
  success: OrchestrationRpcSchemas.getTurnDiff.output,
  error: OrchestrationGetTurnDiffError,
});

export const WsOrchestrationGetFullThreadDiffRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getFullThreadDiff,
  {
    payload: OrchestrationGetFullThreadDiffInput,
    success: OrchestrationRpcSchemas.getFullThreadDiff.output,
    error: OrchestrationGetFullThreadDiffError,
  },
);

export const WsOrchestrationSearchThreadMessagesRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.searchThreadMessages,
  {
    payload: OrchestrationSearchThreadMessagesInput,
    success: OrchestrationRpcSchemas.searchThreadMessages.output,
    // AuthRpcError: the handler checks the policy tier like threads.searchMessages does.
    error: Schema.Union([OrchestrationGetSnapshotError, AuthRpcError]),
  },
);

export const WsOrchestrationGetThreadWindowRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getThreadWindow,
  {
    payload: OrchestrationRpcSchemas.getThreadWindow.input,
    success: OrchestrationRpcSchemas.getThreadWindow.output,
    error: Schema.Union([OrchestrationThreadHistoryError, OrchestrationGetSnapshotError]),
  },
);

export const WsOrchestrationGetThreadShellsRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getThreadShells,
  {
    payload: OrchestrationRpcSchemas.getThreadShells.input,
    success: OrchestrationRpcSchemas.getThreadShells.output,
    error: OrchestrationGetSnapshotError,
  },
);

export const WsOrchestrationGetThreadHistoryPageRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getThreadHistoryPage,
  {
    payload: OrchestrationRpcSchemas.getThreadHistoryPage.input,
    success: OrchestrationRpcSchemas.getThreadHistoryPage.output,
    error: Schema.Union([OrchestrationThreadHistoryError, OrchestrationGetSnapshotError]),
  },
);

export const WsOrchestrationGetActivityPayloadRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.getActivityPayload,
  {
    payload: OrchestrationRpcSchemas.getActivityPayload.input,
    success: OrchestrationRpcSchemas.getActivityPayload.output,
    error: OrchestrationGetActivityPayloadError,
  },
);

export const WsOrchestrationGetMessageTextRpc = Rpc.make(ORCHESTRATION_WS_METHODS.getMessageText, {
  payload: OrchestrationRpcSchemas.getMessageText.input,
  success: OrchestrationRpcSchemas.getMessageText.output,
  error: OrchestrationGetMessageTextError,
});

export const WsOrchestrationSetThreadHistoryRecoveryRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.setThreadHistoryRecovery,
  {
    payload: OrchestrationRpcSchemas.setThreadHistoryRecovery.input,
    success: OrchestrationRpcSchemas.setThreadHistoryRecovery.output,
  },
);

export const WsOrchestrationReplayEventsRpc = Rpc.make(ORCHESTRATION_WS_METHODS.replayEvents, {
  payload: OrchestrationReplayEventsInput,
  success: OrchestrationRpcSchemas.replayEvents.output,
  error: OrchestrationReplayEventsError,
});

export const WsOrchestrationReplayEventsPageRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.replayEventsPage,
  {
    payload: OrchestrationReplayEventsPageInput,
    success: OrchestrationRpcSchemas.replayEventsPage.output,
    error: OrchestrationReplayEventsError,
  },
);

export const WsOrchestrationSubscribeShellRpc = Rpc.make(ORCHESTRATION_WS_METHODS.subscribeShell, {
  payload: OrchestrationRpcSchemas.subscribeShell.input,
  success: OrchestrationRpcSchemas.subscribeShell.output,
  error: OrchestrationGetSnapshotError,
  stream: true,
});

export const WsOrchestrationSubscribeThreadRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.subscribeThread,
  {
    payload: OrchestrationRpcSchemas.subscribeThread.input,
    success: OrchestrationRpcSchemas.subscribeThread.output,
    error: OrchestrationGetSnapshotError,
    stream: true,
  },
);

export const WsOrchestrationSubscribeThreadWindowRpc = Rpc.make(
  ORCHESTRATION_WS_METHODS.subscribeThreadWindow,
  {
    payload: OrchestrationRpcSchemas.subscribeThreadWindow.input,
    success: OrchestrationRpcSchemas.subscribeThreadWindow.output,
    error: Schema.Union([OrchestrationThreadHistoryError, OrchestrationGetSnapshotError]),
    stream: true,
  },
);

export const WsContextHandoffGetInspectionSummaryRpc = Rpc.make(
  CONTEXT_HANDOFF_WS_METHODS.getInspectionSummary,
  {
    payload: ContextHandoffInspectionSummaryInput,
    success: ContextHandoffInspectionSummary,
    error: Schema.Union([ContextHandoffInspectionError, AuthRpcError]),
  },
);

export const WsContextHandoffListInspectionEntriesRpc = Rpc.make(
  CONTEXT_HANDOFF_WS_METHODS.listInspectionEntries,
  {
    payload: ContextHandoffInspectionEntriesInput,
    success: ContextHandoffInspectionEntriesPage,
    error: Schema.Union([ContextHandoffInspectionError, AuthRpcError]),
  },
);

export const WsContextHandoffReadRawPayloadChunkRpc = Rpc.make(
  CONTEXT_HANDOFF_WS_METHODS.readRawPayloadChunk,
  {
    payload: ContextHandoffRawPayloadChunkInput,
    success: ContextHandoffRawPayloadChunk,
    error: Schema.Union([ContextHandoffInspectionError, AuthRpcError]),
  },
);

export const WsContextHandoffReadExportChunkRpc = Rpc.make(
  CONTEXT_HANDOFF_WS_METHODS.readExportChunk,
  {
    payload: ContextHandoffExportChunkInput,
    success: ContextHandoffExportChunk,
    error: Schema.Union([ContextHandoffInspectionError, AuthRpcError]),
  },
);

export const WsSubscribeTerminalEventsRpc = Rpc.make(WS_METHODS.subscribeTerminalEvents, {
  payload: TerminalSubscribeEventsInput,
  success: TerminalStreamItem,
  error: Schema.Union([AuthRpcError, TerminalSubscriptionResyncError]),
  stream: true,
});

export const WsSubscribeServerConfigRpc = Rpc.make(WS_METHODS.subscribeServerConfig, {
  payload: ServerSubscribeConfigInput,
  success: ServerConfigStreamWireEvent,
  error: Schema.Union([KeybindingsConfigError, ServerSettingsError]),
  stream: true,
});

export const WsSubscribeServerLifecycleRpc = Rpc.make(WS_METHODS.subscribeServerLifecycle, {
  payload: Schema.Struct({}),
  success: ServerLifecycleStreamEvent,
  stream: true,
});

export const WsAuthIssueLinkedDirectAccessRpc = Rpc.make(WS_METHODS.authIssueLinkedDirectAccess, {
  payload: AuthIssueLinkedDirectAccessInput,
  success: AuthLinkedDirectAccess,
  error: AuthRpcError,
});

export const WsPushRegisterDeviceRpc = Rpc.make(WS_METHODS.pushRegisterDevice, {
  payload: PushRegisterDeviceInput,
  success: PushDeviceStatus,
  error: Schema.Union([PushRpcError, AuthRpcError]),
});

export const WsPushUnregisterDeviceRpc = Rpc.make(WS_METHODS.pushUnregisterDevice, {
  payload: PushUnregisterDeviceInput,
  success: PushUnregisterDeviceResult,
  error: Schema.Union([PushRpcError, AuthRpcError]),
});

export const WsPushSetPresenceRpc = Rpc.make(WS_METHODS.pushSetPresence, {
  payload: PushSetPresenceInput,
  success: PushSetPresenceResult,
  error: Schema.Union([PushRpcError, AuthRpcError]),
});

export const WsSubscribeAuthAccessRpc = Rpc.make(WS_METHODS.subscribeAuthAccess, {
  payload: Schema.Struct({}),
  success: AuthAccessStreamEvent,
  error: AuthRpcError,
  stream: true,
});

/**
 * Simulator RPCs stay in a bounded subgroup so handler-service inference does
 * not have to expand the entire application group for every device method.
 * The public WsRpcGroup below merges this subgroup and remains the one wire API.
 */
export const WsDeviceRpcGroup = RpcGroup.make(
  WsDeviceReadRpc,
  WsDeviceLifecycleRpc,
  WsDeviceInputRpc,
  WsDeviceAppRpc,
  WsDeviceRecordingRpc,
  WsSubscribeDeviceEventsRpc,
);

export const WsAutomationCentreRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.automationCentre, {
  payload: AutomationCentreInput,
  success: AutomationCentreSnapshot,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});
export const WsAutomationCommandRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.automationCommand, {
  payload: AutomationCentreCommand,
  success: AutomationCentreSnapshot,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});
export const WsAutomationHookRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.automationHook, {
  payload: AutomationHookInput,
  success: AutomationHookView,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});

// The proposal reads, the stream and the decisions answer with the tolerant
// views, so a plan kind this build does not know arrives as `unsupported`.
export const WsAgentControlListProposalsRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.listProposals, {
  payload: AgentControlListProposalsInput,
  success: AgentControlProposalQueueView,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});

export const WsAgentControlGetProposalRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.getProposal, {
  payload: AgentControlGetProposalInput,
  success: AgentControlGetProposalResultView,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});

export const WsAgentControlAcceptProposalRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.acceptProposal, {
  payload: AgentControlAcceptProposalInput,
  success: AgentControlProposalReceiptView,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});

export const WsAgentControlRejectProposalRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.rejectProposal, {
  payload: AgentControlDecideProposalInput,
  success: AgentControlProposalReceiptView,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});

export const WsAgentControlSubscribeProposalsRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.subscribeProposals,
  {
    payload: AgentControlSubscribeProposalsInput,
    success: AgentControlProposalStreamEventView,
    error: Schema.Union([AgentControlRpcError, AuthRpcError]),
    stream: true,
  },
);

export const WsAgentControlListIntegrationsRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.listIntegrations,
  {
    payload: Schema.Struct({}),
    success: AgentControlExternalIntegrationListResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlCreateIntegrationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.createIntegration,
  {
    payload: AgentControlExternalIntegrationCreateInput,
    success: AgentControlExternalPairingResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlUpdateIntegrationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.updateIntegration,
  {
    payload: AgentControlExternalIntegrationUpdateInput,
    success: AgentControlExternalIntegrationMutationResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlResumeIntegrationPairingRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.resumeIntegrationPairing,
  {
    payload: AgentControlExternalIntegrationIdInput,
    success: AgentControlExternalPairingResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlRevokeIntegrationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.revokeIntegration,
  {
    payload: AgentControlExternalIntegrationIdInput,
    success: AgentControlExternalIntegrationMutationResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlDeleteIntegrationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.deleteIntegration,
  {
    payload: AgentControlExternalIntegrationIdInput,
    success: AgentControlExternalIntegrationDeleteResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlListMcpInstallationsRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.listMcpInstallations,
  {
    payload: Schema.Struct({}),
    success: AgentControlMcpInstallationListResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlConnectMcpInstallationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.connectMcpInstallation,
  {
    payload: AgentControlMcpInstallationConnectInput,
    success: AgentControlMcpInstallationMutationResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlRepairMcpInstallationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.repairMcpInstallation,
  {
    payload: AgentControlMcpInstallationIdInput,
    success: AgentControlMcpInstallationMutationResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlDisconnectMcpInstallationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.disconnectMcpInstallation,
  {
    payload: AgentControlMcpInstallationIdInput,
    success: AgentControlMcpInstallationMutationResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

/** Keep declaration emit bounded as shared settings and RPC schemas grow. */
export const WsRpcGroup: RpcGroup.RpcGroup<
  | typeof WsSessionImportSourcesRpc
  | typeof WsSessionImportReconcileRpc
  | typeof WsSessionImportAdoptRpc
  | typeof WsSessionImportDiscoverRpc
  | typeof WsSessionImportRunRpc
  | typeof WsServerGetConfigRpc
  | typeof WsServerGetAdvertisedEndpointsRpc
  | typeof WsAuthIssueLinkedDirectAccessRpc
  | typeof WsPushRegisterDeviceRpc
  | typeof WsPushUnregisterDeviceRpc
  | typeof WsPushSetPresenceRpc
  | typeof WsServerGetDiagnosticsMetricsRpc
  | typeof WsServerGetStatisticsRpc
  | typeof WsServerGetUsageSummaryRpc
  | typeof WsServerSearchAcpRegistryRpc
  | typeof WsServerInstallAcpRegistryRpc
  | typeof WsServerGetAcpRegistryAuthMethodsRpc
  | typeof WsServerAuthenticateAcpRegistryRpc
  | typeof WsServerReadCodexResetCreditsRpc
  | typeof WsServerConsumeCodexResetCreditRpc
  | typeof WsServerReadCliProxyHubsRpc
  | typeof WsServerTestCliProxyHubRpc
  | typeof WsServerListLocalTasksRpc
  | typeof WsServerGetLocalTaskRpc
  | typeof WsServerCreateLocalTaskRpc
  | typeof WsServerUpdateLocalTaskRpc
  | typeof WsServerDeleteLocalTaskRpc
  | typeof WsServerDelegateLocalTaskRpc
  | typeof WsServerCreateLocalTaskFileUploadRpc
  | typeof WsServerAddLocalTaskFileRpc
  | typeof WsServerRemoveLocalTaskFileRpc
  | typeof WsServerSubscribeLocalTaskChangesRpc
  | typeof WsNotesListRpc
  | typeof WsNotesCommandRpc
  | typeof WsServerGetDailyRecapRpc
  | typeof WsServerRefreshProvidersRpc
  | typeof WsProviderSignInSubscribeRpc
  | typeof WsProviderSignInStartRpc
  | typeof WsProviderSignInRespondRpc
  | typeof WsProviderPrewarmSessionRpc
  | typeof WsProviderReleasePrewarmedSessionRpc
  | typeof WsProviderReadProjectCommandsRpc
  | typeof WsToolsListRpc
  | typeof WsServerUpdateProviderRpc
  | typeof WsServerNoteClientInteractionRpc
  | typeof WsServerSetConnectionVisibilityRpc
  | typeof WsServerSubscribeNodeUpdateRpc
  | typeof WsServerCheckNodeUpdateRpc
  | typeof WsServerUpdateNodeRpc
  | typeof WsServerUpsertKeybindingRpc
  | typeof WsKeybindingsReplaceCustomRpc
  | typeof WsServerGetProjectPreferencesRpc
  | typeof WsServerGetSettingsRpc
  | typeof WsServerUpdateSettingsRpc
  | typeof WsServerGetDiagnosticsSnapshotRpc
  | typeof WsServerGetHostResourcesRpc
  | typeof WsServerSignalDiagnosticProcessRpc
  | typeof WsServerGetResourceTelemetryHistoryRpc
  | typeof WsServerRetryResourceTelemetryRpc
  | typeof WsServerDiscoverSourceControlRpc
  | typeof WsServerListOpinionatedPluginsRpc
  | typeof WsServerCheckOpinionatedPluginsRpc
  | typeof WsServerInstallOpinionatedPluginRpc
  | typeof WsMcpListWorkspacesRpc
  | typeof WsMcpListServersRpc
  | typeof WsMcpUpsertServerRpc
  | typeof WsMcpSetServerEnabledRpc
  | typeof WsMcpRemoveServerRpc
  | typeof WsMcpReloadServersRpc
  | typeof WsMcpStartOauthLoginRpc
  | typeof WsSourceControlLookupRepositoryRpc
  | typeof WsSourceControlSearchRepositoriesRpc
  | typeof WsSourceControlCloneRepositoryRpc
  | typeof WsSourceControlPublishRepositoryRpc
  | typeof WsSourceControlListIssuesRpc
  | typeof WsSourceControlGetIssueRpc
  | typeof WsSourceControlSearchIssuesRpc
  | typeof WsSourceControlListChangeRequestsRpc
  | typeof WsSourceControlListInvolvedChangeRequestsRpc
  | typeof WsSourceControlSearchChangeRequestsRpc
  | typeof WsSourceControlGetChangeRequestDetailRpc
  | typeof WsSourceControlGetChangeRequestFilesViewedRpc
  | typeof WsSourceControlSetChangeRequestFileViewedRpc
  | typeof WsSourceControlGetChangeRequestDiffRpc
  | typeof WsSourceControlMergeChangeRequestRpc
  | typeof WsSourceControlCreateIssueRpc
  | typeof WsSourceControlAddIssueCommentRpc
  | typeof WsSourceControlAddIssueCommentReactionRpc
  | typeof WsSourceControlAddChangeRequestCommentRpc
  | typeof WsSourceControlAddChangeRequestCommentReactionRpc
  | typeof WsSourceControlListIssueLabelsRpc
  | typeof WsSourceControlListIssueAssigneesRpc
  | typeof WsSourceControlListWorkflowRunsRpc
  | typeof WsSourceControlGetWorkflowRunJobsRpc
  | typeof WsSourceControlGetWorkflowJobLogRpc
  | typeof WsSourceControlRerunWorkflowRpc
  | typeof WsSourceControlGetChangeRequestActivityRpc
  | typeof WsSourceControlGetChangeRequestFileContentsRpc
  | typeof WsSourceControlSubmitChangeRequestReviewRpc
  | typeof WsSourceControlReplyToReviewThreadRpc
  | typeof WsSourceControlSetReviewThreadResolvedRpc
  | typeof WsSourceControlUpdateChangeRequestCommentRpc
  | typeof WsSourceControlUpdateChangeRequestRpc
  | typeof WsSourceControlCreateChangeRequestRpc
  | typeof WsSourceControlListChangeRequestTemplatesRpc
  | typeof WsSourceControlLinkWorktreePullRequestRpc
  | typeof WsSourceControlDismissWorktreePullRequestRpc
  | typeof WsSourceControlSetPullRequestWatchRpc
  | typeof WsTextGenerationAskSideQuestionRpc
  | typeof WsTextGenerationCancelSideQuestionRpc
  | typeof WsVoiceGetStatusRpc
  | typeof WsVoiceUploadChunkRpc
  | typeof WsVoiceTranscribeRpc
  | typeof WsVoiceCancelUploadRpc
  | typeof WsTextGenerationGenerateIssueContentRpc
  | typeof WsTextGenerationGenerateBranchNameRpc
  | typeof WsAtlassianListConnectionsRpc
  | typeof WsAtlassianStartOAuthRpc
  | typeof WsAtlassianDisconnectRpc
  | typeof WsAtlassianRefreshRpc
  | typeof WsAtlassianListResourcesRpc
  | typeof WsAtlassianGetProjectLinkRpc
  | typeof WsAtlassianSaveProjectLinkRpc
  | typeof WsAtlassianSaveManualBitbucketTokenRpc
  | typeof WsAtlassianSaveManualJiraTokenRpc
  | typeof WsWorkItemsListProjectsRpc
  | typeof WsWorkItemsListRpc
  | typeof WsWorkItemsSearchRpc
  | typeof WsWorkItemsGetRpc
  | typeof WsWorkItemsAddCommentRpc
  | typeof WsWorkItemsEditCommentRpc
  | typeof WsWorkItemsUpdateRpc
  | typeof WsWorkItemsListTransitionsRpc
  | typeof WsWorkItemsTransitionRpc
  | typeof WsIssuesListRpc
  | typeof WsIssuesGetRpc
  | typeof WsIssuesAddCommentRpc
  | typeof WsLinearGetConnectionRpc
  | typeof WsLinearSaveApiKeyRpc
  | typeof WsLinearRemoveApiKeyRpc
  | typeof WsProjectsListEntriesRpc
  | typeof WsProjectsSearchEntriesRpc
  | typeof WsProjectsSearchContentRpc
  | typeof WsProjectsReadFileRpc
  | typeof WsProjectsReadIconRpc
  | typeof WsProjectsReadFileBinaryRpc
  | typeof WsProjectsReadFileChunkRpc
  | typeof WsProjectsWriteFileRpc
  | typeof WsProjectsSubscribeFileChangesRpc
  | typeof WsProjectsStageFileReferenceRpc
  | typeof WsChatAttachmentsCreateFileUploadRpc
  | typeof WsChatAttachmentsReadChunkRpc
  | typeof WsShellOpenInEditorRpc
  | typeof WsFilesystemBrowseRpc
  | typeof WsSubscribeVcsStatusRpc
  | typeof WsVcsPullRpc
  | typeof WsVcsRefreshStatusRpc
  | typeof WsGitRunStackedActionRpc
  | typeof WsGitResumeStackedActionRpc
  | typeof WsGitCancelStackedActionRpc
  | typeof WsGitResolvePullRequestRpc
  | typeof WsGitPreparePullRequestThreadRpc
  | typeof WsStorageScanRpc
  | typeof WsStoragePreviewRpc
  | typeof WsStorageExecuteRpc
  | typeof WsStorageRemoveDatabaseBackupRpc
  | typeof WsStorageDatabaseCompactionStatusRpc
  | typeof WsStorageStartDatabaseCompactionRpc
  | typeof WsGitCreateWorktreeForProjectRpc
  | typeof WsGitFindWorktreeForOriginRpc
  | typeof WsGitArchiveWorktreeRpc
  | typeof WsGitRestoreWorktreeRpc
  | typeof WsGitDeleteWorktreeRpc
  | typeof WsLifecycleListWorkspacesRpc
  | typeof WsLifecyclePreviewWorkspaceRpc
  | typeof WsLifecycleApplyWorkspaceRpc
  | typeof WsLifecycleSuggestionsRpc
  | typeof WsLifecycleListTrashRpc
  | typeof WsLifecycleDiskUsageRpc
  | typeof WsLifecycleSummarizeChangesRpc
  | typeof WsThreadsSetManualBucketRpc
  | typeof WsThreadsForkRpc
  | typeof WsThreadsRegenerateTitleRpc
  | typeof WsThreadsForkCarriedRpc
  | typeof WsThreadsForkCarriedArriveRpc
  | typeof WsThreadsSubscribeLocalServersRpc
  | typeof WsThreadsStopLocalServerRpc
  | typeof WsSecretsAnswerRequestRpc
  | typeof WsSecretsCheckReferencesRpc
  | typeof WsUserActionsAnswerRequestRpc
  | typeof WsThreadsSetManualPositionRpc
  | typeof WsSearchThreadMessagesRpc
  | typeof WsWorktreesSetManualPositionRpc
  | typeof WsProjectsInitializeGitRpc
  | typeof WsProjectsPromoteChatPreviewRpc
  | typeof WsProjectsPromoteChatRpc
  | typeof WsProjectsDeleteChatFolderRpc
  | typeof WsVcsReadLineBlameRpc
  | typeof WsVcsReadImageBlobRpc
  | typeof WsVcsReadLocalChangesRpc
  | typeof WsVcsApplyIndexPatchRpc
  | typeof WsVcsReadComparisonRpc
  | typeof WsVcsListRefsRpc
  | typeof WsVcsPrefetchWorktreeBaseRpc
  | typeof WsVcsCancelWorktreeSetupRpc
  | typeof WsSubscribeWorktreeSetupRpc
  | typeof WsVcsCreateWorktreeRpc
  | typeof WsVcsRemoveWorktreeRpc
  | typeof WsVcsCreateRefRpc
  | typeof WsVcsSwitchRefRpc
  | typeof WsVcsInitRpc
  | typeof WsTerminalOpenRpc
  | typeof WsTerminalWriteRpc
  | typeof WsTerminalResizeRpc
  | typeof WsTerminalClearRpc
  | typeof WsTerminalRestartRpc
  | typeof WsTerminalCloseRpc
  | typeof WsTerminalDetachOutputRpc
  | typeof WsSubscribeTerminalEventsRpc
  | typeof WsSubscribeServerConfigRpc
  | typeof WsSubscribeServerLifecycleRpc
  | typeof WsSubscribeAuthAccessRpc
  | typeof WsNodeBrowserReadRpc
  | typeof WsNodeBrowserCommandRpc
  | typeof WsNodeBrowserInputRpc
  | typeof WsNodeBrowserSubscribeRpc
  | typeof WsAutomationCentreRpc
  | typeof WsAutomationCommandRpc
  | typeof WsAutomationHookRpc
  | typeof WsAgentControlListProposalsRpc
  | typeof WsAgentControlGetProposalRpc
  | typeof WsAgentControlAcceptProposalRpc
  | typeof WsAgentControlRejectProposalRpc
  | typeof WsAgentControlSubscribeProposalsRpc
  | typeof WsAgentControlListIntegrationsRpc
  | typeof WsAgentControlCreateIntegrationRpc
  | typeof WsAgentControlUpdateIntegrationRpc
  | typeof WsAgentControlResumeIntegrationPairingRpc
  | typeof WsAgentControlRevokeIntegrationRpc
  | typeof WsAgentControlDeleteIntegrationRpc
  | typeof WsAgentControlListMcpInstallationsRpc
  | typeof WsAgentControlConnectMcpInstallationRpc
  | typeof WsAgentControlRepairMcpInstallationRpc
  | typeof WsAgentControlDisconnectMcpInstallationRpc
  | typeof WsOrchestrationDispatchCommandRpc
  | typeof WsOrchestrationGetWorkflowScriptRpc
  | typeof WsOrchestrationGetTaskOutputRpc
  | typeof WsOrchestrationStopBackgroundTaskRpc
  | typeof WsOrchestrationMessageBackgroundTaskRpc
  | typeof WsOrchestrationGetTurnDiffRpc
  | typeof WsOrchestrationGetFullThreadDiffRpc
  | typeof WsOrchestrationSearchThreadMessagesRpc
  | typeof WsOrchestrationGetThreadWindowRpc
  | typeof WsOrchestrationGetThreadShellsRpc
  | typeof WsOrchestrationGetThreadHistoryPageRpc
  | typeof WsOrchestrationGetActivityPayloadRpc
  | typeof WsOrchestrationGetMessageTextRpc
  | typeof WsOrchestrationSetThreadHistoryRecoveryRpc
  | typeof WsOrchestrationReplayEventsRpc
  | typeof WsOrchestrationReplayEventsPageRpc
  | typeof WsOrchestrationSubscribeShellRpc
  | typeof WsOrchestrationSubscribeThreadRpc
  | typeof WsOrchestrationSubscribeThreadWindowRpc
  | typeof WsContextHandoffGetInspectionSummaryRpc
  | typeof WsContextHandoffListInspectionEntriesRpc
  | typeof WsContextHandoffReadRawPayloadChunkRpc
  | typeof WsContextHandoffReadExportChunkRpc
> = RpcGroup.make(
  WsSessionImportSourcesRpc,
  WsSessionImportReconcileRpc,
  WsSessionImportAdoptRpc,
  WsSessionImportDiscoverRpc,
  WsSessionImportRunRpc,
  WsServerGetConfigRpc,
  WsServerGetAdvertisedEndpointsRpc,
  WsAuthIssueLinkedDirectAccessRpc,
  WsPushRegisterDeviceRpc,
  WsPushUnregisterDeviceRpc,
  WsPushSetPresenceRpc,
  WsServerGetDiagnosticsMetricsRpc,
  WsServerGetStatisticsRpc,
  WsServerGetUsageSummaryRpc,
  WsServerSearchAcpRegistryRpc,
  WsServerInstallAcpRegistryRpc,
  WsServerGetAcpRegistryAuthMethodsRpc,
  WsServerAuthenticateAcpRegistryRpc,
  WsServerReadCodexResetCreditsRpc,
  WsServerConsumeCodexResetCreditRpc,
  WsServerReadCliProxyHubsRpc,
  WsServerTestCliProxyHubRpc,
  WsServerListLocalTasksRpc,
  WsServerGetLocalTaskRpc,
  WsServerCreateLocalTaskRpc,
  WsServerUpdateLocalTaskRpc,
  WsServerDeleteLocalTaskRpc,
  WsServerDelegateLocalTaskRpc,
  WsServerCreateLocalTaskFileUploadRpc,
  WsServerAddLocalTaskFileRpc,
  WsServerRemoveLocalTaskFileRpc,
  WsServerSubscribeLocalTaskChangesRpc,
  WsNotesListRpc,
  WsNotesCommandRpc,
  WsServerGetDailyRecapRpc,
  WsServerRefreshProvidersRpc,
  WsProviderSignInSubscribeRpc,
  WsProviderSignInStartRpc,
  WsProviderSignInRespondRpc,
  WsProviderPrewarmSessionRpc,
  WsProviderReleasePrewarmedSessionRpc,
  WsProviderReadProjectCommandsRpc,
  WsToolsListRpc,
  WsServerUpdateProviderRpc,
  WsServerNoteClientInteractionRpc,
  WsServerSetConnectionVisibilityRpc,
  WsServerSubscribeNodeUpdateRpc,
  WsServerCheckNodeUpdateRpc,
  WsServerUpdateNodeRpc,
  WsServerUpsertKeybindingRpc,
  WsKeybindingsReplaceCustomRpc,
  WsServerGetProjectPreferencesRpc,
  WsServerGetSettingsRpc,
  WsServerUpdateSettingsRpc,
  WsServerGetDiagnosticsSnapshotRpc,
  WsServerGetHostResourcesRpc,
  WsServerSignalDiagnosticProcessRpc,
  WsServerGetResourceTelemetryHistoryRpc,
  WsServerRetryResourceTelemetryRpc,
  WsServerDiscoverSourceControlRpc,
  WsServerListOpinionatedPluginsRpc,
  WsServerCheckOpinionatedPluginsRpc,
  WsServerInstallOpinionatedPluginRpc,
  WsMcpListWorkspacesRpc,
  WsMcpListServersRpc,
  WsMcpUpsertServerRpc,
  WsMcpSetServerEnabledRpc,
  WsMcpRemoveServerRpc,
  WsMcpReloadServersRpc,
  WsMcpStartOauthLoginRpc,
  WsSourceControlLookupRepositoryRpc,
  WsSourceControlSearchRepositoriesRpc,
  WsSourceControlCloneRepositoryRpc,
  WsSourceControlPublishRepositoryRpc,
  WsSourceControlListIssuesRpc,
  WsSourceControlGetIssueRpc,
  WsSourceControlSearchIssuesRpc,
  WsSourceControlListChangeRequestsRpc,
  WsSourceControlListInvolvedChangeRequestsRpc,
  WsSourceControlSearchChangeRequestsRpc,
  WsSourceControlGetChangeRequestDetailRpc,
  WsSourceControlGetChangeRequestFilesViewedRpc,
  WsSourceControlSetChangeRequestFileViewedRpc,
  WsSourceControlGetChangeRequestDiffRpc,
  WsSourceControlMergeChangeRequestRpc,
  WsSourceControlCreateIssueRpc,
  WsSourceControlAddIssueCommentRpc,
  WsSourceControlAddIssueCommentReactionRpc,
  WsSourceControlAddChangeRequestCommentRpc,
  WsSourceControlAddChangeRequestCommentReactionRpc,
  WsSourceControlListIssueLabelsRpc,
  WsSourceControlListIssueAssigneesRpc,
  WsSourceControlListWorkflowRunsRpc,
  WsSourceControlGetWorkflowRunJobsRpc,
  WsSourceControlGetWorkflowJobLogRpc,
  WsSourceControlRerunWorkflowRpc,
  WsSourceControlGetChangeRequestActivityRpc,
  WsSourceControlGetChangeRequestFileContentsRpc,
  WsSourceControlSubmitChangeRequestReviewRpc,
  WsSourceControlReplyToReviewThreadRpc,
  WsSourceControlSetReviewThreadResolvedRpc,
  WsSourceControlUpdateChangeRequestCommentRpc,
  WsSourceControlUpdateChangeRequestRpc,
  WsSourceControlCreateChangeRequestRpc,
  WsSourceControlListChangeRequestTemplatesRpc,
  WsSourceControlLinkWorktreePullRequestRpc,
  WsSourceControlDismissWorktreePullRequestRpc,
  WsSourceControlSetPullRequestWatchRpc,
  WsTextGenerationAskSideQuestionRpc,
  WsTextGenerationCancelSideQuestionRpc,
  WsVoiceGetStatusRpc,
  WsVoiceUploadChunkRpc,
  WsVoiceTranscribeRpc,
  WsVoiceCancelUploadRpc,
  WsTextGenerationGenerateIssueContentRpc,
  WsTextGenerationGenerateBranchNameRpc,
  WsAtlassianListConnectionsRpc,
  WsAtlassianStartOAuthRpc,
  WsAtlassianDisconnectRpc,
  WsAtlassianRefreshRpc,
  WsAtlassianListResourcesRpc,
  WsAtlassianGetProjectLinkRpc,
  WsAtlassianSaveProjectLinkRpc,
  WsAtlassianSaveManualBitbucketTokenRpc,
  WsAtlassianSaveManualJiraTokenRpc,
  WsWorkItemsListProjectsRpc,
  WsWorkItemsListRpc,
  WsWorkItemsSearchRpc,
  WsWorkItemsGetRpc,
  WsWorkItemsAddCommentRpc,
  WsWorkItemsEditCommentRpc,
  WsWorkItemsUpdateRpc,
  WsWorkItemsListTransitionsRpc,
  WsWorkItemsTransitionRpc,
  WsIssuesListRpc,
  WsIssuesGetRpc,
  WsIssuesAddCommentRpc,
  WsLinearGetConnectionRpc,
  WsLinearSaveApiKeyRpc,
  WsLinearRemoveApiKeyRpc,
  WsProjectsListEntriesRpc,
  WsProjectsSearchEntriesRpc,
  WsProjectsSearchContentRpc,
  WsProjectsReadFileRpc,
  WsProjectsReadIconRpc,
  WsProjectsReadFileBinaryRpc,
  WsProjectsReadFileChunkRpc,
  WsProjectsWriteFileRpc,
  WsProjectsSubscribeFileChangesRpc,
  WsProjectsStageFileReferenceRpc,
  WsChatAttachmentsCreateFileUploadRpc,
  WsChatAttachmentsReadChunkRpc,
  WsShellOpenInEditorRpc,
  WsFilesystemBrowseRpc,
  WsSubscribeVcsStatusRpc,
  WsVcsPullRpc,
  WsVcsRefreshStatusRpc,
  WsGitRunStackedActionRpc,
  WsGitResumeStackedActionRpc,
  WsGitCancelStackedActionRpc,
  WsGitResolvePullRequestRpc,
  WsGitPreparePullRequestThreadRpc,
  WsStorageScanRpc,
  WsStoragePreviewRpc,
  WsStorageExecuteRpc,
  WsStorageRemoveDatabaseBackupRpc,
  WsStorageDatabaseCompactionStatusRpc,
  WsStorageStartDatabaseCompactionRpc,
  WsGitCreateWorktreeForProjectRpc,
  WsGitFindWorktreeForOriginRpc,
  WsGitArchiveWorktreeRpc,
  WsGitRestoreWorktreeRpc,
  WsGitDeleteWorktreeRpc,
  WsLifecycleListWorkspacesRpc,
  WsLifecyclePreviewWorkspaceRpc,
  WsLifecycleApplyWorkspaceRpc,
  WsLifecycleSuggestionsRpc,
  WsLifecycleListTrashRpc,
  WsLifecycleDiskUsageRpc,
  WsLifecycleSummarizeChangesRpc,
  WsThreadsSetManualBucketRpc,
  WsThreadsForkRpc,
  WsThreadsRegenerateTitleRpc,
  WsThreadsForkCarriedRpc,
  WsThreadsForkCarriedArriveRpc,
  WsThreadsSubscribeLocalServersRpc,
  WsThreadsStopLocalServerRpc,
  WsSecretsAnswerRequestRpc,
  WsSecretsCheckReferencesRpc,
  WsUserActionsAnswerRequestRpc,
  WsThreadsSetManualPositionRpc,
  WsSearchThreadMessagesRpc,
  WsWorktreesSetManualPositionRpc,
  WsProjectsInitializeGitRpc,
  WsProjectsPromoteChatPreviewRpc,
  WsProjectsPromoteChatRpc,
  WsProjectsDeleteChatFolderRpc,
  WsVcsReadLineBlameRpc,
  WsVcsReadImageBlobRpc,
  WsVcsReadLocalChangesRpc,
  WsVcsApplyIndexPatchRpc,
  WsVcsReadComparisonRpc,
  WsVcsListRefsRpc,
  WsVcsPrefetchWorktreeBaseRpc,
  WsVcsCancelWorktreeSetupRpc,
  WsSubscribeWorktreeSetupRpc,
  WsVcsCreateWorktreeRpc,
  WsVcsRemoveWorktreeRpc,
  WsVcsCreateRefRpc,
  WsVcsSwitchRefRpc,
  WsVcsInitRpc,
  WsTerminalOpenRpc,
  WsTerminalWriteRpc,
  WsTerminalResizeRpc,
  WsTerminalClearRpc,
  WsTerminalRestartRpc,
  WsTerminalCloseRpc,
  WsTerminalDetachOutputRpc,
  WsSubscribeTerminalEventsRpc,
  WsSubscribeServerConfigRpc,
  WsSubscribeServerLifecycleRpc,
  WsSubscribeAuthAccessRpc,
  WsNodeBrowserReadRpc,
  WsNodeBrowserCommandRpc,
  WsNodeBrowserInputRpc,
  WsNodeBrowserSubscribeRpc,
  WsAutomationCentreRpc,
  WsAutomationCommandRpc,
  WsAutomationHookRpc,
  WsAgentControlListProposalsRpc,
  WsAgentControlGetProposalRpc,
  WsAgentControlAcceptProposalRpc,
  WsAgentControlRejectProposalRpc,
  WsAgentControlSubscribeProposalsRpc,
  WsAgentControlListIntegrationsRpc,
  WsAgentControlCreateIntegrationRpc,
  WsAgentControlUpdateIntegrationRpc,
  WsAgentControlResumeIntegrationPairingRpc,
  WsAgentControlRevokeIntegrationRpc,
  WsAgentControlDeleteIntegrationRpc,
  WsAgentControlListMcpInstallationsRpc,
  WsAgentControlConnectMcpInstallationRpc,
  WsAgentControlRepairMcpInstallationRpc,
  WsAgentControlDisconnectMcpInstallationRpc,
  WsOrchestrationDispatchCommandRpc,
  WsOrchestrationGetWorkflowScriptRpc,
  WsOrchestrationGetTaskOutputRpc,
  WsOrchestrationStopBackgroundTaskRpc,
  WsOrchestrationMessageBackgroundTaskRpc,
  WsOrchestrationGetTurnDiffRpc,
  WsOrchestrationGetFullThreadDiffRpc,
  WsOrchestrationSearchThreadMessagesRpc,
  WsOrchestrationGetThreadWindowRpc,
  WsOrchestrationGetThreadShellsRpc,
  WsOrchestrationGetThreadHistoryPageRpc,
  WsOrchestrationGetActivityPayloadRpc,
  WsOrchestrationGetMessageTextRpc,
  WsOrchestrationSetThreadHistoryRecoveryRpc,
  WsOrchestrationReplayEventsRpc,
  WsOrchestrationReplayEventsPageRpc,
  WsOrchestrationSubscribeShellRpc,
  WsOrchestrationSubscribeThreadRpc,
  WsOrchestrationSubscribeThreadWindowRpc,
  WsContextHandoffGetInspectionSummaryRpc,
  WsContextHandoffListInspectionEntriesRpc,
  WsContextHandoffReadRawPayloadChunkRpc,
  WsContextHandoffReadExportChunkRpc,
);

/**
 * Hosted relay channels and the direct main socket carry both groups on one
 * connection; device video frames keep their own binary socket. Older servers
 * serve the device group only on `/ws/device`. The explicit annotation keeps
 * the merged RPC union within the compiler's serializable type limit.
 */
export const WsHostedRpcGroup: RpcGroup.RpcGroup<
  RpcGroup.Rpcs<typeof WsRpcGroup> | RpcGroup.Rpcs<typeof WsDeviceRpcGroup>
> = WsRpcGroup.merge(WsDeviceRpcGroup);
