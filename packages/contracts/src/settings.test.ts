import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ENVIRONMENT_MACHINE_KINDS, ExecutionEnvironmentPlatform } from "./environment.ts";
import { describe, expect, it } from "vite-plus/test";
import { Schema } from "effect";

import { ProviderInstanceId } from "./providerInstance.ts";
import { CliProxyHubId } from "./cliProxy.ts";
import { ChangeRequestTemplateListInput } from "./changeRequestReview.ts";
import {
  ClaudeSettings,
  ClientSettingsPatch,
  ClientSettingsSchema,
  DEFAULT_CHAT_WIDTH,
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_FOLLOW_UP_BEHAVIOR,
  DEFAULT_SEND_SHORTCUT,
  DEFAULT_SERVER_SETTINGS,
  SIDEBAR_AUTO_SETTLE_DAY_OPTIONS,
  SidebarAutoSettleAfterDays,
  ServerSettings,
  ServerSettingsPatch,
  SETTINGS_SHARING_STAMP_MAX_AT,
  USAGE_PRICE_OVERRIDE_LIMIT,
} from "./settings.ts";

const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const decodeClientSettingsPatch = Schema.decodeUnknownSync(ClientSettingsPatch);

describe("Inbox auto-settle settings", () => {
  it("defaults new and missing preferences to seven days", () => {
    expect(decodeClientSettings({}).sidebarAutoSettleAfterDays).toBe(7);
    expect(DEFAULT_CLIENT_SETTINGS.sidebarAutoSettleAfterDays).toBe(7);
  });

  it("accepts Off and the supported day presets, but rejects arbitrary values", () => {
    const decodeAutoSettle = Schema.decodeUnknownSync(SidebarAutoSettleAfterDays);
    for (const days of [null, ...SIDEBAR_AUTO_SETTLE_DAY_OPTIONS]) {
      expect(decodeAutoSettle(days)).toBe(days);
      expect(decodeClientSettingsPatch({ sidebarAutoSettleAfterDays: days })).toMatchObject({
        sidebarAutoSettleAfterDays: days,
      });
    }
    expect(() => decodeAutoSettle(2)).toThrow();
  });
});

describe("ServerSettings.threadAutoSettleAfterDays", () => {
  it("stays absent until a node sets it, and keeps Off apart from absent", () => {
    expect(Object.hasOwn(decodeServerSettings({}), "threadAutoSettleAfterDays")).toBe(false);
    expect(Object.hasOwn(DEFAULT_SERVER_SETTINGS, "threadAutoSettleAfterDays")).toBe(false);
    expect(
      decodeServerSettings({ threadAutoSettleAfterDays: null }).threadAutoSettleAfterDays,
    ).toBe(null);
    expect(decodeServerSettings({ threadAutoSettleAfterDays: 30 }).threadAutoSettleAfterDays).toBe(
      30,
    );
    expect(() => decodeServerSettings({ threadAutoSettleAfterDays: 2 })).toThrow();
  });

  it("patches the node rule, Off included, without touching the client key", () => {
    expect(decodeServerSettingsPatch({ threadAutoSettleAfterDays: 14 })).toEqual({
      threadAutoSettleAfterDays: 14,
    });
    expect(decodeServerSettingsPatch({ threadAutoSettleAfterDays: null })).toEqual({
      threadAutoSettleAfterDays: null,
    });
    expect(Object.hasOwn(decodeServerSettingsPatch({}), "threadAutoSettleAfterDays")).toBe(false);
    expect(Object.keys(ServerSettings.fields)).not.toContain("sidebarAutoSettleAfterDays");
  });
});

describe("Removed AI Focus settings", () => {
  it("decodes settings saved while AI Focus existed, dropping its keys", () => {
    const client = decodeClientSettings({
      aiFocusEnabled: true,
      aiFocusRefreshIntervalMs: 600_000,
    });
    expect(Object.hasOwn(client, "aiFocusEnabled")).toBe(false);
    expect(Object.hasOwn(client, "aiFocusRefreshIntervalMs")).toBe(false);
    const server = decodeServerSettings({
      inboxPriorityModelSelection: { instanceId: "claude", model: "claude-sonnet" },
    });
    expect(Object.hasOwn(server, "inboxPriorityModelSelection")).toBe(false);
  });
});

describe("Git writing instructions", () => {
  it("default to empty, trim, and stay within the prompt budget", () => {
    expect(decodeServerSettings({}).commitMessageInstructions).toBe("");
    expect(DEFAULT_SERVER_SETTINGS.pullRequestInstructions).toBe("");
    expect(
      decodeServerSettingsPatch({ pullRequestInstructions: "  Plain language.  " })
        .pullRequestInstructions,
    ).toBe("Plain language.");
    expect(() =>
      decodeServerSettingsPatch({ commitMessageInstructions: "x".repeat(4_001) }),
    ).toThrow();
  });
});

describe("thread unpin confirmation", () => {
  it("preserves low-friction unpinning for existing settings and supports an opt-in patch", () => {
    expect(decodeClientSettings({}).confirmThreadUnpin).toBe(false);
    expect(DEFAULT_CLIENT_SETTINGS.confirmThreadUnpin).toBe(false);
    expect(decodeClientSettingsPatch({ confirmThreadUnpin: true }).confirmThreadUnpin).toBe(true);
  });
});

