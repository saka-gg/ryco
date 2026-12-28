import { ProjectId, ServerSettingsError, KeybindingsConfigError } from "@ryco/contracts";
import { resolveProjectPreferences } from "../project/projectPreferences.ts";
import { CodexResetCreditError } from "@ryco/contracts";
import { codexProcessEnvironment } from "../provider/Drivers/CodexHomeLayout.ts";
import * as NodePath from "node:path";
import { AcpRegistryOperationError, AcpRegistrySettings } from "@ryco/contracts";
import { mergeProviderInstanceEnvironment } from "../provider/ProviderInstanceEnvironment.ts";
import {
  readResourceTelemetryHistory,
  retryResourceTelemetry,
} from "../diagnostics/ResourceTelemetry.ts";
import { Duration, Effect, Option, Ref, Result, Stream, Schema } from "effect";
import {
  type AuthAccessStreamEvent,
  type ServerConfigStreamEvent,
  TextGenerationError,
  WS_METHODS,
} from "@ryco/contracts";

import { publishJiraIssue } from "./issueChanges.ts";
import { signalDiagnosticProcess } from "../diagnostics/ProcessDiagnostics.ts";
import { observeRpcEffect, observeRpcStreamEffect } from "../observability/RpcInstrumentation.ts";
import { redactServerSettingsForClient } from "../serverSettings.ts";
import { configSectionDigest, omitKnownConfigSections } from "./configSections.ts";
import { omitKnownProviderCatalogs } from "./providerCatalogs.ts";
import { holdLatestWhileBackground } from "./context/backgroundPacing.ts";
import { makeProviderStatusDeltaTracker } from "./providerStatusDelta.ts";
import type { BootstrapCredentialChange } from "../auth/Services/BootstrapCredentialService.ts";
import type { SessionCredentialChange } from "../auth/Services/SessionCredentialService.ts";
import {
  defineWsHandlers,
  PROVIDER_STATUS_DEBOUNCE_MS,
  isListedAuthAccessChange,
  toAuthAccessStreamEvent,
  toOpinionatedPluginRpcError,
  type WsRpcContext,
} from "./context.ts";

/** Only the settings that list token-saving plugins ask for them. */
const loadOpinionatedPlugins = () => import("../opinionatedPlugins.ts");

// Codex reset credits and ACP registry auth pull in the Codex/ACP protocol
// schemas; load them when one of these owner actions first runs instead of
// at server boot.
const loadCodexResetCredits = Effect.promise(
  () => import("../provider/Layers/CodexResetCredits.ts"),
);
const loadCodexInstanceRuntime = Effect.promise(
  () => import("../provider/codexInstanceRuntime.ts"),
);
const loadAcpRegistrySupport = Effect.promise(
  () => import("../provider/acp/AcpRegistrySupport.ts"),
);

type AcpRegistryCatalog = ReturnType<
  typeof import("../provider/acp/AcpRegistryCatalog.ts").makeAcpRegistryCatalog
>;
// One registry catalog per installation root for the whole server, not one per
// connection: it caches the registry index and coalesces concurrent installs of
// the same version. It loads with the first registry search or install.
const acpRegistryCatalogs = new Map<string, Promise<AcpRegistryCatalog>>();
const acpRegistryCatalog = (installationRoot: string) => {
  const existing = acpRegistryCatalogs.get(installationRoot);
  if (existing) return existing;
  const catalog = import("../provider/acp/AcpRegistryCatalog.ts").then((module) =>
    module.makeAcpRegistryCatalog({ installationRoot }),
  );
  acpRegistryCatalogs.set(installationRoot, catalog);
  // The next search or install retries a failed load.
  catalog.catch(() => {
    if (acpRegistryCatalogs.get(installationRoot) === catalog)
      acpRegistryCatalogs.delete(installationRoot);
  });
  return catalog;
};

/**
 * The detail of an `AcpLocalCommandUnavailable`, directly or as the cause of the transport error
 * wrapping it. Checked by tag so the lazy ACP module stays off the boot path; its details name only
 * the configured command, never environment values or resolved paths.
 */
function localCommandUnavailableDetail(cause: unknown): string | undefined {
  type Tagged = { readonly _tag?: unknown; readonly detail?: unknown; readonly cause?: unknown };
  for (const candidate of [cause, (cause as Tagged | null)?.cause] as Array<Tagged | null>)
    if (candidate?._tag === "AcpLocalCommandUnavailable" && typeof candidate.detail === "string")
      return candidate.detail;
  return undefined;
}

