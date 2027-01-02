import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  ExecutionEnvironmentPlatformArch,
  ExecutionEnvironmentPlatformOs,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export { ExecutionEnvironmentPlatformArch, ExecutionEnvironmentPlatformOs };

export const ENVIRONMENT_MACHINE_KINDS = [
  "laptop",
  "desktop",
  "mini-pc",
  "workstation",
  "server",
  "cloud",
  "linux",
  "windows",
] as const;
export type EnvironmentMachineKind = (typeof ENVIRONMENT_MACHINE_KINDS)[number];
export const EnvironmentMachineKind: Schema.Codec<EnvironmentMachineKind> =
  Schema.Literals(ENVIRONMENT_MACHINE_KINDS);

/** Future icon kinds degrade to Automatic without rejecting a node snapshot. */
export const EnvironmentMachineHint: Schema.Codec<EnvironmentMachineKind | null> = Schema.NullOr(
  EnvironmentMachineKind,
).pipe(Schema.catchDecoding(() => Effect.succeed(Option.some(null))));

export const ExecutionEnvironmentPlatform = Schema.Struct({
  os: ExecutionEnvironmentPlatformOs,
  arch: ExecutionEnvironmentPlatformArch,
  machine: Schema.optionalKey(EnvironmentMachineHint),
});
export type ExecutionEnvironmentPlatform = typeof ExecutionEnvironmentPlatform.Type;

