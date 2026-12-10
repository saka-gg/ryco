import { CodexResetCredits } from "./codexResetCredits.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ExecutionEnvironmentDescriptor } from "./environment.ts";
import { ServerAuthDescriptor } from "./auth.ts";
import { CliProxyQuotaWindow } from "./cliProxy.ts";
import {
  ForwardCompatibleUnion,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { KeybindingRule, KeybindingsConfig, ResolvedKeybindingsConfig } from "./keybindings.ts";
import { AvailableEditors } from "./editor.ts";
import { ModelCapabilities } from "./model.ts";
import { NodeBrowserCapability } from "./nodeBrowser.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import { SecretVariableResolution } from "./secretReference.ts";
import { ServerSettings } from "./settings.ts";
import { TerminalShells } from "./terminal.ts";

const KeybindingsMalformedConfigIssue = Schema.Struct({
  kind: Schema.Literal("keybindings.malformed-config"),
  message: TrimmedNonEmptyString,
});

const KeybindingsInvalidEntryIssue = Schema.Struct({
  kind: Schema.Literal("keybindings.invalid-entry"),
  message: TrimmedNonEmptyString,
  index: Schema.Number,
});

export const ServerConfigIssue = Schema.Union([
  KeybindingsMalformedConfigIssue,
  KeybindingsInvalidEntryIssue,
]);
export type ServerConfigIssue = typeof ServerConfigIssue.Type;

const ServerConfigIssues = Schema.Array(ServerConfigIssue);

export const ServerProviderState = Schema.Literals(["ready", "warning", "error", "disabled"]);
export type ServerProviderState = typeof ServerProviderState.Type;

export const ServerProviderAuthStatus = Schema.Literals([
  "authenticated",
  "unauthenticated",
  "unknown",
]);
export type ServerProviderAuthStatus = typeof ServerProviderAuthStatus.Type;

export const ServerProviderAuth = Schema.Struct({
  status: ServerProviderAuthStatus,
  type: Schema.optional(TrimmedNonEmptyString),
  label: Schema.optional(TrimmedNonEmptyString),
  email: Schema.optional(TrimmedNonEmptyString),
});
export type ServerProviderAuth = typeof ServerProviderAuth.Type;

export const ServerProviderModel = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  shortName: Schema.optional(TrimmedNonEmptyString),
  subProvider: Schema.optional(TrimmedNonEmptyString),
  // Alternate slugs (typed shortcuts, dated API ids) that resolve to `slug`.
  // Sourced from the model manifest for built-in models; absent on custom ones.
  aliases: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  // Model's max context window in tokens when the driver's inventory
  // reports one (OpenCode today). Absent means unknown — consumers must
  // fall back to their existing estimate, not treat it as zero.
  maxContextTokens: Schema.optional(PositiveInt),
  isDefault: Schema.optional(Schema.Boolean),
  isLegacy: Schema.optional(Schema.Boolean),
  isCustom: Schema.Boolean,
  capabilities: Schema.NullOr(ModelCapabilities),
  // The provider CLI's own report; absent means unknown, false means the CLI says the model
  // cannot run the `auto` runtime mode.
  supportsAutoMode: Schema.optional(Schema.Boolean),
});
export type ServerProviderModel = typeof ServerProviderModel.Type;

/** A current catalog model this instance's CLI is too old to run. It is never also listed in `models`. */
export const ServerProviderUpdateRequiredModel = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  minVersion: TrimmedNonEmptyString,
});
export type ServerProviderUpdateRequiredModel = typeof ServerProviderUpdateRequiredModel.Type;

export const ServerProviderSlashCommandInput = Schema.Struct({
  hint: TrimmedNonEmptyString,
});
export type ServerProviderSlashCommandInput = typeof ServerProviderSlashCommandInput.Type;

export const ServerProviderSlashCommand = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optional(TrimmedNonEmptyString),
  input: Schema.optional(ServerProviderSlashCommandInput),
});
export type ServerProviderSlashCommand = typeof ServerProviderSlashCommand.Type;

