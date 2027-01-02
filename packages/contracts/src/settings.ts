import { NodeRouteOrder } from "./nodeRoutes.ts";
import {
  DEFAULT_STORAGE_RETENTION_POLICY,
  StorageRetentionPolicy,
  StorageRetentionPolicyInput,
} from "./storage.ts";
import { CliProxyHubConfigInput, CliProxyHubId, CliProxyHubs } from "./cliProxy.ts";
import {
  DEFAULT_LIFECYCLE_SUGGESTION_POLICY,
  LifecycleSuggestionPolicy,
  LifecycleSuggestionPolicyInput,
} from "./workspaceLifecycle.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Struct from "effect/Struct";
import {
  EnvironmentId,
  PositiveInt,
  TrimmedNonEmptyString,
  TrimmedString,
  rejectExcessProperties,
} from "./baseSchemas.ts";
import { DEVICE_SSH_HOST_LIMIT, DeviceSshHost } from "./device.ts";
import { EditorId } from "./editor.ts";
import {
  DEFAULT_DICTATION_SOURCE,
  DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL,
  DictationSource,
  ReadAloudRate,
  VoiceCloudModelId,
} from "./voice.ts";
import { EnvironmentMachineKind, EnvironmentMachineHint } from "./environment.ts";
import { HubAppApprovals, HubAppCommands } from "./hubAppPrimitives.ts";
import {
  DEFAULT_GIT_TEXT_GENERATION_MODEL,
  DEFAULT_GIT_TEXT_GENERATION_OPTIONS,
  ProviderOptionSelections,
} from "./model.ts";
import { AgentTokenMode, DEFAULT_AGENT_TOKEN_MODE, ModelSelection } from "./orchestration.ts";
import { ProviderInstanceConfig, ProviderInstanceId } from "./providerInstance.ts";
import { RuntimeMode } from "./runtimeMode.ts";
import {
  AgentMcpServerConfig,
  AgentMcpServerName,
  AgentMcpServers,
  AgentToolOverrides,
  DisabledSkills,
} from "./agentTools.ts";
import {
  DEFAULT_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  SIDEBAR_AUTO_SETTLE_DAY_OPTIONS,
  SidebarAutoSettleAfterDays,
} from "./threadAutoSettlement.ts";
import { DEFAULT_TEMPORARY_THREAD_RULE, TemporaryThreadRule } from "./temporaryThread.ts";

// ── Client Settings (local-only) ───────────────────────────────

export const TimestampFormat = Schema.Literals(["locale", "12-hour", "24-hour"]);
export type TimestampFormat = typeof TimestampFormat.Type;
export const DEFAULT_TIMESTAMP_FORMAT: TimestampFormat = "locale";

/**
 * The interface language: `"system"` follows the system's languages, anything else is a BCP 47
 * tag the client matches against the languages it ships (`@ryco/client-runtime/i18n`). An open
 * string, so a newer build's language or a downgrade decodes unchanged and falls back to the
 * system's.
 */
export const UiLanguage = Schema.String.check(Schema.isMaxLength(64));
export type UiLanguage = typeof UiLanguage.Type;
export const DEFAULT_UI_LANGUAGE: UiLanguage = "system";

export const SidebarProjectSortOrder = Schema.Literals(["updated_at", "created_at", "manual"]);
export type SidebarProjectSortOrder = typeof SidebarProjectSortOrder.Type;
export const DEFAULT_SIDEBAR_PROJECT_SORT_ORDER: SidebarProjectSortOrder = "updated_at";

export const SidebarThreadSortOrder = Schema.Literals(["updated_at", "created_at"]);
export type SidebarThreadSortOrder = typeof SidebarThreadSortOrder.Type;
export const DEFAULT_SIDEBAR_THREAD_SORT_ORDER: SidebarThreadSortOrder = "updated_at";

export {
  DEFAULT_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  SIDEBAR_AUTO_SETTLE_DAY_OPTIONS,
  SidebarAutoSettleAfterDays,
};

/**
 * How long a chat without a project stays idle before its folder is removed while still empty.
 * Null keeps empty chat folders. The folder comes back whenever the chat needs it again.
 */
export const CHAT_FOLDER_CLEANUP_DAY_OPTIONS = [1, 3, 7, 14, 30] as const;
export const ChatFolderCleanupAfterDays = Schema.NullOr(
  Schema.Literals(CHAT_FOLDER_CLEANUP_DAY_OPTIONS),
);
export type ChatFolderCleanupAfterDays = typeof ChatFolderCleanupAfterDays.Type;
export const DEFAULT_CHAT_FOLDER_CLEANUP_AFTER_DAYS: ChatFolderCleanupAfterDays = 3;

export const SidebarProjectGroupingMode = Schema.Literals([
  "repository",
  "repository_path",
  "separate",
]);
export type SidebarProjectGroupingMode = typeof SidebarProjectGroupingMode.Type;
export const DEFAULT_SIDEBAR_PROJECT_GROUPING_MODE: SidebarProjectGroupingMode = "repository";

export const GitStatusPollIntervalMs = Schema.Literals([0, 10_000, 30_000, 60_000, 300_000]);
export type GitStatusPollIntervalMs = typeof GitStatusPollIntervalMs.Type;
export const DEFAULT_GIT_STATUS_POLL_INTERVAL_MS: GitStatusPollIntervalMs = 0;

export const SourceControlRefreshMode = Schema.Literals(["automatic", "reduced", "manual"]);
export type SourceControlRefreshMode = typeof SourceControlRefreshMode.Type;
export const DEFAULT_SOURCE_CONTROL_REFRESH_MODE: SourceControlRefreshMode = "automatic";

/**
 * What Enter does with a message sent while a turn runs: `queue` waits for the turn to finish,
 * `steer` adds it to the running turn when the provider supports steering. Mod+Enter does the
 * opposite, or Mod+Shift+Enter when the Send shortcut uses Mod+Enter (`SendShortcut`).
 */
export const FollowUpBehavior = Schema.Literals(["queue", "steer"]);
export type FollowUpBehavior = typeof FollowUpBehavior.Type;
export const DEFAULT_FOLLOW_UP_BEHAVIOR: FollowUpBehavior = "queue";

/**
 * When Enter sends from web and desktop prompt inputs: `enter` always, `mod-enter-multiline` only
 * while the prompt is one line (Mod+Enter sends a multiline prompt), `mod-enter` never (Mod+Enter
 * sends). Under either Mod+Enter option the follow-up inversion is Mod+Shift+Enter.
 */
export const SendShortcut = Schema.Literals(["enter", "mod-enter-multiline", "mod-enter"]);
export type SendShortcut = typeof SendShortcut.Type;
export const DEFAULT_SEND_SHORTCUT: SendShortcut = "enter";

/**
 * Where a plain click on a pull request link in chat opens: `ryco` on the Pull requests page when
 * the repository is one of the client's projects, `browser` always on the host.
 */
export const ChangeRequestLinkTarget = Schema.Literals(["ryco", "browser"]);
export type ChangeRequestLinkTarget = typeof ChangeRequestLinkTarget.Type;
export const DEFAULT_CHANGE_REQUEST_LINK_TARGET: ChangeRequestLinkTarget = "ryco";

/** How wide the chat timeline and composer grow on large screens. */
export const ChatWidth = Schema.Literals(["comfortable", "wide", "full"]);
export type ChatWidth = typeof ChatWidth.Type;
export const DEFAULT_CHAT_WIDTH: ChatWidth = "comfortable";