describe("ClientSettings.sourceControlRefreshMode", () => {
  it("defaults legacy settings to automatic refresh", () => {
    expect(DEFAULT_CLIENT_SETTINGS.sourceControlRefreshMode).toBe("automatic");
    expect(decodeClientSettings({}).sourceControlRefreshMode).toBe("automatic");
  });

  it("decodes every supported mode and patches it independently", () => {
    for (const sourceControlRefreshMode of ["automatic", "reduced", "manual"] as const) {
      expect(decodeClientSettings({ sourceControlRefreshMode }).sourceControlRefreshMode).toBe(
        sourceControlRefreshMode,
      );
      expect(decodeClientSettingsPatch({ sourceControlRefreshMode }).sourceControlRefreshMode).toBe(
        sourceControlRefreshMode,
      );
    }
  });
});

describe("ClientSettings.followUpBehavior", () => {
  it("defaults existing settings to queueing follow-ups", () => {
    expect(DEFAULT_FOLLOW_UP_BEHAVIOR).toBe("queue");
    expect(DEFAULT_CLIENT_SETTINGS.followUpBehavior).toBe("queue");
    expect(decodeClientSettings({}).followUpBehavior).toBe("queue");
  });

  it("patches to steer and rejects unknown behaviours", () => {
    expect(decodeClientSettingsPatch({ followUpBehavior: "steer" }).followUpBehavior).toBe("steer");
    expect(decodeClientSettings({ followUpBehavior: "steer" }).followUpBehavior).toBe("steer");
    expect(() => decodeClientSettingsPatch({ followUpBehavior: "interrupt" })).toThrow();
  });
});

describe("ClientSettings.sendShortcut", () => {
  it("keeps Enter sending for settings saved before the choice existed", () => {
    expect(DEFAULT_SEND_SHORTCUT).toBe("enter");
    expect(DEFAULT_CLIENT_SETTINGS.sendShortcut).toBe("enter");
    expect(decodeClientSettings({ followUpBehavior: "steer" }).sendShortcut).toBe("enter");
  });

  it("accepts each shortcut and rejects unknown ones", () => {
    for (const sendShortcut of ["enter", "mod-enter-multiline", "mod-enter"] as const) {
      expect(decodeClientSettings({ sendShortcut }).sendShortcut).toBe(sendShortcut);
      expect(decodeClientSettingsPatch({ sendShortcut }).sendShortcut).toBe(sendShortcut);
    }
    expect(() => decodeClientSettingsPatch({ sendShortcut: "shift-enter" })).toThrow();
  });
});

describe("ClientSettings.changeRequestLinkTarget", () => {
  it("opens pull request links in Ryco for settings saved before the choice existed", () => {
    expect(DEFAULT_CLIENT_SETTINGS.changeRequestLinkTarget).toBe("ryco");
    expect(decodeClientSettings({ diffWordWrap: true }).changeRequestLinkTarget).toBe("ryco");
  });

  it("accepts each target and rejects unknown ones", () => {
    for (const changeRequestLinkTarget of ["ryco", "browser"] as const) {
      expect(decodeClientSettings({ changeRequestLinkTarget }).changeRequestLinkTarget).toBe(
        changeRequestLinkTarget,
      );
      expect(decodeClientSettingsPatch({ changeRequestLinkTarget }).changeRequestLinkTarget).toBe(
        changeRequestLinkTarget,
      );
    }
    expect(() => decodeClientSettingsPatch({ changeRequestLinkTarget: "editor" })).toThrow();
  });
});

describe("ClientSettings.claudeResumeReview", () => {
  it("keeps the review on for settings saved before the choice existed", () => {
    expect(DEFAULT_CLIENT_SETTINGS.claudeResumeReview).toBe(true);
    expect(decodeClientSettings({ sendShortcut: "mod-enter" }).claudeResumeReview).toBe(true);
  });

  it("keeps a turned-off review off and patches it on its own", () => {
    expect(decodeClientSettings({ claudeResumeReview: false }).claudeResumeReview).toBe(false);
    expect(decodeClientSettingsPatch({ claudeResumeReview: false })).toEqual({
      claudeResumeReview: false,
    });
    expect(() => decodeClientSettingsPatch({ claudeResumeReview: "off" })).toThrow();
  });
});

describe("ClientSettings.chatWidth", () => {
  it("keeps the comfortable width for settings saved before the choice existed", () => {
    expect(DEFAULT_CHAT_WIDTH).toBe("comfortable");
    expect(DEFAULT_CLIENT_SETTINGS.chatWidth).toBe("comfortable");
    expect(decodeClientSettings({ diffWordWrap: true }).chatWidth).toBe("comfortable");
  });

  it("accepts each width and rejects unknown ones", () => {
    for (const chatWidth of ["comfortable", "wide", "full"] as const) {
      expect(decodeClientSettings({ chatWidth }).chatWidth).toBe(chatWidth);
      expect(decodeClientSettingsPatch({ chatWidth }).chatWidth).toBe(chatWidth);
    }
    expect(() => decodeClientSettingsPatch({ chatWidth: "huge" })).toThrow();
  });
});