export const ServerProviderSkill = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optional(TrimmedNonEmptyString),
  path: TrimmedNonEmptyString,
  scope: Schema.optional(TrimmedNonEmptyString),
  enabled: Schema.Boolean,
  displayName: Schema.optional(TrimmedNonEmptyString),
  shortDescription: Schema.optional(TrimmedNonEmptyString),
});
export type ServerProviderSkill = typeof ServerProviderSkill.Type;

/** See `ProviderProjectCommandsInput`. Empty when the instance cannot list per directory. */
export const ProviderProjectCommands = Schema.Struct({
  skills: Schema.Array(ServerProviderSkill),
  slashCommands: Schema.Array(ServerProviderSlashCommand),
});
export type ProviderProjectCommands = typeof ProviderProjectCommands.Type;

/**
 * Availability of a configured provider instance from the runtime's POV.
 *
 *  - `available` — the build ships this driver and an instance is wired
 *    up. Default for legacy snapshots produced from the closed
 *    `ServerSettings.providers` map.
 *  - `unavailable` — the user's `ServerSettings.providerInstances` (or a
 *    persisted thread / session binding) references a driver this build
 *    doesn't ship. Common after rolling back from a fork or PR branch
 *    that introduced a new driver. The snapshot is preserved so the UI
 *    can render "missing driver" affordances and so the data round-trips
 *    when the user moves back to the fork.
 *
 * Snapshots with `availability: "unavailable"` MUST set
 * `installed: false` and `enabled: false`; the runtime refuses turn
 * starts against them with a structured error.
 */
export const ServerProviderAvailability = Schema.Literals(["available", "unavailable"]);
export type ServerProviderAvailability = typeof ServerProviderAvailability.Type;

export const ServerProviderContinuation = Schema.Struct({
  groupKey: TrimmedNonEmptyString,
});
export type ServerProviderContinuation = typeof ServerProviderContinuation.Type;

/**
 * Live rate-limit window for a provider account. Mirrors the
 * `RateLimitWindow` shape the Codex app-server returns from
 * `account/rateLimits/read`, normalized to the contract's "absent vs
 * present" convention (no `null` over the wire).
 *
 * Numeric ranges intentionally aren't constrained here — server probes
 * forward whatever the upstream protocol returns and consumers clamp at
 * the presentation layer.
 */
export const ServerProviderRateLimitWindow = Schema.Struct({
  usedPercent: Schema.Number,
  resetsAt: Schema.optional(Schema.Number),
  windowDurationMins: Schema.optional(Schema.Number),
});
export type ServerProviderRateLimitWindow = typeof ServerProviderRateLimitWindow.Type;

export const ServerProviderRateLimitCredits = Schema.Struct({
  hasCredits: Schema.Boolean,
  unlimited: Schema.Boolean,
  balance: Schema.optional(TrimmedNonEmptyString),
});
export type ServerProviderRateLimitCredits = typeof ServerProviderRateLimitCredits.Type;

/**
 * Account-scoped rate-limit snapshot attached to a provider. Populated by the
 * drivers that can surface usage limits (Codex, Claude, OpenCode Go and Grok);
 * each instance yields one snapshot since accounts differ per instance.
 * Other drivers leave it absent. The primary/secondary/tertiary slots hold
 * the account-wide windows older clients render; `windows` lists every
 * window, model-scoped ones included.
 */
