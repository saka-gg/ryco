/**
 * The node administration RPCs the settings, statistics and diagnostics pages
 * call: ACP registry agents, Codex reset credits, CLIProxyAPI hubs, opinionated
 * plugins, storage and database maintenance, workspace lifecycle, MCP servers,
 * diagnostics, statistics, usage, the daily recap and provider sign-in. Their
 * method names stay in `WS_METHODS` (`rpc.ts`).
 *
 * A group of its own so the app's boot never loads their schemas: the server
 * serves it with the rest (`WsApplicationRpcGroup`, `nodeRpc.ts`), and a client
 * builds this group's RPC client on the socket it already has with the first of
 * these calls (`lazyRpcGroup.ts` in `@ryco/client-runtime`).
 *
 * Exported as `@ryco/contracts/node-settings-rpc`.
 *
 * @module nodeSettingsRpc
 */
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import {
  AcpRegistryAuthInput,
  AcpRegistryAuthMethod,
  AcpRegistryAuthenticateInput,
  AcpRegistryAuthenticationResult,
  AcpRegistryInstallInput,
  AcpRegistryInstallation,
  AcpRegistryOperationError,
  AcpRegistrySearchInput,
  AcpRegistrySearchResult,
} from "./acpRegistry.ts";
import { AuthRpcError } from "./auth.ts";
import {
  CliProxyHubError,
  CliProxyReadHubsInput,
  CliProxyReadHubsResult,
  CliProxyTestHubInput,
  CliProxyTestHubResult,
} from "./cliProxy.ts";
import {
  CodexResetCreditAccount,
  CodexResetCreditError,
  CodexResetCreditInput,
  CodexResetCreditOutcome,
} from "./codexResetCredits.ts";
import { DailyRecapReadError, DailyRecapRequest, DailyRecapSnapshot } from "./dailyRecap.ts";
import {
  DiagnosticsError,
  DiagnosticsSignalProcessInput,
  DiagnosticsSignalProcessResult,
  DiagnosticsSnapshot,
} from "./diagnostics.ts";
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
import { ProviderInstanceId } from "./providerInstance.ts";
import {
  ProviderSignInError,
  ProviderSignInInput,
  ProviderSignInRespondInput,
  ProviderSignInState,
  ProviderSignInWireEvent,
} from "./providerSignIn.ts";
import {
  ResourceTelemetryHistory,
  ResourceTelemetryHistoryInput,
  ResourceTelemetrySnapshot,
} from "./resourceTelemetry.ts";
import { WS_METHODS } from "./rpc.ts";
import { ServerLocalDiagnosticsMetrics } from "./server.ts";
import { StatisticsRequest, StatisticsSnapshot } from "./statistics.ts";
import {
  DatabaseCompactionStatus,
  DatabaseCompactionStatusInput,
  StartDatabaseCompactionResult,
  StorageCleanupPreview,
  StorageCleanupResult,
  StorageError,
  StorageExecuteInput,
  StoragePreviewInput,
  StorageRemoveDatabaseBackupInput,
  StorageRemoveDatabaseBackupResult,
  StorageScanInput,
  StorageSnapshot,
} from "./storage.ts";
import { UsageReadError, UsageSummary, UsageSummaryRequest } from "./usage.ts";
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

export const WsServerGetDiagnosticsMetricsRpc = Rpc.make(WS_METHODS.serverGetDiagnosticsMetrics, {
  payload: Schema.Struct({}),
  success: ServerLocalDiagnosticsMetrics,
  error: AuthRpcError,
});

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

export const WsServerGetDailyRecapRpc = Rpc.make(WS_METHODS.serverGetDailyRecap, {
  payload: DailyRecapRequest,
  success: DailyRecapSnapshot,
  error: Schema.Union([DailyRecapReadError, AuthRpcError]),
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

export const WsServerGetDiagnosticsSnapshotRpc = Rpc.make(WS_METHODS.serverGetDiagnosticsSnapshot, {
  payload: Schema.Struct({}),
  success: DiagnosticsSnapshot,
  error: Schema.Union([DiagnosticsError, AuthRpcError]),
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

export const WsNodeSettingsRpcGroup = RpcGroup.make(
  WsServerGetDiagnosticsMetricsRpc,
  WsServerSearchAcpRegistryRpc,
  WsServerInstallAcpRegistryRpc,
  WsServerGetAcpRegistryAuthMethodsRpc,
  WsServerAuthenticateAcpRegistryRpc,
  WsServerReadCodexResetCreditsRpc,
  WsServerConsumeCodexResetCreditRpc,
  WsServerReadCliProxyHubsRpc,
  WsServerTestCliProxyHubRpc,
  WsServerGetDailyRecapRpc,
  WsProviderSignInSubscribeRpc,
  WsProviderSignInStartRpc,
  WsProviderSignInRespondRpc,
  WsServerGetDiagnosticsSnapshotRpc,
  WsServerGetResourceTelemetryHistoryRpc,
  WsServerRetryResourceTelemetryRpc,
  WsServerSignalDiagnosticProcessRpc,
  WsServerGetStatisticsRpc,
  WsServerGetUsageSummaryRpc,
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
  WsStorageScanRpc,
  WsStoragePreviewRpc,
  WsStorageExecuteRpc,
  WsStorageRemoveDatabaseBackupRpc,
  WsStorageDatabaseCompactionStatusRpc,
  WsStorageStartDatabaseCompactionRpc,
  WsLifecycleListWorkspacesRpc,
  WsLifecyclePreviewWorkspaceRpc,
  WsLifecycleApplyWorkspaceRpc,
  WsLifecycleSuggestionsRpc,
  WsLifecycleListTrashRpc,
  WsLifecycleDiskUsageRpc,
  WsLifecycleSummarizeChangesRpc,
);