/** Missing effort is a legacy model-only preset; provider remains the stable instance id. */
export const ModelFavorite = Schema.Struct({
  provider: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  reasoningEffort: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ModelFavorite = typeof ModelFavorite.Type;

/** The app's color mode: a fixed light or dark theme, or the system's. */
export const ColorMode = Schema.Literals(["system", "light", "dark"]);
export type ColorMode = typeof ColorMode.Type;

// A BCP 47 tag for dictation; "" follows the system's preferred languages.
const DictationLanguageSetting = TrimmedString.check(Schema.isMaxLength(35));
// A system voice's identifier (`SpeechSynthesisVoice.voiceURI`); "" is the system default.
const ReadAloudVoiceSetting = TrimmedString.check(Schema.isMaxLength(512));

export const ClientSettingsSchema = Schema.Struct({
  // Local lifecycle metadata. Optional so restoring default preferences preserves it.
  localOnboardingCompletedEnvironmentIds: Schema.optionalKey(Schema.Array(EnvironmentId)),
  // Open What's new the first time the app starts after an update.
  whatsNewAfterUpdate: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  confirmThreadArchive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  confirmThreadDelete: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // What deletes a new temporary chat; each chat can have its own rule.
  temporaryChatRule: TemporaryThreadRule.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_TEMPORARY_THREAD_RULE)),
  ),
  confirmThreadUnpin: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  diffIgnoreWhitespace: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  diffWordWrap: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  changeRequestLinkTarget: ChangeRequestLinkTarget.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_CHANGE_REQUEST_LINK_TARGET)),
  ),
  followUpBehavior: FollowUpBehavior.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_FOLLOW_UP_BEHAVIOR)),
  ),
  sendShortcut: SendShortcut.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SEND_SHORTCUT)),
  ),
  // The review before a send resumes a large, idle Claude conversation. Off ("Don't ask
  // again") sends from this device continue with full context, unreviewed; the node's
  // restart continuation still leaves such threads for a person to resume.
  claudeResumeReview: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Usage-limit warnings in a chat on this device. Off hides them; a limit that stops a thread
  // still shows, compactly (`usageLimitNoticePresentation` in the client runtime).
  usageLimitWarnings: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Thread tags this device hides while the screen is shared (docs/sharing-mode.md).
  privateThreadTags: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  // Which way to reach another device first (docs/environment-routes.md): for every device, and
  // for one by its Hub environment id. Unset is the default order, the local network first.
  nodeRouteOrder: Schema.optionalKey(NodeRouteOrder),
  nodeRouteOrderByEnvironment: Schema.optionalKey(Schema.Record(EnvironmentId, NodeRouteOrder)),
  // Hub devices this app reaches only through the Hub, by their Hub environment id.
  hubOnlyEnvironmentIds: Schema.optionalKey(Schema.Array(EnvironmentId)),
  chatWidth: ChatWidth.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_CHAT_WIDTH))),
  // A simulator an agent boots or attaches in a chat floats over that chat; off opens it as a
  // device tab in the workspace panel instead.
  deviceAutoShowFloating: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Model favorites. Historically keyed by provider kind, now
  // widened to `ProviderInstanceId` so users can favorite a specific model
  // on a custom provider instance (e.g. "Codex Personal · gpt-5") without
  // the UI collapsing it into the same bucket as the default Codex. The
  // widening is backward-compatible by construction: prior provider-kind
  // strings satisfy the `ProviderInstanceId` slug schema, so previously
  // persisted favorites decode unchanged and continue to point at the
  // default instance for their kind (because `defaultInstanceIdForDriver(kind)`
  // uses the same slug). The field name is kept as `provider` for storage
  // stability; new call sites should treat the value as an instance id.
  favorites: Schema.Array(ModelFavorite).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  providerModelPreferences: Schema.Record(
    ProviderInstanceId,
    Schema.Struct({
      hiddenModels: Schema.Array(Schema.String).pipe(
        Schema.withDecodingDefault(Effect.succeed([])),
      ),
      modelOrder: Schema.Array(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
    }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  sidebarProjectGroupingMode: SidebarProjectGroupingMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_PROJECT_GROUPING_MODE)),
  ),
  sidebarProjectGroupingOverrides: Schema.Record(
    TrimmedNonEmptyString,
    SidebarProjectGroupingMode,
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  sidebarProjectSortOrder: SidebarProjectSortOrder.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_PROJECT_SORT_ORDER)),
  ),
  sidebarThreadSortOrder: SidebarThreadSortOrder.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_THREAD_SORT_ORDER)),
  ),
  sidebarAutoSettleAfterDays: SidebarAutoSettleAfterDays.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SIDEBAR_AUTO_SETTLE_AFTER_DAYS)),
  ),
  timestampFormat: TimestampFormat.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_TIMESTAMP_FORMAT)),
  ),
  language: UiLanguage.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_UI_LANGUAGE))),
  // When set, pins the editor used by the "Open in" picker and any other
  // "open in your preferred editor" affordance. `null` falls back to
  // last-used (localStorage) → first-available behavior.
  preferredEditor: Schema.NullOr(EditorId).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  gitStatusPollIntervalMs: GitStatusPollIntervalMs.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_GIT_STATUS_POLL_INTERVAL_MS)),
  ),
  sourceControlRefreshMode: SourceControlRefreshMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_SOURCE_CONTROL_REFRESH_MODE)),
  ),
  // The "Notifications" half of the thread alert mode: a system notification on
  // desktop or in the browser when a thread on any connected machine finishes,
  // fails or needs you while Ryco is in the background. The name predates that
  // scope and stays for storage stability; older builds read the same switch.
  notifyOnTurnCompleteWhenUnfocused: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
  // The "Sound" half of the thread alert mode.
  threadNotificationSound: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // In-app "Open thread" toasts for other threads while Ryco is in front.
  threadNotificationToasts: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Where dictation on this device sends speech (`voice.ts`). Each device opts in on its own:
  // a cloud service is never chosen because another device or a saved key uses it.
  dictationSource: DictationSource.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_DICTATION_SOURCE)),
  ),
  dictationLanguage: DictationLanguageSetting.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  dictationOpenRouterModel: VoiceCloudModelId.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL)),
  ),
  readAloudVoice: ReadAloudVoiceSetting.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  readAloudRate: ReadAloudRate.pipe(Schema.withDecodingDefault(Effect.succeed(1))),
  // Read aloud passes over code blocks instead of spelling them out.
  readAloudSkipCode: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type ClientSettings = typeof ClientSettingsSchema.Type;

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = Schema.decodeSync(ClientSettingsSchema)({});

// ── Server Settings (server-authoritative) ────────────────────

export const ThreadEnvMode = Schema.Literals(["local", "worktree"]);
export type ThreadEnvMode = typeof ThreadEnvMode.Type;

/**
 * How the node delivers assistant text while a message streams:
 * - `turn`: the whole message once it completes or the turn pauses for the user.
 * - `paragraph`: each finished paragraph or closed code block, at most every 400 ms.
 * - `token`: every provider delta. Legacy, kept for compatibility.
 */
export const ResponseStreamingMode = Schema.Literals(["turn", "paragraph", "token"]);
export type ResponseStreamingMode = typeof ResponseStreamingMode.Type;
export const DEFAULT_RESPONSE_STREAMING_MODE: ResponseStreamingMode = "paragraph";

/**
 * The most words a generated thread title may have: the title prompt asks for it and the
 * generated title is cut to it. Titles a person sets are never touched. The default, 6, is
 * tighter than the 3-8 words the prompt asked for before the setting existed.
 */
export const THREAD_TITLE_MAX_WORD_OPTIONS = [3, 4, 5, 6, 7, 8] as const;
export const ThreadTitleMaxWords = Schema.Literals(THREAD_TITLE_MAX_WORD_OPTIONS);

/**
 * What a new thread does when its default model's account is out of usage and no other account
 * of that provider can take it: nothing, offer another provider in the composer, or open on it.
 */
export const NewThreadProviderFallbackMode = Schema.Literals(["off", "offer", "switch"]);
export type NewThreadProviderFallbackMode = typeof NewThreadProviderFallbackMode.Type;
export const DEFAULT_NEW_THREAD_PROVIDER_FALLBACK: NewThreadProviderFallbackMode = "offer";

export const USAGE_FALLBACK_PROVIDER_LIMIT = 64;
const UsageFallbackProviderList = Schema.Array(ProviderInstanceId).check(
  Schema.isMaxLength(USAGE_FALLBACK_PROVIDER_LIMIT),
);

/**
 * Which provider instances a new thread may fall back to, in which order. Listed instances come
 * first, in this order; the rest follow in the node's order. Excluded ones are never offered.
 */
export const UsageFallbackProviders = Schema.Struct({
  order: UsageFallbackProviderList.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  excluded: UsageFallbackProviderList.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type UsageFallbackProviders = typeof UsageFallbackProviders.Type;

export type ThreadTitleMaxWords = typeof ThreadTitleMaxWords.Type;
export const DEFAULT_THREAD_TITLE_MAX_WORDS: ThreadTitleMaxWords = 6;

const makeBinaryPathSetting = (fallback: string) =>
  TrimmedString.pipe(
    Schema.decodeTo(
      Schema.String,
      SchemaTransformation.transformEffect({
        decode: (value) => Effect.succeed(value || fallback),
        encode: (value) => Effect.succeed(value),
      }),
    ),
    Schema.withDecodingDefault(Effect.succeed(fallback)),
  );

/**
 * A text setting whose value its reader parses, and ignores when unusable. A JSON number or
 * boolean written by hand decodes as its text and null as empty, so no scalar fails the decode.
 */
const makeLenientTextSetting = (fallback: string) =>
  Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null]).pipe(
    Schema.decodeTo(
      Schema.String,
      SchemaTransformation.transformEffect({
        decode: (value) => Effect.succeed(value === null ? "" : String(value).trim()),
        encode: (value) => Effect.succeed(value),
      }),
    ),
    Schema.withDecodingDefault(Effect.succeed(fallback)),
  );

export type ProviderSettingsFormControl = "text" | "password" | "textarea" | "switch" | "select";

export interface ProviderSettingsFormAnnotation {
  readonly control?: ProviderSettingsFormControl | undefined;
  readonly placeholder?: string | undefined;
  readonly hidden?: boolean | undefined;
  /** `omit` drops the key when the value is empty (or, for a switch or select, its default). */
  readonly clearWhenEmpty?: "omit" | "persist" | undefined;
  /** The choices of a `select`. */
  readonly options?: ReadonlyArray<{ readonly value: string; readonly label: string }> | undefined;
}