export const ServerProviderRateLimits = Schema.Struct({
  limitId: Schema.optional(TrimmedNonEmptyString),
  limitName: Schema.optional(TrimmedNonEmptyString),
  planType: Schema.optional(TrimmedNonEmptyString),
  primary: Schema.optional(ServerProviderRateLimitWindow),
  secondary: Schema.optional(ServerProviderRateLimitWindow),
  // Third window for providers with three usage caps (OpenCode Go monthly).
  tertiary: Schema.optional(ServerProviderRateLimitWindow),
  credits: Schema.optional(ServerProviderRateLimitCredits),
  resetCredits: Schema.optional(CodexResetCredits),
  rateLimitReachedType: Schema.optional(TrimmedNonEmptyString),
  // Every window the provider reported, the legacy slots included. When present, clients render
  // this list instead of primary/secondary/tertiary; servers still fill the slots for older clients.
  windows: Schema.optionalKey(Schema.Array(CliProxyQuotaWindow)),
  // When these numbers were read from the provider. Absent: same as ServerProvider.checkedAt.
  observedAt: Schema.optionalKey(IsoDateTime),
  // The last read failed or was throttled; these are the last good numbers, as of observedAt.
  stale: Schema.optionalKey(Schema.Boolean),
  // Why, as free text ("rateLimited", "unreachable"). Free text keeps old clients decoding.
  staleReason: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ServerProviderRateLimits = typeof ServerProviderRateLimits.Type;

/**
 * How a provider version fits this Ryco release, per the server's compatibility policy
 * (code-owned floors + bundled defaults + remote model manifest).
 * FROZEN: mobile/desktop clients ship separately and decode whole provider lists with this
 * schema, so an unknown literal would fail the entire `ServerProvider` list. Never add a member —
 * put new meanings in a new optional field.
 */
export const ServerProviderCompatibilityStatus = Schema.Literals([
  "unknown",
  "supported",
  "graceful",
  "unsupported",
  "broken",
]);
export type ServerProviderCompatibilityStatus = typeof ServerProviderCompatibilityStatus.Type;

export const ServerProviderCompatibilityAdvisory = Schema.Struct({
  /** Rating of `ServerProvider.version`. */
  status: ServerProviderCompatibilityStatus,
  /** Rating of `versionAdvisory.latestVersion`; absent when no latest version is known. */
  latestVersionStatus: Schema.optionalKey(ServerProviderCompatibilityStatus),
  message: Schema.NullOr(TrimmedNonEmptyString),
});
export type ServerProviderCompatibilityAdvisory = typeof ServerProviderCompatibilityAdvisory.Type;

export const ServerProviderVersionAdvisoryStatus = Schema.Literals([
  "unknown",
  "current",
  "behind_latest",
]);
export type ServerProviderVersionAdvisoryStatus = typeof ServerProviderVersionAdvisoryStatus.Type;

export const ServerProviderVersionAdvisory = Schema.Struct({
  status: ServerProviderVersionAdvisoryStatus,
  currentVersion: Schema.NullOr(TrimmedNonEmptyString),
  latestVersion: Schema.NullOr(TrimmedNonEmptyString),
  updateCommand: Schema.NullOr(TrimmedNonEmptyString),
  canUpdate: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  checkedAt: Schema.NullOr(IsoDateTime),
  message: Schema.NullOr(TrimmedNonEmptyString),
});
export type ServerProviderVersionAdvisory = typeof ServerProviderVersionAdvisory.Type;

export const ServerProviderUpdateStatus = Schema.Literals([
  "idle",
  "queued",
  "running",
  "succeeded",
  "failed",
  "unchanged",
]);
export type ServerProviderUpdateStatus = typeof ServerProviderUpdateStatus.Type;

export const ServerProviderUpdateState = Schema.Struct({
  status: ServerProviderUpdateStatus,
  startedAt: Schema.NullOr(IsoDateTime),
  finishedAt: Schema.NullOr(IsoDateTime),
  message: Schema.NullOr(TrimmedNonEmptyString),
  output: Schema.NullOr(Schema.String.check(Schema.isMaxLength(10_000))),
});
export type ServerProviderUpdateState = typeof ServerProviderUpdateState.Type;

/** Negotiated or observed ACP features; absent for providers without ACP metadata. */
export const AcpProviderCapabilities = Schema.Struct({
  resumeSession: Schema.Boolean,
  loadSession: Schema.Boolean,
  models: Schema.Boolean,
  commands: Schema.Boolean,
  usage: Schema.Boolean,
  terminal: Schema.Boolean,
  promptImages: Schema.Boolean,
  promptAudio: Schema.Boolean,
});
export type AcpProviderCapabilities = typeof AcpProviderCapabilities.Type;

export const ServerProvider = Schema.Struct({
  acpCapabilities: Schema.optionalKey(AcpProviderCapabilities),
  // Routing key for the configured instance this snapshot represents. This
  // is the only stable identity consumers may use for provider routing.
  instanceId: ProviderInstanceId,
  // Open driver kind slug that selects the implementation handling this
  // instance. It is metadata/capability context, not a routing key.
  driver: ProviderDriverKind,
  displayName: Schema.optional(TrimmedNonEmptyString),
  accentColor: Schema.optional(TrimmedNonEmptyString),
  badgeLabel: Schema.optional(TrimmedNonEmptyString),
  continuation: Schema.optional(ServerProviderContinuation),
  showInteractionModeToggle: Schema.optional(Schema.Boolean),
  // Whether the driver can honor the "ask" interaction mode with a
  // read-only turn. Absent means unsupported; the UI renders the ask
  // option disabled with an explanation.
  supportsAskMode: Schema.optional(Schema.Boolean),
  supportsTurnSteering: Schema.optional(Schema.Boolean),
  /**
   * How a steer reaches a running turn when `supportsTurnSteering` is not set. Known value:
   * "interrupt-restart" (the node stops the turn and sends the message next). A plain string,
   * so a value an older client does not know reads as no steering instead of failing the decode.
   */
  turnSteeringMode: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(32))),
  // Whether a checkpoint revert can make this provider forget turns. Stamped by
  // the server from the adapter capability; absent means an older server (unknown).
  supportsConversationRollback: Schema.optional(Schema.Boolean),
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  version: Schema.NullOr(TrimmedNonEmptyString),
  status: ServerProviderState,
  auth: ServerProviderAuth,
  checkedAt: IsoDateTime,
  message: Schema.optional(TrimmedNonEmptyString),
  // Optional for back-compat: every legacy producer omits this field and
  // an absent value is interpreted as `"available"` by consumers (see
  // `isProviderAvailable`). New `ProviderInstanceRegistry` outputs set it
  // explicitly so the UI can render unavailable shadows from
  // `ServerSettings.providerInstances`.
  availability: Schema.optional(ServerProviderAvailability),
  // Human-readable reason populated when `availability === "unavailable"`.
  // Surfaces in the UI alongside the missing-driver affordance.
  unavailableReason: Schema.optional(TrimmedNonEmptyString),
  // Set while the instance waits for a secret reference in its environment, or after one did
  // not resolve (docs/secret-references.md). Older clients drop the unknown key on decode.
  secretResolution: Schema.optionalKey(SecretVariableResolution),
  models: Schema.Array(ServerProviderModel),
  // Sorted by `minVersion` ascending, so the last entry names the update that unlocks them all.
  // Absent when there are none; older clients drop the unknown key on decode.
  updateRequiredModels: Schema.optionalKey(Schema.Array(ServerProviderUpdateRequiredModel)),
  slashCommands: Schema.Array(ServerProviderSlashCommand).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  skills: Schema.Array(ServerProviderSkill).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  // Optional and provider-driven. Populated only when the driver knows
  // how to surface usage limits (Codex, Claude, OpenCode Go and Grok today).
  // Consumers must treat an absent value as "no live data", not "no
  // limits configured". Its `observedAt` may be newer than `checkedAt`:
  // usage is re-read without a full probe.
  rateLimits: Schema.optional(ServerProviderRateLimits),
  versionAdvisory: Schema.optionalKey(ServerProviderVersionAdvisory),
  // Server-computed on every registry upsert; older clients drop the unknown key on decode.
  compatibilityAdvisory: Schema.optionalKey(ServerProviderCompatibilityAdvisory),
  updateState: Schema.optionalKey(ServerProviderUpdateState),
});
export type ServerProvider = typeof ServerProvider.Type;

