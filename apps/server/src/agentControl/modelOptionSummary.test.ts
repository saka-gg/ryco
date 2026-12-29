import { ServerProvider } from "@ryco/contracts";
import { FAST_MODE_OPTION_ID, ULTRAFAST_MODE_OPTION_ID } from "@ryco/shared/model";
import { Effect, Schema } from "effect";
import { describe, expect, it } from "vitest";

import { agentControlModelSummaries, summarizeModelOptions } from "./modelOptionSummary.ts";
import { providerForSelection } from "./providerForSelection.ts";

const effort = {
  id: "reasoningEffort",
  label: "Reasoning",
  type: "select" as const,
  options: [
    { id: "low", label: "Low" },
    { id: "medium", label: "Medium", isDefault: true },
    { id: "high", label: "High" },
  ],
};
const fast = { id: FAST_MODE_OPTION_ID, label: "Fast", type: "boolean" as const };
const ultrafast = { id: ULTRAFAST_MODE_OPTION_ID, label: "Ultrafast", type: "boolean" as const };

describe("summarizeModelOptions", () => {
  it("names a boolean option by its id and a select option with its values", () => {
    expect(summarizeModelOptions([effort, fast, ultrafast])).toEqual([
      "reasoningEffort=low|medium*|high",
      "fastMode",
      "ultrafastMode",
    ]);
  });

  it("marks the current value over the declared default, and a boolean that is on", () => {
    expect(
      summarizeModelOptions([
        { ...effort, currentValue: "high" },
        { ...fast, currentValue: true },
        { ...ultrafast, currentValue: false },
      ]),
    ).toEqual(["reasoningEffort=low|medium|high*", "fastMode*", "ultrafastMode"]);
  });

  it("marks nothing without a default, and leaves out a select with no value to send", () => {
    expect(
      summarizeModelOptions([
        { ...effort, options: effort.options.map(({ id, label }) => ({ id, label })) },
        { ...effort, id: "empty", options: [] },
      ]),
    ).toEqual(["reasoningEffort=low|medium|high"]);
    expect(summarizeModelOptions(undefined)).toEqual([]);
  });
});

describe("agentControlModelSummaries", () => {
  const provider = Schema.decodeUnknownSync(ServerProvider)({
    instanceId: "codex",
    driver: "codex",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-01T00:00:00.000Z",
    models: [
      {
        slug: "swift",
        name: "Swift",
        isCustom: false,
        capabilities: { optionDescriptors: [effort, fast] },
      },
      { slug: "plain", name: "Plain", isCustom: false, capabilities: null },
      ...Array.from({ length: 60 }, (_, index) => ({
        slug: `model-${index}`,
        name: `Model ${index}`,
        isCustom: false,
        capabilities: { optionDescriptors: [] },
      })),
    ],
  });

  it("lists options only for the models that have any, within the model bound", () => {
    const models = agentControlModelSummaries(provider.models);
    expect(models).toHaveLength(50);
    expect(models.slice(0, 3)).toEqual([
      { slug: "swift", name: "Swift", options: ["reasoningEffort=low|medium*|high", "fastMode"] },
      { slug: "plain", name: "Plain" },
      { slug: "model-0", name: "Model 0" },
    ]);
  });

  it("lists exactly what a selection is checked against", async () => {
    const select = (options: ReadonlyArray<{ id: string; value: string | boolean }>) =>
      Effect.runPromise(
        Effect.gen(function* () {
          yield* providerForSelection([provider], {
            instanceId: provider.instanceId,
            model: "swift",
            options,
          });
          return "accepted";
        }).pipe(Effect.catch((error) => Effect.succeed(error.detail))),
      );
    expect(
      await select([
        { id: "fastMode", value: true },
        { id: "reasoningEffort", value: "high" },
      ]),
    ).toBe("accepted");
    expect(await select([{ id: "ultrafastMode", value: true }])).toContain("unavailable");
    expect(await select([{ id: "reasoningEffort", value: "max" }])).toContain("unavailable value");
  });
});
