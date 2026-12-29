import {
  DEFAULT_SERVER_SETTINGS,
  type ModelSelection,
  ProjectId,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@ryco/contracts";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  describeSelection,
  listAgents,
  resolveModelSelection,
  supportedRuntimeMode,
  type ModelRequest,
} from "./hubAppModels.ts";
import { CLAUDE, CODEX, providerFixture } from "./hubApps.fixtures.ts";

const project = { id: ProjectId.make("p1"), defaultModelSelection: null };

const settingsWith = (selection: ModelSelection | null): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  initialModelSelection: selection,
});
const claudeDefault = settingsWith({
  instanceId: CLAUDE.instanceId,
  model: "claude-fable-5-2",
  options: [{ id: "effort", value: "low" }],
});

const resolve = (
  request: Partial<ModelRequest> & { readonly providers?: ReadonlyArray<ServerProvider> },
) =>
  Effect.runPromise(
    resolveModelSelection({
      providers: [CODEX, CLAUDE],
      settings: claudeDefault,
      project,
      ...request,
    }).pipe(
      Effect.match({
        onSuccess: (selection) => selection as ModelSelection,
        onFailure: (failure) => ({ code: failure.code, message: failure.message }),
      }),
    ),
  );

/** The same model through a second provider, listed before the default one. */
const CURSOR = providerFixture({
  instanceId: "cursor",
  driver: "cursor",
  models: [
    { slug: "fable-5.2", name: "Fable 5.2" },
    { slug: "gpt-5.6", name: "GPT-5.6" },
    { slug: "composer-3", name: "Composer 3" },
  ],
});