export const ServerProviders = Schema.Array(ServerProvider);
export type ServerProviders = typeof ServerProviders.Type;

/**
 * Treat the optional `availability` as "available" when absent. This is
 * the rule legacy producers (which omit the field) and new producers
 * (which set it explicitly) agree on so consumers never have to thread
 * `?? "available"` defaults through their code paths.
 */
export const isProviderAvailable = (snapshot: ServerProvider): boolean =>
  snapshot.availability !== "unavailable";

export const ServerLocalDiagnosticsMetrics = Schema.Struct({
  turnQuiescenceAvgMs: Schema.NullOr(Schema.Number),
  checkpointDurationP95Ms: Schema.NullOr(Schema.Number),
  wsReconnectCount: NonNegativeInt,
  windowSampleCounts: Schema.Struct({
    turnQuiescence: NonNegativeInt,
    checkpointDuration: NonNegativeInt,
  }),
  capturedAt: IsoDateTime,
});
export type ServerLocalDiagnosticsMetrics = typeof ServerLocalDiagnosticsMetrics.Type;

export const ServerObservability = Schema.Struct({
  logsDirectoryPath: TrimmedNonEmptyString,
  localTracingEnabled: Schema.Boolean,
  otlpTracesUrl: Schema.optional(TrimmedNonEmptyString),
  otlpTracesEnabled: Schema.Boolean,
  /**
   * Whether this server wants browser spans: it forwards them to an OTLP
   * collector or was started with browser tracing on. Absent from older
   * servers, whose clients then send none.
   */
  browserTracesEnabled: Schema.optional(Schema.Boolean),
  otlpMetricsUrl: Schema.optional(TrimmedNonEmptyString),
  otlpMetricsEnabled: Schema.Boolean,
  localMetrics: Schema.optional(ServerLocalDiagnosticsMetrics),
});
export type ServerObservability = typeof ServerObservability.Type;