export const makeProviderHandlers = (ctx: WsRpcContext) => {
  const {
    ownerEffect,
    directOwnerStreamEffect,
    providerRegistry,
    modelManifest,
    providerMaintenanceRunner,
    keybindings,
    serverSettings,
    projectionSnapshotQuery,
    sourceControlDiscovery,
    config,
    mcpRegistry,
    textGeneration,
    atlassian,
    workItems,
    lifecycleEvents,
    loadServerConfig,
    streamChatsConfigSnapshots,
    loadDiagnosticsMetrics,
    loadDiagnosticsSnapshot,
    hostResources,
    loadAuthAccessSnapshot,
    loadAdvertisedEndpoints,
    issueLinkedDirectAccessForChannel,
    withAccess,
    bootstrapCredentials,
    sessions,
    currentSessionId,
  } = ctx;

  const registryRoot = NodePath.join(config.stateDir, "acp-registry");
  const registryError = (cause: unknown) =>
    new AcpRegistryOperationError({
      // Do not expose environment variables, filesystem paths, or agent auth payloads.
      message:
        localCommandUnavailableDetail(cause) ??
        (cause instanceof Error && !("code" in cause) && cause.message.startsWith("Registry ")
          ? cause.message
          : "ACP Registry operation failed. Check the selected version, installation, and provider authentication."),
    });
  const registryInstance = (instanceId: import("@ryco/contracts").ProviderInstanceId) =>
    Effect.gen(function* () {
      const settings = yield* serverSettings.getSettings.pipe(Effect.mapError(registryError));
      const instance = settings.providerInstances[instanceId];
      if (!instance || instance.driver !== "acpRegistry" || !instance.enabled) {
        return yield* Effect.fail(
          new AcpRegistryOperationError({
            message: "Select an enabled ACP Registry provider instance.",
          }),
        );
      }
      const settingsConfig = yield* Schema.decodeUnknownEffect(AcpRegistrySettings)(
        instance.config ?? {},
      ).pipe(Effect.mapError(registryError));
      return {
        config: settingsConfig,
        environment: mergeProviderInstanceEnvironment(instance.environment),
      };
    });

  const resetRuntime = (instanceId: import("@ryco/contracts").ProviderInstanceId) =>
    Effect.all([loadCodexInstanceRuntime, serverSettings.getSettings]).pipe(
      Effect.flatMap(([{ resolveCodexInstanceRuntime }, settings]) =>
        resolveCodexInstanceRuntime(settings, instanceId),
      ),
      Effect.map(({ binaryPath, layout, environment }) => ({
        instanceId,
        binaryPath,
        homePath: layout.effectiveHomePath ?? "",
        environment: codexProcessEnvironment(layout, environment),
      })),
      Effect.mapError(
        () => new CodexResetCreditError({ message: "The selected Codex provider is unavailable." }),
      ),
    );

  return defineWsHandlers({
    [WS_METHODS.serverReadCodexResetCredits]: (input) =>
      ownerEffect(
        WS_METHODS.serverReadCodexResetCredits,
        Effect.gen(function* () {
          const { readResetAccount } = yield* loadCodexResetCredits;
          return yield* readResetAccount(yield* resetRuntime(input.instanceId));
        }),
      ),
    [WS_METHODS.serverConsumeCodexResetCredit]: (input) =>
      ownerEffect(
        WS_METHODS.serverConsumeCodexResetCredit,
        Effect.gen(function* () {
          const { consumeResetCredit, runtimeBinding } = yield* loadCodexResetCredits;
          const runtime = yield* resetRuntime(input.instanceId);
          const verify = resetRuntime(input.instanceId).pipe(
            Effect.map((current) => runtimeBinding(current) === runtimeBinding(runtime)),
            Effect.orElseSucceed(() => false),
          );
          const result = yield* consumeResetCredit(runtime, input, verify);
          yield* providerRegistry
            .refreshInstance(input.instanceId)
            .pipe(Effect.timeout(Duration.seconds(3)), Effect.ignoreCause);
          return result;
        }),
      ),
    [WS_METHODS.serverSearchAcpRegistry]: (input) =>
      ctx.withAccess(
        "viewer",
        WS_METHODS.serverSearchAcpRegistry,
        Effect.tryPromise({
          try: () =>
            acpRegistryCatalog(registryRoot).then((registry) => registry.search(input.query)),
          catch: registryError,
        }).pipe(Effect.map((agents) => ({ agents }))),
      ),
    [WS_METHODS.serverInstallAcpRegistry]: (input) =>
      ownerEffect(
        WS_METHODS.serverInstallAcpRegistry,
        Effect.tryPromise({
          try: () => acpRegistryCatalog(registryRoot).then((registry) => registry.install(input)),
          catch: registryError,
        }),
      ),
    [WS_METHODS.serverGetAcpRegistryAuthMethods]: (input) =>
      ownerEffect(
        WS_METHODS.serverGetAcpRegistryAuthMethods,
        Effect.gen(function* () {
          const instance = yield* registryInstance(input.instanceId);
          const { getAcpRegistryAuthMethods } = yield* loadAcpRegistrySupport;
          const methods = yield* getAcpRegistryAuthMethods(
            instance.config,
            instance.environment,
          ).pipe(Effect.mapError(registryError));
          return methods;
        }),
      ),
    [WS_METHODS.serverAuthenticateAcpRegistry]: (input) =>
      ownerEffect(
        WS_METHODS.serverAuthenticateAcpRegistry,
        Effect.gen(function* () {
          const instance = yield* registryInstance(input.instanceId);
          const { authenticateAcpRegistry } = yield* loadAcpRegistrySupport;
          yield* authenticateAcpRegistry(
            instance.config,
            input.methodId,
            instance.environment,
          ).pipe(Effect.mapError(registryError));
          yield* providerRegistry.refreshInstance(input.instanceId);
          return { authenticated: true };
        }),
      ),
    [WS_METHODS.serverGetConfig]: (_input) =>
      observeRpcEffect(WS_METHODS.serverGetConfig, loadServerConfig, {
        "rpc.aggregate": "server",
      }),
    [WS_METHODS.serverGetAdvertisedEndpoints]: (_input) =>
      observeRpcEffect(WS_METHODS.serverGetAdvertisedEndpoints, loadAdvertisedEndpoints, {
        "rpc.aggregate": "server",
      }),
    [WS_METHODS.authIssueLinkedDirectAccess]: (input) =>
      observeRpcEffect(
        WS_METHODS.authIssueLinkedDirectAccess,
        withAccess(
          "relay_native",
          WS_METHODS.authIssueLinkedDirectAccess,
          issueLinkedDirectAccessForChannel(input),
        ),
        { "rpc.aggregate": "auth" },
      ),
    [WS_METHODS.serverGetDiagnosticsMetrics]: (_input) =>
      observeRpcEffect(
        WS_METHODS.serverGetDiagnosticsMetrics,
        ownerEffect(WS_METHODS.serverGetDiagnosticsMetrics, loadDiagnosticsMetrics),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverGetDiagnosticsSnapshot]: (_input) =>
      observeRpcEffect(
        WS_METHODS.serverGetDiagnosticsSnapshot,
        ownerEffect(WS_METHODS.serverGetDiagnosticsSnapshot, loadDiagnosticsSnapshot),
        {
          "rpc.aggregate": "server",
        },
      ),
    [WS_METHODS.serverGetHostResources]: (_input) =>
      observeRpcEffect(
        WS_METHODS.serverGetHostResources,
        withAccess("viewer", WS_METHODS.serverGetHostResources, hostResources.sample),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverGetResourceTelemetryHistory]: (input) =>
      observeRpcEffect(
        WS_METHODS.serverGetResourceTelemetryHistory,
        ownerEffect(
          WS_METHODS.serverGetResourceTelemetryHistory,
          Effect.promise(() => readResourceTelemetryHistory(input)),
        ),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverRetryResourceTelemetry]: () =>
      observeRpcEffect(
        WS_METHODS.serverRetryResourceTelemetry,
        ownerEffect(
          WS_METHODS.serverRetryResourceTelemetry,
          Effect.promise(() => retryResourceTelemetry()),
        ),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverSignalDiagnosticProcess]: (input) =>
      observeRpcEffect(
        WS_METHODS.serverSignalDiagnosticProcess,
        ownerEffect(
          WS_METHODS.serverSignalDiagnosticProcess,
          Effect.promise(() => signalDiagnosticProcess(input)),
        ),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverRefreshProviders]: (input) =>
      observeRpcEffect(
        WS_METHODS.serverRefreshProviders,
        ownerEffect(
          WS_METHODS.serverRefreshProviders,
          Effect.gen(function* () {
            const currentProviders = yield* providerRegistry.getProviders;
            const refreshingClaude = currentProviders.some(
              (provider) =>
                provider.driver === "claudeAgent" &&
                (input.instanceId === undefined || provider.instanceId === input.instanceId),
            );
            if (refreshingClaude && Option.isSome(modelManifest)) {
              yield* modelManifest.value.refresh;
            }
            const refreshProviders =
              input.instanceId !== undefined
                ? providerRegistry.refreshInstance(input.instanceId)
                : providerRegistry.refresh();
            const providers = yield* refreshProviders;
            return { providers };
          }),
        ),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverUpdateProvider]: (input) =>
      observeRpcEffect(
        WS_METHODS.serverUpdateProvider,
        ownerEffect(
          WS_METHODS.serverUpdateProvider,
          providerMaintenanceRunner.updateProvider(input),
        ),
        {
          "rpc.aggregate": "server",
        },
      ),
    // Older clients receive an actionable failure within the existing access/observability policy.
    [WS_METHODS.serverUpsertKeybinding]: (_rule) =>
      observeRpcEffect(
        WS_METHODS.serverUpsertKeybinding,
        ownerEffect(
          WS_METHODS.serverUpsertKeybinding,
          Effect.fail(
            new KeybindingsConfigError({
              configPath: "<app preferences>",
              detail:
                "Keybindings are app-owned. Update them in App preferences or explicitly import the legacy file.",
            }),
          ),
        ),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.keybindingsReplaceCustom]: (_input) =>
      observeRpcEffect(
        WS_METHODS.keybindingsReplaceCustom,
        ownerEffect(
          WS_METHODS.keybindingsReplaceCustom,
          Effect.fail(
            new KeybindingsConfigError({
              configPath: "<app preferences>",
              detail:
                "Keybindings are app-owned. Update them in App preferences or explicitly import the legacy file.",
            }),
          ),
        ),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.serverGetProjectPreferences]: ({ projectId }) =>
      ctx.withAccess(
        "viewer",
        WS_METHODS.serverGetProjectPreferences,
        Effect.gen(function* () {
          const settings = yield* serverSettings.getSettings;
          if (projectId === undefined) return resolveProjectPreferences({ settings });
          const project = yield* projectionSnapshotQuery.getProjectShellById(projectId).pipe(
            Effect.mapError(
              (cause) =>
                new ServerSettingsError({
                  settingsPath: "<project>",
                  detail: "Could not load project preferences.",
                  cause,
                }),
            ),
          );
          if (Option.isNone(project))
            return yield* new ServerSettingsError({
              settingsPath: "<project>",
              detail: "Project no longer exists.",
            });
          return resolveProjectPreferences({ settings, project: project.value });
        }),
      ),
    [WS_METHODS.serverGetSettings]: (_input) =>
      observeRpcEffect(
        WS_METHODS.serverGetSettings,
        serverSettings.getSettings.pipe(Effect.map(redactServerSettingsForClient)),
        {
          "rpc.aggregate": "server",
        },
      ),
    [WS_METHODS.serverUpdateSettings]: ({ patch }) =>
      observeRpcEffect(
        WS_METHODS.serverUpdateSettings,
        ownerEffect(
          WS_METHODS.serverUpdateSettings,
          Effect.gen(function* () {
            for (const projectId of Object.keys(patch.projectPreferences ?? {})) {
              const project = yield* projectionSnapshotQuery
                .getProjectShellById(ProjectId.make(projectId))
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new ServerSettingsError({
                        settingsPath: "<project>",
                        detail: "Could not validate project preferences.",
                        cause,
                      }),
                  ),
                );
              if (Option.isNone(project))
                return yield* new ServerSettingsError({
                  settingsPath: "<project>",
                  detail: "Project no longer exists.",
                });
            }
            return yield* serverSettings
              .updateSettings(patch)
              .pipe(Effect.map(redactServerSettingsForClient));
          }),
        ),
        {
          "rpc.aggregate": "server",
        },
      ),
    [WS_METHODS.serverDiscoverSourceControl]: (input) =>
      observeRpcEffect(
        WS_METHODS.serverDiscoverSourceControl,
        ownerEffect(
          WS_METHODS.serverDiscoverSourceControl,
          input.cached === true ? sourceControlDiscovery.discover : sourceControlDiscovery.refresh,
        ),
        {
          "rpc.aggregate": "server",
        },
      ),
    [WS_METHODS.serverListOpinionatedPlugins]: (_input) =>
      observeRpcEffect(
        WS_METHODS.serverListOpinionatedPlugins,
        ownerEffect(
          WS_METHODS.serverListOpinionatedPlugins,
          Effect.tryPromise({
            try: async () => (await loadOpinionatedPlugins()).listOpinionatedPlugins(),
            catch: toOpinionatedPluginRpcError,
          }),
        ),
        {
          "rpc.aggregate": "server",
        },
      ),
    [WS_METHODS.serverCheckOpinionatedPlugins]: (input) =>
      observeRpcEffect(
        WS_METHODS.serverCheckOpinionatedPlugins,
        ownerEffect(
          WS_METHODS.serverCheckOpinionatedPlugins,
          Effect.gen(function* () {
            const settings = yield* serverSettings.getSettings.pipe(
              Effect.mapError(toOpinionatedPluginRpcError),
            );
            const providers = yield* providerRegistry.getProviders;
            return yield* Effect.tryPromise({
              try: async () =>
                (await loadOpinionatedPlugins()).checkOpinionatedPlugins({
                  settings,
                  providers,
                  ...(input.pluginId ? { pluginId: input.pluginId } : {}),
                }),
              catch: toOpinionatedPluginRpcError,
            });
          }),
        ),
        {
          "rpc.aggregate": "server",
        },
      ),
    [WS_METHODS.serverInstallOpinionatedPlugin]: (input) =>
      observeRpcEffect(
        WS_METHODS.serverInstallOpinionatedPlugin,
        ownerEffect(
          WS_METHODS.serverInstallOpinionatedPlugin,
          Effect.gen(function* () {
            const settings = yield* serverSettings.getSettings.pipe(
              Effect.mapError(toOpinionatedPluginRpcError),
            );
            const providers = yield* providerRegistry.getProviders;
            const result = yield* Effect.tryPromise({
              try: async () =>
                (await loadOpinionatedPlugins()).installOpinionatedPlugin({
                  request: input,
                  settings,
                  providers,
                  cwd: config.cwd,
                }),
              catch: toOpinionatedPluginRpcError,
            });
            yield* providerRegistry.refresh().pipe(Effect.ignore);
            return result;
          }),
        ),
        {
          "rpc.aggregate": "server",
        },
      ),
    [WS_METHODS.mcpListWorkspaces]: (_input) =>
      observeRpcEffect(
        WS_METHODS.mcpListWorkspaces,
        ownerEffect(WS_METHODS.mcpListWorkspaces, mcpRegistry.listWorkspaces),
        { "rpc.aggregate": "mcp" },
      ),
    [WS_METHODS.mcpListServers]: (input) =>
      observeRpcEffect(
        WS_METHODS.mcpListServers,
        ownerEffect(WS_METHODS.mcpListServers, mcpRegistry.listServers(input)),
        { "rpc.aggregate": "mcp" },
      ),
    [WS_METHODS.mcpUpsertServer]: (input) =>
      observeRpcEffect(
        WS_METHODS.mcpUpsertServer,
        ownerEffect(WS_METHODS.mcpUpsertServer, mcpRegistry.upsertServer(input)),
        { "rpc.aggregate": "mcp" },
      ),
    [WS_METHODS.mcpSetServerEnabled]: (input) =>
      observeRpcEffect(
        WS_METHODS.mcpSetServerEnabled,
        ownerEffect(WS_METHODS.mcpSetServerEnabled, mcpRegistry.setServerEnabled(input)),
        { "rpc.aggregate": "mcp" },
      ),
    [WS_METHODS.mcpRemoveServer]: (input) =>
      observeRpcEffect(
        WS_METHODS.mcpRemoveServer,
        ownerEffect(WS_METHODS.mcpRemoveServer, mcpRegistry.removeServer(input)),
        { "rpc.aggregate": "mcp" },
      ),
    [WS_METHODS.mcpReloadServers]: (input) =>
      observeRpcEffect(
        WS_METHODS.mcpReloadServers,
        ownerEffect(WS_METHODS.mcpReloadServers, mcpRegistry.reloadServers(input)),
        { "rpc.aggregate": "mcp" },
      ),
    [WS_METHODS.mcpStartOauthLogin]: (input) =>
      observeRpcEffect(
        WS_METHODS.mcpStartOauthLogin,
        ownerEffect(WS_METHODS.mcpStartOauthLogin, mcpRegistry.startOauthLogin(input)),
        { "rpc.aggregate": "mcp" },
      ),
    [WS_METHODS.textGenerationGenerateIssueContent]: (input) =>
      observeRpcEffect(
        WS_METHODS.textGenerationGenerateIssueContent,
        ownerEffect(
          WS_METHODS.textGenerationGenerateIssueContent,
          Effect.gen(function* () {
            const settings = yield* serverSettings.getSettings.pipe(
              Effect.mapError(
                (cause) =>
                  new TextGenerationError({
                    operation: "generateIssueContent",
                    detail: "Failed to load server settings for text generation model.",
                    cause,
                  }),
              ),
            );
            return yield* textGeneration.generateIssueContent(
              input.mode === "polish"
                ? {
                    cwd: input.cwd,
                    mode: "polish",
                    rough: input.rough ?? input.body ?? "",
                    ...(input.currentTitle !== undefined
                      ? { currentTitle: input.currentTitle }
                      : {}),
                    ...(input.customInstructions !== undefined
                      ? { customInstructions: input.customInstructions }
                      : {}),
                    modelSelection: settings.textGenerationModelSelection,
                  }
                : {
                    cwd: input.cwd,
                    mode: "title",
                    body: input.body ?? input.rough ?? "",
                    modelSelection: settings.textGenerationModelSelection,
                  },
            );
          }),
        ),
        {
          "rpc.aggregate": "text-generation",
        },
      ),
    [WS_METHODS.textGenerationGenerateBranchName]: (input) =>
      observeRpcEffect(
        WS_METHODS.textGenerationGenerateBranchName,
        ownerEffect(
          WS_METHODS.textGenerationGenerateBranchName,
          Effect.gen(function* () {
            const settings = yield* serverSettings.getSettings.pipe(
              Effect.mapError(
                (cause) =>
                  new TextGenerationError({
                    operation: "generateBranchName",
                    detail: "Failed to load server settings for text generation model.",
                    cause,
                  }),
              ),
            );
            const { branch } = yield* textGeneration.generateBranchName({
              cwd: input.cwd,
              message: input.message,
              modelSelection: settings.textGenerationModelSelection,
            });
            return { branch };
          }),
        ),
        {
          "rpc.aggregate": "text-generation",
        },
      ),
    [WS_METHODS.atlassianListConnections]: (_input) =>
      observeRpcEffect(
        WS_METHODS.atlassianListConnections,
        ownerEffect(WS_METHODS.atlassianListConnections, atlassian.listConnections),
        { "rpc.aggregate": "atlassian" },
      ),
    [WS_METHODS.atlassianStartOAuth]: (input) =>
      observeRpcEffect(
        WS_METHODS.atlassianStartOAuth,
        ownerEffect(WS_METHODS.atlassianStartOAuth, atlassian.startOAuth(input)),
        { "rpc.aggregate": "atlassian" },
      ),
    [WS_METHODS.atlassianDisconnect]: (input) =>
      observeRpcEffect(
        WS_METHODS.atlassianDisconnect,
        ownerEffect(
          WS_METHODS.atlassianDisconnect,
          atlassian.disconnect(input).pipe(Effect.as({})),
        ),
        {
          "rpc.aggregate": "atlassian",
        },
      ),
    [WS_METHODS.atlassianRefresh]: (input) =>
      observeRpcEffect(
        WS_METHODS.atlassianRefresh,
        ownerEffect(WS_METHODS.atlassianRefresh, atlassian.refresh(input)),
        { "rpc.aggregate": "atlassian" },
      ),
    [WS_METHODS.atlassianListResources]: (input) =>
      observeRpcEffect(
        WS_METHODS.atlassianListResources,
        ownerEffect(WS_METHODS.atlassianListResources, atlassian.listResources(input)),
        { "rpc.aggregate": "atlassian" },
      ),
    [WS_METHODS.atlassianGetProjectLink]: (input) =>
      observeRpcEffect(
        WS_METHODS.atlassianGetProjectLink,
        ownerEffect(WS_METHODS.atlassianGetProjectLink, atlassian.getProjectLink(input)),
        { "rpc.aggregate": "atlassian" },
      ),
    [WS_METHODS.atlassianSaveProjectLink]: (input) =>
      observeRpcEffect(
        WS_METHODS.atlassianSaveProjectLink,
        ownerEffect(WS_METHODS.atlassianSaveProjectLink, atlassian.saveProjectLink(input)),
        { "rpc.aggregate": "atlassian" },
      ),
    [WS_METHODS.atlassianSaveManualBitbucketToken]: (input) =>
      observeRpcEffect(
        WS_METHODS.atlassianSaveManualBitbucketToken,
        ownerEffect(
          WS_METHODS.atlassianSaveManualBitbucketToken,
          atlassian.saveManualBitbucketToken(input),
        ),
        {
          "rpc.aggregate": "atlassian",
        },
      ),
    [WS_METHODS.atlassianSaveManualJiraToken]: (input) =>
      observeRpcEffect(
        WS_METHODS.atlassianSaveManualJiraToken,
        ownerEffect(WS_METHODS.atlassianSaveManualJiraToken, atlassian.saveManualJiraToken(input)),
        {
          "rpc.aggregate": "atlassian",
        },
      ),
    [WS_METHODS.workItemsListProjects]: (input) =>
      observeRpcEffect(WS_METHODS.workItemsListProjects, workItems.listProjects(input), {
        "rpc.aggregate": "work-items",
      }),
    [WS_METHODS.workItemsList]: (input) =>
      observeRpcEffect(WS_METHODS.workItemsList, workItems.list(input), {
        "rpc.aggregate": "work-items",
      }),
    [WS_METHODS.workItemsSearch]: (input) =>
      observeRpcEffect(WS_METHODS.workItemsSearch, workItems.search(input), {
        "rpc.aggregate": "work-items",
      }),
    [WS_METHODS.workItemsGet]: (input) =>
      observeRpcEffect(WS_METHODS.workItemsGet, workItems.get(input), {
        "rpc.aggregate": "work-items",
      }),
    [WS_METHODS.workItemsAddComment]: (input) =>
      observeRpcEffect(
        WS_METHODS.workItemsAddComment,
        ownerEffect(
          WS_METHODS.workItemsAddComment,
          workItems.addComment(input).pipe(Effect.tap(() => publishJiraIssue(ctx, input))),
        ),
        { "rpc.aggregate": "work-items" },
      ),
    [WS_METHODS.workItemsEditComment]: (input) =>
      observeRpcEffect(
        WS_METHODS.workItemsEditComment,
        ownerEffect(
          WS_METHODS.workItemsEditComment,
          workItems.editComment(input).pipe(Effect.tap(() => publishJiraIssue(ctx, input))),
        ),
        { "rpc.aggregate": "work-items" },
      ),
    [WS_METHODS.workItemsUpdate]: (input) =>
      observeRpcEffect(
        WS_METHODS.workItemsUpdate,
        ownerEffect(
          WS_METHODS.workItemsUpdate,
          workItems.update(input).pipe(Effect.tap(() => publishJiraIssue(ctx, input))),
        ),
        { "rpc.aggregate": "work-items" },
      ),
    [WS_METHODS.workItemsListTransitions]: (input) =>
      observeRpcEffect(WS_METHODS.workItemsListTransitions, workItems.listTransitions(input), {
        "rpc.aggregate": "work-items",
      }),
    [WS_METHODS.workItemsTransition]: (input) =>
      observeRpcEffect(
        WS_METHODS.workItemsTransition,
        ownerEffect(
          WS_METHODS.workItemsTransition,
          workItems.transition(input).pipe(Effect.tap(() => publishJiraIssue(ctx, input))),
        ),
        { "rpc.aggregate": "work-items" },
      ),
    [WS_METHODS.subscribeServerConfig]: (input) =>
      observeRpcStreamEffect(
        WS_METHODS.subscribeServerConfig,
        Effect.gen(function* () {
          const keybindingsUpdates = keybindings.streamChanges.pipe(
            Stream.map((event) => ({
              version: 1 as const,
              type: "keybindingsUpdated" as const,
              payload: {
                keybindings: event.keybindings,
                issues: event.issues,
              },
            })),
          );
          // A client in the background (hidden tab, phone about to suspend) is sent no provider
          // status (usage limits change often) until it returns, then the latest at once; a
          // delta is computed against what this stream last sent, so skipped lists are safe.
          const debouncedProviders = providerRegistry.streamChanges.pipe(
            Stream.debounce(Duration.millis(PROVIDER_STATUS_DEBOUNCE_MS)),
            holdLatestWhileBackground(ctx.connectionVisibility),
          );
          const settingsUpdates = serverSettings.streamChanges.pipe(
            Stream.map((settings) => redactServerSettingsForClient(settings)),
            Stream.map((settings) => ({
              version: 1 as const,
              type: "settingsUpdated" as const,
              payload: { settings },
            })),
          );

          const config = yield* loadServerConfig;
          // A settings change that leaves the client's settings as they were is not sent: the
          // stream compares each with the last it sent (starting with the snapshot's).
          let sentSettingsDigest = configSectionDigest("settings", config.settings);
          const changedSettingsUpdates = settingsUpdates.pipe(
            Stream.filter((event) => {
              const digest = configSectionDigest("settings", event.payload.settings);
              if (digest === sentSettingsDigest) return false;
              sentSettingsDigest = digest;
              return true;
            }),
          );
          // A client that takes deltas gets only what changed since this
          // stream's previous list (starting from the snapshot's), which spares
          // it the whole catalog-heavy list on every status change.
          const providerStatuses: Stream.Stream<ServerConfigStreamEvent> =
            input.providerStatuses === "delta"
              ? Stream.unwrap(
                  Effect.sync(() => {
                    const tracker = makeProviderStatusDeltaTracker(config.providers);
                    return debouncedProviders.pipe(
                      Stream.filterMap((providers) => {
                        const payload = tracker.next(providers);
                        return payload === null
                          ? Result.failVoid
                          : Result.succeed({
                              version: 1 as const,
                              type: "providerStatusesDelta" as const,
                              payload,
                            });
                      }),
                    );
                  }),
                )
              : debouncedProviders.pipe(
                  Stream.map((providers) => ({
                    version: 1 as const,
                    type: "providerStatuses" as const,
                    payload: { providers },
                  })),
                );
          const liveUpdates = Stream.merge(
            keybindingsUpdates,
            Stream.merge(
              Stream.merge(providerStatuses, changedSettingsUpdates),
              streamChatsConfigSnapshots(config.chats),
            ),
          );
          // Stale providers are probed only once the client has its snapshot
          // (pulled past the first element), so probe work never competes with
          // the config load the client is waiting for. The pass itself is owned
          // by the registry; this fiber only waits on it and ends with the
          // subscription.
          const liveUpdatesAfterRevalidation = Stream.unwrap(
            providerRegistry.revalidateStale.pipe(
              Effect.ignoreCause({ log: true }),
              Effect.forkScoped,
              Effect.as(liveUpdates),
            ),
          );

          // A client that names the catalogs and sections it holds gets them left out.
          const withCatalogs =
            input.knownProviderCatalogs === undefined
              ? { config }
              : omitKnownProviderCatalogs(config, input.knownProviderCatalogs);
          const snapshot: ServerConfigStreamEvent = {
            version: 1 as const,
            type: "snapshot" as const,
            ...withCatalogs,
            ...(input.knownConfigSections === undefined
              ? {}
              : omitKnownConfigSections(withCatalogs.config, input.knownConfigSections)),
          };
          return Stream.concat(Stream.make(snapshot), liveUpdatesAfterRevalidation);
        }),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.subscribeServerLifecycle]: (_input) =>
      observeRpcStreamEffect(
        WS_METHODS.subscribeServerLifecycle,
        Effect.gen(function* () {
          const snapshot = yield* lifecycleEvents.snapshot;
          const snapshotEvents = Array.from(snapshot.events).toSorted(
            (left, right) => left.sequence - right.sequence,
          );
          const liveEvents = lifecycleEvents.stream.pipe(
            Stream.filter((event) => event.sequence > snapshot.sequence),
          );
          return Stream.concat(Stream.fromIterable(snapshotEvents), liveEvents);
        }),
        { "rpc.aggregate": "server" },
      ),
    [WS_METHODS.subscribeAuthAccess]: (_input) =>
      observeRpcStreamEffect(
        WS_METHODS.subscribeAuthAccess,
        directOwnerStreamEffect(
          WS_METHODS.subscribeAuthAccess,
          Effect.gen(function* () {
            const initialSnapshot = yield* loadAuthAccessSnapshot();
            const revisionRef = yield* Ref.make(1);
            const accessChanges: Stream.Stream<
              BootstrapCredentialChange | SessionCredentialChange
            > = Stream.merge(bootstrapCredentials.streamChanges, sessions.streamChanges);

            const liveEvents: Stream.Stream<AuthAccessStreamEvent> = accessChanges.pipe(
              Stream.filter(isListedAuthAccessChange),
              Stream.mapEffect((change) =>
                Ref.updateAndGet(revisionRef, (revision) => revision + 1).pipe(
                  Effect.map((revision) =>
                    toAuthAccessStreamEvent(change, revision, currentSessionId),
                  ),
                ),
              ),
            );

            return Stream.concat(
              Stream.make({
                version: 1 as const,
                revision: 1,
                type: "snapshot" as const,
                payload: initialSnapshot,
              }),
              liveEvents,
            );
          }),
        ),
        { "rpc.aggregate": "auth" },
      ),
  });
};