describe("ClientSettings thread alerts", () => {
  it("turns on notifications and toasts, but not sound, for settings saved before them", () => {
    for (const settings of [decodeClientSettings({}), DEFAULT_CLIENT_SETTINGS]) {
      expect(settings.notifyOnTurnCompleteWhenUnfocused).toBe(true);
      expect(settings.threadNotificationSound).toBe(false);
      expect(settings.threadNotificationToasts).toBe(true);
    }
  });

  it("keeps a switched-off desktop notification switch off", () => {
    expect(decodeClientSettings({ notifyOnTurnCompleteWhenUnfocused: false })).toMatchObject({
      notifyOnTurnCompleteWhenUnfocused: false,
      threadNotificationSound: false,
      threadNotificationToasts: true,
    });
  });

  it("patches each switch independently", () => {
    expect(
      decodeClientSettingsPatch({
        notifyOnTurnCompleteWhenUnfocused: false,
        threadNotificationSound: true,
        threadNotificationToasts: false,
      }),
    ).toEqual({
      notifyOnTurnCompleteWhenUnfocused: false,
      threadNotificationSound: true,
      threadNotificationToasts: false,
    });
    expect(decodeClientSettingsPatch({})).toEqual({});
    expect(() => decodeClientSettingsPatch({ threadNotificationSound: "on" })).toThrow();
  });
});

describe("ClientSettings voice", () => {
  it("keeps dictation on the device and reads code-free replies at normal speed by default", () => {
    for (const settings of [decodeClientSettings({}), DEFAULT_CLIENT_SETTINGS]) {
      expect(settings.dictationSource).toBe("device");
      expect(settings.dictationLanguage).toBe("");
      expect(settings.dictationOpenRouterModel).toBe("openai/whisper-large-v3-turbo");
      expect(settings.readAloudVoice).toBe("");
      expect(settings.readAloudRate).toBe(1);
      expect(settings.readAloudSkipCode).toBe(true);
    }
  });

  it("rejects an unknown dictation source and a speed outside the synthesis range", () => {
    expect(decodeClientSettingsPatch({ dictationSource: "openai" })).toEqual({
      dictationSource: "openai",
    });
    expect(() => decodeClientSettingsPatch({ dictationSource: "whisper" })).toThrow();
    expect(() => decodeClientSettingsPatch({ readAloudRate: 4 })).toThrow();
    expect(() => decodeClientSettingsPatch({ readAloudRate: 0.25 })).toThrow();
  });
});

describe("ServerSettings.responseStreamingMode", () => {
  it("defaults to paragraph streaming and ignores the retired keys", () => {
    expect(DEFAULT_SERVER_SETTINGS.responseStreamingMode).toBe("paragraph");
    expect(decodeServerSettings({}).responseStreamingMode).toBe("paragraph");
    expect(decodeServerSettings({ enableAssistantStreaming: true }).responseStreamingMode).toBe(
      "paragraph",
    );
  });

  it("round-trips every mode and rejects unknown ones", () => {
    for (const responseStreamingMode of ["turn", "paragraph", "token"] as const) {
      expect(decodeServerSettings({ responseStreamingMode }).responseStreamingMode).toBe(
        responseStreamingMode,
      );
      expect(decodeServerSettingsPatch({ responseStreamingMode }).responseStreamingMode).toBe(
        responseStreamingMode,
      );
    }
    expect(() => decodeServerSettingsPatch({ responseStreamingMode: "sentence" })).toThrow();
  });

  it("still accepts the legacy token switch in patches from older clients", () => {
    expect(
      decodeServerSettingsPatch({ enableLegacyTokenStreaming: true }).enableLegacyTokenStreaming,
    ).toBe(true);
  });
});

describe("ServerSettings.defaultAgentTokenMode", () => {
  it("defaults missing settings to off without changing explicit opt-ins", () => {
    expect(DEFAULT_SERVER_SETTINGS.defaultAgentTokenMode).toBe("off");
    expect(decodeServerSettings({}).defaultAgentTokenMode).toBe("off");
    expect(decodeServerSettings({ defaultAgentTokenMode: "balanced" }).defaultAgentTokenMode).toBe(
      "balanced",
    );
    expect(
      decodeServerSettings({ defaultAgentTokenMode: "aggressive" }).defaultAgentTokenMode,
    ).toBe("aggressive");
  });
});

describe("ServerSettings.enableProviderUpdateChecks", () => {
  it("defaults provider update checks on", () => {
    expect(DEFAULT_SERVER_SETTINGS.enableProviderUpdateChecks).toBe(true);
    expect(decodeServerSettings({}).enableProviderUpdateChecks).toBe(true);
  });

  it("can be disabled and round-trips through the settings patch", () => {
    expect(
      decodeServerSettings({ enableProviderUpdateChecks: false }).enableProviderUpdateChecks,
    ).toBe(false);
    expect(
      decodeServerSettingsPatch({ enableProviderUpdateChecks: false }).enableProviderUpdateChecks,
    ).toBe(false);
  });
});

describe("ServerSettings.lowerAgentProcessPriority", () => {
  it("defaults on, including settings files written before the key existed", () => {
    expect(DEFAULT_SERVER_SETTINGS.lowerAgentProcessPriority).toBe(true);
    expect(decodeServerSettings({}).lowerAgentProcessPriority).toBe(true);
  });

  it("can be turned off and round-trips through the settings patch", () => {
    expect(
      decodeServerSettings({ lowerAgentProcessPriority: false }).lowerAgentProcessPriority,
    ).toBe(false);
    expect(
      decodeServerSettingsPatch({ lowerAgentProcessPriority: false }).lowerAgentProcessPriority,
    ).toBe(false);
  });
});