export const ExecutionEnvironmentCapabilities = Schema.Struct({
  requiredWorktreeBootstrap: Schema.optional(Schema.Boolean),
  repositoryIdentity: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  projectIcons: Schema.optional(Schema.Boolean),
  /**
   * `sourceControl.listInvolvedChangeRequests` (pull requests involving you across the node's
   * repositories); absent on older servers.
   */
  crossRepositoryChangeRequests: Schema.optionalKey(Schema.Boolean),
  storageManagement: Schema.optionalKey(Schema.Boolean),
  environmentIcon: Schema.optionalKey(Schema.Boolean),
  projectPreferences: Schema.optionalKey(Schema.Boolean),
  threadSidebarUndo: Schema.optional(Schema.Boolean),
  threadSnooze: Schema.optional(Schema.Boolean),
  /**
   * Thread triage: the Hidden shelf (`thread.hide`, `thread.unhide`) and settling a working
   * thread, which the node settles once its work ends. Absent on older servers, which reject
   * `thread.settle` while a turn runs.
   */
  threadTriage: Schema.optionalKey(Schema.Boolean),
  /** Thread tags (`thread.tag.set`, `tags` on thread shells); absent on older servers. */
  threadTags: Schema.optionalKey(Schema.Boolean),
  /** Work groups (`thread.work-group.rename`, `workGroup` on shells); absent on older servers. */
  threadWorkGroups: Schema.optionalKey(Schema.Boolean),
  /**
   * Temporary chats (`temporary` on `thread.create`, `thread.temporary.set`); absent on older
   * servers, which would create an ordinary chat and keep it.
   */
  temporaryThreads: Schema.optionalKey(Schema.Boolean),
  /**
   * Project bots (`project.bot.set`, `bot` on project shells). A node sets it once its bots also
   * keep to their role: recording one is not enough to offer it.
   */
  projectBots: Schema.optionalKey(Schema.Boolean),
  threadSettlement: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /**
   * The node keeps the automatic settlement rule (`threadAutoSettleAfterDays`) and
   * carries it in its shell snapshot; absent on older servers, whose threads follow
   * each client's own rule and which drop the key from settings patches.
   */
  nodeAutoSettlement: Schema.optionalKey(Schema.Boolean),
  worktreeSubmoduleSettings: Schema.optionalKey(Schema.Boolean),
  /** `gitWritingStyle` and `projectGitWritingStyle`; absent on older servers, which drop the keys. */
  gitWritingStyle: Schema.optionalKey(Schema.Boolean),
  /** `sourceControl.listChangeRequestTemplates` and `pullRequestTemplates`; absent on older servers. */
  changeRequestTemplates: Schema.optionalKey(Schema.Boolean),
  /** Usage-limit settings and the resume/snooze worker; absent on older servers. */
  usageLimitRecovery: Schema.optionalKey(Schema.Boolean),
  /**
   * The node hands usage-limited threads to another account of the same provider
   * (`handOffLimitedThreads`), accepts `UsageLimitResumeGuard.handoffInstanceId`, and knows
   * `newThreadsAvoidLimitedAccounts`.
   */
  usageLimitAccountFallback: Schema.optionalKey(Schema.Boolean),
  /**
   * New threads may fall back to another provider when the default's account is out of usage
   * and no other account of its provider can take them: the node knows
   * `newThreadsProviderFallback` and `usageFallbackProviders`. Absent on older servers.
   */
  usageLimitProviderFallback: Schema.optionalKey(Schema.Boolean),
  /** The `promptSuggestions` setting and its `prompt.suggestion` activities; absent on older servers. */
  promptSuggestions: Schema.optionalKey(Schema.Boolean),
  /**
   * The `responseStreamingMode` setting (turn, paragraph, token); absent on older servers,
   * which drop the key from settings patches and only know the legacy token switch.
   */
  responseStreamingModes: Schema.optionalKey(Schema.Boolean),
  /** Server-owned worktree notes (`notes.list` / `notes.command`); absent on older servers. */
  worktreeNotes: Schema.optionalKey(Schema.Boolean),
  /**
   * Tasks with links, files and several chats each (`server.*LocalTask*`, bootstrap
   * starts, task file uploads); absent on older servers.
   */
  localTasks: Schema.optionalKey(Schema.Boolean),
  /** Project layouts and atomic board/task edits on this node. */
  kanban: Schema.optionalKey(Schema.Boolean),
  /** Node-scoped invalidation hints for issue reads. */
  issueChanges: Schema.optionalKey(Schema.Boolean),
  /** Owner-initiated transfer of a review draft between clients of the same node. */
  reviewDraftTransfer: Schema.optionalKey(Schema.Boolean),
  /** server.createLocalTask accepts ensureIssue and may return an existing task. */
  localTaskIssueCreation: Schema.optionalKey(Schema.Boolean),
  /** Task-backed thread groups and their presentation-only pin. */
  localTaskThreadGroups: Schema.optionalKey(Schema.Boolean),
  localTaskAssignees: Schema.optionalKey(Schema.Boolean),
  /** `threads.fork` (chat forking); absent on older servers. */
  threadFork: Schema.optionalKey(Schema.Boolean),
  /** `threads.regenerateTitle` (a new title from the conversation); absent on older servers. */
  threadTitleRegeneration: Schema.optionalKey(Schema.Boolean),
  /**
   * `threads.forkCarried` (continue a thread from another node here); absent on older servers,
   * which clients do not offer as a target.
   */
  threadForkCarried: Schema.optionalKey(Schema.Boolean),
  /**
   * `threads.forkCarried` with a `workspace` start ("Continue on another computer": the source
   * checkout's unpushed commits and uncommitted changes travel with the conversation as project
   * copy transfers). Absent on older servers, which clients do not offer as a target for it.
   */
  threadForkCarriedWorkspace: Schema.optionalKey(Schema.Boolean),
  /**
   * `threads.forkCarried` with an `arriving` start and `threads.forkCarriedArrive`: a moved
   * thread opens here at once and its files follow. Absent on older servers, where clients move
   * the thread in one step (`workspace` start).
   */
  threadForkCarriedArriving: Schema.optionalKey(Schema.Boolean),
  /**
   * `threads.forkCarried` takes `history.source.tasks` (the source machine's Tasks a moved
   * thread belongs to) and shows them on the moved thread's divider. Absent on older servers,
   * which refuse the key, so clients leave it out for them.
   */
  threadForkCarriedTasks: Schema.optionalKey(Schema.Boolean),
  /**
   * `thread.conversation.revert` (rewind the conversation and keep the files); absent on
   * older servers, which offer only the revert that restores files.
   */
  conversationRevert: Schema.optionalKey(Schema.Boolean),
  /**
   * The node records a checkout's branch changes into its threads and workspaces itself (at
   * turn start and end, and after git and pull request commands); absent on older servers,
   * whose clients write the branch they see.
   */
  threadBranchAdoption: Schema.optionalKey(Schema.Boolean),
  /**
   * `thread.files.revert` (restore a checkpoint's files and keep the conversation); absent
   * on older servers, whose only file restore also rewinds the conversation.
   */
  filesRevert: Schema.optionalKey(Schema.Boolean),
  /**
   * `projects.searchEntries` accepts an empty query (the shallowest entries,
   * which also warms the workspace index); absent on older servers.
   */
  projectSearchEmptyQuery: Schema.optionalKey(Schema.Boolean),
  /**
   * Project pins and archive (`project.meta.update` with `pinned` / `archived`, and the
   * projects' `pinnedAt` / `archivedAt`); absent on older servers, which ignore both fields.
   */
  projectOrganization: Schema.optionalKey(Schema.Boolean),
  /** `projects.searchContent` (find in files); absent on older servers. */
  projectContentSearch: Schema.optionalKey(Schema.Boolean),
  /** `projects.readFileChunk` (PDF and image previews in bounded chunks); absent on older servers. */
  projectReadFileChunk: Schema.optionalKey(Schema.Boolean),
  /**
   * `projects.subscribeFileChanges` (notices when an open file changes on disk, never its
   * content); absent on older servers, whose clients reread an open file only after a turn that
   * changed it.
   */
  projectFileWatch: Schema.optionalKey(Schema.Boolean),
  /**
   * `threads.subscribeLocalServers` (the listening servers a thread's agents and terminals
   * started); absent on older servers and false on Windows.
   */
  threadLocalServers: Schema.optionalKey(Schema.Boolean),
  /** `threads.stopLocalServer` for those servers; absent on older servers and false on Windows. */
  threadLocalServerStop: Schema.optionalKey(Schema.Boolean),
  /**
   * `secrets.answerRequest`: the node writes an agent's requested secret into a dotenv file of the
   * thread's checkout. Absent on older servers, whose agents cannot ask for one.
   */
  secretRequests: Schema.optionalKey(Schema.Boolean),
  /**
   * Settings values may be secret references (`op://…`, `keychain://…`) the node resolves when it
   * needs them, and `secrets.checkReferences` reports whether they do. Absent on older servers,
   * which store such a value as a literal.
   */
  secretReferences: Schema.optionalKey(Schema.Boolean),
  /**
   * `userActions.answerRequest`: Done or Won't do on an agent's user action request (a browser
   * tab or terminal handed to the user). Absent on older servers, whose agents cannot hand one
   * over.
   */
  userActionRequests: Schema.optionalKey(Schema.Boolean),
  /**
   * CLIProxyAPI hub settings and reads (`server.readCliProxyHubs` / `server.testCliProxyHub`);
   * absent on older servers, which drop `cliProxyHubs` from settings patches.
   */
  cliProxyHubs: Schema.optionalKey(Schema.Boolean),
  /** Stores Cloudflare Access service tokens and sends them with CLIProxyAPI management calls. */
  cliProxyCloudflareAccess: Schema.optionalKey(Schema.Boolean),
  /** `provider.prewarmSession` (start a thread's session ahead of its send); absent on older servers. */
  providerSessionPrewarm: Schema.optionalKey(Schema.Boolean),
  /** `provider.releasePrewarmedSession` (give a prewarmed session up early); absent on older servers. */
  providerSessionPrewarmRelease: Schema.optionalKey(Schema.Boolean),
  /** `provider.readProjectCommands` (per-directory skills and slash commands); absent on older servers. */
  providerProjectCommands: Schema.optionalKey(Schema.Boolean),
  /**
   * Ryco's own MCP servers and skill switches (`agentTools.ts`): the settings keys
   * `mcpServers`, `disabledSkills` and `projectAgentTools`, `thread.tool-overrides.set`, and
   * `tools.list`. Absent on older servers, which drop those keys and refuse the command.
   */
  agentTools: Schema.optionalKey(Schema.Boolean),
  /**
   * `git.runStackedAction` honours `recoverable` (the action outlives its request), with
   * `git.resumeStackedAction` and `git.cancelStackedAction`; absent on older servers, which
   * drop the key and stop the action when its request closes.
   */
  recoverableGitActions: Schema.optionalKey(Schema.Boolean),
  /**
   * `server.subscribeNodeUpdate` / `server.checkNodeUpdate` / `server.updateNode`: the node
   * reports its Ryco release and installation and can update itself; absent on older servers.
   */
  nodeSelfUpdate: Schema.optionalKey(Schema.Boolean),
  /**
   * Cross-node project copy: `projects.pathHints`, `filesystem.searchDirectories`,
   * `projects.previewDestination`, `projects.checkRemoteAccess`, `projects.export*`,
   * `projects.transfer*` and the import job (`projects.importStart`, `subscribeImport`,
   * `cancelImport`, `listImports`, `discardImport`); in Agent Control,
   * `agentControl.publishNodeDirectory`, `agentControl.reportClientExecution`,
   * `acceptProposal`'s `executeOnClient`, the `planView` proposal reads and the
   * `importProject` / `copyProjectToNode` plans. Absent on older servers: clients
   * browse folders only, clone through `sourceControl.cloneRepository` and offer no
   * copy. Clients that have not connected to a node yet treat its support as unknown,
   * not absent.
   */
  projectCopy: Schema.optionalKey(Schema.Boolean),
  /** Accepts a node's own id alongside the publishing app's route in the node directory. */
  nodeDirectoryIdentity: Schema.optionalKey(Schema.Boolean),
  /**
   * Project copy of plain (non-git) folders: `projects.exportInspect` reports `folder`,
   * `projects.exportStart` honours `include.folderFiles`, transfers take a `folder-archive` and
   * `projects.importStart` takes a `folder-archive` source. Absent on older servers.
   */
  projectCopyFolders: Schema.optionalKey(Schema.Boolean),
  /**
   * Linked nodes (`@ryco/contracts/node-links-rpc`): this node can be linked to other nodes, so
   * their agents act here and its agents act there. Absent on older servers.
   */
  nodeLinks: Schema.optionalKey(Schema.Boolean),
  /**
   * `git.runStackedAction` honours `stagedOnly` and `vcs.readLocalChanges` returns
   * `stagedRevision`; absent on older servers, which drop `stagedOnly` and commit every change.
   */
  stagedOnlyCommit: Schema.optionalKey(Schema.Boolean),
  /**
   * `git.runStackedAction` honours `prTitle`, `prBody`, `prDraft` and `allowDirtyWorkingTree`;
   * absent on older servers, which drop them, generate the text and open the pull request ready.
   */
  pullRequestOptions: Schema.optionalKey(Schema.Boolean),
  /**
   * `vcs.readComparison` honours `selection.target: "workingTree"` (a branch or commit compared
   * with the working files); absent on older servers, which drop the key and compare with HEAD.
   */
  workingTreeComparison: Schema.optionalKey(Schema.Boolean),
  /**
   * `terminal.write` honours `requireIdle` (types only into a shell it verifies idle, else
   * `TerminalBusyError`); absent on older servers, which drop the key and write unguarded.
   */
  terminalWriteRequireIdle: Schema.optionalKey(Schema.Boolean),
  /**
   * `subscribeTerminalEvents` honours `output` (output only for terminals attached on the
   * connection, acknowledged in-band with `outputScope`), `terminal.open` honours `attachOutput`,
   * and the node answers `terminal.detachOutput` and `server.setConnectionVisibility`. Clients
   * rely on the in-band acknowledgement, which also holds on hosted connections; absent on older
   * servers, which send every terminal's output to every connection.
   */
  terminalOutputScope: Schema.optionalKey(Schema.Boolean),
  /**
   * The node honours `lowerAgentProcessPriority` (agents run at a lower CPU priority); absent on
   * older servers, which drop the key.
   */
  agentProcessPriority: Schema.optionalKey(Schema.Boolean),
  /**
   * The node honours `devicesEnabled` and `agentDevicesEnabled` (simulator support and agent
   * device tools on or off); absent on older servers, which drop the keys.
   */
  deviceSettings: Schema.optionalKey(Schema.Boolean),
  /**
   * The node honours `deviceOnboardingCompleted` and `deviceHosts` (SSH device hosts applied
   * without a restart), answers `probe-host` and the `detail` device read, and reports each
   * platform's availability; absent on older servers.
   */
  deviceSetup: Schema.optionalKey(Schema.Boolean),
  /**
   * The node honours `automaticUpdates` (unattended provider CLI updates in a quiet window, and an
   * npm or pnpm CLI service node's own updates) and answers `server.noteClientInteraction`; absent
   * on older servers, which drop the key.
   */
  automaticUpdates: Schema.optionalKey(Schema.Boolean),
  /**
   * The node is a desktop app's backend, and with `automaticUpdates` on the app also updates
   * itself: it downloads its updates in the background and installs one when it quits
   * (`install-on-quit`: Windows, a Linux AppImage named without a version) or when the person
   * chooses Restart (`restart`: macOS, a Linux AppImage named with its version). Absent on other
   * nodes, on development builds and on older servers.
   */
  desktopAppUpdates: Schema.optionalKey(Schema.Literals(["install-on-quit", "restart"])),
  /**
   * The node prices usage with `usagePriceOverrides` (custom model prices and model mappings);
   * absent on older servers, which drop the key from settings patches.
   */
  usagePriceOverrides: Schema.optionalKey(Schema.Boolean),
  /**
   * Statistics answer `scope: "machine"`: they also count the Claude Code and Codex sessions this
   * node ran outside Ryco, and settings carry `statisticsOutsideSessions`. Absent on older
   * servers, which answer every statistics request for Ryco's threads only.
   */
  statisticsMachineScope: Schema.optionalKey(Schema.Literal(true)),
  /**
   * The node keeps each thread's follow-up queue (`thread.queue.*` commands, `followUpQueue` on
   * threads and shells) and sends it on its own; absent on older servers, whose clients keep
   * their own queue.
   */
  serverFollowUpQueue: Schema.optionalKey(Schema.Literal(true)),
  /**
   * Clients store a chat's model, effort and speed picks on the thread when they are made
   * (`thread.meta.update`): the session applies a stored pick at its next turn, a turn that names
   * no selection runs on it, and the background-work check compares a turn's selection with the
   * one the session runs. Absent on older servers, whose clients keep a pick in the composer
   * until it is sent.
   */
  liveThreadModelSelection: Schema.optionalKey(Schema.Literal(true)),
  /**
   * The node keeps `settingsSharing` (shared or per-device state and stamps per setting) and
   * applies its catch-up rules. The number names the set of setting keys it shares
   * (`@ryco/shared/settingsSharing`: a key added later needs a later version), so the pre-auth
   * descriptor stays small and names no settings. Absent on older servers, which drop
   * `settingsSharing` from patches and must only get plain per-device edits.
   */
  settingsSharingVersion: Schema.optionalKey(PositiveInt),
  fileAttachments: Schema.optional(Schema.Struct({ maxUploadBytes: NonNegativeInt })),
});
export type ExecutionEnvironmentCapabilities = typeof ExecutionEnvironmentCapabilities.Type;