/**
 * Why "No project" chats are off on this node:
 * - `inside-git-repository`: the chats root lies in a Git working tree, so every chat would show
 *   the parent repository's branch and diff.
 * - `root-unavailable`: the chats root cannot be resolved or created.
 * - `restricted`: the workspace access policy does not allow the chats root.
 */
export const ServerChatsUnavailableReason = Schema.Literals([
  "inside-git-repository",
  "root-unavailable",
  "restricted",
]);
export type ServerChatsUnavailableReason = typeof ServerChatsUnavailableReason.Type;

/** Absent from nodes without chat support; clients then hide every "No project" entry point. */
export const ServerChatsCapability = Schema.Struct({
  available: Schema.Boolean,
  /** Resolved chats root (symlinks resolved), present when it could be determined. */
  root: Schema.optionalKey(TrimmedNonEmptyString),
  unavailableReason: Schema.optionalKey(ServerChatsUnavailableReason),
});
export type ServerChatsCapability = typeof ServerChatsCapability.Type;

/**
 * Absent from nodes without server-side pull request watches; clients then hide every watch
 * control (the Auto-fix CI switch, the watch status line).
 */
export const ServerPullRequestWatchCapability = Schema.Struct({
  available: Schema.Boolean,
});
export type ServerPullRequestWatchCapability = typeof ServerPullRequestWatchCapability.Type;

/**
 * The node's last event-loop stall of five seconds or more within the last five minutes: the
 * likely reason its clients just lost it. Time it froze, for how long, and how loaded the machine
 * was (`loadAverage1m` is absent on Windows). Absent when there was none, and on older nodes.
 */
export const ServerEventLoopStall = Schema.Struct({
  startedAt: IsoDateTime,
  durationMs: NonNegativeInt,
  loadAverage1m: Schema.optionalKey(Schema.Number),
  cpuCount: Schema.optionalKey(PositiveInt),
});
export type ServerEventLoopStall = typeof ServerEventLoopStall.Type;