describe("ServerSettings.continueThreadsAfterRestart", () => {
  it("defaults off, so old settings files decode without auto-continuation", () => {
    expect(DEFAULT_SERVER_SETTINGS.continueThreadsAfterRestart).toBe(false);
    expect(decodeServerSettings({}).continueThreadsAfterRestart).toBe(false);
  });

  it("can be enabled and round-trips through the settings patch", () => {
    expect(
      decodeServerSettings({ continueThreadsAfterRestart: true }).continueThreadsAfterRestart,
    ).toBe(true);
    expect(
      decodeServerSettingsPatch({ continueThreadsAfterRestart: true }).continueThreadsAfterRestart,
    ).toBe(true);
  });
});

describe("ServerSettings.automaticUpdates", () => {
  it("defaults off, so no node updates its provider CLIs unattended unless its owner opts in", () => {
    expect(DEFAULT_SERVER_SETTINGS.automaticUpdates).toBe(false);
    expect(decodeServerSettings({}).automaticUpdates).toBe(false);
  });

  it("can be enabled and round-trips through the settings patch", () => {
    expect(decodeServerSettings({ automaticUpdates: true }).automaticUpdates).toBe(true);
    expect(decodeServerSettingsPatch({ automaticUpdates: true }).automaticUpdates).toBe(true);
  });
});

describe("ServerSettings.providerInstances (slice-2 invariant)", () => {
  it("defaults to an empty record so legacy configs without the key still decode", () => {
    expect(DEFAULT_SERVER_SETTINGS.providerInstances).toEqual({});
  });

  it("decodes a fully empty config (legacy on-disk shape) without complaint", () => {
    const decoded = decodeServerSettings({});
    expect(decoded.providerInstances).toEqual({});
    // Legacy `providers` struct is still hydrated with its per-driver defaults
    // so existing call sites keep working through the migration.
    expect(decoded.providers.codex.enabled).toBe(true);
    expect(decoded.providers.grok).toEqual({
      enabled: true,
      binaryPath: "grok",
      customModels: [],
    });
  });

  it("decodes a multi-instance map mixing first-party and fork drivers", () => {
    const decoded = decodeServerSettings({
      providerInstances: {
        codex_personal: {
          driver: "codex",
          displayName: "Codex (personal)",
          config: { homePath: "~/.codex_personal" },
        },
        codex_work: {
          driver: "codex",
          config: { homePath: "~/.codex_work" },
        },
        ollama_local: {
          driver: "ollama",
          displayName: "Ollama (local)",
          config: { endpoint: "http://localhost:11434" },
        },
      },
    });
    const personalId = ProviderInstanceId.make("codex_personal");
    const workId = ProviderInstanceId.make("codex_work");
    const ollamaId = ProviderInstanceId.make("ollama_local");

    expect(decoded.providerInstances[personalId]?.driver).toBe("codex");
    expect(decoded.providerInstances[workId]?.config).toEqual({ homePath: "~/.codex_work" });
    // Critical: a config naming a driver this build does not know about
    // (`ollama` is not in `ProviderDriverKind`) must round-trip without loss.
    // The runtime handles "driver not installed" — the schema must not.
    expect(decoded.providerInstances[ollamaId]?.driver).toBe("ollama");
    expect(decoded.providerInstances[ollamaId]?.config).toEqual({
      endpoint: "http://localhost:11434",
    });
  });

  it("rejects instance keys that violate the slug pattern", () => {
    expect(() =>
      decodeServerSettings({
        providerInstances: { "1bad": { driver: "codex" } },
      }),
    ).toThrow();
  });
});

describe("ServerSettingsPatch.providerInstances", () => {
  it("treats providerInstances as an optional whole-map replacement", () => {
    const patch = decodeServerSettingsPatch({});
    expect(patch.providerInstances).toBeUndefined();

    const replacement = decodeServerSettingsPatch({
      providerInstances: {
        codex_personal: { driver: "codex", config: { homePath: "~/.codex" } },
      },
    });
    expect(replacement.providerInstances).toBeDefined();
    expect(replacement.providerInstances?.[ProviderInstanceId.make("codex_personal")]?.driver).toBe(
      "codex",
    );
  });

  it("preserves a fork-defined driver entry through patch decoding", () => {
    const patch = decodeServerSettingsPatch({
      providerInstances: {
        ollama_local: {
          driver: "ollama",
          config: { endpoint: "http://localhost:11434" },
        },
      },
    });
    const ollamaId = ProviderInstanceId.make("ollama_local");
    expect(patch.providerInstances?.[ollamaId]?.driver).toBe("ollama");
  });
});

