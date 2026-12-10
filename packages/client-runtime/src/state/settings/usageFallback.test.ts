import { describe, expect, it } from "vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelSelection,
  type ServerProvider,
} from "@ryco/contracts";
import type { ModelFavorite } from "@ryco/contracts/settings";

import type { StickyModelSelectionState } from "./projectPreferences.ts";
import {
  describeNewDraftUsageFallback,
  resolveNewDraftUsageFallback,
  type NewDraftProviderFallbackSettings,
  type NewDraftRequirements,
  type NewDraftUsageFallback,
  moveUsageFallbackProvider,
  setUsageFallbackProviderExcluded,
  usageFallbackProviderRows,
} from "./usageFallback.ts";

const provider = (instanceId: string, driver: string, displayName: string): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(driver),
  displayName,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  availability: "available",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-04T09:00:00.000Z",
  models: [
    { slug: "claude-sonnet-4-5", name: "Sonnet 4.5", isCustom: false, capabilities: null },
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
});

const providers = [
  provider("claudeAgent", "claudeAgent", "Claude"),
  provider("codex", "codex", "Codex"),
  provider("grok", "grok", "Grok"),
];
const claude = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-sonnet-4-5" };
const codex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4", options: [] };
const resetAt = "2026-10-04T12:00:00.000Z";

describe("describeNewDraftUsageFallback", () => {
  const base = { from: claude, resetAt, skipped: [] };

  it("offers another provider, says until when, and what was skipped", () => {
    const fallback: NewDraftUsageFallback = {
      ...base,
      kind: "provider",
      action: "offered",
      to: codex,
      skipped: [
        { instanceId: ProviderInstanceId.make("grok"), reason: "signed-out", resetAt: null },
      ],
    };
    const copy = describeNewDraftUsageFallback(fallback, providers, "en-GB");
    expect(copy.title).toBe("Claude · Sonnet 4.5 is out of usage");
    expect(copy.description).toMatch(/^It resets .+\. No other Claude account has usage left; /);
    expect(copy.description).toContain("Codex · GPT-5.4 has.");
    expect(copy.description).toContain("Skipped: Grok (signed out).");
    expect(copy.action).toEqual({ label: "Use Codex · GPT-5.4", selection: codex });
    expect(copy.shownForInstanceId).toBe("claudeAgent");
  });

  it("offers the default back after a switch and shows on the new instance", () => {
    const copy = describeNewDraftUsageFallback(
      { ...base, resetAt: null, kind: "provider", action: "switched", to: codex },
      providers,
    );
    expect(copy.description).toBe(
      "No other Claude account has usage left, so this thread uses Codex · GPT-5.4. Its reset time is unknown.",
    );
    expect(copy.action?.label).toBe("Use Claude · Sonnet 4.5 anyway");
    expect(copy.shownForInstanceId).toBe("codex");
  });

  it("says plainly when nothing else can take the thread", () => {
    const copy = describeNewDraftUsageFallback(
      {
        ...base,
        kind: "provider",
        action: "none",
        to: null,
        skipped: [
          { instanceId: ProviderInstanceId.make("codex"), reason: "out-of-usage", resetAt: null },
        ],
      },
      providers,
    );
    expect(copy.action).toBeNull();
    expect(copy.description).toContain("No other provider with usage left can take this thread.");
    expect(copy.description).toContain("Skipped: Codex (out of usage).");
  });
});

describe("fallback provider order", () => {
  const value = {
    order: [ProviderInstanceId.make("grok"), ProviderInstanceId.make("gone")],
    excluded: [],
  };

  it("lists the saved order first, then the node's order, without unknown instances", () => {
    expect(usageFallbackProviderRows(providers, value).map((row) => row.instanceId)).toEqual([
      "grok",
      "claudeAgent",
      "codex",
    ]);
  });

  it("moves a row and saves the whole order; excluding keeps the order", () => {
    const rows = usageFallbackProviderRows(providers, value);
    const moved = moveUsageFallbackProvider(rows, value, ProviderInstanceId.make("codex"), -1);
    expect(moved.order).toEqual(["grok", "codex", "claudeAgent"]);
    expect(moveUsageFallbackProvider(rows, value, ProviderInstanceId.make("grok"), -1)).toBe(value);
    const excluded = setUsageFallbackProviderExcluded(moved, ProviderInstanceId.make("grok"), true);
    expect(excluded).toEqual({ order: moved.order, excluded: ["grok"] });
    expect(
      setUsageFallbackProviderExcluded(excluded, ProviderInstanceId.make("grok"), false).excluded,
    ).toEqual([]);
  });
});