export interface ProviderSettingsFormSchemaAnnotation {
  readonly order?: readonly string[] | undefined;
}

declare module "effect/Schema" {
  namespace Annotations {
    interface Annotations {
      readonly providerSettingsForm?: ProviderSettingsFormAnnotation | undefined;
      readonly providerSettingsFormSchema?: ProviderSettingsFormSchemaAnnotation | undefined;
    }
  }
}

export type ProviderSettingsOrder<Fields extends Schema.Struct.Fields> = readonly Extract<
  keyof Fields,
  string
>[];

export function makeProviderSettingsSchema<const Fields extends Schema.Struct.Fields>(
  fields: Fields,
  options?: {
    readonly order?: ProviderSettingsOrder<Fields> | undefined;
  },
): Schema.Struct<Fields> {
  return Schema.Struct(fields).pipe(
    Schema.annotate({
      providerSettingsFormSchema:
        options?.order === undefined ? undefined : { order: options.order },
    }),
  );
}

export const CodexSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("codex").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Codex binary used by this instance.",
        providerSettingsForm: { placeholder: "codex", clearWhenEmpty: "omit" },
      }),
    ),
    homePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "CODEX_HOME path",
        description: "Custom Codex home and config directory.",
        providerSettingsForm: {
          placeholder: "~/.codex",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    shadowHomePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Shadow home path",
        description:
          "Account-specific Codex home. Keeps auth.json separate while sharing state from CODEX_HOME.",
        providerSettingsForm: {
          placeholder: "~/.codex-ryco/personal",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    apiBaseUrl: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "API base URL",
        description:
          "Send requests to a Responses API endpoint, such as a CLIProxyAPI hub, instead of using a ChatGPT login.",
        providerSettingsForm: {
          placeholder: "http://127.0.0.1:8317/v1",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    apiKey: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "API key",
        description:
          "Used only with the API base URL. For CLIProxyAPI, a key from its api-keys list. Stored in plain text on disk.",
        providerSettingsForm: {
          control: "password",
          placeholder: "API key",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath", "homePath", "shadowHomePath", "apiBaseUrl", "apiKey"],
  },
);
export type CodexSettings = typeof CodexSettings.Type;

export const ClaudeSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("claude").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Claude binary used by this instance.",
        providerSettingsForm: { placeholder: "claude", clearWhenEmpty: "omit" },
      }),
    ),
    homePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Claude HOME path",
        description:
          "Custom HOME used when running this Claude instance. Keeps .claude.json and .claude separate.",
        providerSettingsForm: { placeholder: "~", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    launchArgs: Schema.String.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Launch arguments",
        description: "Additional CLI arguments passed on session start.",
        providerSettingsForm: {
          placeholder: "e.g. --chrome",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    // Text, not literals: a value this node does not know (or a typo) falls back to the
    // default instead of failing the instance's decode (`@ryco/shared/claudeAutoCompact`).
    // The form drops either key at its default (`clearWhenEmpty` defaults to `omit`).
    autoCompact: makeLenientTextSetting("ryco").pipe(
      Schema.annotateKey({
        title: "Automatic compaction",
        providerSettingsForm: {
          control: "select",
          options: [
            { value: "ryco", label: "At 80% between turns (Ryco)" },
            { value: "claudeCode", label: "When Claude Code decides" },
          ],
        },
      }),
    ),
    autoCompactWindow: makeLenientTextSetting("").pipe(
      Schema.annotateKey({
        title: "Compact within (tokens)",
        description:
          "100,000 to 1,000,000. Compaction treats the context window as this size. Empty uses the model's window.",
      }),
    ),
    // Lenient like `autoCompact`: an unknown value is the default (`resolveClaudeSteerDelivery`
    // on the node).
    steerDelivery: makeLenientTextSetting("nextStep").pipe(
      Schema.annotateKey({
        title: "Steered messages",
        description:
          "When Claude reads a message steered into a running turn. At the next step, the reply or tool call in progress finishes first and Claude carries on with your message. Interrupting ends the request in progress and runs your message as a new one.",
        providerSettingsForm: {
          control: "select",
          options: [
            { value: "nextStep", label: "Join at the next step" },
            { value: "now", label: "Interrupt the current step" },
          ],
        },
      }),
    ),
  },
  {
    order: [
      "binaryPath",
      "homePath",
      "autoCompact",
      "autoCompactWindow",
      "steerDelivery",
      "launchArgs",
    ],
  },
);
export type ClaudeSettings = typeof ClaudeSettings.Type;

export const CursorSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("agent").pipe(
      Schema.annotateKey({
        providerSettingsForm: { hidden: true },
      }),
    ),
    apiEndpoint: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "API endpoint",
        description: "Override the Grok Build SDK endpoint for this instance.",
        providerSettingsForm: {
          placeholder: "https://...",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    usageExportPath: Schema.optionalKey(
      TrimmedString.pipe(
        Schema.annotateKey({
          title: "Usage export path",
          description:
            "Absolute local file or directory containing saved Cursor Admin API filtered-usage-events JSON responses. Ryco never retrieves account data.",
        }),
      ),
    ),
    usageExportAccountKey: Schema.optionalKey(
      TrimmedString.pipe(
        Schema.annotateKey({
          title: "Usage export account key",
          description:
            "Non-secret team/account label. Use the same key for overlapping exports across machines, and different keys for distinct accounts.",
        }),
      ),
    ),
    usageExportUserEmail: Schema.optionalKey(
      TrimmedString.pipe(
        Schema.annotateKey({
          title: "Usage export user email",
          description:
            "Import only this user's events from the configured exports. Email and conversation IDs are hashed before ingestion.",
        }),
      ),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: [
      "binaryPath",
      "apiEndpoint",
      "usageExportPath",
      "usageExportAccountKey",
      "usageExportUserEmail",
    ],
  },
);
export type CursorSettings = typeof CursorSettings.Type;

export const CopilotSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("copilot").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the GitHub Copilot CLI binary.",
        providerSettingsForm: {
          placeholder: "copilot",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath"],
  },
);
export type CopilotSettings = typeof CopilotSettings.Type;

/** Retired CLI settings, retained only to round-trip existing configurations. */
export const GrokSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("grok").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Grok CLI binary.",
        providerSettingsForm: { placeholder: "grok", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath"],
  },
);
export type GrokSettings = typeof GrokSettings.Type;

/**
 * Pi (the Pi coding agent) through its own RPC mode (`pi --mode rpc`). Off until someone enables
 * it, like Antigravity: most nodes do not have `pi`, and the probe starts it.
 */
export const PiSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("pi").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Pi coding agent CLI (`pi`).",
        providerSettingsForm: { placeholder: "pi", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath"],
  },
);
export type PiSettings = typeof PiSettings.Type;

/**
 * Google Antigravity through its official ACP server (`agy acp`), signed in with the CLI's own
 * Google login. Off until someone enables it: starting a signed-out `agy acp` opens Google's
 * sign-in page in the browser.
 */
export const AntigravitySettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("agy").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Antigravity CLI binary (`agy`).",
        providerSettingsForm: { placeholder: "agy", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath"],
  },
);
export type AntigravitySettings = typeof AntigravitySettings.Type;

/**
 * Cognition's Devin CLI through its ACP server (`devin acp`), signed in with the CLI's own login
 * (`devin auth login`) or a `WINDSURF_API_KEY` set on the instance. Early Access: off until
 * someone enables it.
 */
export const DevinSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("devin").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the Devin CLI binary (`devin`).",
        providerSettingsForm: { placeholder: "devin", clearWhenEmpty: "omit" },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath"],
  },
);
export type DevinSettings = typeof DevinSettings.Type;