describe("ServerSettings.agentControl", () => {
  it("defaults Agent Control to disabled, including for legacy configs without the key", () => {
    expect(DEFAULT_SERVER_SETTINGS.agentControl.enabled).toBe(false);
    expect(decodeServerSettings({}).agentControl.enabled).toBe(false);
    expect(decodeServerSettings({ agentControl: {} }).agentControl.enabled).toBe(false);
  });

  it("round-trips an explicit opt-in and patches it independently", () => {
    expect(decodeServerSettings({ agentControl: { enabled: true } }).agentControl.enabled).toBe(
      true,
    );
    const patch = decodeServerSettingsPatch({ agentControl: { enabled: true } });
    expect(patch.agentControl?.enabled).toBe(true);
    expect(decodeServerSettingsPatch({}).agentControl).toBeUndefined();
  });
});

describe("ServerSettingsPatch.providers.grok", () => {
  it("decodes Grok binary and model overrides", () => {
    const patch = decodeServerSettingsPatch({
      providers: {
        grok: {
          binaryPath: "/opt/grok",
          customModels: ["grok-build"],
        },
      },
    });

    expect(patch.providers?.grok).toEqual({
      binaryPath: "/opt/grok",
      customModels: ["grok-build"],
    });
  });
});

describe("ClaudeSettings compaction keys", () => {
  const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

  it("defaults to Ryco's policy and the model's window", () => {
    expect(decodeClaudeSettings({})).toMatchObject({ autoCompact: "ryco", autoCompactWindow: "" });
  });

  it("keeps any text for the adapter to parse", () => {
    expect(
      decodeClaudeSettings({ autoCompact: " never ", autoCompactWindow: "200,000" }),
    ).toMatchObject({ autoCompact: "never", autoCompactWindow: "200,000" });
  });

  // Claude Code keeps its window as a number and auto-compact as a boolean, so a hand edit may
  // write either; neither may make the instance unavailable.
  it("decodes a hand-written number, boolean or null as text", () => {
    expect(decodeClaudeSettings({ autoCompact: true, autoCompactWindow: 200_000 })).toMatchObject({
      autoCompact: "true",
      autoCompactWindow: "200000",
    });
    expect(decodeClaudeSettings({ autoCompact: null, autoCompactWindow: null })).toMatchObject({
      autoCompact: "",
      autoCompactWindow: "",
    });
  });
});

describe("ClaudeSettings steer delivery", () => {
  const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

  it("joins a steered message at the next step unless the instance says otherwise", () => {
    expect(decodeClaudeSettings({})).toMatchObject({ steerDelivery: "nextStep" });
    expect(decodeClaudeSettings({ steerDelivery: "now" })).toMatchObject({ steerDelivery: "now" });
  });

  it("keeps any text for the adapter to resolve, so a typo never fails the instance", () => {
    expect(decodeClaudeSettings({ steerDelivery: " immediately " })).toMatchObject({
      steerDelivery: "immediately",
    });
    expect(decodeClaudeSettings({ steerDelivery: null })).toMatchObject({ steerDelivery: "" });
  });
});

describe("node-owned device icons", () => {
  it("defaults historical settings to Automatic", () => {
    expect(decodeServerSettings({}).environmentIcon).toBeNull();
  });
  it("accepts every icon and an explicit reset, while an omitted patch does not reset", () => {
    for (const environmentIcon of [null, ...ENVIRONMENT_MACHINE_KINDS]) {
      expect(decodeServerSettingsPatch({ environmentIcon })).toEqual({ environmentIcon });
      expect(decodeServerSettings({ environmentIcon }).environmentIcon).toBe(environmentIcon);
    }
    expect(decodeServerSettingsPatch({})).not.toHaveProperty("environmentIcon");
  });
  it("rejects arbitrary icon writes but can read a future node's configuration", () => {
    expect(() => decodeServerSettingsPatch({ environmentIcon: "future-device" })).toThrow();
    expect(decodeServerSettings({ environmentIcon: "future-device" }).environmentIcon).toBeNull();
    expect(
      Schema.decodeUnknownSync(ExecutionEnvironmentPlatform)({
        os: "linux",
        arch: "x64",
        machine: "future-device",
      }).machine,
    ).toBeNull();
  });
});

describe("worktree branch prefix settings", () => {
  it("defaults historical settings to the legacy namespace", () => {
    expect(decodeServerSettings({}).worktreeBranchPrefix).toBe("ryco");
    expect(DEFAULT_SERVER_SETTINGS.worktreeBranchPrefix).toBe("ryco");
    expect(decodeServerSettingsPatch({})).not.toHaveProperty("worktreeBranchPrefix");
    expect(decodeServerSettings({}).worktreeBranchChangeTypes).toBe(true);
    expect(
      decodeServerSettings({ worktreeBranchChangeTypes: false }).worktreeBranchChangeTypes,
    ).toBe(false);
  });

  it.each(["", "team", "Team/agents", "team.v2", "agent_work", "team-1"])(
    "accepts %j",
    (prefix) => {
      expect(decodeServerSettings({ worktreeBranchPrefix: prefix }).worktreeBranchPrefix).toBe(
        prefix,
      );
      expect(decodeServerSettingsPatch({ worktreeBranchPrefix: prefix }).worktreeBranchPrefix).toBe(
        prefix,
      );
    },
  );

  it("trims surrounding whitespace", () => {
    expect(
      decodeServerSettingsPatch({ worktreeBranchPrefix: " team/agents " }).worktreeBranchPrefix,
    ).toBe("team/agents");
  });

  it.each([
    "/team",
    "team/",
    "team//agents",
    "-team",
    ".team",
    "team/.hidden",
    "team..agents",
    "team.lock",
    "team.lock/agents",
    "team.",
    "team agents",
    "team:agents",
    "team?",
    "team*",
    "team[",
    "team\\agents",
    "team~",
    "team^",
    "team@{1}",
    // A line separator must not hide what follows it from the checks.
    "team\u2028..agents",
    "team\u2029/.hidden",
    "team\u2028/x.lock",
    "team\u2028.",
    "a".repeat(129),
  ])("rejects invalid Git namespace %j", (prefix) => {
    expect(() => decodeServerSettings({ worktreeBranchPrefix: prefix })).toThrow();
    expect(() => decodeServerSettingsPatch({ worktreeBranchPrefix: prefix })).toThrow();
  });
});