export const ExecutionEnvironmentDescriptor = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString,
  platform: ExecutionEnvironmentPlatform,
  serverVersion: TrimmedNonEmptyString,
  capabilities: ExecutionEnvironmentCapabilities,
});
export type ExecutionEnvironmentDescriptor = typeof ExecutionEnvironmentDescriptor.Type;

export const EnvironmentConnectionState = /* @__PURE__ */ Schema.Literals([
  "connecting",
  "connected",
  "disconnected",
  "error",
]);
export type EnvironmentConnectionState = typeof EnvironmentConnectionState.Type;

export const RepositoryIdentityLocator = Schema.Struct({
  source: Schema.Literal("git-remote"),
  remoteName: TrimmedNonEmptyString,
  remoteUrl: TrimmedNonEmptyString,
});
export type RepositoryIdentityLocator = typeof RepositoryIdentityLocator.Type;

export const RepositoryRemote = Schema.Struct({
  name: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
  provider: Schema.optionalKey(TrimmedNonEmptyString),
  ownerRepo: Schema.optionalKey(TrimmedNonEmptyString),
});
export type RepositoryRemote = typeof RepositoryRemote.Type;

export const RepositoryIdentity = Schema.Struct({
  canonicalKey: TrimmedNonEmptyString,
  locator: RepositoryIdentityLocator,
  rootPath: Schema.optionalKey(TrimmedNonEmptyString),
  displayName: Schema.optionalKey(TrimmedNonEmptyString),
  provider: Schema.optionalKey(TrimmedNonEmptyString),
  owner: Schema.optionalKey(TrimmedNonEmptyString),
  name: Schema.optionalKey(TrimmedNonEmptyString),
  remotes: Schema.optional(Schema.Array(RepositoryRemote)).pipe(
    Schema.withDecodingDefault(Effect.succeed([] as ReadonlyArray<RepositoryRemote>)),
  ),
});
export type RepositoryIdentity = typeof RepositoryIdentity.Type;

export const ScopedProjectRef = /* @__PURE__ */ Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
});
export type ScopedProjectRef = typeof ScopedProjectRef.Type;

export const ScopedThreadRef = /* @__PURE__ */ Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type ScopedThreadRef = typeof ScopedThreadRef.Type;

export const ScopedThreadSessionRef = /* @__PURE__ */ Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
});
export type ScopedThreadSessionRef = typeof ScopedThreadSessionRef.Type;