export const ServerConfig = Schema.Struct({
  usageContractVersion: Schema.optional(NonNegativeInt),
  lastEventLoopStall: Schema.optionalKey(ServerEventLoopStall),
  environment: ExecutionEnvironmentDescriptor,
  auth: ServerAuthDescriptor,
  cwd: TrimmedNonEmptyString,
  workspaceAccessRoot: Schema.optional(TrimmedNonEmptyString),
  chats: Schema.optionalKey(ServerChatsCapability),
  /**
   * The node takes automations without a project (`AGENT_CONTROL_CHATS_AUTOMATION_PROJECT_ID`)
   * while it offers chats; absent on older nodes.
   */
  chatAutomations: Schema.optionalKey(Schema.Literal(true)),
  pullRequestWatch: Schema.optionalKey(ServerPullRequestWatchCapability),
  /** Node browser tabs (`@ryco/contracts/node-browser`); absent on older nodes. */
  nodeBrowser: Schema.optionalKey(NodeBrowserCapability),
  /**
   * The node serves the preview tunnel (`@ryco/shared/previewTunnel`); absent on older nodes.
   * Whether it forwards right now is `settings.previewPortForwarding`.
   */
  previewTunnel: Schema.optionalKey(Schema.Literal(true)),
  keybindingsConfigPath: TrimmedNonEmptyString,
  keybindings: ResolvedKeybindingsConfig,
  issues: ServerConfigIssues,
  providers: ServerProviders,
  availableEditors: AvailableEditors,
  /** The shells terminals can start in; absent where the node offers no choice, and on older nodes. */
  terminalShells: Schema.optionalKey(TerminalShells),
  observability: ServerObservability,
  settings: ServerSettings,
});
export type ServerConfig = typeof ServerConfig.Type;

export const ServerUpsertKeybindingInput = KeybindingRule;
export type ServerUpsertKeybindingInput = typeof ServerUpsertKeybindingInput.Type;

export const ServerUpsertKeybindingResult = Schema.Struct({
  keybindings: ResolvedKeybindingsConfig,
  issues: ServerConfigIssues,
});
export type ServerUpsertKeybindingResult = typeof ServerUpsertKeybindingResult.Type;

export const KeybindingsReplaceCustomInput = Schema.Struct({
  rules: KeybindingsConfig,
});
export type KeybindingsReplaceCustomInput = typeof KeybindingsReplaceCustomInput.Type;

export const KeybindingsReplaceCustomResult = Schema.Struct({
  keybindings: ResolvedKeybindingsConfig,
  issues: ServerConfigIssues,
});
export type KeybindingsReplaceCustomResult = typeof KeybindingsReplaceCustomResult.Type;

export const ServerConfigUpdatedPayload = /* @__PURE__ */ Schema.Struct({
  issues: ServerConfigIssues,
  providers: ServerProviders,
  settings: Schema.optional(ServerSettings),
});
export type ServerConfigUpdatedPayload = typeof ServerConfigUpdatedPayload.Type;

export const ServerConfigKeybindingsUpdatedPayload = Schema.Struct({
  keybindings: ResolvedKeybindingsConfig,
  issues: ServerConfigIssues,
});
export type ServerConfigKeybindingsUpdatedPayload =
  typeof ServerConfigKeybindingsUpdatedPayload.Type;

export const ServerConfigProviderStatusesPayload = Schema.Struct({
  providers: ServerProviders,
});
export type ServerConfigProviderStatusesPayload = typeof ServerConfigProviderStatusesPayload.Type;

/**
 * A provider's status in a `providerStatusesDelta`. A catalog (`models`,
 * `skills`, `slashCommands`) is present only when it changed since the stream
 * last sent this instance; absent, the client keeps the one it has.
 */
export const ServerProviderStatusUpdate = Schema.Struct({
  ...ServerProvider.fields,
  models: Schema.optionalKey(Schema.Array(ServerProviderModel)),
  slashCommands: Schema.optionalKey(Schema.Array(ServerProviderSlashCommand)),
  skills: Schema.optionalKey(Schema.Array(ServerProviderSkill)),
});
export type ServerProviderStatusUpdate = typeof ServerProviderStatusUpdate.Type;

export const ServerConfigProviderStatusesDeltaPayload = Schema.Struct({
  /** Every provider instance, in order; an instance no longer listed was removed. */
  instanceIds: Schema.Array(ProviderInstanceId),
  /** The instances that changed since this stream last sent them. */
  providers: Schema.Array(ServerProviderStatusUpdate),
});
export type ServerConfigProviderStatusesDeltaPayload =
  typeof ServerConfigProviderStatusesDeltaPayload.Type;

export const ServerConfigSettingsUpdatedPayload = Schema.Struct({
  settings: ServerSettings,
});
export type ServerConfigSettingsUpdatedPayload = typeof ServerConfigSettingsUpdatedPayload.Type;