describe("worktree root settings", () => {
  it("defaults old settings to managed roots with no overrides", () => {
    const settings = decodeServerSettings({});
    expect(settings.worktreeRoot).toBe("");
    expect(settings.projectWorktreeRoots).toEqual({});
    expect(decodeServerSettingsPatch({})).not.toHaveProperty("worktreeRoot");
  });
  it("accepts bounded server-local inputs and explicit inheritance resets", () => {
    expect(
      decodeServerSettingsPatch({
        worktreeRoot: " ~/checkouts ",
        projectWorktreeRoots: { a: null },
      }),
    ).toMatchObject({ worktreeRoot: "~/checkouts", projectWorktreeRoots: { a: null } });
    expect(() => decodeServerSettingsPatch({ worktreeRoot: "x".repeat(4097) })).toThrow();
  });
});

describe("model effort favorite compatibility", () => {
  it("decodes legacy presets without assigning an effort and round-trips distinct efforts", () => {
    const favorites = [
      { provider: "codex", model: "gpt-5" },
      { provider: "codex_personal", model: "gpt-5", reasoningEffort: "low" },
      { provider: "codex_personal", model: "gpt-5", reasoningEffort: "high" },
    ];
    expect(decodeClientSettings({ favorites }).favorites).toEqual(favorites);
    const patch = decodeClientSettingsPatch({ favorites });
    expect(decodeClientSettings(JSON.parse(JSON.stringify(patch))).favorites).toEqual(favorites);
    expect(() =>
      decodeClientSettingsPatch({ favorites: [{ ...favorites[0], reasoningEffort: "" }] }),
    ).toThrow();
  });
});

// The exact pre-preset field schema, retained here to make the rollback limit
// executable rather than assuming how Effect handles excess properties.
describe("older favorite reader compatibility", () => {
  it("keeps current forward migration lossless but demonstrates old readers erase effort", () => {
    const favorites = [
      { provider: "codex", model: "gpt-5", reasoningEffort: "low" },
      { provider: "codex", model: "gpt-5", reasoningEffort: "high" },
    ];
    const oldReader = Schema.Array(
      Schema.Struct({ provider: ProviderInstanceId, model: TrimmedNonEmptyString }),
    );
    const oldFavorites = Schema.decodeUnknownSync(oldReader)(favorites);
    expect(oldFavorites).toEqual([
      { provider: "codex", model: "gpt-5" },
      { provider: "codex", model: "gpt-5" },
    ]);
    // The pre-feature toggle used findIndex + splice, removing only one match.
    const oldToggleResult = [...oldFavorites];
    oldToggleResult.splice(
      oldToggleResult.findIndex(
        (favorite) => favorite.provider === "codex" && favorite.model === "gpt-5",
      ),
      1,
    );
    expect(oldToggleResult).toHaveLength(1);
    expect(decodeClientSettings({ favorites }).favorites).toEqual(favorites);
    expect(decodeClientSettings({ favorites: oldFavorites }).favorites).toEqual(oldFavorites);
  });
});

describe("worktree submodule settings", () => {
  it("preserves recursive defaults for old settings", () => {
    expect(decodeServerSettings({})).toMatchObject({
      worktreeSubmodules: "recursive",
      projectWorktreeSubmodules: {},
    });
    expect(decodeServerSettingsPatch({})).not.toHaveProperty("worktreeSubmodules");
  });
  it.each(["recursive", "top-level", "none"])("accepts %s at node and project scopes", (mode) => {
    expect(
      decodeServerSettingsPatch({
        worktreeSubmodules: mode,
        projectWorktreeSubmodules: { a: mode, b: null },
      }),
    ).toEqual({ worktreeSubmodules: mode, projectWorktreeSubmodules: { a: mode, b: null } });
  });
  it.each(["disabled", "topLevel", "", false, 0, null, {}])("rejects invalid mode %j", (mode) => {
    expect(() => decodeServerSettings({ worktreeSubmodules: mode })).toThrow();
    expect(() => decodeServerSettingsPatch({ worktreeSubmodules: mode })).toThrow();
    if (mode !== null)
      expect(() => decodeServerSettingsPatch({ projectWorktreeSubmodules: { a: mode } })).toThrow();
  });
});

it("preserves explicit Cursor export settings through node settings patches", () => {
  const cursor = {
    usageExportPath: "/fixture/exports",
    usageExportAccountKey: "synthetic-team",
    usageExportUserEmail: "fixture@example.invalid",
  };
  expect(decodeServerSettingsPatch({ providers: { cursor } }).providers?.cursor).toEqual(cursor);
  expect(decodeServerSettings({ providers: { cursor } }).providers.cursor).toMatchObject(cursor);
  expect(decodeServerSettings({}).providers.cursor.usageExportPath).toBeUndefined();
});

