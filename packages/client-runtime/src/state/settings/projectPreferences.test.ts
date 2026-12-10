import { describe, expect, it, vi } from "vitest";
import type {
  EffectiveProjectPreferences,
  EnvironmentApi,
  ModelSelection,
  PreferenceSource,
  ServerConfig,
  ServerProvider,
} from "@ryco/contracts";
import {
  DEFAULT_MODEL,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@ryco/contracts";
import {
  initialDraftModelSelection,
  readEffectiveProjectPreferences,
  resolveNewDraftModelSelection,
  resolveNewDraftUsageFallback,
  type NewDraftProviderFallbackSettings,
  type NewDraftRequirements,
  type StickyModelSelectionState,
} from "./projectPreferences.ts";
import type { ModelFavorite } from "@ryco/contracts/settings";
import { createComposerDraftStore, DraftId } from "../composer/draftStore.ts";

function config(enabled?: boolean) {
  return { environment: { capabilities: { projectPreferences: enabled } } } as ServerConfig;
}
describe("shared project preference reads", () => {
  it("negotiates support against current node capabilities after upgrades and rollbacks", async () => {
    const read = vi.fn(async () => ({ marker: "effective" }));
    const api = { server: { getProjectPreferences: read } } as unknown as EnvironmentApi;
    expect(
      await readEffectiveProjectPreferences({
        api,
        config: config(),
        projectId: ProjectId.make("p"),
      }),
    ).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(
      await readEffectiveProjectPreferences({
        api,
        config: config(true),
        projectId: ProjectId.make("p"),
      }),
    ).toEqual({ marker: "effective" });
    expect(read).toHaveBeenLastCalledWith({ projectId: "p" });
    expect(
      await readEffectiveProjectPreferences({
        api,
        config: config(false),
        projectId: ProjectId.make("p"),
      }),
    ).toBeNull();
    expect(read).toHaveBeenCalledOnce();
  });
  it("propagates disconnected/deleted project failures without guessing a replacement", async () => {
    const read = vi.fn(async () => {
      throw new Error("Project unavailable");
    });
    const api = { server: { getProjectPreferences: read } } as unknown as EnvironmentApi;
    await expect(
      readEffectiveProjectPreferences({
        api,
        config: config(true),
        projectId: ProjectId.make("gone"),
      }),
    ).rejects.toThrow("Project unavailable");
    await expect(
      readEffectiveProjectPreferences({ api: {}, config: config(true) } as never),
    ).rejects.toThrow("unavailable");
  });
});

describe("fresh target model presets", () => {
  const fallback = { instanceId: ProviderInstanceId.make("codex"), model: DEFAULT_MODEL };
  const traits = [
    { id: "reasoningEffort", value: "high" },
    { id: "fastMode", value: true },
  ];
  const preset = (model: string, options?: typeof traits) =>
    ({
      initialModelSelection: {
        value: { instanceId: fallback.instanceId, model, ...(options ? { options } : {}) },
        source: "project",
      },
    }) as unknown as EffectiveProjectPreferences;

  it("replaces sticky high/fast traits when the new project's preset omits options", () => {
    const store = createComposerDraftStore({
      storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      flushStorage: () => {},
      revokePreviewUrl: () => {},
      hydrateImages: () => [],
      readPersistedAttachmentIds: () => [],
    }).useComposerDraftStore;
    const oldDraft = DraftId.make("old");
    const newDraft = DraftId.make("new");
    const project = {
      environmentId: EnvironmentId.make("node"),
      projectId: ProjectId.make("project"),
    };
    store.getState().setLogicalProjectDraftThreadId("old-project", project, oldDraft);
    store.getState().setModelSelection(oldDraft, { ...fallback, options: traits });
    store.getState().setStickyModelSelection({ ...fallback, options: traits });
    store.getState().setLogicalProjectDraftThreadId("new-project", project, newDraft);
    store.getState().applyStickyState(newDraft);
    store
      .getState()
      .setModelSelection(
        newDraft,
        initialDraftModelSelection({ effective: preset("new-model"), fallback }),
      );
    expect(
      store.getState().getComposerDraft(newDraft)?.modelSelectionByProvider[fallback.instanceId],
    ).toEqual({
      ...fallback,
      model: "new-model",
    });
    expect(
      store.getState().getComposerDraft(oldDraft)?.modelSelectionByProvider[fallback.instanceId]
        ?.options,
    ).toEqual(traits);
    const explicit = { ...fallback, model: "caller-model", options: traits };
    expect(
      initialDraftModelSelection({ effective: preset("project-model"), fallback, explicit }),
    ).toEqual(explicit);
  });

  it("uses target legacy defaults after a capable node switches to an older node with the same project id", async () => {
    const apiA = {
      server: { getProjectPreferences: async () => preset("node-a-model", traits) },
    } as unknown as EnvironmentApi;
    const apiB = { server: {} } as EnvironmentApi;
    const projectId = ProjectId.make("same-project");
    const a = initialDraftModelSelection({
      effective: await readEffectiveProjectPreferences({
        api: apiA,
        config: config(true),
        projectId,
      }),
      fallback,
    });
    expect(a.model).toBe("node-a-model");
    const b = initialDraftModelSelection({
      effective: await readEffectiveProjectPreferences({ api: apiB, config: config(), projectId }),
      fallback,
    });
    expect(b).toEqual({ ...fallback, options: [] });
    expect(b).not.toEqual(a);
  });
});

describe("new draft model selection", () => {
  const codex = ProviderInstanceId.make("codex");
  const cursor = ProviderInstanceId.make("cursor");
  const claude = ProviderInstanceId.make("claudeAgent");
  const preferences = (value: ModelSelection, source: PreferenceSource) =>
    ({ initialModelSelection: { value, source } }) as unknown as EffectiveProjectPreferences;
  const builtin = preferences({ instanceId: codex, model: DEFAULT_MODEL }, "builtin");
  const provider = (
    instanceId: ProviderInstanceId,
    driver: string,
    state: Partial<ServerProvider> = {},
  ): ServerProvider =>
    ({
      instanceId,
      driver: ProviderDriverKind.make(driver),
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-10-28T00:00:00.000Z",
      models: [{ slug: `${driver}-default`, name: "Default", isCustom: false, capabilities: null }],
      slashCommands: [],
      skills: [],
      ...state,
    }) as ServerProvider;
  const signedOut = { status: "error", auth: { status: "unauthenticated" } } as const;
  const pending = { status: "warning", installed: false, auth: { status: "unknown" } } as const;
  const sticky = (...selections: ModelSelection[]): StickyModelSelectionState => ({
    stickyActiveProvider: selections[0]?.instanceId ?? null,
    stickyModelSelectionByProvider: Object.fromEntries(
      selections.map((selection) => [selection.instanceId, selection]),
    ),
  });
  const lastCursor = {
    instanceId: cursor,
    model: "composer-2",
    options: [{ id: "fastMode", value: true }],
  };

  it("opens on the last-used selection rather than Ryco's built-in default", () => {
    expect(
      resolveNewDraftModelSelection({
        effective: builtin,
        sticky: sticky(lastCursor),
        providers: [provider(codex, "codex"), provider(cursor, "cursor")],
      }),
    ).toEqual(lastCursor);
  });

  it("keeps a project or node preference over the last-used selection", () => {
    for (const source of ["project", "node", "legacy-project"] as const) {
      expect(
        resolveNewDraftModelSelection({
          effective: preferences({ instanceId: codex, model: "gpt-5.4" }, source),
          sticky: sticky(lastCursor),
          providers: [provider(codex, "codex"), provider(cursor, "cursor")],
        }),
      ).toEqual({ instanceId: codex, model: "gpt-5.4", options: [] });
    }
  });

  it("moves off a signed-out provider to the last-used one, else the first ready one", () => {
    const providers = [
      provider(codex, "codex", signedOut),
      provider(claude, "claudeAgent", signedOut),
      provider(cursor, "cursor"),
    ];
    const nodePreference = preferences({ instanceId: codex, model: "gpt-5.4" }, "node");
    expect(
      resolveNewDraftModelSelection({
        effective: nodePreference,
        sticky: sticky(lastCursor),
        providers,
      }),
    ).toEqual(lastCursor);
    expect(
      resolveNewDraftModelSelection({ effective: builtin, sticky: sticky(), providers }),
    ).toEqual({ instanceId: cursor, model: "cursor-default", options: [] });
    // A last-used selection on a provider that is now signed out is not kept either.
    expect(
      resolveNewDraftModelSelection({
        effective: builtin,
        sticky: sticky({ instanceId: claude, model: "claude-opus-4-6" }, lastCursor),
        providers,
      }),
    ).toEqual(lastCursor);
  });

  it("leaves the choice alone while providers are unknown or nothing else is ready", () => {
    const fallback = { instanceId: codex, model: DEFAULT_MODEL, options: [] };
    expect(
      resolveNewDraftModelSelection({ effective: builtin, sticky: sticky(), providers: [] }),
    ).toEqual(fallback);
    // Not probed yet: a pending snapshot is no reason to switch.
    expect(
      resolveNewDraftModelSelection({
        effective: builtin,
        sticky: sticky(),
        providers: [provider(codex, "codex", pending), provider(cursor, "cursor")],
      }),
    ).toEqual(fallback);
    expect(
      resolveNewDraftModelSelection({
        effective: builtin,
        sticky: sticky(),
        providers: [provider(codex, "codex", signedOut), provider(cursor, "cursor", pending)],
      }),
    ).toEqual(fallback);
  });

  it("moves off a last-used provider this node doesn't list", () => {
    // A custom instance that was deleted, or that only another node has.
    const lastMax = {
      instanceId: ProviderInstanceId.make("claude_max"),
      model: "claude-opus-4-6",
      options: [],
    };
    const fallback = { instanceId: codex, model: DEFAULT_MODEL, options: [] };
    expect(
      resolveNewDraftModelSelection({
        effective: builtin,
        sticky: sticky(lastMax),
        providers: [provider(codex, "codex")],
      }),
    ).toEqual(fallback);
    expect(
      resolveNewDraftModelSelection({
        effective: builtin,
        sticky: sticky(lastMax),
        providers: [provider(codex, "codex", signedOut), provider(claude, "claudeAgent")],
      }),
    ).toEqual({ instanceId: claude, model: "claudeAgent-default", options: [] });
    expect(
      resolveNewDraftModelSelection({
        effective: builtin,
        sticky: sticky(lastMax),
        providers: [provider(codex, "codex", pending)],
      }),
    ).toEqual(fallback);
    // Nothing can run: the built-in default, which the node lists, rather than the missing one.
    expect(
      resolveNewDraftModelSelection({
        effective: builtin,
        sticky: sticky(lastMax),
        providers: [provider(codex, "codex", signedOut), provider(claude, "claudeAgent", pending)],
      }),
    ).toEqual(fallback);
  });

  it("keeps a listed last-used provider that is ready or not probed yet, traits included", () => {
    const lastClaude = {
      instanceId: claude,
      model: "claude-opus-4-6",
      options: [{ id: "fastMode", value: true }],
    };
    for (const state of [{}, pending]) {
      expect(
        resolveNewDraftModelSelection({
          effective: builtin,
          sticky: sticky(lastClaude),
          providers: [provider(codex, "codex"), provider(claude, "claudeAgent", state)],
        }),
      ).toEqual(lastClaude);
    }
  });

  it("keeps a configured model whose probe failed, but not a last-used one", () => {
    // A version probe that timed out says nothing about sign-in; the next probe may pass.
    const probeFailed = { status: "error", auth: { status: "unknown" } } as const;
    const claudePreference = preferences({ instanceId: claude, model: "claude-opus-4-6" }, "node");
    const providers = [provider(codex, "codex"), provider(claude, "claudeAgent", probeFailed)];
    expect(
      resolveNewDraftModelSelection({ effective: claudePreference, sticky: sticky(), providers }),
    ).toEqual({ instanceId: claude, model: "claude-opus-4-6", options: [] });
    // Signed out or not installed is a reason to move even off a configured model.
    for (const state of [signedOut, { ...probeFailed, installed: false }]) {
      expect(
        resolveNewDraftModelSelection({
          effective: claudePreference,
          sticky: sticky(),
          providers: [provider(codex, "codex"), provider(claude, "claudeAgent", state)],
        }),
      ).toEqual({ instanceId: codex, model: "codex-default", options: [] });
    }
    expect(
      resolveNewDraftModelSelection({
        effective: builtin,
        sticky: sticky({ instanceId: claude, model: "claude-opus-4-6" }),
        providers,
      }),
    ).toEqual({ instanceId: codex, model: DEFAULT_MODEL, options: [] });
  });

  it("keeps an explicit choice and leaves a node without preferences to the sticky seed", () => {
    const explicit = { instanceId: codex, model: "caller-model" };
    expect(
      resolveNewDraftModelSelection({
        effective: builtin,
        explicit,
        sticky: sticky(lastCursor),
        providers: [provider(codex, "codex", signedOut), provider(cursor, "cursor")],
      }),
    ).toEqual({ ...explicit, options: [] });
    expect(
      resolveNewDraftModelSelection({
        effective: null,
        sticky: sticky(),
        providers: [provider(codex, "codex", signedOut), provider(cursor, "cursor")],
      }),
    ).toBeNull();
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
