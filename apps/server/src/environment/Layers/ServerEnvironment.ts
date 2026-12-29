import {
  EnvironmentId,
  type ExecutionEnvironmentDescriptor,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@ryco/contracts";
import { Effect, FileSystem, Layer, Path } from "effect";

import { ServerConfig } from "../../config.ts";
import { ServerEnvironment, type ServerEnvironmentShape } from "../Services/ServerEnvironment.ts";
import packageJson from "../../../package.json" with { type: "json" };
import { resolveServerEnvironmentLabel } from "./ServerEnvironmentLabel.ts";
import { desktopAppAutomaticUpdateMode } from "@ryco/shared/desktopResourceTelemetry";
import { inferEnvironmentMachineKind } from "@ryco/shared/environmentIcon";
import { SETTINGS_SHARING_VERSION } from "@ryco/shared/settingsSharing";

function platformOs(): ExecutionEnvironmentDescriptor["platform"]["os"] {
  switch (process.platform) {
    case "darwin":
      return "darwin";
    case "linux":
      return "linux";
    case "win32":
      return "windows";
    default:
      return "unknown";
  }
}

function platformArch(): ExecutionEnvironmentDescriptor["platform"]["arch"] {
  switch (process.arch) {
    case "arm64":
      return "arm64";
    case "x64":
      return "x64";
    default:
      return "other";
  }
}

export const makeServerEnvironment = Effect.fn("makeServerEnvironment")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig;

  const readPersistedEnvironmentId = Effect.gen(function* () {
    const exists = yield* fileSystem
      .exists(serverConfig.environmentIdPath)
      .pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return null;
    }

    const raw = yield* fileSystem
      .readFileString(serverConfig.environmentIdPath)
      .pipe(Effect.map((value) => value.trim()));

    return raw.length > 0 ? raw : null;
  });

  const persistEnvironmentId = (value: string) =>
    fileSystem.writeFileString(serverConfig.environmentIdPath, `${value}\n`);

  const environmentIdRaw = yield* Effect.gen(function* () {
    const persisted = yield* readPersistedEnvironmentId;
    if (persisted) {
      return persisted;
    }

    const generated = yield* Effect.sync(() => crypto.randomUUID());
    yield* persistEnvironmentId(generated);
    return generated;
  });

  const environmentId = EnvironmentId.make(environmentIdRaw);
  const cwdBaseName = path.basename(serverConfig.cwd).trim();
  const label = yield* resolveServerEnvironmentLabel({
    cwdBaseName,
  });

  // A thread's servers are found by the marker in their launch environment, which only macOS
  // (`ps -E`) and Linux (`/proc/<pid>/environ`) let the node read (docs/thread-servers.md).
  const readsThreadServers = process.platform === "darwin" || process.platform === "linux";
  // A desktop app's backend: what the app does with its own updates under `automaticUpdates`.
  // Development builds never update themselves.
  const desktopAppUpdates =
    serverConfig.mode === "desktop" && serverConfig.devUrl === undefined
      ? desktopAppAutomaticUpdateMode({
          platform: process.platform,
          appImage: process.env.APPIMAGE,
        })
      : null;
  const descriptor: ExecutionEnvironmentDescriptor = {
    environmentId,
    label,
    platform: {
      os: platformOs(),
      arch: platformArch(),
      machine: inferEnvironmentMachineKind(platformOs(), label),
    },
    serverVersion: packageJson.version,
    capabilities: {
      requiredWorktreeBootstrap: true,
      repositoryIdentity: true,
      worktreeSubmoduleSettings: true,
      gitWritingStyle: true,
      changeRequestTemplates: true,
      threadSettlement: true,
      nodeAutoSettlement: true,
      threadSnooze: true,
      threadTriage: true,
      threadTags: true,
      threadWorkGroups: true,
      temporaryThreads: true,
      storageManagement: true,
      threadSidebarUndo: true,
      projectIcons: true,
      crossRepositoryChangeRequests: true,
      environmentIcon: true,
      projectPreferences: true,
      projectOrganization: true,
      usageLimitRecovery: true,
      usageLimitAccountFallback: true,
      usageLimitProviderFallback: true,
      promptSuggestions: true,
      responseStreamingModes: true,
      worktreeNotes: true,
      localTasks: true,
      issueChanges: true,
      reviewDraftTransfer: true,
      localTaskIssueCreation: true,
      kanban: true,
      localTaskThreadGroups: true,
      localTaskAssignees: true,
      nodeSelfUpdate: true,
      terminalWriteRequireIdle: true,
      terminalOutputScope: true,
      threadFork: true,
      threadTitleRegeneration: true,
      threadForkCarried: true,
      threadForkCarriedWorkspace: true,
      threadForkCarriedArriving: true,
      threadForkCarriedTasks: true,
      conversationRevert: true,
      threadBranchAdoption: true,
      filesRevert: true,
      providerSessionPrewarm: true,
      providerSessionPrewarmRelease: true,
      providerProjectCommands: true,
      agentTools: true,
      recoverableGitActions: true,
      projectSearchEmptyQuery: true,
      projectContentSearch: true,
      projectReadFileChunk: true,
      projectFileWatch: true,
      threadLocalServers: readsThreadServers,
      threadLocalServerStop: readsThreadServers,
      secretRequests: true,
      secretReferences: true,
      userActionRequests: true,
      cliProxyHubs: true,
      cliProxyCloudflareAccess: true,
      stagedOnlyCommit: true,
      pullRequestOptions: true,
      workingTreeComparison: true,
      agentProcessPriority: true,
      deviceSettings: true,
      deviceSetup: true,
      automaticUpdates: true,
      ...(desktopAppUpdates === null ? {} : { desktopAppUpdates }),
      usagePriceOverrides: true,
      statisticsMachineScope: true,
      serverFollowUpQueue: true,
      liveThreadModelSelection: true,
      // Cross-node project copy: path hints, folder search, destination preview, export,
      // transfers, imports, and the Agent Control copy additions (see the capability's doc).
      projectCopy: true,
      nodeDirectoryIdentity: true,
      projectCopyFolders: true,
      nodeLinks: true,
      settingsSharingVersion: SETTINGS_SHARING_VERSION,
      fileAttachments: { maxUploadBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES },
    },
  };

  return {
    getEnvironmentId: Effect.succeed(environmentId),
    getDescriptor: Effect.succeed(descriptor),
  } satisfies ServerEnvironmentShape;
});

export const ServerEnvironmentLive = Layer.effect(ServerEnvironment, makeServerEnvironment());