describe("ServerSettings usage-limit recovery", () => {
  it("defaults both usage-limit settings off", () => {
    expect(DEFAULT_SERVER_SETTINGS.autoResumeLimitedThreads).toBe(false);
    expect(DEFAULT_SERVER_SETTINGS.snoozeLimitedThreads).toBe(false);
    const decoded = decodeServerSettings({});
    expect(decoded.autoResumeLimitedThreads).toBe(false);
    expect(decoded.snoozeLimitedThreads).toBe(false);
  });

  it("accepts both keys in a settings patch", () => {
    const patch = decodeServerSettingsPatch({
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: true,
    });
    expect(patch.autoResumeLimitedThreads).toBe(true);
    expect(patch.snoozeLimitedThreads).toBe(true);
  });
});

describe("ServerSettingsPatch strict entries", () => {
  const decodePatch = Schema.decodeUnknownExit(ServerSettingsPatch);

  it("accepts optional Cloudflare credentials and their saved-secret marker", () => {
    const hubId = CliProxyHubId.make("home");
    const hub = {
      url: "https://hub.example",
      managementKey: "",
      managementKeyRedacted: true,
      enabled: true,
      cloudflareAccessClientId: "token.access",
      cloudflareAccessClientSecret: "",
      cloudflareAccessClientSecretRedacted: true,
    };
    expect(
      decodeServerSettingsPatch({ cliProxyHubs: { home: hub } }).cliProxyHubs?.[hubId],
    ).toEqual(hub);
    expect(decodeServerSettings({ cliProxyHubs: { home: hub } }).cliProxyHubs[hubId]).toEqual(hub);
    expect(
      decodeServerSettings({ cliProxyHubs: { home: { url: hub.url } } }).cliProxyHubs[hubId]
        ?.cloudflareAccessClientId,
    ).toBeUndefined();
  });

  it("rejects partial hub entries so a missing key never reads as removing the stored key", () => {
    expect(decodePatch({ cliProxyHubs: { home: { url: "http://127.0.0.1:8317" } } })._tag).toBe(
      "Failure",
    );
    expect(
      decodePatch({
        cliProxyHubs: {
          home: {
            url: "http://127.0.0.1:8317",
            managementKey: "",
            managementKeyRedacted: true,
            enabled: true,
          },
          old: null,
        },
      })._tag,
    ).toBe("Success");
  });

  it("rejects partial retention and lifecycle policies instead of resetting their other fields", () => {
    expect(decodePatch({ storageRetention: { temporaryDataDays: 7 } })._tag).toBe("Failure");
    expect(decodePatch({ lifecycleSuggestions: { archiveInactiveThreadsDays: 10 } })._tag).toBe(
      "Failure",
    );
    expect(decodePatch({ projectStorageRetention: { project: { automatic: true } } })._tag).toBe(
      "Failure",
    );
    expect(
      decodePatch({
        lifecycleSuggestions: { archiveInactiveThreadsDays: 10, removeArchivedCheckoutsDays: null },
      })._tag,
    ).toBe("Success");
  });

  it("still decodes sparse persisted policies with per-field defaults", () => {
    const settings = decodeServerSettings({
      lifecycleSuggestions: { archiveInactiveThreadsDays: 14 },
      storageRetention: { automatic: true },
    });
    expect(settings.lifecycleSuggestions).toEqual({
      archiveInactiveThreadsDays: 14,
      removeArchivedCheckoutsDays: 7,
    });
    expect(settings.storageRetention).toEqual({
      automatic: true,
      completedWorktreeDays: null,
      temporaryDataDays: null,
    });
  });
});

describe("git writing style settings", () => {
  it("decodes old settings to the repository style with no project overrides", () => {
    expect(decodeServerSettings({})).toMatchObject({
      gitWritingStyle: "repository",
      projectGitWritingStyle: {},
    });
    expect(decodeServerSettingsPatch({})).not.toHaveProperty("gitWritingStyle");
  });
  it.each(["default", "repository", "conventional"])(
    "accepts %s for the node and a project",
    (style) => {
      expect(
        decodeServerSettingsPatch({
          gitWritingStyle: style,
          projectGitWritingStyle: { a: style, b: null },
        }),
      ).toEqual({ gitWritingStyle: style, projectGitWritingStyle: { a: style, b: null } });
    },
  );
  it.each(["custom", "Conventional", "", false, null, {}])(
    "rejects the invalid style %j",
    (style) => {
      expect(() => decodeServerSettings({ gitWritingStyle: style })).toThrow();
      expect(() => decodeServerSettingsPatch({ gitWritingStyle: style })).toThrow();
      if (style !== null)
        expect(() => decodeServerSettingsPatch({ projectGitWritingStyle: { a: style } })).toThrow();
    },
  );
});