export const OpenCodeSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("opencode").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the OpenCode binary.",
        providerSettingsForm: {
          placeholder: "opencode",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    serverUrl: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Server URL",
        description: "Leave blank to let Ryco spawn the server when needed.",
        providerSettingsForm: {
          placeholder: "http://127.0.0.1:4096",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    serverPassword: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Server password",
        description: "Stored in plain text on disk.",
        providerSettingsForm: {
          control: "password",
          placeholder: "Optional",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    customModels: Schema.Array(Schema.String).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath", "serverUrl", "serverPassword"],
  },
);
export type OpenCodeSettings = typeof OpenCodeSettings.Type;

/**
 * Detail written to the per-thread provider event logs (`logs/provider`):
 * `off` writes nothing, `lifecycle` keeps session, turn, request and error
 * records, `full` keeps every record (streaming deltas coalesced per content
 * block). `RYCO_PROVIDER_EVENT_LOGS` overrides the setting.
 */
export const ProviderEventLogMode = Schema.Literals(["off", "lifecycle", "full"]);
export type ProviderEventLogMode = typeof ProviderEventLogMode.Type;

export const ObservabilitySettings = Schema.Struct({
  otlpTracesUrl: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  otlpMetricsUrl: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type ObservabilitySettings = typeof ObservabilitySettings.Type;

/**
 * Agent Control feature gate. Server-authoritative and disabled by default:
 * while disabled, the server injects no agent-facing control tools, rejects
 * external integration setup, and every Agent Control entry point fails
 * closed. The struct exists (rather than a bare boolean) so later slices can
 * add non-secret operational limits without a settings migration.
 */
/** The deepest a delegation limit can allow: a chat, its tasks, and nine more levels below. */
export const AGENT_CONTROL_DELEGATION_MAX_DEPTH_LIMIT = 10;
/** The largest per-tree task budget a person can set. */
export const AGENT_CONTROL_DELEGATION_MAX_TASKS_LIMIT = 1_000;

const DelegationMaxDepth = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: AGENT_CONTROL_DELEGATION_MAX_DEPTH_LIMIT }),
);
const DelegationMaxTasks = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: AGENT_CONTROL_DELEGATION_MAX_TASKS_LIMIT }),
);
const DelegationMaxConcurrentTasks = Schema.optionalKey(
  Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32 }))),
);

/**
 * Opt-in limits on agents delegating to agents (`ryco_create_threads` and
 * `ryco_start_local_task_chat`). A delegation tree starts at a chat that was not delegated
 * itself; its tasks are depth 1, their tasks depth 2, and so on. `null` is no limit.
 *
 * - `maxDepth`: the deepest a task may sit. A chat at that depth gets no delegation tools.
 * - `maxTasksPerTree`: how many tasks one tree may create in all, counting finished and archived
 *   ones; a task the person deletes no longer counts.
 * - `maxConcurrentTasks`: automatic starts across all local delegation trees. Absent or null
 *   means no machine-wide limit. Existing tasks can finish and a person can resume a queue.
 */
export const AgentControlDelegationLimits = Schema.Struct({
  maxDepth: Schema.NullOr(DelegationMaxDepth).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  maxTasksPerTree: Schema.NullOr(DelegationMaxTasks).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  maxConcurrentTasks: DelegationMaxConcurrentTasks,
});
export type AgentControlDelegationLimits = typeof AgentControlDelegationLimits.Type;

/**
 * Connected apps (`docs/hub-apps.md`): whether apps connected to this node's Hub may use it, and
 * the most any of them may do here, whatever the Hub says. Off until the owner turns it on for
 * this device: never shared between devices, and independent of `agentControl`, which is about
 * agents running in Ryco.
 */
export const HubAppsSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  maxRuntimeMode: RuntimeMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("full-access" as const)),
  ),
  approvals: HubAppApprovals.pipe(Schema.withDecodingDefault(Effect.succeed("none" as const))),
  commands: HubAppCommands.pipe(Schema.withDecodingDefault(Effect.succeed("off" as const))),
});
export type HubAppsSettings = typeof HubAppsSettings.Type;

export const AgentControlSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  delegation: AgentControlDelegationLimits.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});
export type AgentControlSettings = typeof AgentControlSettings.Type;

export const DEFAULT_WORKTREE_BRANCH_PREFIX = "ryco";

/**
 * Git's rules for a branch name or ref path (`git check-ref-format`): no `..`, `@{`, `:`, spaces
 * or other special characters, no leading `-` or `/`, no `.lock` components. Also matches "".
 */
export const GIT_REF_NAME_PATTERN =
  // Git refs cannot contain ASCII controls, including DEL. `s`: the lookaheads see past
  // U+2028/U+2029, which the body accepts.
  // eslint-disable-next-line no-control-regex
  /^(?:$|(?![-/])(?!.*(?:\.\.|@\{|[\x00-\x20\x7f~^:?*[\\]))(?!.*(?:^|\/)\.)(?!.*\.lock(?:\/|$))(?!.*\/\/)(?!.*[/.]$)[^]+)$/s;

/** A Git branch namespace without a trailing slash; empty disables the namespace. */
export const WorktreeBranchPrefix = TrimmedString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(GIT_REF_NAME_PATTERN),
);

/** Server-local filesystem input; platform and filesystem validation belongs to the server. */
export const WorktreeRoot = TrimmedString.check(Schema.isMaxLength(4096));

/** Free-form guidance appended to a generated Git text prompt. Empty adds nothing. */
export const GitWritingInstructions = TrimmedString.check(Schema.isMaxLength(4_000));

/** The user's own Computer Use instructions; empty uses the built-in text. */
export const ComputerInstructionsText = TrimmedString.check(Schema.isMaxLength(20_000));

/**
 * What Ryco adds to the system prompt of a Computer Use session (built-in text:
 * `@ryco/shared/computerInstructions`). Off sends nothing.
 */
export const ComputerInstructionsSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  /** With Cua's own tools: Full Access and Auto. */
  cua: ComputerInstructionsText.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  /** With Ryco's guarded `computer_*` tools: the other modes, and Background only. */
  guarded: ComputerInstructionsText.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type ComputerInstructionsSettings = typeof ComputerInstructionsSettings.Type;

/**
 * How generated commit messages and pull request text are written: like the repository's
 * recent history, as Conventional Commits, or in Ryco's standard style.
 */
export const GitWritingStyle = Schema.Literals(["default", "repository", "conventional"]);
export type GitWritingStyle = typeof GitWritingStyle.Type;

/** Initialization applies only to newly created Git worktree checkouts. */
export const WorktreeSubmodules = Schema.Literals(["recursive", "top-level", "none"]);
export type WorktreeSubmodules = typeof WorktreeSubmodules.Type;

/** Narrow repository-owned policy; unrelated JSON keys remain forward compatible. */
export const WorktreeSubmoduleRepositoryConfig = /* @__PURE__ */ Schema.Struct({
  worktreeSubmodules: Schema.optionalKey(WorktreeSubmodules),
});
export const INITIAL_MODEL_OPTION_IDS = [
  "reasoningEffort",
  "effort",
  "fastMode",
  "variant",
  "reasoning",
  "thinking",
  "contextWindow",
] as const;
/** Creation presets can select model traits, never arbitrary provider configuration. */
export const InitialModelSelection = ModelSelection.check(
  Schema.makeFilter((selection) => {
    if (selection.model.length > 256 || (selection.options?.length ?? 0) > 16)
      return "Initial model preset is too large";
    const ids = new Set<string>();
    for (const option of selection.options ?? []) {
      if (
        !(INITIAL_MODEL_OPTION_IDS as readonly string[]).includes(option.id) ||
        ids.has(option.id) ||
        (typeof option.value === "string" && option.value.length > 128)
      )
        return "Initial model presets allow only bounded model traits";
      ids.add(option.id);
    }
    return undefined;
  }),
);

/** Overrides every node with project preferences reports in its effective preferences. */
const REPORTED_PROJECT_PREFERENCE_VALUES = {
  defaultThreadEnvMode: ThreadEnvMode,
  worktreeBranchPrefix: WorktreeBranchPrefix,
  runSetupScript: Schema.Boolean,
};
/**
 * Overrides added since: an older node's effective preferences omit them, so they are optional
 * in {@link EffectiveProjectPreferences} and a client hides their rows. New keys go here.
 */
const ADDED_PROJECT_PREFERENCE_VALUES = {
  worktreeBranchChangeTypes: Schema.Boolean,
  pullRequestTemplates: Schema.Boolean,
  worktreeDependencyReuse: Schema.Boolean,
};
/**
 * The whole opt-in for project overrides. Each key is the node setting of the same name, with
 * its plain value schema; a project may set it for itself and otherwise inherits the node's
 * value. The stored overrides, their patch, the compare-and-set values and the effective
 * preferences derive from this list, so a key added here reaches every one of them.
 * Deliberately bounded to creation preferences, never execution authority: no runtime or
 * interaction mode, approvals, providers, scripts, environment variables or paths.
 */
export const PROJECT_PREFERENCE_VALUES = Schema.Struct({
  ...REPORTED_PROJECT_PREFERENCE_VALUES,
  ...ADDED_PROJECT_PREFERENCE_VALUES,
});
/** A project override that inherits the node setting of the same name. */
export type ProjectPreferenceValueKey = keyof typeof PROJECT_PREFERENCE_VALUES.fields;
export const PROJECT_PREFERENCE_VALUE_KEYS = Object.keys(
  PROJECT_PREFERENCE_VALUES.fields,
) as ReadonlyArray<ProjectPreferenceValueKey>;
/**
 * The overrides an older node's effective preferences omit: a client shows their rows only once
 * a node's reply has them.
 */
export const PROJECT_PREFERENCE_ADDED_KEYS = Object.keys(
  ADDED_PROJECT_PREFERENCE_VALUES,
) as ReadonlyArray<ProjectPreferenceValueKey>;
/**
 * Every project preference. The initial model is the one special key: null masks a model saved
 * on the project before project defaults existed, and without a node default it falls back to
 * Ryco's built-in model.
 */
export type ProjectPreferenceKey = "initialModelSelection" | ProjectPreferenceValueKey;

const ProjectInitialModelSelection = Schema.optionalKey(Schema.NullOr(InitialModelSelection));

/** Deliberately bounded: these are creation preferences, never execution authority. */
export const ProjectPreferences = Schema.Struct({
  initialModelSelection: ProjectInitialModelSelection,
  ...Struct.map(PROJECT_PREFERENCE_VALUES.fields, Schema.optionalKey),
});
export type ProjectPreferences = typeof ProjectPreferences.Type;
/** {@link ProjectPreferenceKey} in order: the initial model, then the registry. */
export const PROJECT_PREFERENCE_KEYS = /* @__PURE__ */ Object.keys(
  ProjectPreferences.fields,
) as ReadonlyArray<ProjectPreferenceKey>;

/** Null resets a single field to inheritance. Model null also masks a legacy project preset. */
export const ProjectPreferencesPatch = Schema.Struct({
  initialModelSelection: ProjectInitialModelSelection,
  ...Struct.map(Struct.map(PROJECT_PREFERENCE_VALUES.fields, Schema.NullOr), Schema.optionalKey),
}).pipe(rejectExcessProperties);
export type ProjectPreferencesPatch = typeof ProjectPreferencesPatch.Type;

/** Model absence is distinct from a persisted inheritance mask for legacy presets. */
export const ProjectPreferencesExpected = Schema.Struct({
  ...ProjectPreferencesPatch.fields,
  initialModelSelection: Schema.optionalKey(
    Schema.Union([Schema.Literal("absent"), Schema.NullOr(InitialModelSelection)]),
  ),
});
export type ProjectPreferencesExpected = typeof ProjectPreferencesExpected.Type;

export const PreferenceSource = Schema.Literals(["project", "legacy-project", "node", "builtin"]);
export type PreferenceSource = typeof PreferenceSource.Type;
type Sourced<S extends Schema.Top> = Schema.Struct<{
  readonly value: S;
  readonly source: typeof PreferenceSource;
}>;
interface SourcedLambda extends Struct.Lambda {
  <S extends Schema.Top>(value: S): Sourced<S>;
  readonly "~lambda.out": this["~lambda.in"] extends Schema.Top
    ? Sourced<this["~lambda.in"]>
    : never;
}
const sourced = Struct.lambda<SourcedLambda>((value) =>
  Schema.Struct({ value, source: PreferenceSource }),
);
export const EffectiveProjectPreferences = Schema.Struct({
  initialModelSelection: sourced(ModelSelection),
  ...Struct.map(REPORTED_PROJECT_PREFERENCE_VALUES, sourced),
  ...Struct.map(Struct.map(ADDED_PROJECT_PREFERENCE_VALUES, sourced), Schema.optionalKey),
  worktreeRoot: sourced(WorktreeRoot),
  overrides: ProjectPreferences.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});
export type EffectiveProjectPreferences = typeof EffectiveProjectPreferences.Type;

/** A model ID as recorded in provider usage history; matched case-insensitively. */
const UsageModelId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const UsageUsdPerMillion = Schema.Finite.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(1_000_000),
);