describe("resolveNewDraftUsageFallback", () => {
  const NOW_MS = Date.parse("2026-10-04T10:00:00.000Z");
  const resetAt = "2026-10-04T12:00:00.000Z";
  const full = { primary: { usedPercent: 100, resetsAt: Date.parse(resetAt) / 1000 } };
  const snapshot = (
    instanceId: string,
    driver: string,
    overrides: Partial<ServerProvider> = {},
  ): ServerProvider =>
    ({
      instanceId: ProviderInstanceId.make(instanceId),
      driver: ProviderDriverKind.make(driver),
      enabled: true,
      installed: true,
      status: "ready",
      availability: "available",
      auth: { status: "authenticated" },
      models: [
        { slug: "claude-sonnet-4-5", name: "Sonnet", isCustom: false, capabilities: null },
        { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null },
      ],
      ...overrides,
    }) as ServerProvider;
  const defaultSelection: ModelSelection = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-sonnet-4-5",
    options: [],
  };
  const noSticky: StickyModelSelectionState = {
    stickyActiveProvider: null,
    stickyModelSelectionByProvider: {},
  };
  const offer: NewDraftProviderFallbackSettings = { mode: "offer", order: [], excluded: [] };
  const resolve = (
    providers: ReadonlyArray<ServerProvider>,
    options: {
      readonly enabled?: boolean;
      readonly explicit?: ModelSelection;
      readonly sticky?: StickyModelSelectionState;
      readonly providerFallback?: NewDraftProviderFallbackSettings | null;
      readonly favorites?: ReadonlyArray<ModelFavorite>;
      readonly requirements?: NewDraftRequirements;
    } = {},
  ) =>
    resolveNewDraftUsageFallback({
      selection: defaultSelection,
      explicit: options.explicit,
      sticky: options.sticky ?? noSticky,
      providers,
      enabled: options.enabled ?? true,
      providerFallback: options.providerFallback === undefined ? offer : options.providerFallback,
      favorites: options.favorites,
      requirements: options.requirements,
      nowMs: NOW_MS,
    });
  const limitedClaude = snapshot("claudeAgent", "claudeAgent", { rateLimits: full });
  // Codex's default is the first model it lists here.
  const codexInstance = () =>
    snapshot("codex", "codex", {
      models: [
        { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null },
        { slug: "claude-sonnet-4-5", name: "Sonnet", isCustom: false, capabilities: null },
      ],
    });

  it("keeps a default whose account has usage, an explicit choice, and the opt-outs", () => {
    const providers = [snapshot("claudeAgent", "claudeAgent"), snapshot("codex", "codex")];
    expect(resolve(providers)).toBeNull();
    const limited = [limitedClaude, snapshot("codex", "codex")];
    expect(resolve(limited, { explicit: defaultSelection })).toBeNull();
    expect(
      resolve(limited, {
        enabled: false,
        providerFallback: { mode: "off", order: [], excluded: [] },
      }),
    ).toBeNull();
    // A node without the provider fallback never moves a thread to another provider.
    expect(resolve(limited, { providerFallback: null })).toBeNull();
  });

  it("prefers the same model on another account of the same provider and switches", () => {
    expect(
      resolve([limitedClaude, snapshot("codex", "codex"), snapshot("claude-work", "claudeAgent")]),
    ).toEqual({
      from: defaultSelection,
      to: { ...defaultSelection, instanceId: "claude-work" },
      kind: "account",
      action: "switched",
      resetAt,
      skipped: [],
    });
  });

  it("leaves a provider with a second account alone when account switching is off", () => {
    expect(
      resolve([limitedClaude, snapshot("codex", "codex"), snapshot("claude-work", "claudeAgent")], {
        enabled: false,
      }),
    ).toBeNull();
  });

  it("offers another provider by default and switches only when the setting says so", () => {
    const providers = [limitedClaude, codexInstance()];
    const codex = { instanceId: "codex", model: "gpt-5.4", options: [] };
    expect(resolve(providers)).toMatchObject({ kind: "provider", action: "offered", to: codex });
    expect(
      resolve(providers, { providerFallback: { mode: "switch", order: [], excluded: [] } }),
    ).toMatchObject({ kind: "provider", action: "switched", to: codex });
    // Account switching off does not stop the provider fallback when there is no other account.
    expect(resolve(providers, { enabled: false })).toMatchObject({ action: "offered" });
  });

  it("tries the settings' order, then the last-used provider, then the node's order", () => {
    const providers = [limitedClaude, codexInstance(), snapshot("opencode", "opencode")];
    const lastUsed = {
      instanceId: ProviderInstanceId.make("opencode"),
      model: "gpt-5.4",
      options: [],
    };
    const sticky = {
      stickyActiveProvider: lastUsed.instanceId,
      stickyModelSelectionByProvider: { [lastUsed.instanceId]: lastUsed },
    };
    expect(resolve(providers, { sticky })?.to).toEqual(lastUsed);
    expect(
      resolve(providers, {
        sticky,
        providerFallback: {
          mode: "offer",
          order: [ProviderInstanceId.make("codex")],
          excluded: [],
        },
      })?.to?.instanceId,
    ).toBe("codex");
  });

  it("opens on the last-used model, else a favorite, else the provider's default", () => {
    const providers = [limitedClaude, codexInstance()];
    const codex = ProviderInstanceId.make("codex");
    expect(
      resolve(providers, { favorites: [{ provider: codex, model: "claude-sonnet-4-5" }] })?.to,
    ).toEqual({ instanceId: codex, model: "claude-sonnet-4-5", options: [] });
    expect(
      resolve(providers, {
        favorites: [{ provider: codex, model: "claude-sonnet-4-5" }],
        sticky: {
          stickyActiveProvider: null,
          stickyModelSelectionByProvider: {
            [codex]: { instanceId: codex, model: "gpt-5.4", options: [] },
          },
        },
      })?.to?.model,
    ).toBe("gpt-5.4");
    // A remembered model the instance no longer offers is passed over.
    expect(
      resolve(providers, { favorites: [{ provider: codex, model: "retired-model" }] })?.to?.model,
    ).toBe("gpt-5.4");
  });

  it("skips excluded, unready, limited and unsuitable providers and says why", () => {
    const providers = [
      limitedClaude,
      snapshot("codex-off", "codex", { enabled: false }),
      snapshot("cursor", "cursor", { auth: { status: "unauthenticated" } }),
      snapshot("copilot", "copilot", { status: "error" }),
      snapshot("devin", "devin", { rateLimits: full }),
      snapshot("grok", "grok"),
      snapshot("pi", "pi"),
      snapshot("opencode", "opencode", { supportsAskMode: true }),
    ];
    const result = resolve(providers, {
      providerFallback: { mode: "offer", order: [], excluded: [ProviderInstanceId.make("pi")] },
      requirements: { agentControl: true, interactionMode: "ask" },
    });
    expect(result).toMatchObject({ action: "none", to: null, resetAt });
    expect(result?.skipped).toEqual([
      { instanceId: "codex-off", reason: "disabled", resetAt: null },
      { instanceId: "cursor", reason: "signed-out", resetAt: null },
      { instanceId: "copilot", reason: "error", resetAt: null },
      { instanceId: "devin", reason: "out-of-usage", resetAt },
      { instanceId: "grok", reason: "no-agent-control", resetAt: null },
      { instanceId: "pi", reason: "excluded", resetAt: null },
      { instanceId: "opencode", reason: "no-agent-control", resetAt: null },
    ]);
    // Without Agent Control, Grok still cannot run an Ask thread; OpenCode can.
    expect(
      resolve(providers, { requirements: { agentControl: false, interactionMode: "ask" } }),
    ).toMatchObject({ action: "offered", to: { instanceId: "opencode" } });
  });

  it("tries other accounts first and lists them when none can take the thread", () => {
    const result = resolve([
      limitedClaude,
      snapshot("claude-work", "claudeAgent", { rateLimits: full }),
      snapshot("codex", "codex"),
    ]);
    expect(result).toMatchObject({ kind: "provider", action: "offered" });
    expect(result?.skipped).toEqual([
      { instanceId: "claude-work", reason: "out-of-usage", resetAt },
    ]);
  });
});