describe("resolveModelSelection", () => {
  it("finds the model and level people name", async () => {
    expect(await resolve({ model: "fable 5.2", effort: "high" })).toEqual({
      instanceId: "claude",
      model: "claude-fable-5-2",
      options: [{ id: "effort", value: "high" }],
    });
    expect(await resolve({ model: "gpt 5.6 codex", effort: "extra high" })).toEqual({
      instanceId: "codex",
      model: "gpt-5.6-codex",
      options: [{ id: "reasoningEffort", value: "xhigh" }],
    });
    // The level may come with the name.
    expect(await resolve({ model: "Fable 5.2 high" })).toMatchObject({
      model: "claude-fable-5-2",
      options: [{ id: "effort", value: "high" }],
    });
  });

  it("uses the default model and keeps its options when nothing else is asked", async () => {
    const standing = {
      instanceId: "claude",
      model: "claude-fable-5-2",
      options: [{ id: "effort", value: "low" }],
    };
    expect(await resolve({})).toEqual(standing);
    expect(await resolve({ model: "fable 5.2" })).toEqual(standing);
    expect(await resolve({ effort: "high" })).toMatchObject({
      model: "claude-fable-5-2",
      options: [{ id: "effort", value: "high" }],
    });
  });

  it("prefers the project's own model over the node's", async () => {
    const settings = {
      ...claudeDefault,
      projectPreferences: {
        [project.id]: {
          initialModelSelection: { instanceId: CODEX.instanceId, model: "gpt-5.6" },
        },
      },
    };
    expect(await resolve({ settings })).toEqual({ instanceId: "codex", model: "gpt-5.6" });
  });

  it("drops saved options the model no longer has", async () => {
    const settings = settingsWith({
      instanceId: CLAUDE.instanceId,
      model: "claude-fable-5-1",
      options: [
        { id: "effort", value: "medium" },
        { id: "fastMode", value: true },
      ],
    });
    expect(await resolve({ settings })).toEqual({
      instanceId: "claude",
      model: "claude-fable-5-1",
    });
  });

  it("takes a model several agents offer from the default agent, then the first ready one", async () => {
    const providers = [CURSOR, CODEX, CLAUDE];
    expect(await resolve({ providers, model: "fable 5.2" })).toMatchObject({
      instanceId: "claude",
    });
    expect(await resolve({ providers, model: "gpt-5.6" })).toMatchObject({ instanceId: "cursor" });
    expect(await resolve({ providers, model: "gpt-5.6", agent: "Codex" })).toMatchObject({
      instanceId: "codex",
    });
    expect(await resolve({ providers, agent: "cursor" })).toMatchObject({ instanceId: "cursor" });
    const down = { ...CLAUDE, status: "error" as const, message: "Not signed in." };
    expect(await resolve({ providers: [down, CURSOR], model: "fable 5.2" })).toMatchObject({
      instanceId: "cursor",
    });
  });

  it("says what it has when a name fits nothing or too much", async () => {
    expect(await resolve({ model: "fable" })).toEqual({
      code: "ambiguous",
      message:
        'Several models of Claude fit "fable": "Claude Fable 5.2", "Claude Fable 5.1". Name one of them.',
    });
    expect(await resolve({ model: "fable 6" })).toEqual({
      code: "not-found",
      message:
        'There is no model called "fable 6" on this device. Close to it: "Claude Fable 5.2", "Claude Fable 5.1".',
    });
    expect(await resolve({ model: "fable 5.1", effort: "medium" })).toEqual({
      code: "not-found",
      message: 'Claude Fable 5.1 has no effort level "medium". It has "low", "high".',
    });
    expect(await resolve({ model: "haiku", effort: "high" })).toEqual({
      code: "invalid",
      message: "Claude Haiku 5.5 has no effort levels. Leave effort out.",
    });
    expect(await resolve({ agent: "gemini" })).toEqual({
      code: "not-found",
      message: 'There is no agent called "gemini" on this device. It has "Codex", "Claude".',
    });
  });

  it("names the agent that has to be fixed before its model runs", async () => {
    const down = { ...CLAUDE, status: "error" as const, message: "Not signed in." };
    const providers = [CODEX, down];
    const named = await resolve({ providers, model: "fable 5.2" });
    expect(named).toMatchObject({ code: "not-found" });
    expect(JSON.stringify(named)).toContain("Claude is not ready on this device: Not signed in.");
    expect(await resolve({ providers })).toMatchObject({
      code: "failed",
      message: expect.stringContaining("Claude is not ready on this device"),
    });
    const outdated = {
      ...CLAUDE,
      updateRequiredModels: [{ slug: "claude-nova-6", name: "Claude Nova 6", minVersion: "3.0.0" }],
    };
    expect(await resolve({ providers: [outdated], model: "nova 6" })).toMatchObject({
      message: expect.stringContaining("Claude Nova 6 needs Claude 3.0.0 or newer"),
    });
  });

  it("lets a ready agent stand in for the built-in default only", async () => {
    expect(await resolve({ providers: [CLAUDE], settings: settingsWith(null) })).toEqual({
      instanceId: "claude",
      model: "claude-fable-5-2",
    });
    expect(await resolve({ providers: [], settings: settingsWith(null) })).toMatchObject({
      code: "failed",
    });
  });

  it("changes a thread's model from where the thread is now", async () => {
    const providers = [CURSOR, CODEX, CLAUDE];
    const current = {
      instanceId: CODEX.instanceId,
      model: "gpt-5.6",
      options: [{ id: "reasoningEffort", value: "high" }],
    };
    expect(await resolve({ providers, current, model: "GPT 5.6" })).toEqual(current);
    expect(await resolve({ providers, current, model: "gpt-5.6 codex" })).toEqual({
      instanceId: "codex",
      model: "gpt-5.6-codex",
    });
  });
});

describe("speed", () => {
  const codex: ModelSelection = { instanceId: CODEX.instanceId, model: "gpt-5.6-codex" };

  it("runs a named model at the tier asked for, beside its effort level", async () => {
    expect(await resolve({ model: "gpt 5.6 codex", effort: "high", speed: "ultrafast" })).toEqual({
      ...codex,
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: false },
        { id: "ultrafastMode", value: true },
      ],
    });
    expect(await resolve({ model: "fable 5.2", speed: "fast" })).toEqual({
      instanceId: "claude",
      model: "claude-fable-5-2",
      options: [
        { id: "effort", value: "low" },
        { id: "fastMode", value: true },
      ],
    });
  });

  it("keeps one tier on at most, and says off for the others", async () => {
    const current = { ...codex, options: [{ id: "fastMode", value: true }] };
    expect(await resolve({ current, model: "gpt 5.6 codex" })).toEqual(current);
    expect(await resolve({ current, model: "gpt 5.6 codex", speed: "ultrafast" })).toEqual({
      ...codex,
      options: [
        { id: "fastMode", value: false },
        { id: "ultrafastMode", value: true },
      ],
    });
    const standard = {
      ...codex,
      options: [
        { id: "fastMode", value: false },
        { id: "ultrafastMode", value: false },
      ],
    };
    expect(await resolve({ current, model: "gpt 5.6 codex", speed: "standard" })).toEqual(standard);
    // A default saved with Fast on is what a thread gets, until an app says otherwise.
    const settings = settingsWith(current);
    expect(await resolve({ settings })).toEqual(current);
    expect(await resolve({ settings, speed: "standard" })).toEqual(standard);
  });

  it("says what a model has when it does not offer the tier", async () => {
    expect(await resolve({ model: "fable 5.2", speed: "ultrafast" })).toEqual({
      code: "invalid",
      message: 'Claude Fable 5.2 does not run at ultrafast speed here. It has "standard", "fast".',
    });
    expect(await resolve({ model: "gpt-5.6", agent: "codex", speed: "fast" })).toEqual({
      code: "invalid",
      message:
        "GPT-5.6 does not run at fast speed here. It has standard speed only: leave speed out.",
    });
    expect(await resolve({ model: "gpt-5.6", agent: "codex", speed: "standard" })).toEqual({
      instanceId: "codex",
      model: "gpt-5.6",
    });
  });
});