/** USD per million tokens. A missing cache price charges the input price; 0 is free. */
export const UsageModelPrice = Schema.Struct({
  inputUsdPerMillion: UsageUsdPerMillion,
  outputUsdPerMillion: UsageUsdPerMillion,
  cacheReadUsdPerMillion: Schema.optionalKey(UsageUsdPerMillion),
  cacheWriteUsdPerMillion: Schema.optionalKey(UsageUsdPerMillion),
});
export type UsageModelPrice = typeof UsageModelPrice.Type;

/**
 * Exactly one of: a custom price (at every speed; it replaces provider-reported cost), or the
 * model whose price and usage row this model ID uses (`mapTo`, e.g. a preview ID).
 */
export const UsagePriceOverride = Schema.Struct({
  price: Schema.optionalKey(UsageModelPrice),
  mapTo: Schema.optionalKey(UsageModelId),
}).check(
  Schema.makeFilter((entry) =>
    (entry.price === undefined) !== (entry.mapTo === undefined)
      ? undefined
      : "Set either a price or a model to map to",
  ),
);
export type UsagePriceOverride = typeof UsagePriceOverride.Type;

export const USAGE_PRICE_OVERRIDE_LIMIT = 200;

/** Node-wide custom prices and model mappings for usage cost, keyed by model ID. */
export const UsagePriceOverrides = Schema.Record(UsageModelId, UsagePriceOverride).check(
  Schema.makeFilter((entries) => {
    const keys = Object.keys(entries);
    if (keys.length > USAGE_PRICE_OVERRIDE_LIMIT)
      return `At most ${USAGE_PRICE_OVERRIDE_LIMIT} custom model entries`;
    for (const key of keys)
      if (entries[key]?.mapTo?.toLowerCase() === key.toLowerCase()) return `${key} maps to itself`;
    return undefined;
  }),
);
export type UsagePriceOverrides = typeof UsagePriceOverrides.Type;

// ── Shared device settings ─────────────────────────────────────
//
// A shareable node setting is either shared (kept equal across every device that shares it) or
// overridden on one device. Each device stores, next to the value, the stamp of the write that
// set it. Which keys are shareable is runtime data (`@ryco/shared/settingsSharing`); see
// docs/shared-device-settings.md.

/** Longest writer id or setting key a sharing entry accepts. */
export const SETTINGS_SHARING_ID_MAX_LENGTH = 128;
/** Most entries a node keeps or a patch carries; far above the shareable key count. */
export const SETTINGS_SHARING_ENTRY_LIMIT = 200;
/**
 * Highest stamp `at` a node accepts: 2^50 ms, about the year 37,600, far past any wall clock
 * yet well below `Number.MAX_SAFE_INTEGER`, so a client's clock always has room to issue a
 * later stamp than any it has seen (one stamp at the maximum would otherwise tie every later
 * one). Clients also ignore stamps far ahead of their own wall clock
 * (`SETTINGS_SHARING_MAX_CLOCK_LEAD_MS` in client-runtime).
 */
export const SETTINGS_SHARING_STAMP_MAX_AT = 2 ** 50;

export const SettingsSharingMode = Schema.Literals(["shared", "override"]);
export type SettingsSharingMode = typeof SettingsSharingMode.Type;

/**
 * When a write happened, as a hybrid logical clock: `at` is the writer's clock in ms (never
 * behind any stamp it has seen), `by` the writer's stable client id. Ordered by `(at, by)`.
 * A missing entry stands for the zero stamp, which is never written.
 */
export const SettingsSharingStamp = Schema.Struct({
  at: PositiveInt.check(Schema.isLessThanOrEqualTo(SETTINGS_SHARING_STAMP_MAX_AT)),
  by: TrimmedNonEmptyString.check(Schema.isMaxLength(SETTINGS_SHARING_ID_MAX_LENGTH)),
});
export type SettingsSharingStamp = typeof SettingsSharingStamp.Type;

/**
 * For a setting the node normalizes when it stores it (a path: `~/` expanded, symlinks
 * resolved), the value as the person wrote it. Other devices are caught up to this value and
 * normalize it themselves, so `~/w` stays right on a Mac and on Linux. Absent for every other
 * key, and once the value changes without one.
 */
const SettingsSharingWrittenValue = WorktreeRoot;

export const SettingsSharingEntry = Schema.Struct({
  mode: SettingsSharingMode,
  stamp: SettingsSharingStamp,
  written: Schema.optionalKey(SettingsSharingWrittenValue),
});
export type SettingsSharingEntry = typeof SettingsSharingEntry.Type;

const SettingsSharingKeyName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(SETTINGS_SHARING_ID_MAX_LENGTH),
);
const settingsSharingEntryLimit = Schema.makeFilter((entries: object) =>
  Object.keys(entries).length <= SETTINGS_SHARING_ENTRY_LIMIT
    ? undefined
    : `At most ${SETTINGS_SHARING_ENTRY_LIMIT} shared setting entries`,
);

/** Per shareable setting key; an absent key is shared with the zero stamp. */
export const SettingsSharing = Schema.Record(SettingsSharingKeyName, SettingsSharingEntry).check(
  settingsSharingEntryLimit,
);
export type SettingsSharing = typeof SettingsSharing.Type;

/**
 * One key's sharing write, applied in the same atomic settings write as the key's value (a
 * `shared` entry must come with the value). `onlyIfOlderShared` makes it a catch-up: the node
 * drops the entry and the key's value unless it is in `shared` mode with an older stamp.
 */
export const SettingsSharingPatchEntry = Schema.Struct({
  mode: SettingsSharingMode,
  stamp: SettingsSharingStamp,
  onlyIfOlderShared: Schema.optionalKey(Schema.Literal(true)),
  /** The node records the patch's own value here; see `SettingsSharingEntry.written`. */
  written: Schema.optionalKey(SettingsSharingWrittenValue),
});
export type SettingsSharingPatchEntry = typeof SettingsSharingPatchEntry.Type;

