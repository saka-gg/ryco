import { rejectRemoteKeybindingWrite } from "../state/settings/appKeybindings.ts";
import type { EnvironmentApi, EnvironmentId } from "@ryco/contracts";
import { isUnknownUnionMember } from "@ryco/contracts/base-schemas";

import type { WsRpcClient } from "../rpc/index.ts";
import { pickProjectCopyCalls } from "../rpc/wsRpcClient.ts";

export function createEnvironmentApi(rpcClient: WsRpcClient): EnvironmentApi {
  return {
    ...(rpcClient.chatAttachments?.readChunk
      ? { attachments: { readChunk: rpcClient.chatAttachments.readChunk } }
      : {}),
    server: {
      getConfig: rpcClient.server.getConfig,
      readCodexResetCredits: rpcClient.server.readCodexResetCredits,
      consumeCodexResetCredit: rpcClient.server.consumeCodexResetCredit,
      readCliProxyHubs: rpcClient.server.readCliProxyHubs,
      testCliProxyHub: rpcClient.server.testCliProxyHub,
      checkSecretReferences: rpcClient.server.checkSecretReferences,
      refreshProviders: rpcClient.server.refreshProviders,
      searchAcpRegistry: rpcClient.server.searchAcpRegistry,
      installAcpRegistry: rpcClient.server.installAcpRegistry,
      getAcpRegistryAuthMethods: rpcClient.server.getAcpRegistryAuthMethods,
      authenticateAcpRegistry: rpcClient.server.authenticateAcpRegistry,
      updateProvider: rpcClient.server.updateProvider,
      listLocalTasks: rpcClient.server.listLocalTasks,
      getLocalTask: rpcClient.server.getLocalTask,
      createLocalTask: rpcClient.server.createLocalTask,
      updateLocalTask: rpcClient.server.updateLocalTask,
      deleteLocalTask: rpcClient.server.deleteLocalTask,
      delegateLocalTask: rpcClient.server.delegateLocalTask,
      createLocalTaskFileUpload: rpcClient.server.createLocalTaskFileUpload,
      addLocalTaskFile: rpcClient.server.addLocalTaskFile,
      removeLocalTaskFile: rpcClient.server.removeLocalTaskFile,
      subscribeLocalTaskChanges: (listener, options) =>
        rpcClient.server.subscribeLocalTaskChanges(listener, {
          ...(options?.onResubscribe ? { onResubscribe: options.onResubscribe } : {}),
          ...(options?.onError ? { onError: () => options.onError?.() } : {}),
        }),
      getDailyRecap: rpcClient.server.getDailyRecap,
      prewarmProviderSession: rpcClient.server.prewarmProviderSession,
      releasePrewarmedProviderSession: rpcClient.server.releasePrewarmedProviderSession,
      readProjectProviderCommands: rpcClient.server.readProjectProviderCommands,
      getSettings: rpcClient.server.getSettings,
      getProjectPreferences: rpcClient.server.getProjectPreferences,
      updateSettings: rpcClient.server.updateSettings,
      upsertKeybinding: rejectRemoteKeybindingWrite,
      getResourceTelemetryHistory: rpcClient.server.getResourceTelemetryHistory,
      retryResourceTelemetry: rpcClient.server.retryResourceTelemetry,
      signalDiagnosticProcess: rpcClient.server.signalDiagnosticProcess,
      getDiagnosticsSnapshot: rpcClient.server.getDiagnosticsSnapshot,
      getHostResources: rpcClient.server.getHostResources,
      discoverSourceControl: rpcClient.server.discoverSourceControl,
      listOpinionatedPlugins: rpcClient.server.listOpinionatedPlugins,
      checkOpinionatedPlugins: rpcClient.server.checkOpinionatedPlugins,
      installOpinionatedPlugin: rpcClient.server.installOpinionatedPlugin,
    },
    ...(rpcClient.keybindings
      ? {
          keybindings: {
            replaceCustom: rejectRemoteKeybindingWrite,
          },
        }
      : {}),
    ...(rpcClient.device ? { device: rpcClient.device } : {}),
    terminal: {
      open: (input) => rpcClient.terminal.open(input as never),
      write: (input) => rpcClient.terminal.write(input as never),
      resize: (input) => rpcClient.terminal.resize(input as never),
      clear: (input) => rpcClient.terminal.clear(input as never),
      restart: (input) => rpcClient.terminal.restart(input as never),
      close: (input) => rpcClient.terminal.close(input as never),
      // The connection records event types a newer node added; this API never sees them.
      onEvent: (callback) =>
        rpcClient.terminal.onEvent((event) => {
          if (!isUnknownUnionMember(event)) callback(event);
        }),
      attachOutput: (ref) => rpcClient.terminal.attachOutput(ref),
      isOutputScoped: () => rpcClient.terminal.isOutputScoped(),
    },
    projects: {
      listEntries: rpcClient.projects.listEntries,
      readFile: rpcClient.projects.readFile,
      readIcon: rpcClient.projects.readIcon,
      readFileBinary: rpcClient.projects.readFileBinary,
      readFileChunk: rpcClient.projects.readFileChunk,
      searchEntries: rpcClient.projects.searchEntries,
      searchContent: rpcClient.projects.searchContent,
      writeFile: rpcClient.projects.writeFile,
      subscribeFileChanges: rpcClient.projects.subscribeFileChanges,
      stageFileReference: rpcClient.projects.stageFileReference,
      initializeGit: rpcClient.projects.initializeGit,
      promoteChatPreview: rpcClient.projects.promoteChatPreview,
      promoteChat: rpcClient.projects.promoteChat,
      deleteChatFolder: rpcClient.projects.deleteChatFolder,
      ...pickProjectCopyCalls(rpcClient.projects),
    },
    filesystem: {
      browse: rpcClient.filesystem.browse,
      searchDirectories: rpcClient.filesystem.searchDirectories,
    },
    sourceControl: {
      lookupRepository: rpcClient.sourceControl.lookupRepository,
      searchRepositories: rpcClient.sourceControl.searchRepositories,
      cloneRepository: rpcClient.sourceControl.cloneRepository,
      publishRepository: rpcClient.sourceControl.publishRepository,
      setPullRequestWatch: rpcClient.sourceControl.setPullRequestWatch,
      listChangeRequestTemplates: rpcClient.sourceControl.listChangeRequestTemplates,
    },
    vcs: {
      pull: rpcClient.vcs.pull,
      refreshStatus: rpcClient.vcs.refreshStatus,
      onStatus: (input, callback, options) => rpcClient.vcs.onStatus(input, callback, options),
      listRefs: rpcClient.vcs.listRefs,
      prefetchWorktreeBase: rpcClient.vcs.prefetchWorktreeBase,
      onWorktreeSetup: rpcClient.vcs.onWorktreeSetup,
      cancelWorktreeSetup: rpcClient.vcs.cancelWorktreeSetup,
      readLineBlame: rpcClient.vcs.readLineBlame,
      readImageBlob: rpcClient.vcs.readImageBlob,
      readLocalChanges: rpcClient.vcs.readLocalChanges,
      applyIndexPatch: async (input) => {
        await rpcClient.vcs.applyIndexPatch(input);
      },
      readComparison: rpcClient.vcs.readComparison,
      createWorktree: rpcClient.vcs.createWorktree,
      removeWorktree: rpcClient.vcs.removeWorktree,
      createRef: rpcClient.vcs.createRef,
      switchRef: rpcClient.vcs.switchRef,
      init: rpcClient.vcs.init,
    },
    git: {
      runStackedAction: rpcClient.git.runStackedAction,
      cancelStackedAction: rpcClient.git.cancelStackedAction,
      resolvePullRequest: rpcClient.git.resolvePullRequest,
      preparePullRequestThread: rpcClient.git.preparePullRequestThread,
      createWorktreeForProject: rpcClient.git.createWorktreeForProject,
      findWorktreeForOrigin: rpcClient.git.findWorktreeForOrigin,
      archiveWorktree: rpcClient.git.archiveWorktree,
      restoreWorktree: rpcClient.git.restoreWorktree,
      deleteWorktree: rpcClient.git.deleteWorktree,
    },
    ...(rpcClient.lifecycle
      ? {
          lifecycle: {
            listWorkspaces: rpcClient.lifecycle.listWorkspaces,
            previewWorkspace: rpcClient.lifecycle.previewWorkspace,
            applyWorkspace: rpcClient.lifecycle.applyWorkspace,
            suggestions: rpcClient.lifecycle.suggestions,
            listTrash: rpcClient.lifecycle.listTrash,
            diskUsage: rpcClient.lifecycle.diskUsage,
            summarizeChanges: rpcClient.lifecycle.summarizeChanges,
          },
        }
      : {}),
    ...(rpcClient.worktrees
      ? {
          worktrees: {
            setManualPosition: rpcClient.worktrees.setManualPosition,
          },
        }
      : {}),
    ...(rpcClient.threads
      ? {
          threads: {
            setManualBucket: rpcClient.threads.setManualBucket,
            setManualPosition: rpcClient.threads.setManualPosition,
            ...(rpcClient.threads.fork ? { fork: rpcClient.threads.fork } : {}),
            ...(rpcClient.threads.regenerateTitle
              ? { regenerateTitle: rpcClient.threads.regenerateTitle }
              : {}),
            ...(rpcClient.threads.forkCarried
              ? { forkCarried: rpcClient.threads.forkCarried }
              : {}),
            ...(rpcClient.threads.forkCarriedArrive
              ? { forkCarriedArrive: rpcClient.threads.forkCarriedArrive }
              : {}),
            ...(rpcClient.threads.subscribeLocalServers
              ? { subscribeLocalServers: rpcClient.threads.subscribeLocalServers }
              : {}),
            ...(rpcClient.threads.stopLocalServer
              ? { stopLocalServer: rpcClient.threads.stopLocalServer }
              : {}),
            ...(rpcClient.threads.answerSecretRequest
              ? { answerSecretRequest: rpcClient.threads.answerSecretRequest }
              : {}),
            ...(rpcClient.threads.answerUserActionRequest
              ? { answerUserActionRequest: rpcClient.threads.answerUserActionRequest }
              : {}),
          },
        }
      : {}),
    orchestration: {
      dispatchCommand: rpcClient.orchestration.dispatchCommand,
      getTurnDiff: rpcClient.orchestration.getTurnDiff,
      getWorkflowScript: rpcClient.orchestration.getWorkflowScript,
      getTaskOutput: rpcClient.orchestration.getTaskOutput,
      stopBackgroundTask: rpcClient.orchestration.stopBackgroundTask,
      messageBackgroundTask: rpcClient.orchestration.messageBackgroundTask,
      getFullThreadDiff: rpcClient.orchestration.getFullThreadDiff,
      searchThreadMessages: rpcClient.orchestration.searchThreadMessages,
      ...(rpcClient.orchestration.getThreadWindow
        ? { getThreadWindow: rpcClient.orchestration.getThreadWindow }
        : {}),
      ...(rpcClient.orchestration.getThreadShells
        ? { getThreadShells: rpcClient.orchestration.getThreadShells }
        : {}),
      ...(rpcClient.orchestration.getThreadHistoryPage
        ? { getThreadHistoryPage: rpcClient.orchestration.getThreadHistoryPage }
        : {}),
      ...(rpcClient.orchestration.getActivityPayload
        ? { getActivityPayload: rpcClient.orchestration.getActivityPayload }
        : {}),
      ...(rpcClient.orchestration.getMessageText
        ? { getMessageText: rpcClient.orchestration.getMessageText }
        : {}),
      subscribeShell: (callback, options) =>
        rpcClient.orchestration.subscribeShell(callback, options),
      subscribeThread: (input, callback, options) =>
        rpcClient.orchestration.subscribeThread(input, callback, options),
      ...(rpcClient.orchestration.subscribeThreadWindow
        ? {
            subscribeThreadWindow: (input, callback, options) =>
              rpcClient.orchestration.subscribeThreadWindow!(input, callback, options),
          }
        : {}),
    },
    contextHandoff: {
      getInspectionSummary: rpcClient.contextHandoff.getInspectionSummary,
      listInspectionEntries: rpcClient.contextHandoff.listInspectionEntries,
      readRawPayloadChunk: rpcClient.contextHandoff.readRawPayloadChunk,
      readExportChunk: rpcClient.contextHandoff.readExportChunk,
    },
    mcp: {
      listWorkspaces: rpcClient.mcp.listWorkspaces,
      listServers: rpcClient.mcp.listServers,
      upsertServer: rpcClient.mcp.upsertServer,
      setServerEnabled: rpcClient.mcp.setServerEnabled,
      removeServer: rpcClient.mcp.removeServer,
      reloadServers: rpcClient.mcp.reloadServers,
      startOauthLogin: rpcClient.mcp.startOauthLogin,
    },
    // Conditional like worktrees/threads: older environments (and partial
    // test doubles) predate the Agent Control surface.
    ...(rpcClient.automationCentre ? { automationCentre: rpcClient.automationCentre } : {}),
    ...(rpcClient.notes ? { notes: rpcClient.notes } : {}),
    ...(rpcClient.agentControl
      ? {
          agentControl: {
            listProposals: rpcClient.agentControl.listProposals,
            getProposal: rpcClient.agentControl.getProposal,
            acceptProposal: rpcClient.agentControl.acceptProposal,
            rejectProposal: rpcClient.agentControl.rejectProposal,
            subscribeProposals: rpcClient.agentControl.subscribeProposals,
            publishNodeDirectory: rpcClient.agentControl.publishNodeDirectory,
            reportClientExecution: rpcClient.agentControl.reportClientExecution,
            listIntegrations: rpcClient.agentControl.listIntegrations,
            createIntegration: rpcClient.agentControl.createIntegration,
            updateIntegration: rpcClient.agentControl.updateIntegration,
            resumeIntegrationPairing: rpcClient.agentControl.resumeIntegrationPairing,
            revokeIntegration: rpcClient.agentControl.revokeIntegration,
            deleteIntegration: rpcClient.agentControl.deleteIntegration,
            listMcpInstallations: rpcClient.agentControl.listMcpInstallations,
            connectMcpInstallation: rpcClient.agentControl.connectMcpInstallation,
            repairMcpInstallation: rpcClient.agentControl.repairMcpInstallation,
            disconnectMcpInstallation: rpcClient.agentControl.disconnectMcpInstallation,
          },
        }
      : {}),
  };
}

export function createEnvironmentApiLookup(input: {
  readonly canReadConnections: () => boolean;
  readonly readClient: (environmentId: EnvironmentId) => WsRpcClient | null;
}) {
  const apis = new WeakMap<WsRpcClient, EnvironmentApi>();
  return {
    read: (environmentId: EnvironmentId): EnvironmentApi | undefined => {
      if (!input.canReadConnections() || !environmentId) return undefined;
      const client = input.readClient(environmentId);
      if (!client) return undefined;
      let api = apis.get(client);
      if (!api) {
        api = createEnvironmentApi(client);
        apis.set(client, api);
      }
      return api;
    },
  };
}