describe("listAgents", () => {
  it("lists every agent with its models and levels", () => {
    const { agents } = listAgents([CODEX, { ...CLAUDE, status: "error" }], undefined);
    expect(agents.map(({ agent, available }) => [agent, available])).toEqual([
      ["Codex", true],
      ["Claude", false],
    ]);
    expect(agents[0]?.models[0]).toEqual({
      model: "gpt-5.6",
      name: "GPT-5.6",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    });
    expect(agents[1]?.models[2]).toMatchObject({ efforts: [], defaultEffort: null });
  });

  it("says which faster tiers a model offers, and nothing for one without", () => {
    const { agents } = listAgents([CODEX, CLAUDE], undefined);
    expect(agents[0]?.models.map(({ speeds }) => speeds)).toEqual([
      undefined,
      ["fast", "ultrafast"],
    ]);
    expect(agents[1]?.models.map(({ speeds }) => speeds)).toEqual([["fast"], undefined, undefined]);
  });

  it("narrows to an agent or to the models that fit", () => {
    const names = (query: string) =>
      listAgents([CODEX, CLAUDE], query).agents.map(({ agent, models }) => [
        agent,
        models.map(({ name }) => name),
      ]);
    expect(names("codex")).toEqual([["Codex", ["GPT-5.6", "GPT-5.6 Codex"]]]);
    expect(names("fable")).toEqual([["Claude", ["Claude Fable 5.2", "Claude Fable 5.1"]]]);
    expect(names("nothing like it")).toEqual([]);
  });
});

describe("supportedRuntimeMode", () => {
  it("falls back from Auto only for a model that cannot run it", () => {
    const haiku = { instanceId: CLAUDE.instanceId, model: "claude-haiku-5-5" };
    const fable = { instanceId: CLAUDE.instanceId, model: "claude-fable-5-2" };
    expect(supportedRuntimeMode([CLAUDE], haiku, "auto")).toBe("auto-accept-edits");
    expect(supportedRuntimeMode([CLAUDE], haiku, "full-access")).toBe("full-access");
    expect(supportedRuntimeMode([CLAUDE], fable, "auto")).toBe("auto");
  });
});

describe("describeSelection", () => {
  it("reads back like the picker", () => {
    expect(
      describeSelection([CLAUDE], {
        instanceId: CLAUDE.instanceId,
        model: "claude-fable-5-2",
        options: [{ id: "effort", value: "high" }],
      }),
    ).toBe("Claude Fable 5.2 (high)");
    expect(
      describeSelection([CODEX], {
        instanceId: CODEX.instanceId,
        model: "gpt-5.6-codex",
        options: [
          { id: "reasoningEffort", value: "low" },
          { id: "fastMode", value: true },
        ],
      }),
    ).toBe("GPT-5.6 Codex (low, fast)");
    expect(
      describeSelection([CODEX], {
        instanceId: CODEX.instanceId,
        model: "gpt-5.6-codex",
        options: [{ id: "ultrafastMode", value: true }],
      }),
    ).toBe("GPT-5.6 Codex (ultrafast)");
    expect(
      describeSelection([], { instanceId: ProviderInstanceId.make("gone"), model: "old-model" }),
    ).toBe("old-model");
  });
});