export const ServerSettings = Schema.Struct({
  initialModelSelection: Schema.NullOr(InitialModelSelection).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  runSetupScript: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  projectPreferences: Schema.Record(
    TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
    ProjectPreferences,
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  environmentIcon: EnvironmentMachineHint.pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  // A fresh key: the node migrates a saved `enableLegacyTokenStreaming: true` to `token` when it
  // reads its settings file, and maps that key in patches from older clients and Agent Control.
  responseStreamingMode: ResponseStreamingMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_RESPONSE_STREAMING_MODE)),
  ),
  // When disabled, the server skips provider CLI latest-version resolution
  // entirely (no npm registry contact) instead of merely hiding the update
  // notification — for users who install providers via Nix/nixpkgs/etc.
  enableProviderUpdateChecks: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Opt-in: install provider CLI updates unattended while nobody uses a client and no agent works,
  // and on a CLI service node installed with npm or pnpm also Ryco's own newest release,
  // restarting only while nothing would be cut off. Effective only with `enableProviderUpdateChecks`; dev servers never act on it.
  // Node-scoped and owner-only; never part of Agent Control's settings allowlist (an agent must not
  // let its own CLI, or the node it runs on, be replaced unattended).
  automaticUpdates: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Agent CLIs and everything they start run at a lower CPU priority (nice +5, Below Normal on
  // Windows), read at each agent launch. Node-scoped; deliberately not in Agent Control's
  // settings allowlist (an agent must not raise its own priority).
  lowerAgentProcessPriority: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Opt-in automatic "continue" turn after a server restart. Node-scoped; never part of
  // Agent Control's settings allowlist (an agent must not grant itself unattended resumption).
  continueThreadsAfterRestart: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  // Simulators and emulators on this node: "Use simulators" (the device pane and agent device
  // tools) and "Agents can use simulators" (the agent device tools only). Both default on, so
  // nodes keep their behaviour. Read when an agent session starts; a session started while on
  // is refused at its next device call once either is turned off. Node-scoped; never part of
  // Agent Control's settings allowlist (an agent must not grant itself device access).
  devicesEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  agentDevicesEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Preview port forwarding: a client with terminal access may tunnel one of this node's loopback
  // ports to its own machine (`@ryco/shared/previewTunnel`), only a port it names and only to
  // 127.0.0.1 or ::1. On by default: the terminal tier can already reach every loopback port.
  // Turning it off refuses new tunnels and closes open ones. Node-scoped and owner-only; never
  // part of Agent Control's settings allowlist (an agent must not open the node's ports).
  previewPortForwarding: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // The device pane's first-run setup (consent, platform checks, agent access) is done or
  // skipped. Node-scoped, like the two switches it sets.
  deviceOnboardingCompleted: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Macs whose simulators this node drives over SSH, edited in Settings and applied without a
  // restart. Hosts from RYCO_DEVICE_HOSTS_FILE are read as well, read-only. Node-scoped and
  // owner-only; never part of Agent Control's settings allowlist (an agent must not point the
  // node at another machine).
  deviceHosts: Schema.Array(DeviceSshHost)
    .check(Schema.isMaxLength(DEVICE_SSH_HOST_LIMIT))
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  // Usage limits: when a provider usage limit stops a thread, resume it at the reported
  // reset and/or snooze it until then. Both off by default; limits are account-wide.
  autoResumeLimitedThreads: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  snoozeLimitedThreads: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Usage-limit fallback (opt-out, on by default). A thread stopped by a usage limit continues at
  // once on another account (provider instance) of the same driver that has usage left, through a
  // context handoff; never on another driver. New threads open on another account, or another
  // ready provider, when their default model's account is out of usage, and say so.
  handOffLimitedThreads: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  newThreadsAvoidLimitedAccounts: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true)),
  ),
  // When no other account of the provider can take a new thread, offer (default) or switch to
  // another ready provider with usage left (`usageFallbackProviders` sets the order and the
  // exclusions). Never for running threads, automations or Agent Control threads.
  newThreadsProviderFallback: NewThreadProviderFallbackMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_NEW_THREAD_PROVIDER_FALLBACK)),
  ),
  usageFallbackProviders: UsageFallbackProviders.pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  // Opt-in: after a Claude or Codex turn completes, the provider predicts the user's next message
  // and the empty composer offers it (Tab accepts). Each prediction is one extra cached model
  // request on the account. Codex reads it before each sample; Claude when its session opens.
  promptSuggestions: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  // Generated thread titles have at most this many words; titles a person sets are kept as set.
  threadTitleMaxWords: ThreadTitleMaxWords.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_THREAD_TITLE_MAX_WORDS)),
  ),
  storageRetention: StorageRetentionPolicy.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_STORAGE_RETENTION_POLICY)),
  ),
  projectStorageRetention: Schema.Record(Schema.String, Schema.NullOr(StorageRetentionPolicy)).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  // Approval-only lifecycle suggestions (archive inactive conversations, remove checkouts
  // whose conversations were all archived). Nothing is ever archived or removed on its own.
  lifecycleSuggestions: LifecycleSuggestionPolicy.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_LIFECYCLE_SUGGESTION_POLICY)),
  ),
  projectLifecycleSuggestions: Schema.Record(
    Schema.String,
    Schema.NullOr(LifecycleSuggestionPolicy),
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  worktreeRoot: WorktreeRoot.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  // Node-only root (no per-project overrides). Empty selects the Ryco-managed chats directory.
  chatsRoot: WorktreeRoot.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  chatFolderCleanupAfterDays: ChatFolderCleanupAfterDays.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_CHAT_FOLDER_CLEANUP_AFTER_DAYS)),
  ),
  worktreeSubmodules: WorktreeSubmodules.pipe(
    Schema.withDecodingDefault(Effect.succeed("recursive" as const)),
  ),
  projectWorktreeSubmodules: Schema.Record(Schema.String, Schema.NullOr(WorktreeSubmodules)).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  // Null entries inherit. Patch entries independently so concurrent project edits do not collide.
  projectWorktreeRoots: Schema.Record(Schema.String, Schema.NullOr(WorktreeRoot)).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  worktreeBranchPrefix: WorktreeBranchPrefix.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_WORKTREE_BRANCH_PREFIX)),
  ),
  // Generated worktree branch names start with the kind of change (fix/, feat/, ...)
  // instead of the prefix. The prefix still names the temporary branch of the first turn.
  worktreeBranchChangeTypes: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // A new worktree starts with a copy-on-write clone of the project's installed node_modules
  // (macOS) when the lockfiles match, so the setup script's install has nothing to do. Projects
  // that install with Bun or pnpm are left to those installs, which link from a global store
  // about as fast as the clone.
  worktreeDependencyReuse: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  defaultThreadEnvMode: ThreadEnvMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("local" as const satisfies ThreadEnvMode)),
  ),
  defaultAgentTokenMode: AgentTokenMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_AGENT_TOKEN_MODE)),
  ),
  // Token saving as a whole: token modes, their controls and the plugins Ryco offers for it. Off
  // keeps every stored mode and applies none. Unset: nobody chose, so it is on only where a
  // default mode was picked (`tokenSavingOn` in `@ryco/shared/tokenSaving`).
  tokenSaving: Schema.optionalKey(Schema.Boolean),
  addProjectBaseDirectory: TrimmedString.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  textGenerationModelSelection: ModelSelection.pipe(
    Schema.withDecodingDefault(
      Effect.succeed({
        instanceId: ProviderInstanceId.make("codex"),
        model: DEFAULT_GIT_TEXT_GENERATION_MODEL,
        options: DEFAULT_GIT_TEXT_GENERATION_OPTIONS,
      }),
    ),
  ),
  // Applied to every generated commit message, and to generated pull request titles and bodies.
  commitMessageInstructions: GitWritingInstructions.pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  pullRequestInstructions: GitWritingInstructions.pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  // The style of generated commit messages and pull request text; the instructions above take
  // precedence. Null entries of the project map inherit; entries are patched independently.
  gitWritingStyle: GitWritingStyle.pipe(
    Schema.withDecodingDefault(Effect.succeed("repository" as const)),
  ),
  projectGitWritingStyle: Schema.Record(Schema.String, Schema.NullOr(GitWritingStyle)).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  // Generated pull request descriptions follow the repository's template, and the create dialog
  // offers its templates.
  pullRequestTemplates: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // The node's automatic settlement rule, the same on every client that lists its threads.
  // Absent until someone sets it (the shared default applies); null turns it off. Named apart
  // from the client's `sidebarAutoSettleAfterDays`, which older nodes still leave to clients.
  threadAutoSettleAfterDays: Schema.optionalKey(SidebarAutoSettleAfterDays),

  // Legacy single-instance-per-driver settings. Continues to be the source
  // of truth until `providerInstances` (below) lands per-driver migration
  // shims and the server starts hydrating instances from it. Driver-specific
  // schemas live here for the duration of the migration; once each driver
  // owns its config in its own package, this struct shrinks to nothing and
  // is removed entirely.
  providers: Schema.Struct({
    codex: CodexSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    claudeAgent: ClaudeSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    copilot: CopilotSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    cursor: CursorSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    grok: GrokSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
    opencode: OpenCodeSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  }).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  // New driver-agnostic instance map. Keyed by `ProviderInstanceId`; values
  // are `ProviderInstanceConfig` envelopes. The driver-specific config blob
  // is `Schema.Unknown` at this layer so envelopes with unknown drivers
  // (forks, downgrades, in-flight PR branches) round-trip without loss.
  // See providerInstance.ts for the forward/backward compatibility invariant.
  providerInstances: Schema.Record(ProviderInstanceId, ProviderInstanceConfig).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  // Null follows the build: `full` in development, `lifecycle` in packaged builds.
  providerEventLogs: Schema.NullOr(ProviderEventLogMode).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  // CLIProxyAPI hubs read as usage sources. Management keys live in the secret store.
  cliProxyHubs: CliProxyHubs.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  // Node-scoped; not in Agent Control's settings allowlist.
  usagePriceOverrides: UsagePriceOverrides.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  // Statistics may also count the Claude Code and Codex sessions this node ran outside Ryco,
  // read from their session files when someone asks for the whole machine. Node-scoped (the
  // files are this node's); not shared and not in Agent Control's settings allowlist.
  statisticsOutsideSessions: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  observability: ObservabilitySettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  agentControl: AgentControlSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  // Computer Use drives the machine this node runs on, so its instructions stay per device.
  computerInstructions: ComputerInstructionsSettings.pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  hubApps: HubAppsSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  // Whether the account's own devices may reach this node over its local network, encrypted
  // (docs/environment-routes.md). The node opens its addresses only once one of them asks.
  localNetworkConnections: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Whether this node may answer an app on the local network that looks for devices to add, while
  // it has no account (docs/adding-devices.md).
  nearbyDiscovery: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  // Ryco's own MCP servers, added to every provider session that can take them per session
  // (`agentTools.ts`). Node-scoped: each is a command this node runs or an address it calls, so
  // never shared between devices. Sensitive values live in the secret store.
  mcpServers: AgentMcpServers.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  // Skill names hidden from every agent on this node, matched ignoring case.
  disabledSkills: DisabledSkills.pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  // Per project id: switches by name over `mcpServers` and `disabledSkills`. A thread's own
  // switches go on top. Switches only; a project never defines a server here.
  projectAgentTools: Schema.Record(Schema.String, AgentToolOverrides).pipe(
    Schema.withDecodingDefault(Effect.succeed({})),
  ),
  // Shared or per-device state of each shareable key. Nodes that advertise the `settingsSharing`
  // capability keep it; an older node decodes it to the empty default, so read that capability,
  // never this record, to tell them apart.
  settingsSharing: SettingsSharing.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});