describe("pull request template settings and listing input", () => {
  const decodeListInput = Schema.decodeUnknownSync(ChangeRequestTemplateListInput);

  it("turns pull request templates on for old settings and patches the switch alone", () => {
    expect(decodeServerSettings({}).pullRequestTemplates).toBe(true);
    expect(decodeServerSettingsPatch({ pullRequestTemplates: false })).toEqual({
      pullRequestTemplates: false,
    });
    expect(() => decodeServerSettingsPatch({ pullRequestTemplates: "no" })).toThrow();
  });

  it("takes a branch name as the base, never revision syntax", () => {
    for (const base of ["main", "release/2026.10", "refs/heads/main"]) {
      expect(decodeListInput({ cwd: "/repo", baseRefName: base }).baseRefName).toBe(base);
    }
    expect(decodeListInput({ cwd: "/repo" })).toEqual({ cwd: "/repo" });
    for (const base of [":/fix", "main:docs", "main@{1}", "@{-1}", "-x", "a..b", "a b", "main^"]) {
      expect(() => decodeListInput({ cwd: "/repo", baseRefName: base })).toThrow();
    }
  });
});

describe("ServerSettings.usagePriceOverrides", () => {
  const decode = Schema.decodeUnknownExit(ServerSettings);
  const decodePatch = Schema.decodeUnknownExit(ServerSettingsPatch);
  const price = { inputUsdPerMillion: 3, outputUsdPerMillion: 15 };

  it("defaults to no overrides and keeps prices, optional cache prices and mappings", () => {
    expect(DEFAULT_SERVER_SETTINGS.usagePriceOverrides).toEqual({});
    const overrides = {
      "kimi-k3": { price: { ...price, cacheReadUsdPerMillion: 0, cacheWriteUsdPerMillion: 3.75 } },
      "claude-preview": { mapTo: "claude-opus-5" },
      free: { price: { inputUsdPerMillion: 0, outputUsdPerMillion: 0 } },
    };
    expect(decodeServerSettings({ usagePriceOverrides: overrides }).usagePriceOverrides).toEqual(
      overrides,
    );
    expect(
      decodeServerSettings({ usagePriceOverrides: { " padded ": { mapTo: " target " } } })
        .usagePriceOverrides,
    ).toEqual({ padded: { mapTo: "target" } });
  });

  it("rejects prices out of bounds", () => {
    for (const bad of [
      { ...price, inputUsdPerMillion: -1 },
      { ...price, outputUsdPerMillion: 1_000_001 },
      { ...price, cacheReadUsdPerMillion: Number.NaN },
      { inputUsdPerMillion: 3 },
    ])
      expect(decode({ usagePriceOverrides: { model: { price: bad } } })._tag).toBe("Failure");
    expect(
      decode({ usagePriceOverrides: { model: { price: { ...price, inputUsdPerMillion: 1e6 } } } })
        ._tag,
    ).toBe("Success");
  });

  it("needs exactly one of a price and a mapping", () => {
    expect(decode({ usagePriceOverrides: { model: {} } })._tag).toBe("Failure");
    expect(decode({ usagePriceOverrides: { model: { price, mapTo: "other" } } })._tag).toBe(
      "Failure",
    );
    expect(decode({ usagePriceOverrides: { model: { mapTo: " " } } })._tag).toBe("Failure");
    expect(decodePatch({ usagePriceOverrides: { model: { price, mapTo: "other" } } })._tag).toBe(
      "Failure",
    );
  });

  it("rejects a model mapped to itself, in any case", () => {
    expect(decode({ usagePriceOverrides: { Model: { mapTo: "model" } } })._tag).toBe("Failure");
    expect(decode({ usagePriceOverrides: { model: { mapTo: "model[1m]" } } })._tag).toBe("Success");
  });

  it(`keeps at most ${USAGE_PRICE_OVERRIDE_LIMIT} entries`, () => {
    const entries = (count: number) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => [`model-${index}`, { price }]),
      );
    expect(decode({ usagePriceOverrides: entries(USAGE_PRICE_OVERRIDE_LIMIT) })._tag).toBe(
      "Success",
    );
    expect(decode({ usagePriceOverrides: entries(USAGE_PRICE_OVERRIDE_LIMIT + 1) })._tag).toBe(
      "Failure",
    );
  });

  it("patches single entries and removes them with null", () => {
    const patch = decodeServerSettingsPatch({
      usagePriceOverrides: { "kimi-k3": { price }, preview: null },
    });
    expect(patch.usagePriceOverrides).toEqual({ "kimi-k3": { price }, preview: null });
    expect(
      decodePatch({ usagePriceOverrides: { model: { price: { inputUsdPerMillion: 1 } } } })._tag,
    ).toBe("Failure");
  });
});

describe("settings sharing stamps", () => {
  const patch = (at: number) => ({
    settingsSharing: { worktreeBranchPrefix: { mode: "shared", stamp: { at, by: "client" } } },
  });

  it("accepts a stamp up to the maximum and refuses one beyond it", () => {
    expect(() => decodeServerSettingsPatch(patch(SETTINGS_SHARING_STAMP_MAX_AT))).not.toThrow();
    expect(() => decodeServerSettingsPatch(patch(SETTINGS_SHARING_STAMP_MAX_AT + 1))).toThrow();
    expect(() => decodeServerSettingsPatch(patch(Number.MAX_SAFE_INTEGER))).toThrow();
    expect(SETTINGS_SHARING_STAMP_MAX_AT).toBeLessThan(Number.MAX_SAFE_INTEGER);
  });
});