/** Identifies one provider's catalogs (models, skills, slash commands) by content. */
export const ServerProviderCatalogDigest = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type ServerProviderCatalogDigest = typeof ServerProviderCatalogDigest.Type;

/**
 * Catalog bookkeeping of a snapshot sent to a client that named the catalogs
 * it holds (`knownProviderCatalogs`). Each provider's catalog digest, and the
 * instances whose catalogs were left out (sent empty) because the client
 * already holds them under that digest.
 */
export const ServerConfigProviderCatalogs = Schema.Struct({
  digests: Schema.Record(ProviderInstanceId, ServerProviderCatalogDigest),
  omitted: Schema.Array(ProviderInstanceId),
});
export type ServerConfigProviderCatalogs = typeof ServerConfigProviderCatalogs.Type;

/**
 * The parts of a config snapshot a client can hold by digest besides provider catalogs: they
 * rarely change between a client's reconnects.
 */
export const ServerConfigSectionName = Schema.Literals(["settings", "keybindings"]);
export type ServerConfigSectionName = typeof ServerConfigSectionName.Type;

/**
 * Section bookkeeping of a snapshot sent to a client that named the sections it holds
 * (`knownConfigSections`): each section's digest, and the sections left out because the client
 * holds them under that digest. A left-out section is sent as a placeholder (default settings,
 * no keybindings) the client must replace before using the snapshot.
 */
export const ServerConfigSections = Schema.Struct({
  digests: Schema.Struct({
    settings: ServerProviderCatalogDigest,
    keybindings: ServerProviderCatalogDigest,
  }),
  omitted: Schema.Array(ServerConfigSectionName),
});
export type ServerConfigSections = typeof ServerConfigSections.Type;

export const ServerConfigStreamSnapshotEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("snapshot"),
  config: ServerConfig,
  /** Only for a client that sent `knownProviderCatalogs`; older servers never send it. */
  providerCatalogs: Schema.optionalKey(ServerConfigProviderCatalogs),
  /** Only for a client that sent `knownConfigSections`; older servers never send it. */
  configSections: Schema.optionalKey(ServerConfigSections),
});
export type ServerConfigStreamSnapshotEvent = typeof ServerConfigStreamSnapshotEvent.Type;

export const ServerConfigStreamKeybindingsUpdatedEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("keybindingsUpdated"),
  payload: ServerConfigKeybindingsUpdatedPayload,
});
export type ServerConfigStreamKeybindingsUpdatedEvent =
  typeof ServerConfigStreamKeybindingsUpdatedEvent.Type;

export const ServerConfigStreamProviderStatusesEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("providerStatuses"),
  payload: ServerConfigProviderStatusesPayload,
});
export type ServerConfigStreamProviderStatusesEvent =
  typeof ServerConfigStreamProviderStatusesEvent.Type;

/**
 * The provider list changed: what changed since this stream's previous provider
 * list (its snapshot or its last update). Only sent to a client that asked for
 * it (`providerStatuses: "delta"`); others receive the whole list as
 * `providerStatuses`.
 */
export const ServerConfigStreamProviderStatusesDeltaEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("providerStatusesDelta"),
  payload: ServerConfigProviderStatusesDeltaPayload,
});
export type ServerConfigStreamProviderStatusesDeltaEvent =
  typeof ServerConfigStreamProviderStatusesDeltaEvent.Type;

export const ServerConfigStreamSettingsUpdatedEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("settingsUpdated"),
  payload: ServerConfigSettingsUpdatedPayload,
});
export type ServerConfigStreamSettingsUpdatedEvent =
  typeof ServerConfigStreamSettingsUpdatedEvent.Type;

export const ServerConfigStreamEvent = Schema.Union([
  ServerConfigStreamSnapshotEvent,
  ServerConfigStreamKeybindingsUpdatedEvent,
  ServerConfigStreamProviderStatusesEvent,
  ServerConfigStreamSettingsUpdatedEvent,
  ServerConfigStreamProviderStatusesDeltaEvent,
]);
export type ServerConfigStreamEvent = typeof ServerConfigStreamEvent.Type;