export type ServerSettings = typeof ServerSettings.Type;

export const DEFAULT_SERVER_SETTINGS: ServerSettings = Schema.decodeSync(ServerSettings)({});

export class ServerSettingsError extends Schema.TaggedError<ServerSettingsError>()(
  "ServerSettingsError",
  {
    settingsPath: Schema.String,
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Server settings error at ${this.settingsPath}: ${this.detail}`;
  }
}

// ── Unified type ─────────────────────────────────────────────────────

export type UnifiedSettings = ServerSettings & ClientSettings;
export const DEFAULT_UNIFIED_SETTINGS: UnifiedSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  ...DEFAULT_CLIENT_SETTINGS,
};

// ── Server Settings Patch (replace with a Schema.deepPartial if available) ──────────────────────────────────────────

const ModelSelectionPatch = Schema.Struct({
  instanceId: Schema.optionalKey(ProviderInstanceId),
  model: Schema.optionalKey(TrimmedNonEmptyString),
  options: Schema.optionalKey(ProviderOptionSelections),
});

const CodexSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  homePath: Schema.optionalKey(Schema.String),
  shadowHomePath: Schema.optionalKey(Schema.String),
  apiBaseUrl: Schema.optionalKey(Schema.String),
  apiKey: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

const ClaudeSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  homePath: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
  launchArgs: Schema.optionalKey(Schema.String),
  autoCompact: Schema.optionalKey(Schema.String),
  autoCompactWindow: Schema.optionalKey(Schema.String),
});

const CursorSettingsPatch = Schema.Struct({
  usageExportPath: Schema.optionalKey(Schema.String),
  usageExportAccountKey: Schema.optionalKey(Schema.String),
  usageExportUserEmail: Schema.optionalKey(Schema.String),
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  apiEndpoint: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

const CopilotSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

const GrokSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

const OpenCodeSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  binaryPath: Schema.optionalKey(Schema.String),
  serverUrl: Schema.optionalKey(Schema.String),
  serverPassword: Schema.optionalKey(Schema.String),
  customModels: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const ServerSettingsPatch = Schema.Struct({
  initialModelSelection: Schema.optionalKey(Schema.NullOr(InitialModelSelection)),
  runSetupScript: Schema.optionalKey(Schema.Boolean),
  projectPreferences: Schema.optionalKey(
    Schema.Record(
      TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
      Schema.NullOr(ProjectPreferencesPatch),
    ).check(
      Schema.makeFilter((entries) =>
        Object.keys(entries).length <= 1000 ? undefined : "Too many project preference patches",
      ),
    ),
  ),
  /** Compare only the fields being edited; unrelated concurrent edits remain independent. */
  expectedNodePreferences: Schema.optionalKey(ProjectPreferencesPatch),
  expectedProjectPreferences: Schema.optionalKey(
    Schema.Record(TrimmedNonEmptyString.check(Schema.isMaxLength(256)), ProjectPreferencesExpected),
  ),
  environmentIcon: Schema.optionalKey(Schema.NullOr(EnvironmentMachineKind)),
  // Server settings
  responseStreamingMode: Schema.optionalKey(ResponseStreamingMode),
  /**
   * Older clients and Agent Control's `legacyTokenStreaming` change still write this key.
   * True selects `token`; false leaves `token` for the default and keeps any other mode.
   * `responseStreamingMode` wins when a patch carries both.
   */
  enableLegacyTokenStreaming: Schema.optionalKey(Schema.Boolean),
  enableProviderUpdateChecks: Schema.optionalKey(Schema.Boolean),
  automaticUpdates: Schema.optionalKey(Schema.Boolean),
  lowerAgentProcessPriority: Schema.optionalKey(Schema.Boolean),
  continueThreadsAfterRestart: Schema.optionalKey(Schema.Boolean),
  devicesEnabled: Schema.optionalKey(Schema.Boolean),
  agentDevicesEnabled: Schema.optionalKey(Schema.Boolean),
  previewPortForwarding: Schema.optionalKey(Schema.Boolean),
  deviceOnboardingCompleted: Schema.optionalKey(Schema.Boolean),
  deviceHosts: Schema.optionalKey(
    Schema.Array(DeviceSshHost).check(Schema.isMaxLength(DEVICE_SSH_HOST_LIMIT)),
  ),
  autoResumeLimitedThreads: Schema.optionalKey(Schema.Boolean),
  snoozeLimitedThreads: Schema.optionalKey(Schema.Boolean),
  handOffLimitedThreads: Schema.optionalKey(Schema.Boolean),
  newThreadsAvoidLimitedAccounts: Schema.optionalKey(Schema.Boolean),
  newThreadsProviderFallback: Schema.optionalKey(NewThreadProviderFallbackMode),
  usageFallbackProviders: Schema.optionalKey(
    Schema.Struct({ order: UsageFallbackProviderList, excluded: UsageFallbackProviderList }),
  ),
  promptSuggestions: Schema.optionalKey(Schema.Boolean),
  threadTitleMaxWords: Schema.optionalKey(ThreadTitleMaxWords),
  storageRetention: Schema.optionalKey(StorageRetentionPolicyInput),
  projectStorageRetention: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(StorageRetentionPolicyInput)),
  ),
  lifecycleSuggestions: Schema.optionalKey(LifecycleSuggestionPolicyInput),
  projectLifecycleSuggestions: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(LifecycleSuggestionPolicyInput)),
  ),
  worktreeRoot: Schema.optionalKey(WorktreeRoot),
  chatsRoot: Schema.optionalKey(WorktreeRoot),
  chatFolderCleanupAfterDays: Schema.optionalKey(ChatFolderCleanupAfterDays),
  worktreeSubmodules: Schema.optionalKey(WorktreeSubmodules),
  projectWorktreeSubmodules: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(WorktreeSubmodules)),
  ),
  projectWorktreeRoots: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(WorktreeRoot)),
  ),
  worktreeBranchPrefix: Schema.optionalKey(WorktreeBranchPrefix),
  worktreeBranchChangeTypes: Schema.optionalKey(Schema.Boolean),
  worktreeDependencyReuse: Schema.optionalKey(Schema.Boolean),
  defaultThreadEnvMode: Schema.optionalKey(ThreadEnvMode),
  defaultAgentTokenMode: Schema.optionalKey(AgentTokenMode),
  tokenSaving: Schema.optionalKey(Schema.Boolean),
  addProjectBaseDirectory: Schema.optionalKey(Schema.String),
  textGenerationModelSelection: Schema.optionalKey(ModelSelectionPatch),
  commitMessageInstructions: Schema.optionalKey(GitWritingInstructions),
  pullRequestInstructions: Schema.optionalKey(GitWritingInstructions),
  gitWritingStyle: Schema.optionalKey(GitWritingStyle),
  projectGitWritingStyle: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(GitWritingStyle)),
  ),
  pullRequestTemplates: Schema.optionalKey(Schema.Boolean),
  threadAutoSettleAfterDays: Schema.optionalKey(SidebarAutoSettleAfterDays),
  /**
   * Applies the patch only while the node's rule is still this (`"absent"`: never set), so of
   * two clients handing a node their rule at once, the first one's stands.
   */
  expectedThreadAutoSettleAfterDays: Schema.optionalKey(
    Schema.Union([Schema.Literal("absent"), SidebarAutoSettleAfterDays]),
  ),
  providerEventLogs: Schema.optionalKey(Schema.NullOr(ProviderEventLogMode)),
  observability: Schema.optionalKey(
    Schema.Struct({
      otlpTracesUrl: Schema.optionalKey(Schema.String),
      otlpMetricsUrl: Schema.optionalKey(Schema.String),
    }),
  ),
  agentControl: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.optionalKey(Schema.Boolean),
      delegation: Schema.optionalKey(
        Schema.Struct({
          maxDepth: Schema.optionalKey(Schema.NullOr(DelegationMaxDepth)),
          maxTasksPerTree: Schema.optionalKey(Schema.NullOr(DelegationMaxTasks)),
          maxConcurrentTasks: DelegationMaxConcurrentTasks,
        }),
      ),
    }),
  ),
  computerInstructions: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.optionalKey(Schema.Boolean),
      cua: Schema.optionalKey(ComputerInstructionsText),
      guarded: Schema.optionalKey(ComputerInstructionsText),
    }),
  ),
  localNetworkConnections: Schema.optionalKey(Schema.Boolean),
  nearbyDiscovery: Schema.optionalKey(Schema.Boolean),
  hubApps: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.optionalKey(Schema.Boolean),
      maxRuntimeMode: Schema.optionalKey(RuntimeMode),
      approvals: Schema.optionalKey(HubAppApprovals),
      commands: Schema.optionalKey(HubAppCommands),
    }),
  ),
  providers: Schema.optionalKey(
    Schema.Struct({
      codex: Schema.optionalKey(CodexSettingsPatch),
      claudeAgent: Schema.optionalKey(ClaudeSettingsPatch),
      copilot: Schema.optionalKey(CopilotSettingsPatch),
      cursor: Schema.optionalKey(CursorSettingsPatch),
      grok: Schema.optionalKey(GrokSettingsPatch),
      opencode: Schema.optionalKey(OpenCodeSettingsPatch),
    }),
  ),
  // Whole-map replacement for the new instance config. Patching individual
  // entries is intentionally out of scope: the map is small, and partial
  // patches risk leaving driver-specific config in a half-merged state.
  // The web UI sends a fully-formed map every time it edits this field.
  providerInstances: Schema.optionalKey(Schema.Record(ProviderInstanceId, ProviderInstanceConfig)),
  // Per-hub replacement; `null` removes the hub (and its stored management key).
  cliProxyHubs: Schema.optionalKey(
    Schema.Record(CliProxyHubId, Schema.NullOr(CliProxyHubConfigInput)),
  ),
  statisticsOutsideSessions: Schema.optionalKey(Schema.Boolean),
  /**
   * Per-server replacement; `null` removes the server (and its stored secrets). A sensitive
   * variable sent back with `valueRedacted` and no value keeps its stored secret.
   */
  mcpServers: Schema.optionalKey(
    Schema.Record(AgentMcpServerName, Schema.NullOr(AgentMcpServerConfig)),
  ),
  disabledSkills: Schema.optionalKey(DisabledSkills),
  // Per-project replacement; `null` (or empty switches) makes the project inherit again.
  projectAgentTools: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.NullOr(AgentToolOverrides)),
  ),
  // Per-model replacement; `null` removes the model's entry.
  usagePriceOverrides: Schema.optionalKey(
    Schema.Record(UsageModelId, Schema.NullOr(UsagePriceOverride)),
  ),
  // Per-key replacement; `null` removes the entry (shared with the zero stamp). Only shareable
  // keys are accepted. Never send this key to a node without the `settingsSharing` capability.
  settingsSharing: Schema.optionalKey(
    Schema.Record(SettingsSharingKeyName, Schema.NullOr(SettingsSharingPatchEntry)).check(
      settingsSharingEntryLimit,
    ),
  ),
});
export type ServerSettingsPatch = typeof ServerSettingsPatch.Type;

export const ClientSettingsPatch = /* @__PURE__ */ Schema.Struct({
  localOnboardingCompletedEnvironmentIds: Schema.optionalKey(Schema.Array(EnvironmentId)),
  whatsNewAfterUpdate: Schema.optionalKey(Schema.Boolean),
  confirmThreadArchive: Schema.optionalKey(Schema.Boolean),
  confirmThreadDelete: Schema.optionalKey(Schema.Boolean),
  temporaryChatRule: Schema.optionalKey(TemporaryThreadRule),
  confirmThreadUnpin: Schema.optionalKey(Schema.Boolean),
  diffIgnoreWhitespace: Schema.optionalKey(Schema.Boolean),
  diffWordWrap: Schema.optionalKey(Schema.Boolean),
  changeRequestLinkTarget: Schema.optionalKey(ChangeRequestLinkTarget),
  followUpBehavior: Schema.optionalKey(FollowUpBehavior),
  sendShortcut: Schema.optionalKey(SendShortcut),
  claudeResumeReview: Schema.optionalKey(Schema.Boolean),
  usageLimitWarnings: Schema.optionalKey(Schema.Boolean),
  privateThreadTags: Schema.optionalKey(Schema.Array(Schema.String)),
  nodeRouteOrder: Schema.optionalKey(NodeRouteOrder),
  nodeRouteOrderByEnvironment: Schema.optionalKey(Schema.Record(EnvironmentId, NodeRouteOrder)),
  hubOnlyEnvironmentIds: Schema.optionalKey(Schema.Array(EnvironmentId)),
  chatWidth: Schema.optionalKey(ChatWidth),
  deviceAutoShowFloating: Schema.optionalKey(Schema.Boolean),
  favorites: Schema.optionalKey(Schema.Array(ModelFavorite)),
  providerModelPreferences: Schema.optionalKey(
    Schema.Record(
      ProviderInstanceId,
      Schema.Struct({
        hiddenModels: Schema.Array(Schema.String).pipe(
          Schema.withDecodingDefault(Effect.succeed([])),
        ),
        modelOrder: Schema.Array(Schema.String).pipe(
          Schema.withDecodingDefault(Effect.succeed([])),
        ),
      }),
    ),
  ),
  sidebarProjectGroupingMode: Schema.optionalKey(SidebarProjectGroupingMode),
  sidebarProjectGroupingOverrides: Schema.optionalKey(
    Schema.Record(TrimmedNonEmptyString, SidebarProjectGroupingMode),
  ),
  sidebarProjectSortOrder: Schema.optionalKey(SidebarProjectSortOrder),
  sidebarThreadSortOrder: Schema.optionalKey(SidebarThreadSortOrder),
  sidebarAutoSettleAfterDays: Schema.optionalKey(SidebarAutoSettleAfterDays),
  timestampFormat: Schema.optionalKey(TimestampFormat),
  language: Schema.optionalKey(UiLanguage),
  preferredEditor: Schema.optionalKey(Schema.NullOr(EditorId)),
  gitStatusPollIntervalMs: Schema.optionalKey(GitStatusPollIntervalMs),
  sourceControlRefreshMode: Schema.optionalKey(SourceControlRefreshMode),
  notifyOnTurnCompleteWhenUnfocused: Schema.optionalKey(Schema.Boolean),
  threadNotificationSound: Schema.optionalKey(Schema.Boolean),
  threadNotificationToasts: Schema.optionalKey(Schema.Boolean),
  dictationSource: Schema.optionalKey(DictationSource),
  dictationLanguage: Schema.optionalKey(DictationLanguageSetting),
  dictationOpenRouterModel: Schema.optionalKey(VoiceCloudModelId),
  readAloudVoice: Schema.optionalKey(ReadAloudVoiceSetting),
  readAloudRate: Schema.optionalKey(ReadAloudRate),
  readAloudSkipCode: Schema.optionalKey(Schema.Boolean),
});
export type ClientSettingsPatch = typeof ClientSettingsPatch.Type;