/**
 * A config stream event as a client decodes it: an event type a newer node
 * adds decodes to an `UnknownUnionMember` the client skips, instead of ending
 * the config stream.
 */
export const ServerConfigStreamWireEvent = ForwardCompatibleUnion(
  ServerConfigStreamEvent.members,
  "type",
);
export type ServerConfigStreamWireEvent = typeof ServerConfigStreamWireEvent.Type;

export const ServerSubscribeConfigInput = Schema.Struct({
  /**
   * `"delta"` asks for provider changes as `providerStatusesDelta` (changed
   * instances only, unchanged catalogs left out) instead of the whole list on
   * every change. Older servers ignore the field and keep sending the list.
   */
  providerStatuses: Schema.optional(Schema.Literal("delta")),
  /**
   * Catalog digests the client already holds. The snapshot then leaves out
   * (sends empty) every provider catalog with one of these digests and says
   * which in `providerCatalogs`. Older servers ignore the field.
   */
  knownProviderCatalogs: Schema.optional(
    Schema.Array(ServerProviderCatalogDigest).check(Schema.isMaxLength(64)),
  ),
  /**
   * Digests of config sections (`ServerConfigSectionName`) the client already holds, possibly
   * none: the snapshot then leaves those sections out and names every section's digest in
   * `configSections`. Older servers ignore the field.
   */
  knownConfigSections: Schema.optional(
    Schema.Array(ServerProviderCatalogDigest).check(Schema.isMaxLength(8)),
  ),
});
export type ServerSubscribeConfigInput = typeof ServerSubscribeConfigInput.Type;

export const ServerLifecycleReadyPayload = Schema.Struct({
  at: IsoDateTime,
  environment: ExecutionEnvironmentDescriptor,
});
export type ServerLifecycleReadyPayload = typeof ServerLifecycleReadyPayload.Type;

export const ServerLifecycleWelcomePayload = Schema.Struct({
  environment: ExecutionEnvironmentDescriptor,
  cwd: TrimmedNonEmptyString,
  projectName: TrimmedNonEmptyString,
  bootstrapProjectId: Schema.optional(ProjectId),
  bootstrapThreadId: Schema.optional(ThreadId),
});
export type ServerLifecycleWelcomePayload = typeof ServerLifecycleWelcomePayload.Type;

export const ServerLifecycleStreamWelcomeEvent = Schema.Struct({
  version: Schema.Literal(1),
  sequence: NonNegativeInt,
  type: Schema.Literal("welcome"),
  payload: ServerLifecycleWelcomePayload,
});
export type ServerLifecycleStreamWelcomeEvent = typeof ServerLifecycleStreamWelcomeEvent.Type;

export const ServerLifecycleStreamReadyEvent = Schema.Struct({
  version: Schema.Literal(1),
  sequence: NonNegativeInt,
  type: Schema.Literal("ready"),
  payload: ServerLifecycleReadyPayload,
});
export type ServerLifecycleStreamReadyEvent = typeof ServerLifecycleStreamReadyEvent.Type;

export const ServerLifecycleStreamEvent = Schema.Union([
  ServerLifecycleStreamWelcomeEvent,
  ServerLifecycleStreamReadyEvent,
]);
export type ServerLifecycleStreamEvent = typeof ServerLifecycleStreamEvent.Type;

export const ServerProviderUpdatedPayload = Schema.Struct({
  providers: ServerProviders,
});
export type ServerProviderUpdatedPayload = typeof ServerProviderUpdatedPayload.Type;

export const ServerProviderUpdateInput = Schema.Struct({
  provider: ProviderDriverKind,
  instanceId: Schema.optionalKey(ProviderInstanceId),
});
export type ServerProviderUpdateInput = typeof ServerProviderUpdateInput.Type;

export class ServerProviderUpdateError extends Schema.TaggedError<ServerProviderUpdateError>()(
  "ServerProviderUpdateError",
  {
    provider: ProviderDriverKind,
    reason: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Provider update failed for ${this.provider}: ${this.reason}`;
  }
}
